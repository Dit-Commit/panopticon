package api

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"

	"github.com/jackc/pgx/v5"
)

type registerReq struct {
	Kind         string  `json:"kind"` // agent | extension | demo | edr
	Hostname     string  `json:"hostname"`
	OS           string  `json:"os"`            // windows | macos | linux
	OSVersion    string  `json:"os_version"`    // optional
	AgentVersion string  `json:"agent_version"` // like 1.2.3
	OSUser       string  `json:"os_user"`
	Browser      *string `json:"browser"` // optional, extension only
}

type registerResp struct {
	AgentID       string  `json:"agent_id"`
	Token         string  `json:"token"`
	HashKey       string  `json:"hash_key"`
	EmployeeID    *string `json:"employee_id"`
	PolicyVersion int     `json:"policy_version"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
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
	if !versionRe.MatchString(req.AgentVersion) {
		return errors.New("agent_version must look like 1.2.3")
	}
	switch req.OS {
	case "windows", "macos", "linux":
	default:
		return errors.New("os must be windows, macos or linux whar are you running anyway netBSD??")
	}
	if len(req.OSVersion) > 64 {
		return errors.New("os_version must be smaller than 64 chars")
	}
	if len(req.OSUser) == 0 || len(req.OSUser) > 254 {
		return errors.New("os_user must be 1-254 are you Polish or smth??")
	}
	if req.Browser != nil {
		switch *req.Browser {
		case "chrome", "edge", "firefox":
		default:
			return errors.New("browser must be firefox even if we accept others")
		}
	}
	return nil
}

func (a *API) Register(w http.ResponseWriter, r *http.Request) {
	var req registerReq
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.validate(); err != nil {
		writeError(w, http.StatusBadRequest, "Invalid Request: "+err.Error())
		return
	}

	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		log.Printf("register: generate token: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	token := hex.EncodeToString(key)

	var employeeID *string
	if err := a.DB.QueryRow(r.Context(),
		`SELECT id FROM employees WHERE os_username = $1 OR email = $1 LIMIT 1`, req.OSUser,
	).Scan(&employeeID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		log.Printf("Error while Fetching employeeID: %v", err)
		writeError(w, http.StatusInternalServerError, "DB not found")
		return
	}

	var policyVersion int
	if err := a.DB.QueryRow(r.Context(),
		`SELECT version FROM policies WHERE scope = 'default'`,
	).Scan(&policyVersion); err != nil {
		log.Printf("register: load policy version: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	hash := sha256.Sum256([]byte(token))
	tokenHash := hex.EncodeToString(hash[:])
	var agentID string
	if err := a.DB.QueryRow(r.Context(), `
		INSERT INTO agents (employee_id, hostname, os, os_version, agent_version, token_hash, last_seen)
		VALUES ($1, $2, $3, $4, $5, $6, now())
		RETURNING id`,
		employeeID, req.Hostname, req.OS, req.OSVersion, req.AgentVersion, tokenHash,
	).Scan(&agentID); err != nil {
		log.Printf("register: insert agent: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	// Responding
	writeJSON(w, http.StatusCreated, registerResp{
		AgentID:       agentID,
		Token:         token,
		HashKey:       a.HashKey,
		EmployeeID:    employeeID,
		PolicyVersion: policyVersion,
	})
}
