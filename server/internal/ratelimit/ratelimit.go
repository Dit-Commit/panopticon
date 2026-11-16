// Package ratelimit caps how fast one sensor can send to POST /api/events, so a broken or
// hostile agent can't flood the database (architecture doc, Security & privacy).
//
// Each agent gets two token buckets: one counts requests, one counts events. A batch must fit
// both. The state lives in memory: a restart forgets it, which is fine for a flood guard.
// Times are passed in, so tests drive a fake clock.
package ratelimit

import (
	"fmt"
	"math"
	"strconv"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Config is the per-agent budget. Per-minute rates, bursts in requests / events.
type Config struct {
	RequestsPerMin float64
	RequestsBurst  int
	EventsPerMin   float64
	EventsBurst    int
}

// Default is what .env.example ships: 1 request/s (burst 20) and 25 events/s (burst 1,000).
// A healthy agent sends about one batch every 5 s, and a 1,000-event backlog after an outage
// drains in one go.
var Default = Config{RequestsPerMin: 60, RequestsBurst: 20, EventsPerMin: 1500, EventsBurst: 1000}

// MaxBatch is the contract's largest batch. EventsBurst must hold one, or such a batch could
// never pass.
const MaxBatch = 50

// Validate rejects budgets that would block a sensor forever.
func (c Config) Validate() error {
	if c.RequestsPerMin <= 0 || c.EventsPerMin <= 0 {
		return fmt.Errorf("rate limit: per-minute rates must be positive")
	}
	if c.RequestsBurst < 1 {
		return fmt.Errorf("rate limit: requests burst must be at least 1")
	}
	if c.EventsBurst < MaxBatch {
		return fmt.Errorf("rate limit: events burst must be at least %d (one full batch)", MaxBatch)
	}
	return nil
}

type buckets struct {
	requests, events *rate.Limiter
	lastUsed         time.Time
}

// Limiter holds the buckets of every agent. Safe for concurrent use.
type Limiter struct {
	cfg       Config
	mu        sync.Mutex
	agents    map[string]*buckets
	lastSweep time.Time
	idleAfter time.Duration // quiet this long = both buckets full again, so the entry can go
}

func New(cfg Config) *Limiter {
	refill := func(burst int, perMin float64) time.Duration {
		return time.Duration(float64(burst) / perMin * float64(time.Minute))
	}
	idle := max(refill(cfg.RequestsBurst, cfg.RequestsPerMin), refill(cfg.EventsBurst, cfg.EventsPerMin))
	return &Limiter{cfg: cfg, agents: map[string]*buckets{}, idleAfter: idle}
}

// Allow takes one request and n events from agent's buckets at time now. When either bucket
// is short, it takes nothing and returns false plus how long until the batch would fit
// (for Retry-After).
func (l *Limiter) Allow(agent string, n int, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweep(now)

	b, ok := l.agents[agent]
	if !ok {
		b = &buckets{
			requests: rate.NewLimiter(rate.Limit(l.cfg.RequestsPerMin/60), l.cfg.RequestsBurst),
			events:   rate.NewLimiter(rate.Limit(l.cfg.EventsPerMin/60), l.cfg.EventsBurst),
		}
		l.agents[agent] = b
	}
	b.lastUsed = now

	req := b.requests.ReserveN(now, 1)
	ev := b.events.ReserveN(now, n)
	if !ev.OK() { // n > burst: can never fit. The handler caps batches at 50, so not expected.
		req.CancelAt(now)
		return false, time.Minute
	}
	wait := max(req.DelayFrom(now), ev.DelayFrom(now))
	if wait > 0 {
		req.CancelAt(now)
		ev.CancelAt(now)
		return false, wait
	}
	return true, 0
}

// Agents reports how many agents have state (for tests of the sweep).
func (l *Limiter) Agents() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.agents)
}

// sweep drops idle agents, at most once a minute, so the map can't grow without bound.
func (l *Limiter) sweep(now time.Time) {
	if now.Sub(l.lastSweep) < time.Minute {
		return
	}
	l.lastSweep = now
	for id, b := range l.agents {
		if now.Sub(b.lastUsed) > l.idleAfter {
			delete(l.agents, id)
		}
	}
}

// RetryAfterSeconds rounds a wait up to whole seconds, at least 1, for the Retry-After header.
func RetryAfterSeconds(d time.Duration) int {
	return max(1, int(math.Ceil(d.Seconds())))
}

// FromEnv reads RATE_LIMIT_{REQUESTS,EVENTS}_{PER_MIN,BURST}; unset or empty means the
// Default value. getenv is os.Getenv in main and a map in tests.
func FromEnv(getenv func(string) string) (Config, error) {
	c := Default
	floats := []struct {
		key string
		dst *float64
	}{{"RATE_LIMIT_REQUESTS_PER_MIN", &c.RequestsPerMin}, {"RATE_LIMIT_EVENTS_PER_MIN", &c.EventsPerMin}}
	for _, f := range floats {
		if v := getenv(f.key); v != "" {
			n, err := strconv.ParseFloat(v, 64)
			if err != nil {
				return c, fmt.Errorf("%s: not a number", f.key)
			}
			*f.dst = n
		}
	}
	ints := []struct {
		key string
		dst *int
	}{{"RATE_LIMIT_REQUESTS_BURST", &c.RequestsBurst}, {"RATE_LIMIT_EVENTS_BURST", &c.EventsBurst}}
	for _, f := range ints {
		if v := getenv(f.key); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, fmt.Errorf("%s: not a whole number", f.key)
			}
			*f.dst = n
		}
	}
	return c, c.Validate()
}
