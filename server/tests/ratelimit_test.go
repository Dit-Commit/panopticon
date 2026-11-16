package tests

// P3 · Per-agent rate limit (internal/ratelimit). Pure: a fake clock, no database.

import (
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/ratelimit"
	"github.com/Dit-Commit/panopticon/server/internal/scoring"
)

var t0 = time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)

func TestRateLimitRequestBucket(t *testing.T) {
	l := ratelimit.New(ratelimit.Config{RequestsPerMin: 60, RequestsBurst: 3, EventsPerMin: 1e6, EventsBurst: 1000})
	for i := range 3 {
		if ok, _ := l.Allow("a", 1, t0); !ok {
			t.Fatalf("request %d of the burst refused", i+1)
		}
	}
	ok, wait := l.Allow("a", 1, t0)
	if ok || wait != time.Second {
		t.Fatalf("4th request at once: ok=%v wait=%v, want refused, 1s", ok, wait)
	}
	if ok, _ := l.Allow("b", 1, t0); !ok {
		t.Error("another agent shares the first one's bucket")
	}
	if ok, _ := l.Allow("a", 1, t0.Add(time.Second)); !ok {
		t.Error("one second later (1 req/s) still refused")
	}
}

func TestRateLimitEventBucket(t *testing.T) {
	l := ratelimit.New(ratelimit.Config{RequestsPerMin: 1e6, RequestsBurst: 1000, EventsPerMin: 600, EventsBurst: 100})
	if ok, _ := l.Allow("a", 50, t0); !ok {
		t.Fatal("first 50 refused")
	}
	if ok, _ := l.Allow("a", 50, t0); !ok {
		t.Fatal("second 50 (burst 100) refused")
	}
	ok, wait := l.Allow("a", 20, t0)
	if ok || wait != 2*time.Second { // 10 events/s, 20 short
		t.Fatalf("over the burst: ok=%v wait=%v, want refused, 2s", ok, wait)
	}
	if ok, _ := l.Allow("a", 20, t0.Add(2*time.Second)); !ok {
		t.Error("refilled after 2s, still refused")
	}
}

// A refused batch takes nothing: the other bucket isn't drained by retries that can't pass.
func TestRateLimitRefusalTakesNoTokens(t *testing.T) {
	l := ratelimit.New(ratelimit.Config{RequestsPerMin: 60, RequestsBurst: 2, EventsPerMin: 60, EventsBurst: 50})
	if ok, _ := l.Allow("a", 50, t0); !ok {
		t.Fatal("first batch refused")
	}
	for range 5 { // events bucket empty: these must not use up the request bucket
		if ok, _ := l.Allow("a", 1, t0); ok {
			t.Fatal("allowed with an empty events bucket")
		}
	}
	if ok, _ := l.Allow("a", 1, t0.Add(time.Second)); !ok {
		t.Error("1 event after 1s refused: the refusals took request tokens")
	}
}

func TestRateLimitForgetsIdleAgents(t *testing.T) {
	cfg := ratelimit.Config{RequestsPerMin: 60, RequestsBurst: 20, EventsPerMin: 1500, EventsBurst: 1000}
	l := ratelimit.New(cfg)
	l.Allow("a", 50, t0)
	l.Allow("b", 50, t0.Add(30*time.Second))
	// refill time is max(20/1 s, 1000/25 s) = 40 s; at t0+75s only "a" has been idle that long
	l.Allow("b", 1, t0.Add(75*time.Second))
	if n := l.Agents(); n != 1 {
		t.Errorf("%d agents kept, want 1 (a idle 75s > 40s refill, b active)", n)
	}
}

func TestRetryAfterSeconds(t *testing.T) {
	for _, c := range []struct {
		d    time.Duration
		want int
	}{{0, 1}, {time.Millisecond, 1}, {time.Second, 1}, {1500 * time.Millisecond, 2}, {40 * time.Second, 40}} {
		if got := ratelimit.RetryAfterSeconds(c.d); got != c.want {
			t.Errorf("RetryAfterSeconds(%v) = %d, want %d", c.d, got, c.want)
		}
	}
}

func TestRateLimitConfigFromEnv(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

	c, err := ratelimit.FromEnv(env(nil))
	if err != nil || c != ratelimit.Default {
		t.Fatalf("empty env: %+v %v, want Default", c, err)
	}
	if c.RequestsPerMin != 60 || c.RequestsBurst != 20 || c.EventsPerMin != 1500 || c.EventsBurst != 1000 {
		t.Errorf("Default changed: %+v (keep .env.example in step)", c)
	}
	c, err = ratelimit.FromEnv(env(map[string]string{"RATE_LIMIT_REQUESTS_PER_MIN": "30", "RATE_LIMIT_EVENTS_BURST": "500"}))
	if err != nil || c.RequestsPerMin != 30 || c.EventsBurst != 500 || c.RequestsBurst != 20 {
		t.Errorf("overrides: %+v %v", c, err)
	}
	for name, m := range map[string]map[string]string{
		"not a number":       {"RATE_LIMIT_EVENTS_PER_MIN": "lots"},
		"zero rate":          {"RATE_LIMIT_REQUESTS_PER_MIN": "0"},
		"burst below batch":  {"RATE_LIMIT_EVENTS_BURST": "49"},
		"zero request burst": {"RATE_LIMIT_REQUESTS_BURST": "0"},
		"fractional burst":   {"RATE_LIMIT_REQUESTS_BURST": "2.5"},
	} {
		if _, err := ratelimit.FromEnv(env(m)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestAttempts(t *testing.T) {
	a := ratelimit.NewAttempts()
	for i := range 5 {
		if !a.Allowed("k", t0) {
			t.Fatalf("attempt %d refused", i+1)
		}
		a.Fail("k", t0)
	}
	if a.Allowed("k", t0) {
		t.Fatal("6th attempt allowed")
	}
	if !a.Allowed("other", t0) {
		t.Error("another key is limited too")
	}
	if !a.Allowed("k", t0.Add(12*time.Second)) {
		t.Error("12 s later still refused")
	}
	a.Reset("k")
	if !a.Allowed("k", t0) {
		t.Error("refused after Reset")
	}
}

func TestMCPPoints(t *testing.T) {
	allowed := []string{"filesystem", "mcp.notion.com"}
	for _, c := range []struct {
		name, target string
		secret       bool
		want         int
	}{
		{"filesystem", "npx", false, 0},
		{"notion", "mcp.notion.com", false, 0},
		{"postgres", "npx", false, 20},
		{"postgres", "npx", true, 40},
		{"filesystem", "npx", true, 20},
		{"x", "", false, 20}, // an empty target never matches
	} {
		if got := scoring.MCPPoints(allowed, c.name, c.target, c.secret); got != c.want {
			t.Errorf("MCPPoints(%s, %s, %v) = %d, want %d", c.name, c.target, c.secret, got, c.want)
		}
	}
	if got := scoring.MCPPoints(nil, "filesystem", "npx", false); got != 20 {
		t.Errorf("empty allow list: %d, want 20", got)
	}
}
