package db_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/Dit-Commit/panopticon/server/internal/dbtest"
)

func TestMigrateAppliesEveryFileOnceAndLoadsReferenceData(t *testing.T) {
	pool, _ := dbtest.NewEmpty(t)
	ctx := context.Background()
	fsys := os.DirFS(dbtest.ServerDir())

	first, err := db.Migrate(ctx, pool, fsys, "migrations")
	if err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	if len(first) < 2 {
		t.Fatalf("applied %v, want at least 001 and 002", first)
	}
	second, err := db.Migrate(ctx, pool, fsys, "migrations")
	if err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	if len(second) != 0 {
		t.Fatalf("second run applied %v, want nothing", second)
	}

	var tools, defaults int
	pool.QueryRow(ctx, `SELECT count(*) FROM ai_tools`).Scan(&tools)
	pool.QueryRow(ctx, `SELECT count(*) FROM policies WHERE scope = 'default'`).Scan(&defaults)
	if tools == 0 || defaults != 1 {
		t.Fatalf("ai_tools=%d default policies=%d, want >0 and 1", tools, defaults)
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

	var employees, agents, alerts, badAlerts int
	pool.QueryRow(ctx, `SELECT count(*) FROM employees`).Scan(&employees)
	pool.QueryRow(ctx, `SELECT count(*) FROM agents WHERE kind = 'agent'`).Scan(&agents)
	pool.QueryRow(ctx, `SELECT count(*) FROM alerts`).Scan(&alerts)
	pool.QueryRow(ctx, `
		SELECT count(*) FROM events e LEFT JOIN alerts a USING (event_id)
		WHERE (e.severity IN ('high', 'critical')) <> (a.id IS NOT NULL)`).Scan(&badAlerts)
	if employees != 50 || agents != 50 {
		t.Fatalf("employees=%d agents=%d, want 50 each (second seed run must be a no-op)", employees, agents)
	}
	if alerts == 0 || badAlerts != 0 {
		t.Fatalf("alerts=%d, events whose alert doesn't match severity=%d", alerts, badAlerts)
	}
}
