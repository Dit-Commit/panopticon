package api

import (
	"context"
	"log"
	"net/http"

	"github.com/Dit-Commit/panopticon/server/internal/policy"
)

// SensorPolicy is GET /api/agents/{agent_id}/policy: the effective policy for the sensor's
// employee. It also records the version served, which the Endpoints page shows.
func (a *API) SensorPolicy(w http.ResponseWriter, r *http.Request) {
	s := sensorFrom(r.Context())
	eff, err := a.effectivePolicy(r.Context(), s.EmployeeID)
	if err != nil {
		log.Printf("policy: resolve: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if _, err := a.DB.Exec(r.Context(),
		`UPDATE agents SET policy_version = $2 WHERE id = $1`, s.ID, eff.PolicyVersion,
	); err != nil {
		log.Printf("policy: record served version: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, eff)
}

// effectivePolicy loads the records that apply to an employee (default, their department,
// their own; nil employee → default only) and the tool catalog, and resolves them.
func (a *API) effectivePolicy(ctx context.Context, employeeID *string) (policy.Effective, error) {
	rows, err := a.DB.Query(ctx, `
		SELECT p.scope, p.version, p.mode, p.fail_mode, p.allowed_ai_tools, p.blocked_ai_tools,
		       p.dlp_categories, p.coach_message, p.approved_alternative, p.allowed_mcp_servers
		FROM policies p
		WHERE p.scope = 'default'
		   OR (p.scope = 'department' AND p.scope_id = (SELECT department FROM employees WHERE id = $1::uuid))
		   OR (p.scope = 'employee'   AND p.scope_id = $1::text)`,
		employeeID)
	if err != nil {
		return policy.Effective{}, err
	}
	defer rows.Close()

	var def policy.Record
	var dept, emp *policy.Record
	for rows.Next() {
		var scope string
		var rec policy.Record
		if err := rows.Scan(&scope, &rec.Version, &rec.Mode, &rec.FailMode, &rec.AllowedAITools,
			&rec.BlockedAITools, &rec.DLPCategories, &rec.CoachMessage, &rec.ApprovedAlternative,
			&rec.AllowedMCPServers); err != nil {
			return policy.Effective{}, err
		}
		switch scope {
		case "default":
			def = rec
		case "department":
			dept = &rec
		case "employee":
			emp = &rec
		}
	}
	if err := rows.Err(); err != nil {
		return policy.Effective{}, err
	}

	domains := map[string][]string{}
	toolRows, err := a.DB.Query(ctx, `SELECT name, domains FROM ai_tools`)
	if err != nil {
		return policy.Effective{}, err
	}
	defer toolRows.Close()
	for toolRows.Next() {
		var name string
		var d []string
		if err := toolRows.Scan(&name, &d); err != nil {
			return policy.Effective{}, err
		}
		domains[name] = d
	}
	if err := toolRows.Err(); err != nil {
		return policy.Effective{}, err
	}
	return policy.Resolve(def, dept, emp, domains), nil
}
