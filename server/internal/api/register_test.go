package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
)

const testHashKey = "9670911603250151debb67a2bb0ff78800c0ec2e831b4881e56cca199ea03c33"

func contractExample(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dbtest.ServerDir(), "..", "contract", "examples", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestRegisterValidate(t *testing.T) {
	chrome, firefox := "chrome", "firefox"
	ok := registerReq{Kind: "agent", Hostname: "h", OS: "linux", AgentVersion: "0.1.0", OSUser: "u"}
	cases := []struct {
		name    string
		mutate  func(*registerReq)
		wantErr bool
	}{
		{"valid agent", func(r *registerReq) {}, false},
		{"valid extension with chrome", func(r *registerReq) { r.Kind = "extension"; r.Browser = &chrome }, false},
		{"edr kind", func(r *registerReq) { r.Kind = "edr" }, false},
		{"unknown kind", func(r *registerReq) { r.Kind = "robot" }, true},
		{"firefox is not a contract browser", func(r *registerReq) { r.Kind = "extension"; r.Browser = &firefox }, true},
		{"browser on a desktop agent", func(r *registerReq) { r.Browser = &chrome }, true},
		{"bad os", func(r *registerReq) { r.OS = "netbsd" }, true},
		{"bad version", func(r *registerReq) { r.AgentVersion = "1.0" }, true},
		{"empty os_user", func(r *registerReq) { r.OSUser = "" }, true},
		{"long hostname", func(r *registerReq) { r.Hostname = strings.Repeat("h", 129) }, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := ok
			c.mutate(&r)
			if err := r.validate(); (err != nil) != c.wantErr {
				t.Fatalf("validate() = %v, wantErr %v", err, c.wantErr)
			}
		})
	}
}

func register(t *testing.T, a *API, body string) (*httptest.ResponseRecorder, registerResp) {
	t.Helper()
	rec := httptest.NewRecorder()
	a.Register(rec, httptest.NewRequest(http.MethodPost, "/api/agents/register", strings.NewReader(body)))
	var resp registerResp
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode: %v", err)
		}
	}
	return rec, resp
}

func TestRegisterContractExamplesAndReRegister(t *testing.T) {
	pool := dbtest.New(t)
	a := &API{DB: pool, HashKey: testHashKey}
	ctx := context.Background()
	pool.Exec(ctx, `INSERT INTO employees (name, email, department, os_username)
	                VALUES ('Test Person', 'test@example.com', 'Finance', 'mpapadopoulou')`)

	for _, ex := range []string{"register-request.agent.json", "register-request.extension.json", "register-request.edr.json"} {
		t.Run(ex, func(t *testing.T) {
			rec, resp := register(t, a, contractExample(t, ex))
			if rec.Code != http.StatusCreated {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			if resp.HashKey != testHashKey || len(resp.Token) < 32 || resp.PolicyVersion < 1 {
				t.Fatalf("bad response %+v", resp)
			}
		})
	}

	// The agent example's os_user matches the employee above; same identity → same agent_id, new token.
	body := contractExample(t, "register-request.agent.json")
	_, first := register(t, a, body)
	_, second := register(t, a, body)
	if first.EmployeeID == nil {
		t.Fatal("os_user did not match the employee")
	}
	if first.AgentID != second.AgentID || first.Token == second.Token {
		t.Fatalf("re-register: ids %s/%s tokens equal=%v", first.AgentID, second.AgentID, first.Token == second.Token)
	}
	var stored string
	pool.QueryRow(ctx, `SELECT token_hash FROM agents WHERE id = $1`, second.AgentID).Scan(&stored)
	sum := sha256.Sum256([]byte(second.Token))
	if stored != hex.EncodeToString(sum[:]) {
		t.Fatal("stored token_hash is not the SHA-256 of the latest token")
	}
}

func TestRegisterRejectsUnknownFields(t *testing.T) {
	a := &API{}
	rec, _ := register(t, a, `{"kind":"agent","hostname":"h","os":"linux","agent_version":"0.1.0","os_user":"u","extra":1}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status %d, want 400", rec.Code)
	}
}
