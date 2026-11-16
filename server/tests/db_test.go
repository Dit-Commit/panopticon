package tests

// P0 · Migrations and demo seed (internal/db). Needs TEST_DATABASE_URL.

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
	"github.com/Dit-Commit/panopticon/server/internal/scoring"
)

func TestMigrateAppliesEveryFileOnceAndLoadsReferenceData(t *testing.T) {
	pool, _ := dbtest.NewEmpty(t)
	ctx := context.Background()
	fsys := os.DirFS(dbtest.ServerDir())

	first, err := db.Migrate(ctx, pool, fsys, "migrations")
	if err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	if len(first) < 2 || first[0] != "001_init.sql" || first[1] != "002_reference_data.sql" {
		t.Fatalf("applied %v, want 001 and 002 first, in order", first)
	}
	second, err := db.Migrate(ctx, pool, fsys, "migrations")
	if err != nil || len(second) != 0 {
		t.Fatalf("second run applied %v (err %v), want nothing", second, err)
	}

	var tools, defaults int
	pool.QueryRow(ctx, `SELECT count(*) FROM ai_tools`).Scan(&tools)
	pool.QueryRow(ctx, `SELECT count(*) FROM policies WHERE scope = 'default'`).Scan(&defaults)
	if tools == 0 || defaults != 1 {
		t.Fatalf("ai_tools=%d default policies=%d, want >0 and 1", tools, defaults)
	}
}

func TestMigrateFailureRollsBackThatFile(t *testing.T) {
	pool, _ := dbtest.NewEmpty(t)
	ctx := context.Background()
	fsys := fstest.MapFS{
		"m/001_ok.sql":  {Data: []byte(`CREATE TABLE ok_table (id int);`)},
		"m/002_bad.sql": {Data: []byte(`CREATE TABLE half_done (id int); SELECT no_such_column FROM ok_table;`)},
	}
	applied, err := db.Migrate(ctx, pool, fsys, "m")
	if err == nil || len(applied) != 1 {
		t.Fatalf("applied %v err %v, want 001 applied and an error for 002", applied, err)
	}
	var halfDone bool
	pool.QueryRow(ctx, `SELECT to_regclass('half_done') IS NOT NULL`).Scan(&halfDone)
	var recorded int
	pool.QueryRow(ctx, `SELECT count(*) FROM schema_migrations WHERE name = '002_bad.sql'`).Scan(&recorded)
	if halfDone || recorded != 0 {
		t.Fatalf("failed migration left table=%v recorded=%d, want neither", halfDone, recorded)
	}
}

func TestMigrateIgnoresNonSQLFiles(t *testing.T) {
	pool, _ := dbtest.NewEmpty(t)
	fsys := fstest.MapFS{
		"m/001_a.sql": {Data: []byte(`CREATE TABLE a (id int);`)},
		"m/README.md": {Data: []byte(`not sql`)},
	}
	applied, err := db.Migrate(context.Background(), pool, fsys, "m")
	if err != nil || len(applied) != 1 {
		t.Fatalf("applied %v err %v", applied, err)
	}
}

func TestDemoSeedLoadsOnceAndMatchesSchema(t *testing.T) {
	pool := dbtest.New(t)
	ctx := context.Background()
	script, err := os.ReadFile(filepath.Join(dbtest.ServerDir(), "seed", "demo.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := db.Seed(ctx, pool, string(script)); err != nil {
			t.Fatalf("seed run %d: %v", i+1, err)
		}
	}

	var employees, agents, alerts, badAlerts, uploadsWithoutObject int
	pool.QueryRow(ctx, `SELECT count(*) FROM employees`).Scan(&employees)
	pool.QueryRow(ctx, `SELECT count(*) FROM agents WHERE kind = 'agent'`).Scan(&agents)
	pool.QueryRow(ctx, `SELECT count(*) FROM alerts`).Scan(&alerts)
	pool.QueryRow(ctx, `
		SELECT count(*) FROM events e LEFT JOIN alerts a USING (event_id)
		WHERE (e.severity IN ('high', 'critical')) <> (a.id IS NOT NULL)`).Scan(&badAlerts)
	pool.QueryRow(ctx, `SELECT count(*) FROM events WHERE event_type = 'upload' AND upload IS NULL`).Scan(&uploadsWithoutObject)
	// 50 fake employees with a laptop each, plus "Demo Workstation" for the demo services (no laptop
	// until agent-headless registers)
	if employees != 51 || agents != 50 {
		t.Fatalf("employees=%d agents=%d, want 51 and 50 (second seed run must be a no-op)", employees, agents)
	}
	var online, offline int
	pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE demo_status = 'online'), count(*) FILTER (WHERE demo_status = 'offline') FROM agents`).Scan(&online, &offline)
	if online != 45 || offline != 5 {
		t.Fatalf("demo_status online=%d offline=%d, want 45 and 5", online, offline)
	}
	if alerts == 0 || badAlerts != 0 {
		t.Fatalf("alerts=%d, events whose alert doesn't match severity=%d", alerts, badAlerts)
	}
	if uploadsWithoutObject != 0 {
		t.Fatalf("%d upload events without the contract's upload object", uploadsWithoutObject)
	}
	// Seeded sensors have pulled the effective policy, like real ones after register.
	var withoutVersion int
	pool.QueryRow(ctx, `
		SELECT count(*) FROM agents
		WHERE policy_version IS DISTINCT FROM (SELECT version FROM policies WHERE scope = 'default')`,
	).Scan(&withoutVersion)
	if withoutVersion != 0 {
		t.Fatalf("%d seeded agents without the default policy's version", withoutVersion)
	}
}

// Every catalog row's stored risk_rating (what ingest scores with) is what its attributes give.
// Guards the migrations that add or change tools.
func TestCatalogRatingsMatchAttributes(t *testing.T) {
	pool := dbtest.New(t)
	rows, err := pool.Query(context.Background(),
		`SELECT name, risk_rating, trains_on_data, data_region, retention_days FROM ai_tools`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var name, stored string
		var a scoring.ToolAttrs
		if err := rows.Scan(&name, &stored, &a.TrainsOnData, &a.DataRegion, &a.RetentionDays); err != nil {
			t.Fatal(err)
		}
		if want, _ := scoring.RateTool(a); stored != want {
			t.Errorf("%s: stored %s, attributes give %s", name, stored, want)
		}
		n++
	}
	if n == 0 {
		t.Fatal("empty catalog")
	}
}

// The catalog's domains become every sensor's ai_tool_domains, so a domain that repeats, or sits
// inside another tool's domain, would make two tools fight over the same traffic.
func TestCatalogDomainsDontOverlap(t *testing.T) {
	pool := dbtest.New(t)
	rows, err := pool.Query(context.Background(), `SELECT name, unnest(domains) FROM ai_tools`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	owner := map[string]string{}
	for rows.Next() {
		var name, d string
		if err := rows.Scan(&name, &d); err != nil {
			t.Fatal(err)
		}
		if prev, ok := owner[d]; ok {
			t.Errorf("%s is listed by both %s and %s", d, prev, name)
		}
		owner[d] = name
	}
	for d, a := range owner {
		for e, b := range owner {
			if a != b && strings.HasSuffix(d, "."+e) {
				t.Errorf("%s (%s) sits inside %s (%s)", d, a, e, b)
			}
		}
	}
	if len(owner) < 100 {
		t.Errorf("%d domains; the catalog should cover about 100 tools", len(owner))
	}
	var tools, sanctioned int
	pool.QueryRow(context.Background(), `SELECT count(*), count(*) FILTER (WHERE sanctioned) FROM ai_tools`).Scan(&tools, &sanctioned)
	if tools < 100 || sanctioned != 1 {
		t.Errorf("%d tools, %d sanctioned; want ~100 and only Microsoft Copilot", tools, sanctioned)
	}
}
