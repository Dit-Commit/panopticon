package ratelimit

import (
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Attempts limits failed attempts per key (a username at login, a client IP at register):
// 5 at once, then one more every 12 s. Only failures cost; a success resets the key. Every key
// tried gets an entry (known or not, so a refusal doesn't tell which keys exist); entries whose
// budget is full again are pruned, so random keys can't grow the map without bound.
type Attempts struct {
	mu   sync.Mutex
	keys map[string]*rate.Limiter
}

const (
	attemptBurst = 5
	attemptEvery = 12 * time.Second
	maxTracked   = 10_000
)

func NewAttempts() *Attempts { return &Attempts{keys: map[string]*rate.Limiter{}} }

// Allowed reports whether key may try now.
func (a *Attempts) Allowed(key string, now time.Time) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.limiter(key, now).TokensAt(now) >= 1
}

// Fail spends one attempt for key.
func (a *Attempts) Fail(key string, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.limiter(key, now).AllowN(now, 1)
}

// Reset forgets key (after a success).
func (a *Attempts) Reset(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.keys, key)
}

// limiter returns key's limiter, creating it. Called with mu held.
func (a *Attempts) limiter(key string, now time.Time) *rate.Limiter {
	if len(a.keys) > maxTracked {
		for k, l := range a.keys {
			if l.TokensAt(now) >= attemptBurst {
				delete(a.keys, k)
			}
		}
	}
	l, ok := a.keys[key]
	if !ok {
		l = rate.NewLimiter(rate.Every(attemptEvery), attemptBurst)
		a.keys[key] = l
	}
	return l
}
