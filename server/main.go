package main

import (
	"context"
	"embed"
	"log"
	"net/http"
	"os"
	"regexp"
	"time"
	_ "time/tzdata" // Europe/Athens for "today" and chart buckets, without relying on the image

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/Dit-Commit/panopticon/server/internal/auth"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/Dit-Commit/panopticon/server/internal/jobs"
	"github.com/Dit-Commit/panopticon/server/internal/privacy"
	"github.com/Dit-Commit/panopticon/server/internal/ratelimit"
	"github.com/Dit-Commit/panopticon/server/internal/webhook"
)

// The schema and the demo data are compiled into the binary, so the image needs no extra files
// and Postgres needs no initdb scripts.
//
//go:embed migrations/*.sql
var migrations embed.FS

//go:embed seed/demo.sql
var demoSeed string

//go:embed seed/demo_history.sql
var demoHistorySeed string

const version = "0.1.0"

func main() {
	ctx := context.Background()

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is not set")
	}
	hk := os.Getenv("HASH_KEY")
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(hk) {
		log.Fatal("HASH_KEY must be 64 lowercase hex characters")
	}

	limits, err := ratelimit.FromEnv(os.Getenv)
	if err != nil {
		log.Fatal(err)
	}

	pool, err := db.Connect(ctx, dbURL, 30*time.Second)
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	defer pool.Close()

	applied, err := db.Migrate(ctx, pool, migrations, "migrations")
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	log.Printf("db: %d migration(s) applied %v", len(applied), applied)

	if os.Getenv("SEED_DEMO") == "true" {
		if err := db.Seed(ctx, pool, demoSeed); err != nil {
			log.Fatalf("db: demo seed: %v", err)
		}
		log.Print("db: demo seed checked")
		// About 60 days of older sample history (E176, T78); skips itself on a second start.
		if err := db.Seed(ctx, pool, demoHistorySeed); err != nil {
			log.Fatalf("db: demo history seed: %v", err)
		}
		log.Print("db: demo history seed checked")
		// DEMO ONLY: keep the seed's fake laptops looking online (see internal/jobs/demo.go).
		go jobs.RunDemoKeepalive(ctx, pool)
	}

	// Retention + risk recompute: now, then nightly at 03:00 Athens (D8, D9).
	go jobs.Nightly(ctx, pool, dashboard.Athens)

	a := &api.API{DB: pool, HashKey: hk, Version: version, Limit: ratelimit.New(limits)}
	if u := os.Getenv("ALERT_WEBHOOK_URL"); u != "" {
		if err := webhook.CheckURL(u); err != nil {
			log.Fatal(err)
		}
		a.Webhook = &webhook.Sender{URL: u, Secret: os.Getenv("ALERT_WEBHOOK_SECRET"), HashKey: hk}
		log.Print("alert webhook: on") // never log the URL: it is often the secret
	}
	// Enrollment code (D3): when set, sensors must send it to register.
	if code := os.Getenv("ENROLL_CODE"); code != "" {
		if len(code) < 8 || len(code) > 128 {
			log.Fatal("ENROLL_CODE must be 8-128 characters")
		}
		a.SetEnrollCode(code)
		log.Print("enrollment code: on") // never log the code
	}

	// Dashboard login (D4): off unless DASHBOARD_LOGIN=on, so the dashboard keeps working until
	// its login page exists.
	switch os.Getenv("DASHBOARD_LOGIN") {
	case "", "off":
	case "on":
		users, err := auth.ParseUsers(os.Getenv("DASHBOARD_USERS"))
		if err != nil {
			log.Fatal(err)
		}
		a.Auth = auth.New(users)
		log.Printf("dashboard login: on (%d users), employees shown as pseudonyms", len(users))
	default:
		log.Fatal("DASHBOARD_LOGIN must be on or off")
	}
	// GDPR issue #5: a real deployment (no demo seed) is told at startup what it leaves open.
	for _, w := range privacy.DeploymentWarnings(privacy.Deployment{
		SeedDemo:  os.Getenv("SEED_DEMO") == "true",
		LoginOn:   a.Auth != nil,
		EnrollOn:  os.Getenv("ENROLL_CODE") != "",
		HashKey:   hk,
		WebhookOn: a.Webhook != nil,
	}) {
		log.Printf("WARNING (privacy): %s", w)
	}
	// Silent sensors, every minute; their alerts go to the webhook like ingest's.
	go jobs.EveryMinute(ctx, pool, func(alerts []webhook.Alert) {
		if a.Webhook != nil {
			a.Webhook.Send(alerts)
		}
	})

	log.Printf("listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, a.Routes()))
}
