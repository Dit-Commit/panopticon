package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"regexp"

	"github.com/jackc/pgx/v5"
)

// registerReq is contract/schemas/register-request.schema.json.
type registerReq struct {
	Kind         string  `json:"kind"` // agent | extension | demo | edr
	Hostname     string  `json:"hostname"`
	OS           string  `json:"os"`         // windows | macos | linux
	OSVersion    string  `json:"os_version"` // optional
	AgentVersion string  `json:"agent_version"`
	OSUser       string  `json:"os_user"` // agent: OS login; extension: work email
	Browser      *string `json:"browser"` // extension only: chrome | edge
}

// registerResp is contract/schemas/register-response.schema.json.
type registerResp struct {
	AgentID       string  `json:"agent_id"`
	Token         string  `json:"token"`
	HashKey       string  `json:"hash_key"`
	EmployeeID    *string `json:"employee_id"`
	PolicyVersion int64   `json:"policy_version"`
}

var versionRe = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

func (req registerReq) validate() error {
	switch req.Kind {
	case "agent", "extension", "demo", "edr":
	default:
		return errors.New("kind must be agent, extension, demo or edr")
	}
	if len(req.Hostname) == 0 || len(req.Hostname) > 128 {
		return errors.New("hostname must be 1-128 characters")
	}
	switch req.OS {
	case "windows", "macos", "linux":
	default:
		return errors.New("os must be windows, macos or linux")
	}
	if len(req.OSVersion) > 64 {
		return errors.New("os_version must be at most 64 characters")
	}
	if !versionRe.MatchString(req.AgentVersion) {
		return errors.New("agent_version must look like 1.2.3")
	}
	if len(req.OSUser) == 0 || len(req.OSUser) > 254 {
		return errors.New("os_user must be 1-254 characters")
	}
	if req.Browser != nil {
		if req.Kind != "extension" {
			return errors.New("browser is only for kind extension")
		}
		switch *req.Browser {
		case "chrome", "edge":
		default:
			return errors.New("browser must be chrome or edge")
		}
	}
	return nil
}

// Register is POST /api/agents/register. It matches os_user to an employee, creates the
// agents row (or reuses it when the same kind, hostname and os_user register again) and
// returns a fresh token. Only the token's SHA-256 is stored.
func (a *API) Register(w http.ResponseWriter, r *http.Request) {
	var req registerReq
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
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
	if err := a.DB.QueryRow(ctx,
		`SELECT id::text FROM employees WHERE os_username = $1 OR lower(email) = lower($1) LIMIT 1`,
		req.OSUser,
	).Scan(&employeeID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		log.Printf("register: match employee: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	var agentID string
	if err := a.DB.QueryRow(ctx, `
		INSERT INTO agents (kind, browser, employee_id, hostname, os, os_version, agent_version,
		                    os_user, token_hash, last_seen)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
		ON CONFLICT ON CONSTRAINT agents_identity_uniq DO UPDATE SET
			browser = EXCLUDED.browser, employee_id = EXCLUDED.employee_id, os = EXCLUDED.os,
			os_version = EXCLUDED.os_version, agent_version = EXCLUDED.agent_version,
			token_hash = EXCLUDED.token_hash, status = 'ok', detail = NULL, last_seen = now()
		RETURNING id::text`,
		req.Kind, req.Browser, employeeID, req.Hostname, req.OS, req.OSVersion, req.AgentVersion,
		req.OSUser, tokenHash,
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
