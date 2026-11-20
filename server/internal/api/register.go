package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/jackc/pgx/v5"
)

// registerResp is contract/schemas/register-response.schema.json.
type registerResp struct {
	AgentID       string  `json:"agent_id"`
	Token         string  `json:"token"`
	HashKey       string  `json:"hash_key"`
	EmployeeID    *string `json:"employee_id"`
	PolicyVersion int64   `json:"policy_version"`
}

// Register is POST /api/agents/register. It matches os_user to an employee, creates the
// agents row (or reuses it when the same kind, hostname and os_user register again) and
// returns a fresh token. Only the token's SHA-256 is stored.
func (a *API) Register(w http.ResponseWriter, r *http.Request) {
	var req contract.RegisterRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !a.enrolled(w, r, req.EnrollCode) {
		return
	}

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		log.Printf("register: generate token: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	token := hex.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	tokenHash := hex.EncodeToString(sum[:])

	ctx := r.Context()
	var employeeID *string
	var empIsDemo bool
	if err := a.DB.QueryRow(ctx,
		`SELECT id::text, is_demo FROM employees WHERE os_username = $1 OR lower(email) = lower($1) LIMIT 1`,
		req.OSUser,
	).Scan(&employeeID, &empIsDemo); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		log.Printf("register: match employee: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	hostLower := strings.ToLower(req.Hostname)
	isDemo := empIsDemo || req.Kind == "demo" || strings.HasPrefix(hostLower, "demo") ||
		strings.Contains(hostLower, "agent-sim") || strings.EqualFold(req.OSUser, "demo")

	var agentID string
	if err := a.DB.QueryRow(ctx, `
		INSERT INTO agents (kind, browser, employee_id, hostname, os, os_version, agent_version,
		                    os_user, token_hash, last_seen, is_demo)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10)
		ON CONFLICT ON CONSTRAINT agents_identity_uniq DO UPDATE SET
			browser = EXCLUDED.browser, employee_id = EXCLUDED.employee_id, os = EXCLUDED.os,
			os_version = EXCLUDED.os_version, agent_version = EXCLUDED.agent_version,
			token_hash = EXCLUDED.token_hash, status = 'ok', detail = NULL, last_seen = now(),
			demo_status = NULL, -- a real sensor took over a seeded row: stop simulating it
			is_demo = EXCLUDED.is_demo
		RETURNING id::text`,
		req.Kind, req.Browser, employeeID, req.Hostname, req.OS, req.OSVersion, req.AgentVersion,
		req.OSUser, tokenHash, isDemo,
	).Scan(&agentID); err != nil {
		log.Printf("register: upsert agent: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	policyVersion, err := a.policyVersion(ctx, employeeID)
	if err != nil {
		log.Printf("register: policy version: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	writeJSON(w, http.StatusCreated, registerResp{
		AgentID:       agentID,
		Token:         token,
		HashKey:       a.HashKey,
		EmployeeID:    employeeID,
		PolicyVersion: policyVersion,
	})
}

// policyVersion is the highest version among the policies that apply to an employee:
// default, their department and their own. nil employee → default only.
func (a *API) policyVersion(ctx context.Context, employeeID *string) (int64, error) {
	var v int64
	err := a.DB.QueryRow(ctx, `
		SELECT max(p.version) FROM policies p
		WHERE p.scope = 'default'
		   OR (p.scope = 'department' AND p.scope_id = (SELECT department FROM employees WHERE id = $1::uuid))
		   OR (p.scope = 'employee'   AND p.scope_id = $1::text)`,
		employeeID,
	).Scan(&v)
	return v, err
}

// enrolled checks the enrollment code (D3) when the server has one (ENROLL_CODE), and answers
// 401 or 429 itself. Wrong codes are limited per client IP (ratelimit.Attempts). The code is
// compared in constant time, through SHA-256 so the lengths don't matter, and never logged.
func (a *API) enrolled(w http.ResponseWriter, r *http.Request, code *string) bool {
	if a.enrollCode == "" {
		return true
	}
	ip := clientIP(r)
	now := time.Now()
	if !a.enrollFailures.Allowed(ip, now) {
		writeError(w, http.StatusTooManyRequests, "too many wrong enrollment codes; wait a minute")
		return false
	}
	want := sha256.Sum256([]byte(a.enrollCode))
	got := sha256.Sum256([]byte(deref(code)))
	if code == nil || subtle.ConstantTimeCompare(want[:], got[:]) != 1 {
		a.enrollFailures.Fail(ip, now)
		log.Printf("register: missing or wrong enrollment code from %s", ip)
		writeError(w, http.StatusUnauthorized, "enrollment code missing or wrong")
		return false
	}
	a.enrollFailures.Reset(ip)
	return true
}

// clientIP is the caller's address: nginx's X-Real-IP when present (the server's own port is
// published on localhost only, so only nginx and local tools reach it), else the TCP peer.
func clientIP(r *http.Request) string {
	if ip := r.Header.Get("X-Real-IP"); ip != "" {
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
