package tests

// P3 · Nightly job (internal/jobs): schedule (pure), retention and risk recompute (need
// TEST_DATABASE_URL).

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
	"github.com/Dit-Commit/panopticon/server/internal/jobs"
)

func TestNightlyNextRunIs3AMAthens(t *testing.T) {
	athens := dashboard.Athens
	at := func(s string) time.Time {
		tm, err := time.ParseInLocation("2006-01-02 15:04", s, athens)
		if err != nil {
			t.Fatal(err)
		}
		return tm
	}
	for _, c := range []struct{ now, want string }{
		{"2026-11-18 02:59", "2026-11-18 03:00"}, // before 03:00: today
		{"2026-11-18 03:00", "2026-11-19 03:00"}, // exactly 03:00 (just ran): tomorrow
		{"2026-11-18 14:00", "2026-11-19 03:00"},
		{"2026-12-31 23:30", "2027-01-01 03:00"}, // year end
	} {
		if got := jobs.NextRun(at(c.now), athens, 3); !got.Equal(at(c.want)) {
			t.Errorf("NextRun(%s) = %s, want %s", c.now, got.In(athens), c.want)
		}
	}
	// the server runs in UTC: 00:30 UTC on Nov 18 is 02:30 Athens (EET, UTC+2) → 01:00 UTC
	if got := jobs.NextRun(time.Date(2026, 11, 18, 0, 30, 0, 0, time.UTC), athens, 3); !got.Equal(time.Date(2026, 11, 18, 1, 0, 0, 0, time.UTC)) {
		t.Errorf("from UTC: %s", got.UTC())
	}
	// summer time (EEST, UTC+3): 03:00 Athens is 00:00 UTC
	if got := jobs.NextRun(time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC), athens, 3); !got.Equal(time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("summer: %s", got.UTC())
	}
	// spring forward (Mar 29 2026, 03:00 → 04:00 local): still exactly one run that day
	now := at("2026-03-28 12:00")
	got := jobs.NextRun(now, athens, 3)
	if got.In(athens).Day() != 29 || !got.After(now) {
		t.Errorf("DST day: %s", got.In(athens))
	}
}

// insertEvent stores one event straight into the table, with the given age and score.
func (e *env) insertEvent(agentID, employeeID string, occurred time.Time, risk int, severity string) string {
	e.t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `
		INSERT INTO events (event_id, agent_id, employee_id, occurred_at, event_type, action_taken,
		                    policy_version, severity, risk_score)
		VALUES (gen_random_uuid(), $1, $2, $3, 'dlp_match', 'logged', 1, $4, $5) RETURNING event_id::text`,
		agentID, employeeID, occurred, severity, risk,
	).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) insertAlert(eventID, status string, reviewed *time.Time) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `
		INSERT INTO alerts (event_id, severity, status, reviewed_at) VALUES ($1, 'high', $2, $3)`,
		eventID, status, reviewed); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) insertAlertCreated(eventID string, created time.Time, note *string) string {
	e.t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `
		INSERT INTO alerts (event_id, severity, status, created_at, note) VALUES ($1, 'high', 'new', $2, $3)
		RETURNING id::text`, eventID, created, note).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func TestRetentionKeepsAlertedEventsAndOpenAlerts(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	now := time.Now().UTC()
	days := func(n int) time.Time { return now.Add(-time.Duration(n) * 24 * time.Hour) }
	ptr := func(t time.Time) *time.Time { return &t }

	old := e.insertEvent(ag.AgentID, e.employeeID, days(91), 10, "low")         // deleted
	recent := e.insertEvent(ag.AgentID, e.employeeID, days(89), 10, "low")      // kept
	openAlert := e.insertEvent(ag.AgentID, e.employeeID, days(400), 80, "high") // kept: alert still open
	e.insertAlert(openAlert, "new", nil)
	closedLong := e.insertEvent(ag.AgentID, e.employeeID, days(300), 80, "high") // alert + event deleted
	e.insertAlert(closedLong, "reviewed", ptr(days(181)))
	dismissedLong := e.insertEvent(ag.AgentID, e.employeeID, days(300), 80, "high") // alert + event deleted
	e.insertAlert(dismissedLong, "dismissed", ptr(days(200)))
	closedRecent := e.insertEvent(ag.AgentID, e.employeeID, days(300), 80, "high") // kept: reviewed 179 d ago
	e.insertAlert(closedRecent, "reviewed", ptr(days(179)))

	res, err := jobs.Retention(context.Background(), e.pool, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.Alerts != 2 || res.Events != 3 || res.Dismissed != 0 {
		t.Errorf("result %+v, want 2 alerts and 3 events deleted, nothing dismissed", res)
	}
	for id, keep := range map[string]bool{old: false, recent: true, openAlert: true, closedLong: false,
		dismissedLong: false, closedRecent: true} {
		if got := e.scalar(`SELECT count(*) FROM events WHERE event_id = $1`, id) == int64(1); got != keep {
			t.Errorf("event %s kept=%v, want %v", id, got, keep)
		}
	}
	if n := e.scalar(`SELECT count(*) FROM alerts`); n != int64(2) {
		t.Errorf("%v alerts left, want 2 (open + reviewed 179 d ago)", n)
	}

	again, _ := jobs.Retention(context.Background(), e.pool, now)
	if again.Alerts != 0 || again.Events != 0 || again.Dismissed != 0 {
		t.Errorf("second run deleted %+v, want nothing", again)
	}
}

// GDPR issue #10: an alert nobody reviews is dismissed after OpenAlertMaxAge (keeping any note
// an analyst wrote), and then deleted with its event ClosedAlertRetention later, like any closed
// alert. A younger open alert is not touched.
func TestRetentionDismissesStaleOpenAlertsThenDeletesThem(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	ctx := context.Background()
	now := time.Now().UTC()
	days := func(n int) time.Time { return now.Add(-time.Duration(n) * 24 * time.Hour) }
	note := "looked at it, waiting for HR"

	staleEv := e.insertEvent(ag.AgentID, e.employeeID, days(200), 80, "high")
	stale := e.insertAlertCreated(staleEv, days(181), nil)
	notedEv := e.insertEvent(ag.AgentID, e.employeeID, days(200), 80, "high")
	noted := e.insertAlertCreated(notedEv, days(181), &note)
	youngEv := e.insertEvent(ag.AgentID, e.employeeID, days(200), 80, "high")
	young := e.insertAlertCreated(youngEv, days(179), nil)

	res, err := jobs.Retention(ctx, e.pool, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.Dismissed != 2 || res.Alerts != 0 || res.Events != 0 {
		t.Errorf("result %+v, want 2 dismissed and nothing deleted yet", res)
	}
	var status, by, gotNote string
	if err := e.pool.QueryRow(ctx, `SELECT status, reviewed_by, note FROM alerts WHERE id = $1::uuid`, stale).
		Scan(&status, &by, &gotNote); err != nil {
		t.Fatal(err)
	}
	if status != "dismissed" || by != jobs.RetentionReviewer || gotNote != jobs.RetentionNote {
		t.Errorf("stale alert = %s / %s / %q, want dismissed / %s / the retention note", status, by, gotNote, jobs.RetentionReviewer)
	}
	if got := e.scalar(`SELECT note FROM alerts WHERE id = $1::uuid`, noted); got != note {
		t.Errorf("an analyst's note was replaced: %v", got)
	}
	if got := e.scalar(`SELECT status FROM alerts WHERE id = $1::uuid`, young); got != "new" {
		t.Errorf("alert open for 179 days has status %v, want new", got)
	}

	// ClosedAlertRetention after the dismissal, the dismissed alerts and their events go.
	later, err := jobs.Retention(ctx, e.pool, now.Add(jobs.ClosedAlertRetention+time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if later.Alerts != 2 {
		t.Errorf("later run %+v, want the 2 dismissed alerts deleted", later)
	}
	for _, id := range []string{staleEv, notedEv} {
		if e.scalar(`SELECT count(*) FROM events WHERE event_id = $1`, id) != int64(0) {
			t.Errorf("event %s of a deleted alert is still there", id)
		}
	}
}

// GDPR issue #11: audit rows outlive the data they are about, then go after AuditRetention.
func TestRetentionDeletesOldAuditRows(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	now := time.Now().UTC()
	for _, at := range []time.Time{now.Add(-jobs.AuditRetention - time.Hour), now.Add(-jobs.AuditRetention + time.Hour)} {
		if _, err := e.pool.Exec(ctx, `
			INSERT INTO audit_log (at, actor, actor_role, action, employee_id) VALUES ($1, 'rita', 'reviewer', 'reveal', $2::uuid)`,
			at, e.employeeID); err != nil {
			t.Fatal(err)
		}
	}
	res, err := jobs.Retention(ctx, e.pool, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.Audit != 1 || e.scalar(`SELECT count(*) FROM audit_log`) != int64(1) {
		t.Errorf("result %+v, %v rows left; want 1 deleted, 1 kept", res, e.scalar(`SELECT count(*) FROM audit_log`))
	}
}

func TestRecomputeRiskDecaysOldEvents(t *testing.T) {
	e := newEnv(t)
	ag := e.registerAgent()
	now := time.Now().UTC()
	ctx := context.Background()

	// Test Person: a critical event 31 days ago (out of the window) and a medium one 10 days ago.
	e.insertEvent(ag.AgentID, e.employeeID, now.Add(-31*24*time.Hour), 90, "critical")
	e.insertEvent(ag.AgentID, e.employeeID, now.Add(-10*24*time.Hour), 30, "medium")
	// a second employee with a stale score and no events
	var quiet string
	if err := e.pool.QueryRow(ctx, `
		INSERT INTO employees (name, email, department, os_username, risk_score) VALUES ('Quiet', 'q@example.com', 'HR', 'quiet', 50)
		RETURNING id::text`).Scan(&quiet); err != nil {
		t.Fatal(err)
	}
	e.pool.Exec(ctx, `UPDATE employees SET risk_score = 70 WHERE id = $1`, e.employeeID)

	n, err := jobs.RecomputeRisk(ctx, e.pool, now)
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Errorf("%d changed, want 2", n)
	}
	// 0.6 × 30 + 0.4 × 0 = 18: the 90 aged out
	if r := e.scalar(`SELECT risk_score FROM employees WHERE id = $1`, e.employeeID); r != int16(18) {
		t.Errorf("Test Person risk %v, want 18", r)
	}
	if r := e.scalar(`SELECT risk_score FROM employees WHERE id = $1`, quiet); r != int16(0) {
		t.Errorf("Quiet risk %v, want 0", r)
	}
	if n, _ := jobs.RecomputeRisk(ctx, e.pool, now); n != 0 {
		t.Errorf("second run changed %d, want 0", n)
	}
}

// The nightly round runs cleanly on the demo seed (the shape the server starts with).
func TestRunNightlyOnSeedData(t *testing.T) {
	e := newDashEnv(t)
	jobs.RunNightly(context.Background(), e.pool, time.Now())
	if n := e.scalar(`SELECT count(*) FROM events`); n != int64(5) {
		t.Errorf("%v events after the nightly run, want the 5 fresh ones", n)
	}
}

// One sensor_silent event (high alert) per silence, for an extension or EDR sensor that went
// quiet while the laptop's agent is online; cleared when the sensor reports again.
func TestSilentSensors(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	agent := e.registerAgent() // FIN-LAPTOP-07, Test Person
	ext := e.register(`{"kind":"extension","hostname":"browser-1","os":"windows","os_version":"","agent_version":"0.1.0","os_user":"test@example.com","browser":"chrome"}`)
	edr := e.register(`{"kind":"edr","hostname":"FIN-LAPTOP-07","os":"linux","os_version":"x","agent_version":"0.1.0","os_user":"mpapadopoulou"}`)
	lone := e.register(`{"kind":"edr","hostname":"OTHER-HOST","os":"linux","os_version":"x","agent_version":"0.1.0","os_user":"someone"}`)
	now := time.Now().UTC()
	seen := func(id string, ago time.Duration) {
		if _, err := e.pool.Exec(ctx, `UPDATE agents SET last_seen = $2 WHERE id = $1`, id, now.Add(-ago)); err != nil {
			t.Fatal(err)
		}
	}
	seen(agent.AgentID, time.Minute)   // agent online
	seen(ext.AgentID, 11*time.Minute)  // extension quiet > 10 min → silent
	seen(edr.AgentID, 11*time.Minute)  // EDR on the agent's host quiet → silent
	seen(lone.AgentID, 30*time.Minute) // EDR on a host with no agent online → not reported

	alerts, err := jobs.SilentSensors(ctx, e.pool, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(alerts) != 2 {
		t.Fatalf("%d alerts, want 2 (extension + EDR)", len(alerts))
	}
	for _, a := range alerts {
		if a.EventType != "sensor_silent" || a.RiskScore != 50 || a.Severity != "high" {
			t.Errorf("alert %+v, want sensor_silent 50 high", a)
		}
	}
	var n int
	e.pool.QueryRow(ctx, `SELECT count(*) FROM events e JOIN alerts a USING (event_id)
		WHERE e.event_type = 'sensor_silent' AND e.agent_id IN ($1, $2)`, ext.AgentID, edr.AgentID).Scan(&n)
	if n != 2 {
		t.Errorf("%d sensor_silent events with alerts for the two sensors, want 2", n)
	}
	if r := e.scalar(`SELECT risk_score FROM employees WHERE id = $1`, e.employeeID); r == int16(0) {
		t.Error("employee risk didn't follow the new high events")
	}

	// a minute later: still silent, already reported → nothing new
	if again, _ := jobs.SilentSensors(ctx, e.pool, now.Add(time.Minute)); len(again) != 0 {
		t.Errorf("second run: %d alerts, want 0 (one event per silence)", len(again))
	}

	// the extension heartbeats (clears the mark), then goes quiet again → a new event
	hb := contractExample(t, "heartbeat-request.json")
	if code := e.do("POST", "/api/agents/"+ext.AgentID+"/heartbeat", ext.Token, hb, nil); code != http.StatusOK {
		t.Fatalf("heartbeat: %d", code)
	}
	if s := e.scalar(`SELECT silent_since IS NULL FROM agents WHERE id = $1`, ext.AgentID); s != true {
		t.Fatal("heartbeat didn't clear silent_since")
	}
	later := now.Add(20 * time.Minute)
	if _, err := e.pool.Exec(ctx, `UPDATE agents SET last_seen = $2 WHERE id = $1`, agent.AgentID, later.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	if third, _ := jobs.SilentSensors(ctx, e.pool, later); len(third) != 1 {
		t.Errorf("after speaking and going quiet again: %d alerts, want 1", len(third))
	}

	// agent offline → an idle extension isn't reported (the laptop is probably off)
	if _, err := e.pool.Exec(ctx, `UPDATE agents SET last_seen = $1, silent_since = NULL WHERE kind IN ('agent', 'extension')`, now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if off, _ := jobs.SilentSensors(ctx, e.pool, now); len(off) != 0 {
		t.Errorf("laptop offline: %d alerts, want 0", len(off))
	}

	// the dashboard can filter for them
	var page pageOfEvents
	e.get("/api/events?event_type=sensor_silent", &page)
	if len(page.Items) != 3 {
		t.Errorf("?event_type=sensor_silent: %d, want 3", len(page.Items))
	}
}

// DEMO ONLY keepalive: the seed's 45 "online" laptops show online with a label, the 5 offline ones
// stay offline, real sensors are never touched, and a real register into a seeded row stops it.
func TestDemoKeepalive(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	script, err := os.ReadFile(filepath.Join(dbtest.ServerDir(), "seed", "demo.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Seed(ctx, e.pool, string(script)); err != nil {
		t.Fatal(err)
	}
	real := e.registerAgent() // FIN-LAPTOP-07, a real sensor
	long := time.Now().Add(-time.Hour)
	if _, err := e.pool.Exec(ctx, `UPDATE agents SET last_seen = $1`, long); err != nil { // everyone silent
		t.Fatal(err)
	}

	n, err := jobs.DemoKeepalive(ctx, e.pool, time.Now())
	if err != nil || n != 45 {
		t.Fatalf("keepalive refreshed %d (%v), want 45", n, err)
	}
	var list []map[string]any
	e.get("/api/agents", &list)
	count := map[string]int{}
	for _, a := range list {
		count[a["status"].(string)]++
		switch {
		case a["id"] == real.AgentID:
			if a["status"] != "offline" || a["detail"] != nil {
				t.Errorf("real sensor touched: %v", a)
			}
		case a["status"] == "online" && a["detail"] != "demo seed: status simulated":
			t.Errorf("simulated row without its label: %v", a)
		case a["status"] == "offline" && a["detail"] != "demo seed: offline on purpose":
			t.Errorf("seeded offline row without its label: %v", a)
		}
	}
	if count["online"] != 45 || count["offline"] != 6 {
		t.Errorf("statuses %v, want 45 online, 6 offline (5 seeded + the real one)", count)
	}

	// a real sensor registering as a seeded laptop takes the row over: no more simulation
	if _, err := e.pool.Exec(ctx, `UPDATE agents SET last_seen = $1`, long); err != nil {
		t.Fatal(err)
	}
	e.register(`{"kind":"agent","hostname":"NET-LIN-003","os":"linux","os_version":"x","agent_version":"0.1.0","os_user":"netemployee3"}`)
	if s := e.scalar(`SELECT coalesce(demo_status, 'real') FROM agents WHERE hostname = 'NET-LIN-003'`); s != "real" {
		t.Errorf("seeded row taken over by a real register still demo_status %v", s)
	}
	if n, _ := jobs.DemoKeepalive(ctx, e.pool, time.Now()); n != 44 {
		t.Errorf("after the takeover: %d refreshed, want 44", n)
	}
}

// A105: the demo services' agent (os_user "demo") gets a block policy for the six tier-1 categories.
func TestDemoWorkstationPolicyBlocks(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	script, _ := os.ReadFile(filepath.Join(dbtest.ServerDir(), "seed", "demo.sql"))
	if err := db.Seed(ctx, e.pool, string(script)); err != nil {
		t.Fatal(err)
	}
	ag := e.register(`{"kind":"agent","hostname":"demo-linux-01","os":"linux","os_version":"x","agent_version":"0.1.0","os_user":"demo"}`)
	if ag.EmployeeID == nil {
		t.Fatal("os_user demo matched no employee")
	}
	var eff struct {
		Mode          string              `json:"mode"`
		DLPCategories []string            `json:"dlp_categories"`
		AIToolDomains map[string][]string `json:"ai_tool_domains"`
	}
	e.do("GET", "/api/agents/"+ag.AgentID+"/policy", ag.Token, nil, &eff)
	if eff.Mode != "block" || strings.Join(eff.DLPCategories, ",") != "iban,credit_card,afm,amka,api_key,email" {
		t.Errorf("demo workstation policy: mode %s, categories %v", eff.Mode, eff.DLPCategories)
	}
	if len(eff.AIToolDomains["Mock AI"]) != 1 {
		t.Error("Mock AI missing from the demo agent's domain map")
	}
	// everyone else keeps the default (warn)
	var def struct {
		Mode string `json:"mode"`
	}
	other := e.registerAgent()
	e.do("GET", "/api/agents/"+other.AgentID+"/policy", other.Token, nil, &def)
	if def.Mode != "warn" {
		t.Errorf("other employees' mode %s, want the default warn", def.Mode)
	}
}
