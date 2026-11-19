package tests

// P3 · Dashboard login (D4). internal/auth is pure (bcrypt + a passed-in clock); the HTTP side
// (cookie, 401s, pseudonyms everywhere, reveal) needs TEST_DATABASE_URL.

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/Dit-Commit/panopticon/server/internal/auth"
	"github.com/Dit-Commit/panopticon/server/internal/privacy"
	"golang.org/x/crypto/bcrypt"
)

func testHash(t *testing.T, pw string) string {
	t.Helper()
	h, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	return string(h)
}

func testUsers(t *testing.T) map[string]auth.User {
	t.Helper()
	users, err := auth.ParseUsers("anna:analyst:" + testHash(t, "a-pass") + ", rita:reviewer:" + testHash(t, "r-pass"))
	if err != nil {
		t.Fatal(err)
	}
	return users
}

func TestParseUsers(t *testing.T) {
	h := testHash(t, "x")
	if u, err := auth.ParseUsers("anna:analyst:" + h); err != nil || u["anna"].Role != "analyst" {
		t.Fatalf("one user: %v %v", u, err)
	}
	for name, s := range map[string]string{
		"empty":        "",
		"two parts":    "anna:analyst",
		"bad role":     "anna:admin:" + h,
		"not bcrypt":   "anna:analyst:plaintext",
		"bad username": "Anna Smith:analyst:" + h,
		"duplicate":    "anna:analyst:" + h + ",anna:reviewer:" + h,
	} {
		if _, err := auth.ParseUsers(s); err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), h) {
			t.Errorf("%s: error repeats the hash", name)
		}
	}
}

func TestLoginSessionsAndLockout(t *testing.T) {
	a := auth.New(testUsers(t))
	t0 := time.Date(2026, 11, 18, 9, 0, 0, 0, time.UTC)

	token, s, err := a.Login("rita", "r-pass", t0)
	if err != nil || s.User.Role != "reviewer" || len(token) != 64 {
		t.Fatalf("login: %v %+v %d", err, s, len(token))
	}
	if got, ok := a.Session(token, t0.Add(time.Hour)); !ok || got.User.Name != "rita" {
		t.Fatal("session not found an hour later")
	}
	if _, ok := a.Session(token, t0.Add(auth.SessionTTL)); ok {
		t.Error("session still valid after 12 h")
	}
	token2, _, _ := a.Login("rita", "r-pass", t0)
	a.Logout(token2)
	if _, ok := a.Session(token2, t0); ok {
		t.Error("session valid after logout")
	}

	// wrong password and unknown user: the same error
	if _, _, err := a.Login("anna", "nope", t0); !errors.Is(err, auth.ErrBadLogin) {
		t.Errorf("wrong password: %v", err)
	}
	if _, _, err := a.Login("nobody", "nope", t0); !errors.Is(err, auth.ErrBadLogin) {
		t.Errorf("unknown user: %v", err)
	}
	// 5 failures in a row for one username, then locked; one more try every 12 s
	for range 4 {
		a.Login("anna", "nope", t0)
	}
	if _, _, err := a.Login("anna", "a-pass", t0); !errors.Is(err, auth.ErrTooMany) {
		t.Fatalf("6th attempt with the right password: %v, want ErrTooMany", err)
	}
	if _, _, err := a.Login("rita", "r-pass", t0); err != nil {
		t.Errorf("another user is locked too: %v", err)
	}
	if _, _, err := a.Login("anna", "a-pass", t0.Add(12*time.Second)); err != nil {
		t.Errorf("12 s later: %v", err)
	}
}

// loginEnv is a DB env with login on (users anna/analyst, rita/reviewer).
func loginEnv(t *testing.T) *dashEnv {
	t.Helper()
	e := newEnvWith(t, func(a *api.API) { a.Auth = auth.New(testUsers(t)) })
	ag := e.registerAgent()
	var resp eventsResp
	if e.do("POST", "/api/events", ag.Token, exampleBatch(t, ag.AgentID), &resp); resp.Accepted != 5 {
		t.Fatalf("fixture ingest: %+v", resp)
	}
	return &dashEnv{env: e, agent: ag}
}

// call sends a request with an optional session cookie; returns status, body and response.
func call(t *testing.T, h http.Handler, method, path, cookie string, body any) (int, []byte, *http.Response) {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		if s, ok := body.(string); ok {
			b = []byte(s)
		}
		r = strings.NewReader(string(b))
	}
	req := httptest.NewRequest(method, path, r)
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: "panopticon_session", Value: cookie})
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes(), rec.Result()
}

func login(t *testing.T, e *dashEnv, user, pw string) string {
	t.Helper()
	code, body, res := call(t, e.srv, "POST", "/api/login", "", map[string]string{"username": user, "password": pw})
	if code != http.StatusOK {
		t.Fatalf("login %s: %d %s", user, code, body)
	}
	sameKeys(t, "login response", body, "session.json")
	for _, c := range res.Cookies() {
		if c.Name == "panopticon_session" {
			if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/api" {
				t.Errorf("cookie flags: %+v", c)
			}
			return c.Value
		}
	}
	t.Fatal("no session cookie")
	return ""
}

func TestDashboardLoginOff(t *testing.T) {
	e := newDashEnv(t)
	code, body, _ := call(t, e.srv, "GET", "/api/session", "", nil)
	if code != 200 || string(body) != `{"login_required":false,"username":null,"role":null}`+"\n" {
		t.Fatalf("session with login off: %d %s", code, body)
	}
	if code, _, _ := call(t, e.srv, "POST", "/api/login", "", `{"username":"a","password":"b"}`); code != http.StatusNotFound {
		t.Errorf("login with login off: %d, want 404", code)
	}
	var emps []map[string]any
	e.get("/api/employees", &emps)
	if emps[0]["name"] != "Test Person" || emps[0]["email"] != "test@example.com" {
		t.Errorf("login off must show real names: %v", emps[0])
	}
}

func TestDashboardLoginOnPseudonymsAndReveal(t *testing.T) {
	e := loginEnv(t)
	pseudo := privacy.Pseudonym(testHashKey, e.employeeID)

	// without a session: every dashboard route is 401; health and sensor routes still work
	for _, p := range []string{"/api/overview", "/api/events", "/api/alerts", "/api/agents", "/api/employees",
		"/api/employees/" + e.employeeID, "/api/ai-tools", "/api/export/events.csv", "/api/session",
		"/api/analytics/breakdown?by=employee", "/api/policies"} {
		if code, _, _ := call(t, e.srv, "GET", p, "", nil); code != http.StatusUnauthorized {
			t.Errorf("GET %s without a session: %d, want 401", p, code)
		}
	}
	if code, _, _ := call(t, e.srv, "GET", "/api/overview", "bogus-token", nil); code != http.StatusUnauthorized {
		t.Errorf("bogus cookie: %d", code)
	}
	if code, _, _ := call(t, e.srv, "GET", "/api/health", "", nil); code != http.StatusOK {
		t.Errorf("health: %d", code)
	}
	if code := e.do("GET", "/api/agents/"+e.agent.AgentID+"/policy", e.agent.Token, nil, nil); code != http.StatusOK {
		t.Errorf("sensor policy pull with login on: %d", code)
	}
	if code, _, _ := call(t, e.srv, "POST", "/api/login", "", `{"username":"anna","password":"wrong"}`); code != http.StatusUnauthorized {
		t.Errorf("wrong password: %d", code)
	}

	analyst := login(t, e, "anna", "a-pass")
	get := func(cookie, path string) []byte {
		t.Helper()
		code, body, _ := call(t, e.srv, "GET", path, cookie, nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, code, body)
		}
		return body
	}
	if s := string(get(analyst, "/api/session")); !strings.Contains(s, `"username":"anna"`) || !strings.Contains(s, `"role":"analyst"`) {
		t.Errorf("session: %s", s)
	}

	// The real name, email and OS user appear nowhere; the pseudonym does.
	leaks := []string{"Test Person", "test@example.com", "mpapadopoulou"}
	for _, p := range []string{"/api/events", "/api/alerts", "/api/agents", "/api/employees",
		"/api/employees/" + e.employeeID, "/api/export/events.csv", "/api/analytics/breakdown?by=employee"} {
		body := string(get(analyst, p))
		for _, l := range leaks {
			if strings.Contains(body, l) {
				t.Errorf("%s leaks %q", p, l)
			}
		}
		if !strings.Contains(body, pseudo) {
			t.Errorf("%s doesn't show the pseudonym %s", p, pseudo)
		}
	}
	var emps []map[string]any
	json.Unmarshal(get(analyst, "/api/employees"), &emps)
	if emps[0]["name"] != pseudo || emps[0]["email"] != nil || emps[0]["os_username"] != nil {
		t.Errorf("employee row %v", emps[0])
	}
	rows, _ := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(get(analyst, "/api/export/events.csv")), "\xef\xbb\xbf"))).ReadAll()
	col := map[string]int{}
	for i, h := range rows[0] {
		col[h] = i
	}
	if rows[1][col["employee_name"]] != pseudo {
		t.Errorf("CSV employee_name %q", rows[1][col["employee_name"]])
	}

	// search can't be used to find out who is behind a pseudonym
	json.Unmarshal(get(analyst, "/api/employees?q=Test"), &emps)
	if len(emps) != 0 {
		t.Errorf("employees ?q=<real name> found %d", len(emps))
	}
	json.Unmarshal(get(analyst, "/api/employees?q="+pseudo), &emps)
	if len(emps) != 1 {
		t.Errorf("employees ?q=<pseudonym> found %d, want 1", len(emps))
	}
	var page pageOfEvents
	json.Unmarshal(get(analyst, "/api/events?q=Test%20Person"), &page)
	if len(page.Items) != 0 {
		t.Errorf("events ?q=<real name> found %d", len(page.Items))
	}

	// reveal: analysts can't, reviewers can (and it's logged)
	path := "/api/employees/" + e.employeeID + "/reveal"
	if code, _, _ := call(t, e.srv, "POST", path, analyst, nil); code != http.StatusForbidden {
		t.Errorf("analyst reveal: %d, want 403", code)
	}
	reviewer := login(t, e, "rita", "r-pass")
	code, body, _ := call(t, e.srv, "POST", path, reviewer, nil)
	if code != http.StatusOK {
		t.Fatalf("reviewer reveal: %d %s", code, body)
	}
	sameKeys(t, "reveal", body, "employee-reveal.json")
	var rev map[string]string
	json.Unmarshal(body, &rev)
	if rev["name"] != "Test Person" || rev["email"] != "test@example.com" || rev["os_username"] != "mpapadopoulou" {
		t.Errorf("reveal %v", rev)
	}

	// GDPR issue #11: the reveal is in audit_log (one row: the reviewer's, not the analyst's 403)
	var actor, role, action, whom string
	if err := e.pool.QueryRow(context.Background(),
		`SELECT actor, actor_role, action, employee_id::text FROM audit_log`).Scan(&actor, &role, &action, &whom); err != nil {
		t.Fatalf("audit_log: want exactly one row: %v", err)
	}
	if actor != "rita" || role != "reviewer" || action != "reveal" || whom != e.employeeID {
		t.Errorf("audit row = %s/%s/%s/%s", actor, role, action, whom)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE audit_log SET actor = 'someone else'`); err == nil {
		t.Error("an audit_log row could be edited")
	}

	// reviewed_by is the signed-in user, whatever the body says
	var alerts struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	json.Unmarshal(get(analyst, "/api/alerts"), &alerts)
	code, body, _ = call(t, e.srv, "PATCH", "/api/alerts/"+alerts.Items[0].ID, analyst,
		`{"status":"reviewed","reviewed_by":"someone else"}`)
	if code != http.StatusOK || !strings.Contains(string(body), `"reviewed_by":"anna"`) {
		t.Errorf("review: %d %s", code, body)
	}

	// logout ends the session
	if code, _, _ := call(t, e.srv, "POST", "/api/logout", analyst, nil); code != http.StatusNoContent {
		t.Errorf("logout: %d", code)
	}
	if code, _, _ := call(t, e.srv, "GET", "/api/overview", analyst, nil); code != http.StatusUnauthorized {
		t.Errorf("after logout: %d, want 401", code)
	}
}
