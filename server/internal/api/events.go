package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/ratelimit"
	"github.com/Dit-Commit/panopticon/server/internal/scoring"
	"github.com/jackc/pgx/v5"
)

const maxBatch = 50

type rejectedEvent struct {
	EventID string `json:"event_id"`
	Error   string `json:"error"`
}

// eventsResp is contract events-batch.schema.json#/$defs/response.
type eventsResp struct {
	Accepted   int             `json:"accepted"`
	Duplicates int             `json:"duplicates"`
	Rejected   []rejectedEvent `json:"rejected"`
}

// IngestEvents is POST /api/events.
//
// A batch that isn't a 1-50 element JSON array is a 400: the sensor drops it. A single event
// that breaks the contract goes into rejected[] and the rest are still stored, so one bad
// event can't sink 49 good ones. Per event: validate → enrich (employee from the token's agent,
// tool from the catalog) → score → INSERT ... ON CONFLICT DO NOTHING (resends are duplicates)
// → alert if high or critical. Everything runs in one transaction per batch.
// Over the agent's rate limit (requests or events), the whole batch gets a 429 + Retry-After.
func (a *API) IngestEvents(w http.ResponseWriter, r *http.Request) {
	s := sensorFrom(r.Context())
	var batch []json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&batch); err != nil {
		writeError(w, http.StatusBadRequest, "body must be a JSON array of events")
		return
	}
	if len(batch) == 0 || len(batch) > maxBatch {
		writeError(w, http.StatusBadRequest, "send 1 to 50 events per batch")
		return
	}
	// Rate limit: one request plus len(batch) events from this agent's buckets. The agent's
	// outbox keeps a batch that gets a 429 and retries it with backoff, so nothing is lost.
	if a.Limit != nil {
		if ok, wait := a.Limit.Allow(s.ID, len(batch), time.Now()); !ok {
			log.Printf("events: agent %s rate limited (%d events)", s.ID, len(batch))
			w.Header().Set("Retry-After", strconv.Itoa(ratelimit.RetryAfterSeconds(wait)))
			writeError(w, http.StatusTooManyRequests, "too many events from this agent; retry later")
			return
		}
	}

	ctx := r.Context()
	resp := eventsResp{Rejected: []rejectedEvent{}}
	tools, err := a.loadCatalog(ctx)
	if err != nil {
		log.Printf("events: load catalog: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	now := time.Now()
	err = pgx.BeginFunc(ctx, a.DB, func(tx pgx.Tx) error {
		for _, raw := range batch {
			e, err := contract.ParseEvent(raw, now)
			if err != nil {
				resp.Rejected = append(resp.Rejected, rejectedEvent{contract.EventIDOf(raw), err.Error()})
				continue
			}
			if *e.AgentID != s.ID {
				resp.Rejected = append(resp.Rejected, rejectedEvent{*e.EventID, "agent_id does not match the token"})
				continue
			}
			inserted, err := insertEvent(ctx, tx, e, s.EmployeeID, tools)
			if err != nil {
				return err
			}
			if inserted {
				resp.Accepted++
			} else {
				resp.Duplicates++
			}
		}
		// Touch: the sensor is alive, and the employee's risk may have changed.
		if _, err := tx.Exec(ctx, `UPDATE agents SET last_seen = now() WHERE id = $1`, s.ID); err != nil {
			return err
		}
		if resp.Accepted > 0 && s.EmployeeID != nil {
			return updateEmployeeRisk(ctx, tx, *s.EmployeeID)
		}
		return nil
	})
	if err != nil {
		log.Printf("events: ingest batch of %d from agent %s: %v", len(batch), s.ID, err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if len(resp.Rejected) > 0 {
		log.Printf("events: agent %s: %d rejected", s.ID, len(resp.Rejected))
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *API) loadCatalog(ctx context.Context) ([]scoring.CatalogTool, error) {
	rows, err := a.DB.Query(ctx, `SELECT name, risk_rating, sanctioned, domains FROM ai_tools`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tools []scoring.CatalogTool
	for rows.Next() {
		var t scoring.CatalogTool
		if err := rows.Scan(&t.Name, &t.Rating, &t.Sanctioned, &t.Domains); err != nil {
			return nil, err
		}
		tools = append(tools, t)
	}
	return tools, rows.Err()
}

// insertEvent scores and stores one event, plus its alert. false = duplicate event_id.
func insertEvent(ctx context.Context, tx pgx.Tx, e *contract.Event, employeeID *string, tools []scoring.CatalogTool) (bool, error) {
	cats := make([]string, 0, len(e.DLPMatches))
	for _, m := range e.DLPMatches {
		cats = append(cats, m.Category)
	}
	risk, severity := scoring.Score(*e.EventType, scoring.ToolPoints(scoring.Lookup(tools, e.AITool, e.Domain)), cats)

	matches := e.DLPMatches
	if matches == nil {
		matches = []contract.DLPMatch{}
	}
	dlpJSON, err := json.Marshal(matches)
	if err != nil {
		return false, err
	}
	upload, err := jsonOrNil(e.Upload)
	if err != nil {
		return false, err
	}
	localAI, err := jsonOrNil(e.LocalAI)
	if err != nil {
		return false, err
	}
	var evidence json.RawMessage
	if e.Evidence != nil {
		if evidence, err = json.Marshal(e.Evidence); err != nil {
			return false, err
		}
	}

	var id string
	err = tx.QueryRow(ctx, `
		INSERT INTO events (event_id, agent_id, employee_id, occurred_at, event_type, ai_tool, domain,
		                    process, action_taken, dlp_matches, redacted_snippet, content_hash,
		                    policy_version, upload, local_ai, process_chain, evidence, severity, risk_score)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
		ON CONFLICT (event_id) DO NOTHING
		RETURNING event_id::text`,
		*e.EventID, *e.AgentID, employeeID, e.Occurred, *e.EventType, e.AITool, e.Domain,
		e.Process, *e.ActionTaken, json.RawMessage(dlpJSON), e.RedactedSnippet, e.ContentHash,
		*e.PolicyVersion, upload, localAI, e.ProcessChain, evidence, severity, risk,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil // already stored: the sensor resent it
	}
	if err != nil {
		return false, err
	}
	if scoring.Alerts(severity) {
		if _, err := tx.Exec(ctx,
			`INSERT INTO alerts (event_id, severity) VALUES ($1, $2)`, id, severity); err != nil {
			return false, err
		}
	}
	return true, nil
}

func jsonOrNil[T any](v *T) (json.RawMessage, error) {
	if v == nil {
		return nil, nil
	}
	return json.Marshal(v)
}

// updateEmployeeRisk recomputes employees.risk_score from the last 30 days of events.
func updateEmployeeRisk(ctx context.Context, tx pgx.Tx, employeeID string) error {
	var maxScore, highOrCritical int
	if err := tx.QueryRow(ctx, `
		SELECT coalesce(max(risk_score), 0),
		       count(*) FILTER (WHERE severity IN ('high', 'critical'))
		FROM events
		WHERE employee_id = $1 AND occurred_at > now() - interval '30 days'`,
		employeeID,
	).Scan(&maxScore, &highOrCritical); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE employees SET risk_score = $2 WHERE id = $1`,
		employeeID, scoring.EmployeeRisk(maxScore, highOrCritical))
	return err
}
