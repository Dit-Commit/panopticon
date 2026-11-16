package tests

// P0/P1 · Sensor API over HTTP: health, register, auth, heartbeat, policy, events.
// Everything here needs TEST_DATABASE_URL, except the register 400s, which fail before the
// handler touches the database.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/Dit-Commit/panopticon/server/internal/ratelimit"
)

// ---------------------------------------------------------------- health

func TestHealthReportsDB(t *testing.T) {
	e := newEnv(t)
	code, body := request(t, e.srv, "GET", "/api/health", "", nil)
	if code != http.StatusOK || !bytes.Contains(body, []byte(`"db":"ok"`)) {
		t.Fatalf("%d %s", code, body)
	}
	sameKeys(t, "health", body, "health.json")

	e.pool.Close() // database gone
	code, body = request(t, e.srv, "GET", "/api/health", "", nil)
	if code != http.StatusServiceUnavailable || !bytes.Contains(body, []byte(`"db":"down"`)) {
		t.Fatalf("with the pool closed: %d %s", code, body)
	}
}

// ---------------------------------------------------------------- register

func TestRegisterRejectsBadBodiesWithoutTouchingTheDB(t *testing.T) {
	srv := (&api.API{}).Routes() // no database: these must fail before any query
	for name, body := range map[string]string{
		"unknown field": `{"kind":"agent","hostname":"h","os":"linux","agent_version":"0.1.0","os_user":"u","extra":1}`,
		"not JSON":      `{"kind":`,
		"bad kind":      `{"kind":"robot","hostname":"h","os":"linux","agent_version":"0.1.0","os_user":"u"}`,
		"firefox":       `{"kind":"extension","browser":"firefox","hostname":"h","os":"linux","agent_version":"0.1.0","os_user":"u"}`,
	} {
		code, raw := request(t, srv, "POST", "/api/agents/register", "", body)
		var e errorResp
		json.Unmarshal(raw, &e)
		if code != http.StatusBadRequest || e.Error == "" {
			t.Errorf("%s: %d %s, want 400 with error", name, code, raw)
		}
	}
}

func TestRegisterContractExamples(t *testing.T) {
	e := newEnv(t)
	for _, ex := range []string{"register-request.agent.json", "register-request.extension.json", "register-request.edr.json"} {
		code, body := request(t, e.srv, "POST", "/api/agents/register", "", contractExample(t, ex))
		if code != http.StatusCreated {
			t.Fatalf("%s: status %d %s", ex, code, body)
		}
		sameKeys(t, ex, body, "register-response.json")
		var r registerResp
		json.Unmarshal(body, &r)
		if r.HashKey != testHashKey || len(r.Token) < 32 || r.PolicyVersion < 1 {
			t.Fatalf("%s: bad response %+v", ex, r)
		}
	}
}

func TestRegisterMatchesEmployeeByOSUserOrEmail(t *testing.T) {
	e := newEnv(t)
	if r := e.registerAgent(); r.EmployeeID == nil || *r.EmployeeID != e.employeeID {
		t.Fatalf("os_username match: %v", r.EmployeeID)
	}
	ext := e.register(`{"kind":"extension","browser":"chrome","hostname":"browser-x1","os":"linux","agent_version":"0.1.0","os_user":"TEST@example.com"}`)
	if ext.EmployeeID == nil || *ext.EmployeeID != e.employeeID {
		t.Fatalf("email match (case-insensitive): %v", ext.EmployeeID)
	}
	nobody := e.register(`{"kind":"agent","hostname":"h2","os":"linux","agent_version":"0.1.0","os_user":"nobody"}`)
	if nobody.EmployeeID != nil {
		t.Fatalf("unknown os_user matched %v", *nobody.EmployeeID)
	}
}

func TestReRegisterKeepsAgentIDAndRotatesToken(t *testing.T) {
	e := newEnv(t)
	first, second := e.registerAgent(), e.registerAgent()
	if first.AgentID != second.AgentID || first.Token == second.Token {
		t.Fatalf("ids %s/%s, tokens equal=%v", first.AgentID, second.AgentID, first.Token == second.Token)
	}
	sum := sha256.Sum256([]byte(second.Token))
	if got := e.scalar(`SELECT token_hash FROM agents WHERE id = $1`, second.AgentID); got != hex.EncodeToString(sum[:]) {
		t.Fatal("stored token_hash is not the SHA-256 of the latest token")
	}
	// same hostname + os_user but another kind is a separate sensor
	edr := e.register(strings.Replace(contractExample(t, "register-request.agent.json"), `"kind": "agent"`, `"kind": "edr"`, 1))
	if edr.AgentID == first.AgentID {
		t.Fatal("an EDR sensor on the same laptop reused the agent's id")
	}
}

// ---------------------------------------------------------------- auth

func TestSensorRoutesNeedTheRightToken(t *testing.T) {
	e := newEnv(t)
	a := e.registerAgent()
	b := e.register(contractExample(t, "register-request.edr.json"))
	hb := map[string]any{"status": "ok", "sent_at": "2026-11-16T10:00:00Z"}
	path := "/api/agents/" + a.AgentID + "/heartbeat"

	for name, token := range map[string]string{
		"no token":               "",
		"unknown token":          strings.Repeat("0", 64),
		"token of another agent": b.Token,
	} {
		var er errorResp
		if code := e.do("POST", path, token, hb, &er); code != http.StatusUnauthorized || er.Error == "" {
			t.Errorf("%s: %d %v, want 401 with error", name, code, er)
		}
	}
	if code := e.do("GET", "/api/agents/"+a.AgentID+"/policy", b.Token, nil, nil); code != http.StatusUnauthorized {
		t.Errorf("policy with another agent's token: %d", code)
	}
	if code := e.do("POST", "/api/events", "", "[]", nil); code != http.StatusUnauthorized {
		t.Errorf("events without token: %d", code)
	}
	// Basic auth or a bare token is not a bearer token
	code, _ := request(t, e.srv, "POST", path, "", nil)
	if code != http.StatusUnauthorized {
		t.Errorf("no header: %d", code)
	}
	e.registerAgent() // rotates a's token
	if code := e.do("POST", path, a.Token, hb, nil); code != http.StatusUnauthorized {
		t.Errorf("old token after re-register: %d, want 401", code)
	}
}

// ---------------------------------------------------------------- heartbeat

func TestHeartbeatRecordsStatusAndReturnsVersion(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	path := "/api/agents/" + ag.AgentID + "/heartbeat"

	code, body := request(t, e.srv, "POST", path, ag.Token, map[string]any{
		"status": "degraded", "sent_at": "2026-11-16T10:00:00Z", "queue_depth": 7, "detail": "Proxy could not bind port 8899",
	})
	var resp heartbeatResp
	json.Unmarshal(body, &resp)
	if code != http.StatusOK || resp.PolicyVersion != 1 {
		t.Fatalf("degraded heartbeat: %d %s", code, body)
	}
	if _, err := time.Parse(time.RFC3339, resp.ServerTime); err != nil || !strings.HasSuffix(resp.ServerTime, "Z") {
		t.Fatalf("server_time %q", resp.ServerTime)
	}
	sameKeys(t, "heartbeat response", body, "heartbeat-response.json")
	if e.scalar(`SELECT status FROM agents WHERE id = $1`, ag.AgentID) != "degraded" ||
		e.scalar(`SELECT detail FROM agents WHERE id = $1`, ag.AgentID) == nil ||
		e.scalar(`SELECT queue_depth FROM agents WHERE id = $1`, ag.AgentID) != int32(7) {
		t.Fatal("degraded status, detail or queue_depth not stored")
	}

	e.do("POST", path, ag.Token, contractExample(t, "heartbeat-request.json"), nil)
	if e.scalar(`SELECT status FROM agents WHERE id = $1`, ag.AgentID) != "ok" ||
		e.scalar(`SELECT detail FROM agents WHERE id = $1`, ag.AgentID) != nil {
		t.Fatal("ok heartbeat didn't clear status/detail")
	}

	for name, body := range map[string]string{
		"unknown field":   `{"status":"ok","sent_at":"2026-11-16T10:00:00Z","cpu":3}`,
		"bad status":      `{"status":"fine","sent_at":"2026-11-16T10:00:00Z"}`,
		"missing sent_at": `{"status":"ok"}`,
	} {
		if code := e.do("POST", path, ag.Token, body, nil); code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", name, code)
		}
	}
}

// ---------------------------------------------------------------- policy

func TestPolicyResolvesScopesAndBumpsVersion(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	ctx := context.Background()
	policyPath := "/api/agents/" + ag.AgentID + "/policy"
	hbPath := "/api/agents/" + ag.AgentID + "/heartbeat"
	hb := map[string]any{"status": "ok", "sent_at": "2026-11-16T10:00:00Z"}

	code, body := request(t, e.srv, "GET", policyPath, ag.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("policy: %d", code)
	}
	sameKeys(t, "effective policy", body, "policy-effective.json")
	var eff map[string]any
	json.Unmarshal(body, &eff)
	if eff["mode"] != "warn" || eff["policy_version"] != 1.0 {
		t.Fatalf("default policy: %v", eff)
	}
	if _, ok := eff["ai_tool_domains"].(map[string]any)["ChatGPT"]; !ok {
		t.Fatal("ai_tool_domains has no ChatGPT")
	}
	if e.scalar(`SELECT policy_version FROM agents WHERE id = $1`, ag.AgentID) != int64(1) {
		t.Fatal("served version not recorded on the agent")
	}

	// Finance switches to block: the heartbeat must announce a newer version (demo step 3→4).
	e.pool.Exec(ctx, `INSERT INTO policies (scope, scope_id, mode) VALUES ('department', 'Finance', 'block')`)
	var resp heartbeatResp
	e.do("POST", hbPath, ag.Token, hb, &resp)
	if resp.PolicyVersion != 2 {
		t.Fatalf("heartbeat after department edit: version %d, want 2", resp.PolicyVersion)
	}
	e.do("GET", policyPath, ag.Token, nil, &eff)
	if eff["mode"] != "block" || eff["fail_mode"] != "closed" || eff["policy_version"] != 2.0 {
		t.Fatalf("department override: %v", eff)
	}

	// Another department's edit doesn't concern this agent.
	e.pool.Exec(ctx, `INSERT INTO policies (scope, scope_id, mode) VALUES ('department', 'Sales', 'monitor')`)
	e.do("POST", hbPath, ag.Token, hb, &resp)
	if resp.PolicyVersion != 2 {
		t.Fatalf("another department's edit moved the version to %d", resp.PolicyVersion)
	}

	// The employee's own override wins over the department.
	e.pool.Exec(ctx, `INSERT INTO policies (scope, scope_id, mode) VALUES ('employee', $1, 'monitor')`, e.employeeID)
	e.do("GET", policyPath, ag.Token, nil, &eff)
	if eff["mode"] != "monitor" || eff["policy_version"] != 4.0 {
		t.Fatalf("employee override: %v", eff)
	}

	// A sensor with no matching employee gets the default only.
	ext := e.register(contractExample(t, "register-request.extension.json"))
	e.do("GET", "/api/agents/"+ext.AgentID+"/policy", ext.Token, nil, &eff)
	if eff["mode"] != "warn" || eff["policy_version"] != 1.0 {
		t.Fatalf("unmatched sensor: %v", eff)
	}
}

// ---------------------------------------------------------------- events

// exampleBatch is the contract's batch, rewritten to come from agentID and to have happened just now.
func exampleBatch(t *testing.T, agentID string) []map[string]any {
	t.Helper()
	var batch []map[string]any
	if err := json.Unmarshal([]byte(contractExample(t, "events-batch-request.json")), &batch); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	for _, ev := range batch {
		ev["agent_id"] = agentID
		ev["occurred_at"] = now
	}
	return batch
}

func TestIngestContractBatchScoresAlertsAndDeduplicates(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	batch := exampleBatch(t, ag.AgentID)

	code, body := request(t, e.srv, "POST", "/api/events", ag.Token, batch)
	var resp eventsResp
	json.Unmarshal(body, &resp)
	if code != http.StatusOK || resp.Accepted != 5 || resp.Duplicates != 0 || len(resp.Rejected) != 0 {
		t.Fatalf("first send: %d %s", code, body)
	}
	sameKeys(t, "events response", body, "events-batch-response.json")

	e.do("POST", "/api/events", ag.Token, batch, &resp)
	if resp.Accepted != 0 || resp.Duplicates != 5 {
		t.Fatalf("resend: %+v, want 5 duplicates", resp)
	}

	// ChatGPT high, Gemini/Claude medium, Claude Code medium (in the catalog since 008).
	want := map[string]struct {
		risk  int
		sev   string
		alert bool
	}{
		"6b4cb242-4a23-4596-a217-beaddbc496cb": {65, "high", true},    // IBAN → ChatGPT
		"72fdf202-2a96-4b1a-94a0-f9e77f1b103c": {65, "high", true},    // card → Gemini
		"43c71b9a-bd87-4865-97b6-fb7ebfeaa155": {65, "high", true},    // api key → Claude
		"796f74ad-faf5-4496-988a-f3fbd39630d6": {30, "medium", false}, // opens Claude
		"3f9a2c71-5b8e-4d0a-9c6f-1e2d3b4a5c6d": {60, "high", true},    // taint flow, Claude Code (medium since 008)
	}
	for id, w := range want {
		var risk int
		var sev string
		var hasAlert bool
		var emp *string
		if err := e.pool.QueryRow(context.Background(), `
			SELECT e.risk_score, e.severity, a.id IS NOT NULL, e.employee_id::text
			FROM events e LEFT JOIN alerts a USING (event_id) WHERE e.event_id = $1`, id,
		).Scan(&risk, &sev, &hasAlert, &emp); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		if risk != w.risk || sev != w.sev || hasAlert != w.alert {
			t.Errorf("%s: %d %s alert=%v, want %d %s alert=%v", id, risk, sev, hasAlert, w.risk, w.sev, w.alert)
		}
		if emp == nil || *emp != e.employeeID {
			t.Errorf("%s: employee_id %v, want the agent's employee", id, emp)
		}
	}
	if n := e.scalar(`SELECT count(*) FROM alerts`); n != int64(4) {
		t.Errorf("%v alerts after a resend, want 4 (no alert for duplicates)", n)
	}

	// 0.6 × 65 + 0.4 × min(100, 5 × 4 high) = 39 + 8
	if r := e.scalar(`SELECT risk_score FROM employees WHERE id = $1`, e.employeeID); r != int16(47) {
		t.Errorf("employee risk %v, want 47", r)
	}
	var chain []string
	var evidence json.RawMessage
	e.pool.QueryRow(context.Background(),
		`SELECT process_chain, evidence FROM events WHERE event_id = '3f9a2c71-5b8e-4d0a-9c6f-1e2d3b4a5c6d'`,
	).Scan(&chain, &evidence)
	if len(chain) != 3 || !bytes.Contains(evidence, []byte(`"detector": "taint"`)) {
		t.Errorf("EDR fields lost: process_chain %v evidence %s", chain, evidence)
	}
}

func TestIngestRejectsPerEventAndKeepsTheRest(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	batch := exampleBatch(t, ag.AgentID)[:3]
	batch[1]["agent_id"] = "90c192cf-d3ac-44af-8f21-ddb66cad4a26" // someone else's
	batch[2]["dlp_matches"] = []any{map[string]any{"category": "national_id", "count": 1}}
	dup := map[string]any{}
	for k, v := range batch[0] {
		dup[k] = v
	}
	batch = append(batch, dup) // same event_id twice in one batch

	var resp eventsResp
	e.do("POST", "/api/events", ag.Token, batch, &resp)
	if resp.Accepted != 1 || resp.Duplicates != 1 || len(resp.Rejected) != 2 {
		t.Fatalf("got %+v, want 1 accepted, 1 duplicate, 2 rejected", resp)
	}
	if resp.Rejected[0].EventID != batch[1]["event_id"] || !strings.Contains(resp.Rejected[0].Error, "token") {
		t.Errorf("first rejection %+v", resp.Rejected[0])
	}
}

func TestIngestUpdatesLastSeen(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	e.pool.Exec(context.Background(), `UPDATE agents SET last_seen = now() - interval '1 hour' WHERE id = $1`, ag.AgentID)
	e.do("POST", "/api/events", ag.Token, exampleBatch(t, ag.AgentID)[:1], nil)
	if fresh := e.scalar(`SELECT last_seen > now() - interval '1 minute' FROM agents WHERE id = $1`, ag.AgentID); fresh != true {
		t.Fatal("last_seen not updated by ingest")
	}
}

func TestIngestWithoutEmployeeStoresNullEmployee(t *testing.T) {
	e := newEnv(t)
	ag := e.register(`{"kind":"agent","hostname":"h2","os":"linux","agent_version":"0.1.0","os_user":"nobody"}`)
	var resp eventsResp
	e.do("POST", "/api/events", ag.Token, exampleBatch(t, ag.AgentID)[:1], &resp)
	if resp.Accepted != 1 {
		t.Fatalf("%+v", resp)
	}
	if emp := e.scalar(`SELECT employee_id FROM events WHERE agent_id = $1`, ag.AgentID); emp != nil {
		t.Fatalf("employee_id %v, want null", emp)
	}
}

func TestIngestBatchShapeIs400(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	many := make([]map[string]any, 51)
	for i := range many {
		many[i] = map[string]any{}
	}
	for name, body := range map[string]any{
		"object":    `{"event_id":"x"}`,
		"empty":     `[]`,
		"51 events": many,
		"not json":  `[{`,
	} {
		var er errorResp
		if code := e.do("POST", "/api/events", ag.Token, body, &er); code != http.StatusBadRequest || er.Error == "" {
			t.Errorf("%s: %d %v, want 400 with error", name, code, er)
		}
	}
}

// Over the limit the whole batch is a 429 with Retry-After and nothing is stored; the agent's
// outbox keeps the batch and resends it.
func TestIngestRateLimitIs429(t *testing.T) {
	e := newEnvWith(t, func(a *api.API) {
		a.Limit = ratelimit.New(ratelimit.Config{RequestsPerMin: 1, RequestsBurst: 1, EventsPerMin: 1500, EventsBurst: 1000})
	})
	ag := e.registerAgent()
	batch := exampleBatch(t, ag.AgentID)

	if code, body := request(t, e.srv, "POST", "/api/events", ag.Token, batch[:2]); code != http.StatusOK {
		t.Fatalf("first batch: %d %s", code, body)
	}
	req := httptest.NewRequest("POST", "/api/events", strings.NewReader(mustJSON(t, batch[2:])))
	req.Header.Set("Authorization", "Bearer "+ag.Token)
	rec := httptest.NewRecorder()
	e.srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("second batch: %d %s, want 429", rec.Code, rec.Body)
	}
	sameKeys(t, "429 body", rec.Body.Bytes(), "error.json")
	if ra := rec.Header().Get("Retry-After"); ra != "60" { // 1 request/min, bucket just emptied
		t.Errorf("Retry-After %q, want 60", ra)
	}
	if n := e.scalar(`SELECT count(*) FROM events`); n != int64(2) {
		t.Errorf("%v events stored, want 2 (the limited batch stores nothing)", n)
	}

	// another agent has its own budget
	other := e.register(contractExample(t, "register-request.extension.json"))
	if code, body := request(t, e.srv, "POST", "/api/events", other.Token, exampleBatch(t, other.AgentID)[:1]); code != http.StatusOK {
		t.Errorf("other agent: %d %s", code, body)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// D3: with an enrollment code set, register needs it; wrong codes are limited per client IP.
func TestRegisterEnrollmentCode(t *testing.T) {
	e := newEnvWith(t, func(a *api.API) { a.SetEnrollCode("demo-enroll-code") })
	body := func(code string) string {
		var m map[string]any
		json.Unmarshal([]byte(contractExample(t, "register-request.agent.json")), &m)
		if code != "" {
			m["enroll_code"] = code
		}
		return mustJSON(t, m)
	}
	reg := func(code, ip string) (int, []byte) {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/agents/register", strings.NewReader(body(code)))
		req.Header.Set("X-Real-IP", ip)
		rec := httptest.NewRecorder()
		e.srv.ServeHTTP(rec, req)
		return rec.Code, rec.Body.Bytes()
	}
	if code, _ := reg("", "10.0.0.1"); code != http.StatusUnauthorized {
		t.Errorf("no code: %d, want 401", code)
	}
	if code, _ := reg("wrong", "10.0.0.1"); code != http.StatusUnauthorized {
		t.Errorf("wrong code: %d, want 401", code)
	}
	if code, body := reg("demo-enroll-code", "10.0.0.1"); code != http.StatusCreated {
		t.Fatalf("right code: %d %s", code, body)
	}
	for range 5 {
		reg("wrong", "10.0.0.2")
	}
	if code, _ := reg("demo-enroll-code", "10.0.0.2"); code != http.StatusTooManyRequests {
		t.Errorf("after 5 wrong codes from one IP: %d, want 429", code)
	}
	if code, _ := reg("demo-enroll-code", "10.0.0.3"); code != http.StatusCreated {
		t.Errorf("another IP: %d, want 201", code)
	}

	// without ENROLL_CODE the field is accepted and ignored
	open := newEnv(t)
	if code, _, _ := call(t, open.srv, "POST", "/api/agents/register", "", body("anything")); code != http.StatusCreated {
		t.Errorf("no ENROLL_CODE, code sent: %d, want 201", code)
	}
}

// Agent T25 (A102): the demo's mock-ai container is a catalog tool, so the policy sends its
// domain to the agent and the proxy watches traffic-gen's prompts.
func TestMockAIInSensorDomainMap(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	var eff struct {
		AIToolDomains map[string][]string `json:"ai_tool_domains"`
	}
	e.do("GET", "/api/agents/"+ag.AgentID+"/policy", ag.Token, nil, &eff)
	if d := eff.AIToolDomains["Mock AI"]; len(d) != 1 || d[0] != "mock-ai" {
		t.Errorf("Mock AI domains %v, want [mock-ai]", d)
	}
}
