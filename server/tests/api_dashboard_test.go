package tests

// P2 · Dashboard API over HTTP. Needs TEST_DATABASE_URL.
//
// Most tests start from dashEnv: one agent (Test Person, Finance) that sent the contract's
// example batch through POST /api/events, so the data went through the real ingest path:
//   IBAN → ChatGPT (redacted, 65 high)     card → Gemini (blocked, 65 high)
//   api key → Claude (warned, 65 high)     opens Claude (logged, 30 medium)
//   taint flow by Claude Code (logged, 70 high)
// → 5 events, 4 alerts.

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
)

type dashEnv struct {
	*env
	agent registerResp
}

func newDashEnv(t *testing.T) *dashEnv {
	t.Helper()
	e := newEnv(t)
	ag := e.registerAgent()
	batch := exampleBatch(t, ag.AgentID)
	now := time.Now().UTC().Add(-time.Second).Format(time.RFC3339)
	for _, ev := range batch {
		ev["occurred_at"] = now
	}
	var resp eventsResp
	if e.do("POST", "/api/events", ag.Token, batch, &resp); resp.Accepted != 5 {
		t.Fatalf("fixture ingest: %+v", resp)
	}
	return &dashEnv{env: e, agent: ag}
}

// get decodes a 200 response into out.
func (e *env) get(path string, out any) {
	e.t.Helper()
	if code := e.do("GET", path, "", nil, out); code != http.StatusOK {
		e.t.Fatalf("GET %s: %d", path, code)
	}
}

type pageOfEvents struct {
	Items      []map[string]any `json:"items"`
	NextCursor *string          `json:"next_cursor"`
}

// The stored_event schema: these keys always, these four only when the event has them.
var (
	storedEventRequired = []string{"event_id", "agent_id", "occurred_at", "event_type", "ai_tool", "domain",
		"process", "action_taken", "dlp_matches", "redacted_snippet", "content_hash", "policy_version", "seq",
		"received_at", "severity", "risk_score", "source", "employee_id", "employee_name", "department",
		"hostname", "sanctioned", "alert_id"}
	storedEventOptional = map[string]bool{"upload": true, "process_chain": true, "evidence": true, "local_ai": true, "account": true, "mcp": true}
)

func checkStoredEvent(t *testing.T, ev map[string]any) {
	t.Helper()
	for _, k := range storedEventRequired {
		if _, ok := ev[k]; !ok {
			t.Errorf("stored event lacks %s", k)
		}
	}
	required := map[string]bool{}
	for _, k := range storedEventRequired {
		required[k] = true
	}
	for k := range ev {
		if !required[k] && !storedEventOptional[k] {
			t.Errorf("stored event has unknown key %s", k)
		}
	}
}

// ---------------------------------------------------------------- shapes on seeded data

func TestDashboardShapesMatchTheContractOnSeedData(t *testing.T) {
	e := newEnv(t)
	script, err := os.ReadFile(filepath.Join(dbtest.ServerDir(), "seed", "demo.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Seed(context.Background(), e.pool, string(script)); err != nil {
		t.Fatal(err)
	}
	var empID string
	e.pool.QueryRow(context.Background(), `SELECT id::text FROM employees WHERE os_username = 'netemployee7'`).Scan(&empID)

	objects := map[string]string{
		"/api/overview":                          "overview.json",
		"/api/events":                            "events-page.json",
		"/api/alerts":                            "alerts.json",
		"/api/analytics/timeseries":              "timeseries.json",
		"/api/analytics/breakdown?by=department": "breakdown.department.json",
		"/api/employees/" + empID:                "employee-detail.json",
	}
	for path, example := range objects {
		code, body := request(t, e.srv, "GET", path, "", nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, code, body)
		}
		sameKeys(t, path, body, example)
	}
	lists := map[string]string{
		"/api/agents":      "agents.json",
		"/api/policies":    "policies.json",
		"/api/employees":   "employees.json",
		"/api/departments": "departments.json",
		"/api/ai-tools":    "ai-tools.json",
	}
	for path, example := range lists {
		code, body := request(t, e.srv, "GET", path, "", nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s: %d", path, code)
		}
		var got []json.RawMessage
		var want []json.RawMessage
		json.Unmarshal(body, &got)
		json.Unmarshal([]byte(contractExample(t, example)), &want)
		if len(got) == 0 {
			t.Fatalf("%s: empty on seed data", path)
		}
		gk, wk := keysOf(t, got[0]), keysOf(t, want[0])
		if strings.Join(gk, ",") != strings.Join(wk, ",") {
			t.Errorf("%s item keys %v, contract %v", path, gk, wk)
		}
	}

	var page pageOfEvents
	e.get("/api/events?limit=200", &page)
	if len(page.Items) == 0 {
		t.Fatal("no seed events in the last 7 days")
	}
	for _, ev := range page.Items {
		checkStoredEvent(t, ev)
	}
	var alerts struct {
		Items []struct {
			Event map[string]any `json:"event"`
		} `json:"items"`
	}
	e.get("/api/alerts", &alerts)
	for _, a := range alerts.Items {
		checkStoredEvent(t, a.Event)
	}
}

// ---------------------------------------------------------------- events

func TestEventsPagingAndLiveFeed(t *testing.T) {
	e := newDashEnv(t)
	seen := map[string]bool{}
	path := "/api/events?limit=2"
	var maxSeq float64
	for pages := 0; ; pages++ {
		var p pageOfEvents
		e.get(path, &p)
		for _, ev := range p.Items {
			id := ev["event_id"].(string)
			if seen[id] {
				t.Fatalf("event %s on two pages", id)
			}
			seen[id] = true
			maxSeq = max(maxSeq, ev["seq"].(float64))
		}
		if p.NextCursor == nil {
			break
		}
		if pages > 5 {
			t.Fatal("cursor never ends")
		}
		path = "/api/events?limit=2&cursor=" + url.QueryEscape(*p.NextCursor)
	}
	if len(seen) != 5 {
		t.Fatalf("paged through %d events, want 5", len(seen))
	}

	var feed pageOfEvents
	e.get("/api/events?after_seq="+jsonNum(maxSeq), &feed)
	if len(feed.Items) != 0 {
		t.Fatalf("live feed after the newest seq returned %d", len(feed.Items))
	}
	one := exampleBatch(t, e.agent.AgentID)[:1]
	one[0]["event_id"] = "11111111-2222-4333-8444-555555555555"
	e.do("POST", "/api/events", e.agent.Token, one, nil)
	e.get("/api/events?after_seq="+jsonNum(maxSeq), &feed)
	if len(feed.Items) != 1 || feed.Items[0]["event_id"] != "11111111-2222-4333-8444-555555555555" {
		t.Fatalf("live feed: %v", feed.Items)
	}
}

func jsonNum(f float64) string {
	b, _ := json.Marshal(f)
	return string(b)
}

func TestEventsShowAFastClockInTheLiveFeed(t *testing.T) {
	e := newDashEnv(t)
	ahead := exampleBatch(t, e.agent.AgentID)[:1]
	ahead[0]["event_id"] = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
	ahead[0]["occurred_at"] = time.Now().UTC().Add(2 * time.Minute).Format(time.RFC3339) // sensor clock 2 min fast
	e.do("POST", "/api/events", e.agent.Token, ahead, nil)
	var p pageOfEvents
	e.get("/api/events?after_seq=0", &p)
	for _, ev := range p.Items {
		if ev["event_id"] == "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" {
			return
		}
	}
	t.Fatal("an event 2 minutes in the future is missing from the feed")
}

func TestEventsFilters(t *testing.T) {
	e := newDashEnv(t)
	cases := map[string]int{
		"":                            5,
		"severity=medium":             1,
		"severity=high,critical":      4,
		"event_type=taint_flow":       1,
		"action_taken=blocked":        1,
		"dlp_category=iban":           1,
		"ai_tool=Claude":              2,
		"source=agent":                5,
		"source=extension":            0,
		"sanctioned=false":            5, // Claude Code isn't in the catalog: unapproved too
		"sanctioned=true":             0,
		"department=Finance":          5,
		"department=Sales":            0,
		"employee_id=" + e.employeeID: 5,
		"q=iban":                      1, // snippet, case-insensitive
		"q=FIN-LAPTOP":                5, // hostname
		"q=Test+Person":               5, // employee name
		"q=t%C3%A9st+PERSON":          5, // "tést PERSON": accents and case ignored
		"q=%25":                       0, // a literal %, not a wildcard
		"from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z": 0,
	}
	for query, want := range cases {
		var p pageOfEvents
		e.get("/api/events?"+query, &p)
		if len(p.Items) != want {
			t.Errorf("?%s: %d events, want %d", query, len(p.Items), want)
		}
	}
	for _, bad := range []string{"severity=urgent", "event_type=x", "cursor=garbage", "limit=0", "limit=201", "employee_id=bob"} {
		var er errorResp
		if code := e.do("GET", "/api/events?"+bad, "", nil, &er); code != http.StatusBadRequest || er.Error == "" {
			t.Errorf("?%s: %d, want 400 with error", bad, code)
		}
	}
}

func TestGetEvent(t *testing.T) {
	e := newDashEnv(t)
	var ev map[string]any
	e.get("/api/events/6b4cb242-4a23-4596-a217-beaddbc496cb", &ev)
	checkStoredEvent(t, ev)
	if ev["alert_id"] == nil || ev["employee_name"] != "Test Person" || ev["sanctioned"] != false || ev["source"] != "agent" {
		t.Fatalf("got %v", ev)
	}
	for _, id := range []string{"00000000-0000-4000-8000-000000000000", "not-a-uuid"} {
		if code := e.do("GET", "/api/events/"+id, "", nil, nil); code != http.StatusNotFound {
			t.Errorf("%s: %d, want 404", id, code)
		}
	}
	// the EDR event keeps its chain and evidence; the others don't carry them
	e.get("/api/events/3f9a2c71-5b8e-4d0a-9c6f-1e2d3b4a5c6d", &ev)
	// Claude Code is in the catalog since migration 008 (rated, not sanctioned)
	if ev["process_chain"] == nil || ev["evidence"] == nil || ev["sanctioned"] != false {
		t.Fatalf("EDR event: %v", ev)
	}
}

func TestExportCSV(t *testing.T) {
	e := newDashEnv(t)
	formula := exampleBatch(t, e.agent.AgentID)[:1]
	formula[0]["event_id"] = "cccccccc-0000-4000-8000-000000000001"
	formula[0]["redacted_snippet"] = `=HYPERLINK("http://evil.example","IBAN GR16 ****")`
	e.do("POST", "/api/events", e.agent.Token, formula, nil)

	code, body := request(t, e.srv, "GET", "/api/export/events.csv?event_type=dlp_match", "", nil)
	if code != http.StatusOK || !bytes.HasPrefix(body, []byte("\xef\xbb\xbf")) {
		t.Fatalf("%d, starts %q", code, body[:min(10, len(body))])
	}
	rows, err := csv.NewReader(bytes.NewReader(body[3:])).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if rows[0][0] != "event_id" || rows[0][len(rows[0])-1] != "alert_id" {
		t.Fatalf("header %v", rows[0])
	}
	if len(rows) != 1+4 { // three dlp_match events from the batch + the formula one
		t.Fatalf("%d data rows, want 4", len(rows)-1)
	}
	col := map[string]int{}
	for i, c := range rows[0] {
		col[c] = i
	}
	found := false
	for _, r := range rows[1:] {
		if r[col["event_id"]] == "cccccccc-0000-4000-8000-000000000001" {
			found = true
			if !strings.HasPrefix(r[col["redacted_snippet"]], "'=") {
				t.Errorf("formula not neutralized: %q", r[col["redacted_snippet"]])
			}
			if r[col["dlp_matches"]] != "iban:1" {
				t.Errorf("dlp_matches cell %q", r[col["dlp_matches"]])
			}
		}
	}
	if !found {
		t.Fatal("formula event not exported")
	}
}

// ---------------------------------------------------------------- overview and endpoints

func TestOverview(t *testing.T) {
	e := newDashEnv(t)
	var o struct {
		ActiveAgents  int `json:"active_agents"`
		TotalAgents   int `json:"total_agents"`
		EventsToday   int `json:"events_today"`
		BlockedToday  int `json:"blocked_today"`
		RedactedToday int `json:"redacted_today"`
		HighRiskToday int `json:"high_risk_today"`
		OpenAlerts    int `json:"open_alerts"`
		TopAITools    []struct {
			AITool     string `json:"ai_tool"`
			Count      int    `json:"count"`
			Sanctioned *bool  `json:"sanctioned"`
		} `json:"top_ai_tools"`
	}
	e.get("/api/overview", &o)
	if o.ActiveAgents != 1 || o.TotalAgents != 1 || o.EventsToday != 5 || o.BlockedToday != 1 ||
		o.RedactedToday != 1 || o.HighRiskToday != 4 || o.OpenAlerts != 4 {
		t.Fatalf("overview %+v", o)
	}
	if len(o.TopAITools) != 4 || o.TopAITools[0].AITool != "Claude" || o.TopAITools[0].Count != 2 {
		t.Fatalf("top tools %+v", o.TopAITools)
	}
	for _, tool := range o.TopAITools {
		if tool.AITool == "Claude Code" && (tool.Sanctioned == nil || *tool.Sanctioned) {
			t.Error("Claude Code is a catalog tool (008), not sanctioned: want sanctioned false")
		}
	}
}

func TestEndpointsStatus(t *testing.T) {
	e := newDashEnv(t)
	ext := e.register(contractExample(t, "register-request.extension.json"))
	e.do("POST", "/api/agents/"+ext.AgentID+"/heartbeat", ext.Token,
		map[string]any{"status": "degraded", "sent_at": "2026-11-16T10:00:00Z", "detail": "queue backing up"}, nil)
	e.pool.Exec(context.Background(), `INSERT INTO agents (kind, hostname, os, agent_version, os_user, token_hash, last_seen)
		VALUES ('edr', 'old-box', 'linux', '0.1.0', 'x', 'h', now() - interval '5 minutes')`)

	type ep struct {
		ID, Kind, Status, Hostname string
		Detail                     *string
		Browser                    *string
	}
	var all []ep
	e.get("/api/agents", &all)
	status := map[string]ep{}
	for _, a := range all {
		status[a.Hostname] = a
	}
	if status["FIN-LAPTOP-07"].Status != "online" || status["old-box"].Status != "offline" {
		t.Fatalf("statuses %+v", status)
	}
	x := status[mustHostname(t, "register-request.extension.json")]
	if x.Status != "degraded" || x.Detail == nil || x.Browser == nil {
		t.Fatalf("extension %+v", x)
	}
	for q, want := range map[string]int{"kind=agent": 1, "kind=extension": 1, "kind=edr": 1, "status=offline": 1, "status=degraded": 1, "": 3} {
		var list []ep
		e.get("/api/agents?"+q, &list)
		if len(list) != want {
			t.Errorf("?%s: %d, want %d", q, len(list), want)
		}
	}
	if code := e.do("GET", "/api/agents?status=asleep", "", nil, nil); code != http.StatusBadRequest {
		t.Errorf("bad status filter: %d", code)
	}
}

func mustHostname(t *testing.T, example string) string {
	var r struct{ Hostname string }
	json.Unmarshal([]byte(contractExample(t, example)), &r)
	return r.Hostname
}

// ---------------------------------------------------------------- alerts

type alertItem struct {
	ID         string         `json:"id"`
	Status     string         `json:"status"`
	Severity   string         `json:"severity"`
	ReviewedBy *string        `json:"reviewed_by"`
	ReviewedAt *string        `json:"reviewed_at"`
	Note       *string        `json:"note"`
	Event      map[string]any `json:"event"`
}

type alertList struct {
	Items      []alertItem `json:"items"`
	NextCursor *string     `json:"next_cursor"`
}

func TestAlertsReviewReopenAndPaging(t *testing.T) {
	e := newDashEnv(t)
	var list alertList
	e.get("/api/alerts", &list)
	if len(list.Items) != 4 {
		t.Fatalf("%d new alerts, want 4", len(list.Items))
	}
	checkStoredEvent(t, list.Items[0].Event)
	if list.Items[0].Event["alert_id"] != list.Items[0].ID {
		t.Fatal("the embedded event's alert_id isn't its alert")
	}

	id := list.Items[0].ID
	var a alertItem
	if code := e.do("PATCH", "/api/alerts/"+id, "", `{"status":"reviewed","note":"checked with Maria","reviewed_by":"analyst-1"}`, &a); code != http.StatusOK {
		t.Fatalf("review: %d", code)
	}
	if a.Status != "reviewed" || a.ReviewedAt == nil || deref(a.ReviewedBy) != "analyst-1" || deref(a.Note) != "checked with Maria" {
		t.Fatalf("reviewed: %+v", a)
	}
	e.get("/api/alerts", &list)
	if len(list.Items) != 3 {
		t.Fatalf("new after review: %d, want 3", len(list.Items))
	}
	e.get("/api/alerts?status=reviewed", &list)
	if len(list.Items) != 1 {
		t.Fatalf("reviewed: %d", len(list.Items))
	}

	// reopen: stamps cleared, the note stays because the body didn't mention it
	e.do("PATCH", "/api/alerts/"+id, "", `{"status":"new"}`, &a)
	if a.Status != "new" || a.ReviewedAt != nil || a.ReviewedBy != nil || deref(a.Note) != "checked with Maria" {
		t.Fatalf("reopened: %+v", a)
	}
	e.do("PATCH", "/api/alerts/"+id, "", `{"status":"dismissed","note":null}`, &a)
	if a.Note != nil {
		t.Fatalf("note null should clear it: %+v", a)
	}

	for body, want := range map[string]int{`{"status":"closed"}`: 400, `{"status":"new","extra":1}`: 400} {
		if code := e.do("PATCH", "/api/alerts/"+id, "", body, nil); code != want {
			t.Errorf("%s: %d, want %d", body, code, want)
		}
	}
	if code := e.do("PATCH", "/api/alerts/00000000-0000-4000-8000-000000000000", "", `{"status":"reviewed"}`, nil); code != http.StatusNotFound {
		t.Errorf("unknown alert: %d", code)
	}

	// paging: 3 new alerts, one per page
	seen := map[string]bool{}
	path := "/api/alerts?limit=1"
	for i := 0; i < 5; i++ {
		e.get(path, &list)
		for _, x := range list.Items {
			seen[x.ID] = true
		}
		if list.NextCursor == nil {
			break
		}
		path = "/api/alerts?limit=1&cursor=" + url.QueryEscape(*list.NextCursor)
	}
	if len(seen) != 3 {
		t.Fatalf("paged %d alerts, want 3", len(seen))
	}
	e.get("/api/alerts?severity=critical", &list)
	if len(list.Items) != 0 {
		t.Fatalf("critical: %d", len(list.Items))
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// ---------------------------------------------------------------- policies

type policyItem struct {
	ID        string  `json:"id"`
	Scope     string  `json:"scope"`
	ScopeID   *string `json:"scope_id"`
	ScopeName string  `json:"scope_name"`
	Version   int64   `json:"version"`
	Mode      *string `json:"mode"`
}

func (e *dashEnv) heartbeatVersion() int64 {
	e.t.Helper()
	var hb heartbeatResp
	e.do("POST", "/api/agents/"+e.agent.AgentID+"/heartbeat", e.agent.Token,
		map[string]any{"status": "ok", "sent_at": "2026-11-16T10:00:00Z"}, &hb)
	return hb.PolicyVersion
}

func TestPoliciesCreateUpdateDelete(t *testing.T) {
	e := newDashEnv(t)
	var list []policyItem
	e.get("/api/policies", &list)
	if len(list) != 1 || list[0].Scope != "default" || list[0].ScopeName != "Everyone" || list[0].ScopeID != nil {
		t.Fatalf("initial policies %+v", list)
	}
	defaultID := list[0].ID

	var dept policyItem
	if code := e.do("POST", "/api/policies", "", `{"scope":"department","scope_id":"Finance","mode":"block"}`, &dept); code != http.StatusCreated {
		t.Fatalf("create: %d", code)
	}
	if dept.ScopeName != "Finance" || deref(dept.Mode) != "block" || dept.Version <= list[0].Version {
		t.Fatalf("created %+v", dept)
	}
	if v := e.heartbeatVersion(); v != dept.Version {
		t.Fatalf("Finance agent sees version %d, want %d", v, dept.Version)
	}
	for body, want := range map[string]int{
		`{"scope":"department","scope_id":"Finance"}`:                            http.StatusConflict,   // one per scope
		`{"scope":"department","scope_id":"Nowhere"}`:                            http.StatusBadRequest, // no such department
		`{"scope":"employee","scope_id":"00000000-0000-4000-8000-000000000000"}`: http.StatusBadRequest,
		`{"scope":"default","scope_id":"x"}`:                                     http.StatusBadRequest,
	} {
		if code := e.do("POST", "/api/policies", "", body, nil); code != want {
			t.Errorf("create %s: %d, want %d", body, code, want)
		}
	}
	var emp policyItem
	e.do("POST", "/api/policies", "", `{"scope":"employee","scope_id":"`+e.employeeID+`","mode":"monitor"}`, &emp)
	if emp.ScopeName != "Test Person" {
		t.Fatalf("employee override scope_name %q", emp.ScopeName)
	}

	update := func(id string, expected int64, mode string) (int, policyItem) {
		var p policyItem
		body := `{"expected_version":` + jsonNum(float64(expected)) + `,"mode":` + mode + `,"fail_mode":null,` +
			`"allowed_ai_tools":null,"blocked_ai_tools":["DeepSeek"],"dlp_categories":null,"coach_message":null}`
		code := e.do("PUT", "/api/policies/"+id, "", body, &p)
		return code, p
	}
	if code, _ := update(dept.ID, dept.Version-1, `"warn"`); code != http.StatusConflict {
		t.Fatalf("stale expected_version: %d, want 409", code)
	}
	code, saved := update(dept.ID, dept.Version, `"warn"`)
	if code != http.StatusOK || deref(saved.Mode) != "warn" || saved.Version <= emp.Version {
		t.Fatalf("update: %d %+v", code, saved)
	}
	if code, _ := update(defaultID, list[0].Version, "null"); code != http.StatusBadRequest {
		t.Fatalf("default with null mode: %d, want 400", code)
	}
	if code := e.do("PUT", "/api/policies/"+dept.ID, "", `{"expected_version":1,"mode":"warn"}`, nil); code != http.StatusBadRequest {
		t.Fatalf("PUT without every field: %d, want 400", code)
	}

	// Deleting the highest-versioned override must still raise the version sensors see.
	before := e.heartbeatVersion()
	if code := e.do("DELETE", "/api/policies/"+dept.ID, "", nil, nil); code != http.StatusNoContent {
		t.Fatalf("delete: %d", code)
	}
	if after := e.heartbeatVersion(); after <= before {
		t.Fatalf("after deleting an override the version went %d → %d; sensors would never re-pull", before, after)
	}
	if code := e.do("DELETE", "/api/policies/"+defaultID, "", nil, nil); code != http.StatusConflict {
		t.Fatalf("delete default: %d, want 409", code)
	}
	if code := e.do("DELETE", "/api/policies/"+dept.ID, "", nil, nil); code != http.StatusNotFound {
		t.Fatalf("delete twice: %d, want 404", code)
	}
	e.get("/api/policies", &list)
	if len(list) != 2 || list[0].Scope != "default" || list[1].Scope != "employee" {
		t.Fatalf("after delete %+v", list)
	}
}

// ---------------------------------------------------------------- people and tools

func TestEmployeesDepartmentsAndDetail(t *testing.T) {
	e := newDashEnv(t)
	e.pool.Exec(context.Background(), `INSERT INTO employees (name, email, department, os_username)
		VALUES ('Quiet Person', 'quiet@example.com', 'Legal', 'quiet')`)

	var emps []struct {
		ID          string  `json:"id"`
		Name        string  `json:"name"`
		RiskScore   int     `json:"risk_score"`
		DeviceCount int     `json:"device_count"`
		LastEventAt *string `json:"last_event_at"`
	}
	e.get("/api/employees", &emps)
	if len(emps) != 2 || emps[0].Name != "Test Person" || emps[0].RiskScore != 47 || emps[0].DeviceCount != 1 ||
		emps[0].LastEventAt == nil || emps[1].LastEventAt != nil {
		t.Fatalf("employees %+v", emps)
	}
	for q, want := range map[string]int{"department=Legal": 1, "q=quiet": 1, "q=example.com": 2, "q=nobody": 0} {
		e.get("/api/employees?"+q, &emps)
		if len(emps) != want {
			t.Errorf("?%s: %d, want %d", q, len(emps), want)
		}
	}
	// Greek names match without accents, in capitals and with σ for a final ς.
	e.pool.Exec(context.Background(), `INSERT INTO employees (name, email, department, os_username)
		VALUES ('Γιώργος Νικολάου', 'gnikolaou@example.gr', 'Legal', 'gnikolaou')`)
	// ...and across alphabets (migration 015): Latin finds the Greek name, Greek finds a Latin one.
	for _, q := range []string{"Γιώργος", "γιωργος", "ΓΙΩΡΓΟΣ", "γιωργοσ", "νικολαου", "giorgos", "GIORGOS", "nikolaou"} {
		e.get("/api/employees?q="+url.QueryEscape(q), &emps)
		if len(emps) != 1 || emps[0].Name != "Γιώργος Νικολάου" {
			t.Errorf("?q=%s: %+v, want Γιώργος Νικολάου", q, emps)
		}
	}
	e.get("/api/employees?q="+url.QueryEscape("τεστ περσον"), &emps)
	if len(emps) != 1 || emps[0].Name != "Test Person" {
		t.Errorf("?q=τεστ περσον: %+v, want Test Person", emps)
	}

	var depts []struct {
		Name          string `json:"name"`
		EmployeeCount int    `json:"employee_count"`
	}
	e.get("/api/departments", &depts)
	if len(depts) != 2 || depts[0].Name != "Finance" || depts[1].Name != "Legal" {
		t.Fatalf("departments %+v", depts)
	}

	var d struct {
		Name            string           `json:"name"`
		Agents          []map[string]any `json:"agents"`
		RecentEvents    []map[string]any `json:"recent_events"`
		EffectivePolicy json.RawMessage  `json:"effective_policy"`
	}
	e.get("/api/employees/"+e.employeeID, &d)
	if d.Name != "Test Person" || len(d.Agents) != 1 || len(d.RecentEvents) != 5 {
		t.Fatalf("detail: %s, %d agents, %d events", d.Name, len(d.Agents), len(d.RecentEvents))
	}
	sameKeys(t, "effective_policy", d.EffectivePolicy, "policy-effective.json")
	if code := e.do("GET", "/api/employees/00000000-0000-4000-8000-000000000000", "", nil, nil); code != http.StatusNotFound {
		t.Fatalf("unknown employee: %d", code)
	}
}

// search_fold must fold exactly like the dashboard's fold() (dashboard/src/sentinel/search/fold.ts):
// the same cases as foldCases in dashboard/tests/searchFilters.test.ts. Keep the two lists in step.
func TestSearchFoldMatchesDashboard(t *testing.T) {
	e := newEnv(t)
	cases := [][2]string{
		{"Μαρία", "maria"}, {"ΜΑΡΙΑ", "maria"}, {"Παπαδοπούλου", "papadopoulou"}, {"Γιώργος", "giorgos"}, {"Σοφία", "sofia"},
		{"Ευάγγελος", "evangelos"}, {"Ελευθερία", "eleftheria"}, {"Ευστάθιος", "efstathios"}, {"Αντωνίου", "antoniou"},
		{"Χρήστος", "christos"}, {"Ψαρράς", "psarras"}, {"Θεοδώρου", "theodorou"}, {"Λάμπρου", "lamprou"}, {"Κυριάκος", "kyriakos"},
		{"Αλέξανδρος", "alexandros"}, {"ΑΦΜ", "afm"}, {"ΑΜΚΑ", "amka"}, {"Αϋπνία", "aypnia"}, {"πελάτες", "pelates"},
		{"José Müller", "jose muller"}, {"FIN-LAPTOP-07", "fin-laptop-07"},
	}
	for _, c := range cases {
		var got string
		if err := e.pool.QueryRow(context.Background(), `SELECT search_fold($1)`, c[0]).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != c[1] {
			t.Errorf("search_fold(%q) = %q, want %q", c[0], got, c[1])
		}
	}
}

func TestAIToolsListAndUpdate(t *testing.T) {
	e := newDashEnv(t)
	type tool struct {
		Name       string   `json:"name"`
		Domains    []string `json:"domains"`
		RiskRating string   `json:"risk_rating"`
		Sanctioned bool     `json:"sanctioned"`
		FirstSeen  *string  `json:"first_seen"`
		Events30d  int      `json:"events_30d"`
		Users30d   int      `json:"users_30d"`
		Region     *string  `json:"data_region"`
		Reasons    []struct {
			Reason string `json:"reason"`
			Points int    `json:"points"`
		} `json:"rating_reasons"`
	}
	var tools []tool
	e.get("/api/ai-tools", &tools)
	byName := map[string]tool{}
	for _, x := range tools {
		byName[x.Name] = x
	}
	if tools[0].Name != "Claude" || byName["Claude"].Events30d != 2 || byName["Claude"].Users30d != 1 ||
		byName["Claude"].FirstSeen == nil || byName["Mistral"].FirstSeen != nil {
		t.Fatalf("tools %+v", tools)
	}

	// Copilot: no training, EEA, 30 days → low with no reasons
	if c := byName["Microsoft Copilot"]; c.RiskRating != "low" || len(c.Reasons) != 0 {
		t.Fatalf("Copilot %+v", c)
	}

	// Moving Copilot's data to the US and marking retention unknown: 10 + 5 = 15 → medium
	before := e.heartbeatVersion()
	var updated tool
	if code := e.do("PATCH", "/api/ai-tools/Microsoft%20Copilot", "", `{"sanctioned":false,"data_region":"us","retention_days":null}`, &updated); code != http.StatusOK {
		t.Fatalf("patch: %d", code)
	}
	if updated.Sanctioned || updated.RiskRating != "medium" || len(updated.Reasons) != 2 ||
		updated.Reasons[0].Reason != "outside_eea" || updated.Reasons[1].Reason != "retention_unknown" {
		t.Fatalf("updated %+v", updated)
	}
	// ingest scores with the stored rating, so it must follow too
	if r := e.scalar(`SELECT risk_rating FROM ai_tools WHERE name = 'Microsoft Copilot'`); r != "medium" {
		t.Fatalf("stored risk_rating %v, want medium", r)
	}
	// the rating isn't settable any more
	if code := e.do("PATCH", "/api/ai-tools/ChatGPT", "", `{"risk_rating":"low"}`, nil); code != http.StatusBadRequest {
		t.Errorf("risk_rating in the body: %d, want 400", code)
	}
	if after := e.heartbeatVersion(); after <= before {
		t.Fatalf("tool change didn't raise the policy version (%d → %d)", before, after)
	}

	e.do("PATCH", "/api/ai-tools/Mistral", "", `{"domains":["chat.mistral.ai","le-chat.example.com"]}`, nil)
	var eff struct {
		AIToolDomains map[string][]string `json:"ai_tool_domains"`
	}
	e.do("GET", "/api/agents/"+e.agent.AgentID+"/policy", e.agent.Token, nil, &eff)
	if got := eff.AIToolDomains["Mistral"]; len(got) != 2 || got[1] != "le-chat.example.com" {
		t.Fatalf("sensors' domain map didn't follow the catalog: %v", got)
	}

	if code := e.do("PATCH", "/api/ai-tools/ChatGPT", "", `{}`, nil); code != http.StatusBadRequest {
		t.Errorf("empty body: %d, want 400", code)
	}
	if code := e.do("PATCH", "/api/ai-tools/Nope", "", `{"sanctioned":true}`, nil); code != http.StatusNotFound {
		t.Errorf("unknown tool: %d, want 404", code)
	}
}

// ---------------------------------------------------------------- analytics

func TestTimeseries(t *testing.T) {
	e := newDashEnv(t)
	var ts struct {
		Bucket string `json:"bucket"`
		From   string `json:"from"`
		To     string `json:"to"`
		Points []struct {
			T                           string
			Low, Medium, High, Critical int
		} `json:"points"`
	}
	e.get("/api/analytics/timeseries", &ts)
	if ts.Bucket != "day" || len(ts.Points) < 7 || len(ts.Points) > 8 {
		t.Fatalf("default: bucket %s, %d points", ts.Bucket, len(ts.Points))
	}
	total := 0
	for _, p := range ts.Points {
		total += p.Low + p.Medium + p.High + p.Critical
		tt, err := time.Parse(time.RFC3339, p.T)
		if err != nil || tt.UTC().Hour() != 22 { // Athens midnight in winter
			t.Errorf("day bucket %s doesn't start at Athens midnight", p.T)
		}
	}
	last := ts.Points[len(ts.Points)-1]
	if total != 5 || last.High != 4 || last.Medium != 1 {
		t.Fatalf("total %d, last bucket %+v", total, last)
	}
	if ts.From != ts.Points[0].T {
		t.Fatalf("from %s isn't the first bucket %s", ts.From, ts.Points[0].T)
	}

	from := time.Now().UTC().Add(-3 * time.Hour).Format(time.RFC3339)
	e.get("/api/analytics/timeseries?bucket=hour&event_type=dlp_match&from="+from, &ts)
	total = 0
	for _, p := range ts.Points {
		total += p.Low + p.Medium + p.High + p.Critical
	}
	if len(ts.Points) < 3 || len(ts.Points) > 4 || total != 3 {
		t.Fatalf("hourly dlp_match: %d points, total %d", len(ts.Points), total)
	}
	for _, bad := range []string{"bucket=week", "event_type=x", "from=2020-01-01T00:00:00Z&bucket=hour", "from=2026-11-10T00:00:00Z&to=2026-11-09T00:00:00Z"} {
		if code := e.do("GET", "/api/analytics/timeseries?"+bad, "", nil, nil); code != http.StatusBadRequest {
			t.Errorf("?%s: %d, want 400", bad, code)
		}
	}
}

func TestBreakdown(t *testing.T) {
	e := newDashEnv(t)
	type item struct {
		Key   string `json:"key"`
		Label string `json:"label"`
		Count int    `json:"count"`
	}
	get := func(q string) []item {
		var b struct {
			By    string `json:"by"`
			Items []item `json:"items"`
		}
		e.get("/api/analytics/breakdown?"+q, &b)
		return b.Items
	}
	if got := get("by=ai_tool"); len(got) != 4 || got[0].Key != "Claude" || got[0].Count != 2 {
		t.Fatalf("by ai_tool %+v", got)
	}
	// the brief's question: which teams sent client data to unapproved tools
	if got := get("by=department&event_type=dlp_match&sanctioned=false"); len(got) != 1 || got[0].Key != "Finance" || got[0].Count != 3 {
		t.Fatalf("which teams %+v", got)
	}
	cats := get("by=dlp_category")
	sort.Slice(cats, func(i, j int) bool { return cats[i].Key < cats[j].Key })
	if len(cats) != 3 || cats[0].Key != "api_key" || cats[1].Key != "credit_card" || cats[2].Key != "iban" {
		t.Fatalf("by category %+v", cats)
	}
	if got := get("by=employee"); len(got) != 1 || got[0].Key != e.employeeID || got[0].Label != "Test Person" || got[0].Count != 5 {
		t.Fatalf("by employee %+v", got)
	}
	if got := get("by=action_taken&severity=high"); len(got) != 4 {
		t.Fatalf("by action (high only) %+v", got)
	}
	if got := get("by=ai_tool&limit=1"); len(got) != 1 {
		t.Fatalf("limit %+v", got)
	}
	for _, bad := range []string{"", "by=hostname", "by=ai_tool&limit=51", "by=ai_tool&sanctioned=maybe"} {
		if code := e.do("GET", "/api/analytics/breakdown?"+bad, "", nil, nil); code != http.StatusBadRequest {
			t.Errorf("?%s: %d, want 400", bad, code)
		}
	}
}

// account changes the tool's points, and can be filtered and broken down by.
func TestAccountScoringFilterAndBreakdown(t *testing.T) {
	e := newDashEnv(t) // the contract batch: its ChatGPT event says account "personal"
	now := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	ev := func(id, account string) map[string]any {
		m := map[string]any{"event_id": id, "agent_id": e.agent.AgentID, "occurred_at": now,
			"event_type": "dlp_match", "ai_tool": "Microsoft Copilot", "domain": "copilot.microsoft.com",
			"action_taken": "logged", "policy_version": 1,
			"dlp_matches":      []map[string]any{{"category": "iban", "count": 1}},
			"redacted_snippet": "GR16 **** **** **** 2300 695",
			"content_hash":     "hmac:" + strings.Repeat("ab", 32)}
		if account != "" {
			m["account"] = account
		}
		return m
	}
	// IBAN into sanctioned Copilot: 0 + 0 (sanctioned) + 35 = 35 medium; from a personal account the
	// tool counts at least 20 → 55 high (alert); anonymous 30 → 65.
	batch := []map[string]any{
		ev("a0000000-0000-4000-8000-000000000001", ""),
		ev("a0000000-0000-4000-8000-000000000002", "corporate"),
		ev("a0000000-0000-4000-8000-000000000003", "personal"),
		ev("a0000000-0000-4000-8000-000000000004", "anonymous"),
		ev("a0000000-0000-4000-8000-000000000005", "unknown"),
	}
	var resp eventsResp
	if e.do("POST", "/api/events", e.agent.Token, batch, &resp); resp.Accepted != 5 {
		t.Fatalf("ingest: %+v", resp)
	}
	for id, want := range map[string]int{"…01": 35, "…02": 35, "…03": 55, "…04": 65, "…05": 35} {
		full := "a0000000-0000-4000-8000-0000000000" + id[len(id)-2:]
		if got := e.scalar(`SELECT risk_score FROM events WHERE event_id = $1`, full); got != int16(want) {
			t.Errorf("%s: risk %v, want %d", full, got, want)
		}
	}
	if acc := e.scalar(`SELECT coalesce(account, 'NULL') FROM events WHERE event_id = 'a0000000-0000-4000-8000-000000000001'`); acc != "NULL" {
		t.Errorf("no account sent → stored %v, want NULL", acc)
	}

	var page pageOfEvents
	e.get("/api/events?account=personal", &page)
	if len(page.Items) != 2 { // the contract's ChatGPT event + …03
		t.Fatalf("?account=personal: %d events, want 2", len(page.Items))
	}
	for _, it := range page.Items {
		if it["account"] != "personal" {
			t.Errorf("filtered event has account %v", it["account"])
		}
	}
	if code := e.do("GET", "/api/events?account=work", "", nil, nil); code != http.StatusBadRequest {
		t.Errorf("bad account filter: %d, want 400", code)
	}

	var br struct {
		Items []struct {
			Key   string `json:"key"`
			Count int    `json:"count"`
		} `json:"items"`
	}
	e.get("/api/analytics/breakdown?by=account", &br)
	got := map[string]int{}
	for _, it := range br.Items {
		got[it.Key] = it.Count
	}
	if got["personal"] != 2 || got["corporate"] != 1 || got["anonymous"] != 1 || got["unknown"] != 1 || len(got) != 4 {
		t.Errorf("by=account %v (events without an account are left out)", got)
	}
	e.get("/api/analytics/breakdown?by=ai_tool&account=anonymous", &br)
	if len(br.Items) != 1 || br.Items[0].Key != "Microsoft Copilot" || br.Items[0].Count != 1 {
		t.Errorf("breakdown filtered by account: %+v", br.Items)
	}
}

// Tools a sensor reports that match no catalog tool (by name or domain) show up as shadow AI.
func TestAIToolsListShadowAI(t *testing.T) {
	e := newDashEnv(t)
	now := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	access := func(id, tool, domain string) map[string]any {
		return map[string]any{"event_id": id, "agent_id": e.agent.AgentID, "occurred_at": now,
			"event_type": "ai_access", "ai_tool": tool, "domain": domain, "action_taken": "logged", "policy_version": 1}
	}
	batch := []map[string]any{
		access("b0000000-0000-4000-8000-000000000001", "Notion AI", "notion.so"),
		access("b0000000-0000-4000-8000-000000000002", "Notion AI", "www.notion.so"),
		// a different name, but a catalog domain: that's ChatGPT, not shadow AI
		access("b0000000-0000-4000-8000-000000000003", "ChatGPT Team", "chatgpt.com"),
	}
	var resp eventsResp
	if e.do("POST", "/api/events", e.agent.Token, batch, &resp); resp.Accepted != 3 {
		t.Fatalf("ingest: %+v", resp)
	}

	code, body := request(t, e.srv, "GET", "/api/ai-tools", "", nil)
	if code != http.StatusOK {
		t.Fatalf("list: %d", code)
	}
	var rows []map[string]any
	json.Unmarshal(body, &rows)
	var shadow []map[string]any
	inCatalog := 0
	for _, r := range rows {
		if r["in_catalog"] == false {
			shadow = append(shadow, r)
		} else if r["in_catalog"] == true {
			inCatalog++
		}
	}
	var catalogSize int64
	e.pool.QueryRow(context.Background(), `SELECT count(*) FROM ai_tools`).Scan(&catalogSize)
	if int64(inCatalog) != catalogSize {
		t.Errorf("%d catalog rows, want %d", inCatalog, catalogSize)
	}
	if len(shadow) != 1 || shadow[0]["name"] != "Notion AI" || shadow[0]["risk_rating"] != "high" ||
		shadow[0]["events_30d"] != float64(2) || shadow[0]["sanctioned"] != false {
		t.Fatalf("shadow rows %v (the contract batch's tools are all in the catalog by name or domain)", shadow)
	}
	if d := shadow[0]["domains"].([]any); len(d) != 2 {
		t.Errorf("shadow domains %v, want both seen", d)
	}
	raw, _ := json.Marshal(shadow[0])
	sameKeysItem(t, "shadow tool", raw, "ai-tools.json")
	if code := e.do("PATCH", "/api/ai-tools/Notion%20AI", "", `{"sanctioned":true}`, nil); code != http.StatusNotFound {
		t.Errorf("PATCH a shadow tool: %d, want 404 (not in the catalog)", code)
	}
}

// sameKeysItem: an object has exactly the keys of the first item of a contract example list.
func sameKeysItem(t *testing.T, what string, body []byte, example string) {
	t.Helper()
	var list []json.RawMessage
	json.Unmarshal([]byte(contractExample(t, example)), &list)
	got, want := keysOf(t, body), keysOf(t, list[0])
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("%s keys %v, contract %v", what, got, want)
	}
}

// mcp_server events are stored with their mcp object, score 10, and feed GET /api/mcp-servers.
func TestMCPServerEventsAndInventory(t *testing.T) {
	e := newDashEnv(t)
	edr := e.register(contractExample(t, "register-request.edr.json")) // a second device (no employee)
	now := time.Now().UTC().Add(-time.Minute)
	mk := func(agentID, id, client, name string, at time.Time) map[string]any {
		var m map[string]any
		json.Unmarshal([]byte(contractExample(t, "agent-event.mcp-server.json")), &m)
		m["event_id"], m["agent_id"], m["occurred_at"] = id, agentID, at.Format(time.RFC3339)
		m["ai_tool"] = client
		m["mcp"] = map[string]any{"client": client, "name": name, "transport": "stdio", "target": "npx"}
		return m
	}
	var resp eventsResp
	if e.do("POST", "/api/events", e.agent.Token, []map[string]any{
		mk(e.agent.AgentID, "c0000000-0000-4000-8000-000000000001", "Claude Desktop", "filesystem", now.Add(-time.Hour)),
		mk(e.agent.AgentID, "c0000000-0000-4000-8000-000000000002", "Claude Desktop", "filesystem", now), // seen again
		mk(e.agent.AgentID, "c0000000-0000-4000-8000-000000000003", "Cursor", "github", now),
	}, &resp); resp.Accepted != 3 {
		t.Fatalf("ingest: %+v", resp)
	}
	if e.do("POST", "/api/events", edr.Token, []map[string]any{
		mk(edr.AgentID, "c0000000-0000-4000-8000-000000000004", "Claude Desktop", "filesystem", now),
	}, &resp); resp.Accepted != 1 {
		t.Fatalf("ingest from the second device: %+v", resp)
	}

	// 10 base + 20 (Claude Desktop, medium); no allowed/has_secret flags → nothing more
	if r := e.scalar(`SELECT risk_score FROM events WHERE event_id = 'c0000000-0000-4000-8000-000000000001'`); r != int16(30) {
		t.Errorf("mcp_server risk %v, want 30", r)
	}
	var page pageOfEvents
	e.get("/api/events?event_type=mcp_server", &page)
	if len(page.Items) != 4 {
		t.Fatalf("%d mcp_server events, want 4", len(page.Items))
	}
	if m, _ := page.Items[0]["mcp"].(map[string]any); m == nil || m["transport"] != "stdio" {
		t.Errorf("stored event lost mcp: %v", page.Items[0])
	}
	checkStoredEvent(t, page.Items[0])

	code, body := request(t, e.srv, "GET", "/api/mcp-servers", "", nil)
	if code != http.StatusOK {
		t.Fatalf("mcp-servers: %d %s", code, body)
	}
	var list []map[string]any
	json.Unmarshal(body, &list)
	if len(list) != 2 {
		t.Fatalf("%d servers, want 2 (deduplicated): %s", len(list), body)
	}
	raw, _ := json.Marshal(list[0])
	sameKeysItem(t, "mcp server", raw, "mcp-servers.json")
	fs := list[0]
	if fs["name"] != "filesystem" || fs["device_count"] != float64(2) || fs["employee_count"] != float64(1) ||
		fs["first_seen"] == fs["last_seen"] {
		t.Errorf("filesystem row %v: want 2 devices, 1 employee (the EDR sensor has none), first < last", fs)
	}

	e.get("/api/mcp-servers?client=Cursor", &list)
	if len(list) != 1 || list[0]["name"] != "github" {
		t.Errorf("?client=Cursor: %v", list)
	}
	e.get("/api/mcp-servers?employee_id="+e.employeeID, &list)
	if len(list) != 2 {
		t.Errorf("?employee_id: %d, want 2", len(list))
	}
	if code := e.do("GET", "/api/mcp-servers?employee_id=nope", "", nil, nil); code != http.StatusBadRequest {
		t.Errorf("bad employee_id: %d", code)
	}
}

// MCP scoring (architecture doc, agent T24): base 10 + the client's tool risk + 20 when the agent
// says allowed false + 20 when it says has_secret true. The list travels in the policy.
func TestMCPScoringAllowListAndSecret(t *testing.T) {
	e := newDashEnv(t)
	var policies []map[string]any
	e.get("/api/policies", &policies)
	def := policies[0]
	if def["scope"] != "default" || def["allowed_mcp_servers"] != nil {
		t.Fatalf("default policy %v: want no list (null)", def)
	}
	var eff map[string]any
	e.do("GET", "/api/agents/"+e.agent.AgentID+"/policy", e.agent.Token, nil, &eff)
	if v, ok := eff["allowed_mcp_servers"]; !ok || v != nil {
		t.Fatalf("effective policy without a list: %v (want null)", v)
	}

	// set a list on the default policy; sensors get it
	put := map[string]any{"expected_version": def["version"]}
	for _, k := range []string{"mode", "fail_mode", "allowed_ai_tools", "blocked_ai_tools", "dlp_categories", "coach_message"} {
		put[k] = def[k]
	}
	put["allowed_mcp_servers"] = []string{"@modelcontextprotocol/server-filesystem", "mcp.notion.com"}
	var rec map[string]any
	if code := e.do("PUT", "/api/policies/"+def["id"].(string), "", put, &rec); code != http.StatusOK {
		t.Fatalf("PUT: %d", code)
	}
	e.do("GET", "/api/agents/"+e.agent.AgentID+"/policy", e.agent.Token, nil, &eff)
	if l, _ := eff["allowed_mcp_servers"].([]any); len(l) != 2 {
		t.Fatalf("sensors don't get the allow list: %v", eff["allowed_mcp_servers"])
	}

	now := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	mk := func(id, client string, flags map[string]any) map[string]any {
		m := map[string]any{"client": client, "name": "srv", "transport": "stdio", "target": "npx"}
		for k, v := range flags {
			m[k] = v
		}
		return map[string]any{"event_id": id, "agent_id": e.agent.AgentID, "occurred_at": now,
			"event_type": "mcp_server", "ai_tool": client, "action_taken": "logged", "policy_version": 1, "mcp": m}
	}
	var resp eventsResp
	if e.do("POST", "/api/events", e.agent.Token, []map[string]any{
		mk("d0000000-0000-4000-8000-000000000001", "Claude Desktop", map[string]any{"allowed": true, "has_secret": false}),
		mk("d0000000-0000-4000-8000-000000000002", "Claude Desktop", map[string]any{"allowed": false, "has_secret": false}),
		mk("d0000000-0000-4000-8000-000000000003", "Claude Desktop", map[string]any{"allowed": false, "has_secret": true}),
		mk("d0000000-0000-4000-8000-000000000004", "Cursor", map[string]any{"allowed": false}),
		mk("d0000000-0000-4000-8000-000000000005", "Claude Desktop", map[string]any{"has_secret": true}),
	}, &resp); resp.Accepted != 5 {
		t.Fatalf("ingest: %+v", resp)
	}
	for id, want := range map[string]int{
		"1": 30, // 10 + 20 (Claude Desktop, medium)
		"2": 50, // + 20 not allowed: an alert
		"3": 70, // + 20 not allowed + 20 secret
		"4": 60, // Cursor is unreviewed (high, 30) + 20 not allowed
		"5": 50, // no list (allowed left out), but a secret
	} {
		if got := e.scalar(`SELECT risk_score FROM events WHERE event_id = $1`, "d0000000-0000-4000-8000-00000000000"+id); got != int16(want) {
			t.Errorf("event %s: risk %v, want %d", id, got, want)
		}
	}

	// a PUT without the field keeps the list (today's Policies page doesn't send it)
	delete(put, "allowed_mcp_servers")
	put["expected_version"] = rec["version"]
	if code := e.do("PUT", "/api/policies/"+def["id"].(string), "", put, &rec); code != http.StatusOK {
		t.Fatalf("PUT without allowed_mcp_servers: %d", code)
	}
	if l, _ := rec["allowed_mcp_servers"].([]any); len(l) != 2 {
		t.Errorf("PUT without the field changed it: %v", rec["allowed_mcp_servers"])
	}
	// null on the default = no list again; duplicates are refused
	put["expected_version"], put["allowed_mcp_servers"] = rec["version"], nil
	if code := e.do("PUT", "/api/policies/"+def["id"].(string), "", put, &rec); code != http.StatusOK || rec["allowed_mcp_servers"] != nil {
		t.Errorf("default back to no list: %d %v", code, rec["allowed_mcp_servers"])
	}
	put["expected_version"], put["allowed_mcp_servers"] = rec["version"], []string{"a", "a"}
	if code := e.do("PUT", "/api/policies/"+def["id"].(string), "", put, nil); code != http.StatusBadRequest {
		t.Errorf("duplicate entries: %d, want 400", code)
	}
}
