// Package tests holds the server's tests, one file per area, in the order of server/TODO.md.
//
// Tests use only exported APIs: the pure packages (scoring, policy, contract) directly, and the
// HTTP API through api.Routes(), the same router main serves. Response shapes are declared here
// from contract/schemas, not imported from the handlers, so a handler that drifts from the
// contract fails a test.
//
// Tests that need PostgreSQL call newEnv or dbtest.New and are skipped unless
// TEST_DATABASE_URL is set; see server/CLAUDE.md.
package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
	"github.com/jackc/pgx/v5/pgxpool"
)

const testHashKey = "9670911603250151debb67a2bb0ff78800c0ec2e831b4881e56cca199ea03c33"

// ---------------------------------------------------------------- contract response shapes

type registerResp struct {
	AgentID       string  `json:"agent_id"`
	Token         string  `json:"token"`
	HashKey       string  `json:"hash_key"`
	EmployeeID    *string `json:"employee_id"`
	PolicyVersion int64   `json:"policy_version"`
}

type heartbeatResp struct {
	PolicyVersion int64  `json:"policy_version"`
	ServerTime    string `json:"server_time"`
}

type eventsResp struct {
	Accepted   int `json:"accepted"`
	Duplicates int `json:"duplicates"`
	Rejected   []struct {
		EventID string `json:"event_id"`
		Error   string `json:"error"`
	} `json:"rejected"`
}

type errorResp struct {
	Error string `json:"error"`
}

// ---------------------------------------------------------------- contract files

// contractExample reads contract/examples/<name>.
func contractExample(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dbtest.ServerDir(), "..", "contract", "examples", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func str(s string) *string { return &s }

// keysOf returns the sorted top-level keys of a JSON object.
func keysOf(t *testing.T, raw []byte) []string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("not a JSON object: %s", raw)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// sameKeys checks a response body has exactly the top-level keys of a contract example.
func sameKeys(t *testing.T, what string, body []byte, example string) {
	t.Helper()
	got, want := keysOf(t, body), keysOf(t, []byte(contractExample(t, example)))
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("%s keys %v, contract example %s has %v", what, got, example, want)
	}
}

// ---------------------------------------------------------------- HTTP test environment

// env is a fresh migrated database plus the real router on top of it.
type env struct {
	t          *testing.T
	pool       *pgxpool.Pool
	srv        http.Handler
	employeeID string // "Test Person", Finance, os_username mpapadopoulou (matches the agent register example)
}

func newEnv(t *testing.T) *env {
	t.Helper()
	return newEnvWith(t, nil)
}

// newEnvWith is newEnv with a hook to set optional API parts (rate limit, webhook) first.
func newEnvWith(t *testing.T, configure func(*api.API)) *env {
	t.Helper()
	pool := dbtest.New(t)
	a := &api.API{DB: pool, HashKey: testHashKey, Version: "test"}
	if configure != nil {
		configure(a)
	}
	e := &env{t: t, pool: pool, srv: a.Routes()}
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO employees (name, email, department, os_username)
		VALUES ('Test Person', 'test@example.com', 'Finance', 'mpapadopoulou') RETURNING id::text`,
	).Scan(&e.employeeID); err != nil {
		t.Fatal(err)
	}
	return e
}

// request runs one HTTP request through the router. body may be nil, a string (sent as is)
// or anything json.Marshal takes. Returns the status and the raw body.
func request(t *testing.T, h http.Handler, method, path, token string, body any) (int, []byte) {
	t.Helper()
	var r io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		r = strings.NewReader(b)
	default:
		raw, err := json.Marshal(b)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, r)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes()
}

// do is request plus JSON decoding into out (skipped when out is nil).
func (e *env) do(method, path, token string, body, out any) int {
	e.t.Helper()
	code, raw := request(e.t, e.srv, method, path, token, body)
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			e.t.Fatalf("%s %s: decode %q: %v", method, path, raw, err)
		}
	}
	return code
}

func (e *env) register(body string) registerResp {
	e.t.Helper()
	var resp registerResp
	if code := e.do("POST", "/api/agents/register", "", body, &resp); code != http.StatusCreated {
		e.t.Fatalf("register: status %d", code)
	}
	return resp
}

// registerAgent registers the contract's desktop agent example, which matches e.employeeID.
func (e *env) registerAgent() registerResp {
	return e.register(contractExample(e.t, "register-request.agent.json"))
}

func (e *env) scalar(sql string, args ...any) any {
	e.t.Helper()
	var v any
	if err := e.pool.QueryRow(context.Background(), sql, args...).Scan(&v); err != nil {
		e.t.Fatalf("query %q: %v", sql, err)
	}
	return v
}
