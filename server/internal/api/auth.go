package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// sensor is the agents row a bearer token belongs to.
type sensor struct {
	ID         string
	EmployeeID *string
	IsDemo     bool
}

type ctxKey struct{}

func sensorFrom(ctx context.Context) sensor {
	return ctx.Value(ctxKey{}).(sensor)
}

// SensorAuth checks "Authorization: Bearer <token>" against agents.token_hash.
//
// The database stores only SHA-256(token), so we hash what the client sent and look the hash
// up through the unique index. A timing difference in that lookup tells an attacker about
// hashes, not tokens, and finding a token for a given hash means breaking SHA-256, so no
// separate constant-time compare is needed. Every failure is a 401, which tells the sensor
// to register again (contract: components/responses/Unauthorized).
func (a *API) SensorAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || token == "" {
			writeError(w, http.StatusUnauthorized, "missing bearer token")
			return
		}
		sum := sha256.Sum256([]byte(token))
		var s sensor
		err := a.DB.QueryRow(r.Context(),
			`SELECT id::text, employee_id::text, is_demo FROM agents WHERE token_hash = $1`,
			hex.EncodeToString(sum[:]),
		).Scan(&s.ID, &s.EmployeeID, &s.IsDemo)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusUnauthorized, "unknown token")
			return
		}
		if err != nil {
			log.Printf("auth: lookup token: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		// Routes with {agent_id}: a token only speaks for its own agent. The contract only
		// defines 401 for these routes, so a mismatch is a 401 too.
		if id := chi.URLParam(r, "agent_id"); id != "" && id != s.ID {
			writeError(w, http.StatusUnauthorized, "token does not belong to this agent")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, s)))
	})
}
