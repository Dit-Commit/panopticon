package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// policyRecord is policy.schema.json#/$defs/record.
type policyRecord struct {
	ID                  string    `json:"id"`
	Scope               string    `json:"scope"`
	ScopeID             *string   `json:"scope_id"`
	ScopeName           string    `json:"scope_name"`
	Version             int64     `json:"version"`
	UpdatedAt           string    `json:"updated_at"`
	Mode                *string   `json:"mode"`
	FailMode            *string   `json:"fail_mode"`
	AllowedAITools      *[]string `json:"allowed_ai_tools"`
	BlockedAITools      *[]string `json:"blocked_ai_tools"`
	DLPCategories       *[]string `json:"dlp_categories"`
	CoachMessage        *string   `json:"coach_message"`
	ApprovedAlternative *string   `json:"approved_alternative"`
	AllowedMCPServers   *[]string `json:"allowed_mcp_servers"`
}

const policyCols = `
	p.id::text, p.scope, p.scope_id,
	CASE p.scope WHEN 'default' THEN 'Everyone'
	             WHEN 'department' THEN p.scope_id
	             ELSE coalesce((SELECT name FROM employees WHERE id::text = p.scope_id), p.scope_id) END,
	p.version, p.updated_at, p.mode, p.fail_mode, p.allowed_ai_tools, p.blocked_ai_tools,
	p.dlp_categories, p.coach_message, p.approved_alternative, p.allowed_mcp_servers`

func (a *API) queryPolicies(ctx context.Context, where string, args ...any) ([]policyRecord, error) {
	rows, err := a.DB.Query(ctx, `SELECT `+policyCols+` FROM policies p `+where+`
		ORDER BY CASE p.scope WHEN 'default' THEN 0 WHEN 'department' THEN 1 ELSE 2 END, 4`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []policyRecord{}
	for rows.Next() {
		var p policyRecord
		var updated time.Time
		var allowed, blocked, dlp, mcp []string
		if err := rows.Scan(&p.ID, &p.Scope, &p.ScopeID, &p.ScopeName, &p.Version, &updated, &p.Mode,
			&p.FailMode, &allowed, &blocked, &dlp, &p.CoachMessage, &p.ApprovedAlternative, &mcp); err != nil {
			return nil, err
		}
		p.AllowedMCPServers = listOrNil(mcp)
		p.UpdatedAt = formatTime(updated)
		// nil slice = NULL = inherit; keep it null in JSON, but an empty list stays []
		p.AllowedAITools, p.BlockedAITools, p.DLPCategories = listOrNil(allowed), listOrNil(blocked), listOrNil(dlp)
		out = append(out, p)
	}
	return out, rows.Err()
}

func listOrNil(s []string) *[]string {
	if s == nil {
		return nil
	}
	return &s
}

func (a *API) onePolicy(ctx context.Context, id string) (policyRecord, error) {
	list, err := a.queryPolicies(ctx, "WHERE p.id = $1::uuid", id)
	if err != nil {
		return policyRecord{}, err
	}
	if len(list) == 0 {
		return policyRecord{}, errNotFound
	}
	return list[0], nil
}

// ListPolicies is GET /api/policies: default first, then departments, then employees.
func (a *API) ListPolicies(w http.ResponseWriter, r *http.Request) {
	list, err := a.queryPolicies(r.Context(), "")
	if err != nil {
		log.Printf("policies: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// CreatePolicy is POST /api/policies: an override for a department or an employee that exists.
// A second override for the same scope is a 409.
func (a *API) CreatePolicy(w http.ResponseWriter, r *http.Request) {
	var req contract.PolicyCreateRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	var exists bool
	check := `SELECT EXISTS (SELECT 1 FROM employees WHERE department = $1)`
	if req.Scope == "employee" {
		check = `SELECT EXISTS (SELECT 1 FROM employees WHERE id = $1::uuid)`
	}
	if err := a.DB.QueryRow(ctx, check, req.ScopeID).Scan(&exists); err != nil {
		log.Printf("policies: create: check scope: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if !exists {
		writeError(w, http.StatusBadRequest, "no "+req.Scope+" "+req.ScopeID)
		return
	}
	var id string
	err := a.DB.QueryRow(ctx, `
		INSERT INTO policies (scope, scope_id, mode, fail_mode, allowed_ai_tools, blocked_ai_tools,
		                      dlp_categories, coach_message, approved_alternative, allowed_mcp_servers)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text`,
		req.Scope, req.ScopeID, req.Mode.Value, req.FailMode.Value, req.AllowedAITools.Value,
		req.BlockedAITools.Value, req.DLPCategories.Value, req.CoachMessage.Value, req.ApprovedAlternative.Value,
		req.AllowedMCPServers.Value,
	).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" { // unique_violation: policies_one_per_scope
		writeError(w, http.StatusConflict, "an override for this "+req.Scope+" already exists; edit it instead")
		return
	}
	if err != nil {
		log.Printf("policies: create: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	p, err := a.onePolicy(ctx, id)
	if err != nil {
		log.Printf("policies: create: reload: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

// UpdatePolicy is PUT /api/policies/{policy_id}. The save takes the next global version, so
// every sensor the policy applies to re-pulls. expected_version guards against two people
// editing at once: a mismatch is a 409 and nothing changes.
func (a *API) UpdatePolicy(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "policy_id")
	var req contract.PolicyUpdateRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "policy not found")
		return
	}
	current, err := a.onePolicy(ctx, id)
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusNotFound, "policy not found")
		return
	}
	if err != nil {
		log.Printf("policies: update: load: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if current.Scope == "default" {
		if field := req.MissingForDefault(); field != "" {
			writeError(w, http.StatusBadRequest, "the default policy can't inherit: "+field+" needs a value")
			return
		}
		if req.AllowedMCPServers.Set && req.AllowedMCPServers.Value == nil {
			writeError(w, http.StatusBadRequest, "the default policy can't inherit: allowed_mcp_servers needs a list ([] for none)")
			return
		}
	}
	tag, err := a.DB.Exec(ctx, `
		UPDATE policies SET mode = $3, fail_mode = $4, allowed_ai_tools = $5, blocked_ai_tools = $6,
			dlp_categories = $7, coach_message = $8,
			approved_alternative = CASE WHEN $9 THEN $10 ELSE approved_alternative END,
			allowed_mcp_servers = CASE WHEN $11 THEN $12::text[] ELSE allowed_mcp_servers END,
			version = nextval('policy_version_seq'), updated_at = now()
		WHERE id = $1::uuid AND version = $2`,
		id, *req.ExpectedVersion, req.Mode.Value, req.FailMode.Value, req.AllowedAITools.Value,
		req.BlockedAITools.Value, req.DLPCategories.Value, req.CoachMessage.Value,
		req.ApprovedAlternative.Set, req.ApprovedAlternative.Value,
		req.AllowedMCPServers.Set, req.AllowedMCPServers.Value)
	if err != nil {
		log.Printf("policies: update: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "someone else changed this policy; reload it and try again")
		return
	}
	p, err := a.onePolicy(ctx, id)
	if err != nil {
		log.Printf("policies: update: reload: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// DeletePolicy is DELETE /api/policies/{policy_id}. The default policy can't be deleted (409).
//
// Deleting an override would leave its sensors with a LOWER effective version than the one they
// cached, and sensors only re-pull when the version goes up. So the delete also gives the
// default policy a new version, in the same transaction, and everyone re-pulls.
func (a *API) DeletePolicy(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "policy_id")
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "policy not found")
		return
	}
	var scope string
	err := pgx.BeginFunc(r.Context(), a.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(), `SELECT scope FROM policies WHERE id = $1::uuid`, id).Scan(&scope); err != nil {
			return err
		}
		if scope == "default" {
			return nil
		}
		if _, err := tx.Exec(r.Context(), `DELETE FROM policies WHERE id = $1::uuid`, id); err != nil {
			return err
		}
		return bumpDefaultVersion(r.Context(), tx)
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, http.StatusNotFound, "policy not found")
	case err != nil:
		log.Printf("policies: delete: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
	case scope == "default":
		writeError(w, http.StatusConflict, "the default policy can't be deleted")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// bumpDefaultVersion gives the default policy the next version, so every sensor re-pulls.
// Used when something that isn't a policy save changes what sensors get (a deleted override,
// a tool's domains or rating). updated_at stays: the default's own fields didn't change.
func bumpDefaultVersion(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `UPDATE policies SET version = nextval('policy_version_seq') WHERE scope = 'default'`)
	return err
}
