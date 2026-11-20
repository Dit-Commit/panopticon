package api

import (
	"context"
	"errors"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5"
)

type demoModeResp struct {
	ShowDemo bool `json:"show_demo"`
}

type demoModeReq struct {
	ShowDemo *bool `json:"show_demo"`
}

// showDemo returns whether demo/sample-organisation data should be included in dashboard queries.
// Cached in memory and lazily loaded from app_settings; defaults to true.
func (a *API) showDemo(ctx context.Context) bool {
	a.demoMu.RLock()
	if a.demoLoaded {
		v := a.demoOn
		a.demoMu.RUnlock()
		return v
	}
	a.demoMu.RUnlock()

	val := true
	var raw string
	err := a.DB.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = 'show_demo'`).Scan(&raw)
	if err == nil {
		val = raw != "false"
	} else if !errors.Is(err, pgx.ErrNoRows) {
		log.Printf("demo-mode: load: %v", err)
		return true
	}

	a.demoMu.Lock()
	if !a.demoLoaded {
		a.demoOn = val
		a.demoLoaded = true
	}
	v := a.demoOn
	a.demoMu.Unlock()
	return v
}

// GetDemoMode is GET /api/demo-mode.
func (a *API) GetDemoMode(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, demoModeResp{ShowDemo: a.showDemo(r.Context())})
}

// SetDemoMode is PUT /api/demo-mode: persists show_demo in app_settings and updates the in-memory flag.
func (a *API) SetDemoMode(w http.ResponseWriter, r *http.Request) {
	var req demoModeReq
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if req.ShowDemo == nil {
		writeError(w, http.StatusBadRequest, "show_demo boolean is required")
		return
	}
	str := "false"
	if *req.ShowDemo {
		str = "true"
	}
	if _, err := a.DB.Exec(r.Context(), `
		INSERT INTO app_settings (key, value) VALUES ('show_demo', $1)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, str); err != nil {
		log.Printf("demo-mode: save: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	a.demoMu.Lock()
	a.demoOn = *req.ShowDemo
	a.demoLoaded = true
	a.demoMu.Unlock()
	writeJSON(w, http.StatusOK, demoModeResp{ShowDemo: *req.ShowDemo})
}
