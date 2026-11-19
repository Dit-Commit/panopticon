package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/auth"
	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/privacy"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// Dashboard login (D4). With a.Auth nil (DASHBOARD_LOGIN off, the demo default) every dashboard
// route is open and shows real names, as before. With it on: every dashboard route needs the
// session cookie, employees appear as pseudonyms everywhere, and only a reviewer can reveal one.

const sessionCookie = "panopticon_session"

type sessionKey struct{}

// sessionResp is dashboard.schema.json#/$defs/session.
type sessionResp struct {
	LoginRequired bool    `json:"login_required"`
	Username      *string `json:"username"`
	Role          *string `json:"role"`
}

func sessionBody(s auth.Session) sessionResp {
	return sessionResp{LoginRequired: true, Username: &s.User.Name, Role: &s.User.Role}
}

// sessionFrom is the request's signed-in user (ok false when login is off).
func sessionFrom(ctx context.Context) (auth.Session, bool) {
	s, ok := ctx.Value(sessionKey{}).(auth.Session)
	return s, ok
}

// DashboardAuth guards the dashboard routes when login is on: a live session cookie or 401.
func (a *API) DashboardAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.Auth == nil {
			next.ServeHTTP(w, r)
			return
		}
		c, err := r.Cookie(sessionCookie)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "sign in first")
			return
		}
		s, ok := a.Auth.Session(c.Value, time.Now())
		if !ok {
			writeError(w, http.StatusUnauthorized, "session expired; sign in again")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), sessionKey{}, s)))
	})
}

func setSessionCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: value, Path: "/api", MaxAge: maxAge,
		HttpOnly: true, SameSite: http.SameSiteStrictMode,
		// Secure only over HTTPS: the demo runs on plain HTTP, where a Secure cookie is never sent.
		Secure: r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"),
	})
}

// Login is POST /api/login. Never logs the password; logs the username and the outcome.
func (a *API) Login(w http.ResponseWriter, r *http.Request) {
	if a.Auth == nil {
		writeError(w, http.StatusNotFound, "dashboard login is off")
		return
	}
	var req contract.LoginRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	token, s, err := a.Auth.Login(req.Username, req.Password, time.Now())
	switch {
	case errors.Is(err, auth.ErrTooMany):
		log.Printf("login: %q: too many failures", req.Username)
		writeError(w, http.StatusTooManyRequests, err.Error())
		return
	case errors.Is(err, auth.ErrBadLogin):
		log.Printf("login: %q: failed", req.Username)
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	case err != nil:
		log.Printf("login: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	log.Printf("login: %q signed in as %s", s.User.Name, s.User.Role)
	setSessionCookie(w, r, token, int(auth.SessionTTL.Seconds()))
	writeJSON(w, http.StatusOK, sessionBody(s))
}

// Logout is POST /api/logout.
func (a *API) Logout(w http.ResponseWriter, r *http.Request) {
	if a.Auth != nil {
		if c, err := r.Cookie(sessionCookie); err == nil {
			a.Auth.Logout(c.Value)
		}
	}
	setSessionCookie(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

// Session is GET /api/session: whether login is on, and who is signed in (401 if nobody).
func (a *API) Session(w http.ResponseWriter, r *http.Request) {
	if a.Auth == nil {
		writeJSON(w, http.StatusOK, sessionResp{})
		return
	}
	a.DashboardAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, _ := sessionFrom(r.Context())
		writeJSON(w, http.StatusOK, sessionBody(s))
	})).ServeHTTP(w, r)
}

// employeeReveal is dashboard.schema.json#/$defs/employee_reveal.
type employeeReveal struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Email      string `json:"email"`
	OSUsername string `json:"os_username"`
}

// RevealEmployee is POST /api/employees/{employee_id}/reveal: reviewers only, and every reveal
// is logged with who and when (architecture doc, "Dashboard access").
func (a *API) RevealEmployee(w http.ResponseWriter, r *http.Request) {
	s, ok := sessionFrom(r.Context())
	if !ok {
		writeError(w, http.StatusNotFound, "dashboard login is off: names are not pseudonymized")
		return
	}
	if s.User.Role != auth.Reviewer {
		writeError(w, http.StatusForbidden, "only a reviewer can reveal an employee")
		return
	}
	id := chi.URLParam(r, "employee_id")
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "employee not found")
		return
	}
	// Read the name and write the audit row (migration 012) in one transaction: if the audit
	// row can't be written, the name is not returned (GDPR issue #11).
	var e employeeReveal
	err := pgx.BeginFunc(r.Context(), a.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(),
			`SELECT id::text, name, email, os_username FROM employees WHERE id = $1::uuid`, id,
		).Scan(&e.ID, &e.Name, &e.Email, &e.OSUsername); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(),
			`INSERT INTO audit_log (actor, actor_role, action, employee_id) VALUES ($1, $2, 'reveal', $3::uuid)`,
			s.User.Name, s.User.Role, e.ID)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "employee not found")
		return
	}
	if err != nil {
		log.Printf("reveal: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	// Also a log line: who, whom (by id and pseudonym, never the name), when (the log's timestamp).
	log.Printf("reveal: reviewer %q revealed employee %s (%s)", s.User.Name, e.ID, privacy.Pseudonym(a.HashKey, e.ID))
	writeJSON(w, http.StatusOK, e)
}

// pseudonymous reports whether this request must see pseudonyms instead of names.
func (a *API) pseudonymous(ctx context.Context) bool {
	_, ok := sessionFrom(ctx)
	return ok
}

// pseudoName replaces a name with the employee's pseudonym when the request needs it.
func (a *API) pseudoName(ctx context.Context, employeeID, name *string) *string {
	if !a.pseudonymous(ctx) || employeeID == nil {
		return name
	}
	p := privacy.Pseudonym(a.HashKey, *employeeID)
	return &p
}
