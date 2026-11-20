// Package api holds the HTTP handlers: the sensor API (register, heartbeat, events, policy)
// and the dashboard API. Shapes come from contract/.
package api

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/auth"
	"github.com/Dit-Commit/panopticon/server/internal/ratelimit"
	"github.com/Dit-Commit/panopticon/server/internal/webhook"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

type API struct {
	DB      *pgxpool.Pool
	HashKey string // per-deployment HMAC key handed to sensors at register; never stored in the DB
	Version string
	Limit   *ratelimit.Limiter // per-agent cap on POST /api/events; nil = no limit
	Webhook *webhook.Sender    // new high/critical alerts go here; nil = ALERT_WEBHOOK_URL unset
	Auth    *auth.Auth         // dashboard login (D4); nil = DASHBOARD_LOGIN off

	// enrollCode (D3): when set, register needs it. Set through SetEnrollCode.
	enrollCode     string
	enrollFailures *ratelimit.Attempts

	// Live runtime toggle for hiding sample-org & demo-sensor data (app_settings.show_demo).
	demoMu     sync.RWMutex
	demoLoaded bool
	demoOn     bool
}

// SetEnrollCode turns on the enrollment check (D3) with code ("" = off).
func (a *API) SetEnrollCode(code string) {
	a.enrollCode = code
	a.enrollFailures = ratelimit.NewAttempts()
}

// maxBody caps sensor request bodies. 50 events with 160-character snippets fit easily.
const maxBody = 1 << 20

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// decodeStrict reads one JSON value and rejects unknown fields (contract rule 3).
func decodeStrict(w http.ResponseWriter, r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// formatTime writes a timestamp the way the contract wants it: UTC, seconds, Z.
func formatTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05Z")
}

type healthResp struct {
	Status  string `json:"status"` // ok | degraded
	DB      string `json:"db"`     // ok | down
	Version string `json:"version"`
}

// Health is GET /api/health. 503 when the database doesn't answer, so a healthcheck can use -f.
func (a *API) Health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := a.DB.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, healthResp{"degraded", "down", a.Version})
		return
	}
	writeJSON(w, http.StatusOK, healthResp{"ok", "ok", a.Version})
}

// Routes builds the HTTP router. main and the handler tests both use it.
func (a *API) Routes() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Logger, middleware.Recoverer) // Logger logs method, path, status: no bodies

	r.Get("/api/health", a.Health)
	r.Post("/api/agents/register", a.Register)

	// sensor API: bearer token from register. Group middleware runs after routing, so
	// SensorAuth can read {agent_id}.
	r.Group(func(r chi.Router) {
		r.Use(a.SensorAuth)
		r.Post("/api/agents/{agent_id}/heartbeat", a.Heartbeat)
		r.Get("/api/agents/{agent_id}/policy", a.SensorPolicy)
		r.Post("/api/events", a.IngestEvents)
	})

	// dashboard login (D4): open routes; Session itself answers 401 when login is on and nobody is signed in
	r.Post("/api/login", a.Login)
	r.Post("/api/logout", a.Logout)
	r.Get("/api/session", a.Session)

	// dashboard API: behind DashboardAuth, which lets everything through while login is off
	r.Group(func(r chi.Router) {
		r.Use(a.DashboardAuth)
		a.dashboardRoutes(r)
	})
	return r
}

func (a *API) dashboardRoutes(r chi.Router) {
	r.Get("/api/overview", a.Overview)
	r.Get("/api/events", a.ListEvents)
	r.Get("/api/events/{event_id}", a.GetEvent)
	r.Get("/api/export/events.csv", a.ExportEvents)
	r.Get("/api/alerts", a.ListAlerts)
	r.Patch("/api/alerts/{alert_id}", a.UpdateAlert)
	r.Get("/api/agents", a.ListAgents)
	r.Get("/api/policies", a.ListPolicies)
	r.Post("/api/policies", a.CreatePolicy)
	r.Put("/api/policies/{policy_id}", a.UpdatePolicy)
	r.Delete("/api/policies/{policy_id}", a.DeletePolicy)
	r.Get("/api/employees", a.ListEmployees)
	r.Get("/api/employees/{employee_id}", a.GetEmployee)
	r.Get("/api/departments", a.ListDepartments)
	r.Get("/api/ai-tools", a.ListAITools)
	r.Patch("/api/ai-tools/{name}", a.UpdateAITool)
	r.Get("/api/analytics/timeseries", a.Timeseries)
	r.Get("/api/analytics/breakdown", a.Breakdown)
	r.Post("/api/employees/{employee_id}/reveal", a.RevealEmployee)
	r.Get("/api/mcp-servers", a.ListMCPServers)
	r.Get("/api/demo-mode", a.GetDemoMode)
	r.Put("/api/demo-mode", a.SetDemoMode)
}
