// Package api holds the HTTP handlers: the sensor API (register, heartbeat, events, policy)
// and the dashboard API. Shapes come from contract/.
package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type API struct {
	DB      *pgxpool.Pool
	HashKey string // per-deployment HMAC key handed to sensors at register; never stored in the DB
	Version string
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
