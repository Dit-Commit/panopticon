// Package auth is the dashboard login (decision D4, architecture doc "Dashboard access"): two
// roles, users with bcrypt password hashes from .env, and server-side sessions.
//
// It is only used when DASHBOARD_LOGIN=on. Sensor routes keep their bearer tokens (api/auth.go).
// Sessions live in memory: a restart signs everyone out, which is fine for one server.
package auth

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
	"golang.org/x/time/rate"
)

// Roles. Both see pseudonyms; only a reviewer may reveal an employee.
const (
	Analyst  = "analyst"
	Reviewer = "reviewer"
)

// User is one dashboard account.
type User struct {
	Name string
	Role string
	hash []byte
}

var usernameRe = regexp.MustCompile(`^[a-z0-9._-]{1,64}$`)

// ParseUsers reads DASHBOARD_USERS: comma-separated "username:role:bcrypt-hash" entries.
// bcrypt hashes contain '$' but never ':' or ','. Errors never repeat a hash.
func ParseUsers(s string) (map[string]User, error) {
	users := map[string]User{}
	for _, entry := range strings.Split(s, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		parts := strings.SplitN(entry, ":", 3)
		if len(parts) != 3 {
			return nil, errors.New("DASHBOARD_USERS: each entry is username:role:bcrypt-hash")
		}
		name, role, hash := parts[0], parts[1], parts[2]
		if !usernameRe.MatchString(name) {
			return nil, fmt.Errorf("DASHBOARD_USERS: bad username %q (lowercase letters, digits, . _ -)", name)
		}
		if role != Analyst && role != Reviewer {
			return nil, fmt.Errorf("DASHBOARD_USERS: %s: role must be analyst or reviewer", name)
		}
		if _, err := bcrypt.Cost([]byte(hash)); err != nil {
			return nil, fmt.Errorf("DASHBOARD_USERS: %s: not a bcrypt hash", name)
		}
		if _, dup := users[name]; dup {
			return nil, fmt.Errorf("DASHBOARD_USERS: %s listed twice", name)
		}
		users[name] = User{Name: name, Role: role, hash: []byte(hash)}
	}
	if len(users) == 0 {
		return nil, errors.New("DASHBOARD_USERS is empty: add at least one user (see .env.example)")
	}
	return users, nil
}

// HashPassword makes a bcrypt hash for DASHBOARD_USERS (cmd/hashpw).
func HashPassword(password string) (string, error) {
	h, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(h), err
}

// SessionTTL is how long a sign-in lasts.
const SessionTTL = 12 * time.Hour

// Session is a signed-in user.
type Session struct {
	User    User
	Expires time.Time
}

// ErrBadLogin is the one answer for a wrong username or a wrong password.
var ErrBadLogin = errors.New("wrong username or password")

// ErrTooMany: too many failed attempts for this username; try again later.
var ErrTooMany = errors.New("too many failed sign-ins; wait a minute")

// Auth checks passwords and keeps sessions. Safe for concurrent use.
type Auth struct {
	users map[string]User

	mu       sync.Mutex
	sessions map[string]Session       // token → session
	failures map[string]*rate.Limiter // username → failed-attempt budget
}

func New(users map[string]User) *Auth {
	return &Auth{users: users, sessions: map[string]Session{}, failures: map[string]*rate.Limiter{}}
}

// dummyHash is checked for unknown usernames, so they take as long as a wrong password and
// can't be told apart by timing.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("panopticon-no-such-user"), bcrypt.DefaultCost)

// Login checks the password and starts a session. 5 failed attempts per username are allowed
// at once, then one more every 12 s.
func (a *Auth) Login(username, password string, now time.Time) (string, Session, error) {
	a.mu.Lock()
	if len(a.failures) > maxTracked {
		a.pruneFailures(now)
	}
	lim, ok := a.failures[username]
	if !ok {
		lim = rate.NewLimiter(rate.Every(12*time.Second), 5)
		a.failures[username] = lim
	}
	if lim.TokensAt(now) < 1 {
		a.mu.Unlock()
		return "", Session{}, ErrTooMany
	}
	u, known := a.users[username]
	a.mu.Unlock()

	hash := dummyHash
	if known {
		hash = u.hash
	}
	if bcrypt.CompareHashAndPassword(hash, []byte(password)) != nil || !known {
		a.mu.Lock()
		lim.AllowN(now, 1) // spend one attempt
		a.mu.Unlock()
		return "", Session{}, ErrBadLogin
	}

	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", Session{}, err
	}
	token := hex.EncodeToString(b)
	s := Session{User: u, Expires: now.Add(SessionTTL)}
	a.mu.Lock()
	a.sessions[token] = s
	delete(a.failures, username) // a success resets the budget
	a.sweep(now)
	a.mu.Unlock()
	return token, s, nil
}

// Session returns the live session for a cookie token.
func (a *Auth) Session(token string, now time.Time) (Session, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	s, ok := a.sessions[token]
	if !ok {
		return Session{}, false
	}
	if !now.Before(s.Expires) {
		delete(a.sessions, token)
		return Session{}, false
	}
	return s, true
}

// Logout ends a session (unknown tokens are fine).
func (a *Auth) Logout(token string) {
	a.mu.Lock()
	delete(a.sessions, token)
	a.mu.Unlock()
}

// maxTracked bounds the failed-attempt map: every username tried gets an entry (known or not,
// so a 429 doesn't tell which usernames exist), and fully recovered entries are dropped.
const maxTracked = 10_000

// pruneFailures drops usernames whose attempt budget is full again. Called with mu held.
func (a *Auth) pruneFailures(now time.Time) {
	for name, lim := range a.failures {
		if lim.TokensAt(now) >= float64(lim.Burst()) {
			delete(a.failures, name)
		}
	}
}

// sweep drops expired sessions. Called with mu held.
func (a *Auth) sweep(now time.Time) {
	for t, s := range a.sessions {
		if !now.Before(s.Expires) {
			delete(a.sessions, t)
		}
	}
}
