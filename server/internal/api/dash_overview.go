package api

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
)

// ---------------------------------------------------------------- overview

type topTool struct {
	AITool     string `json:"ai_tool"`
	Count      int    `json:"count"`
	Sanctioned *bool  `json:"sanctioned"`
}

// overviewResp is dashboard.schema.json#/$defs/overview.
type overviewResp struct {
	GeneratedAt   string    `json:"generated_at"`
	ActiveAgents  int       `json:"active_agents"`
	TotalAgents   int       `json:"total_agents"`
	EventsToday   int       `json:"events_today"`
	BlockedToday  int       `json:"blocked_today"`
	RedactedToday int       `json:"redacted_today"`
	HighRiskToday int       `json:"high_risk_today"`
	OpenAlerts    int       `json:"open_alerts"`
	TopAITools    []topTool `json:"top_ai_tools"`
}

// Overview is GET /api/overview. "Today" starts at 00:00 Europe/Athens (D8); active sensors
// sent anything in the last 90 s; top tools count the last 7 days.
func (a *API) Overview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	now := time.Now()
	resp := overviewResp{GeneratedAt: formatTime(now), TopAITools: []topTool{}}
	demoFilter := ""
	agentFilter := ""
	alertFilter := ""
	if !a.showDemo(ctx) {
		demoFilter = " AND NOT is_demo"
		agentFilter = " AND NOT is_demo"
		alertFilter = " AND EXISTS (SELECT 1 FROM events e2 WHERE e2.event_id = alerts.event_id AND NOT e2.is_demo)"
	}
	err := a.DB.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM agents WHERE last_seen > $2`+agentFilter+`),
			(SELECT count(*) FROM agents WHERE TRUE`+agentFilter+`),
			count(*),
			count(*) FILTER (WHERE action_taken = 'blocked'),
			count(*) FILTER (WHERE action_taken = 'redacted'),
			count(*) FILTER (WHERE severity IN ('high', 'critical')),
			(SELECT count(*) FROM alerts WHERE status = 'new'`+alertFilter+`)
		FROM events WHERE occurred_at >= $1`+demoFilter,
		dashboard.StartOfToday(now), now.Add(-dashboard.OnlineWindow),
	).Scan(&resp.ActiveAgents, &resp.TotalAgents, &resp.EventsToday, &resp.BlockedToday,
		&resp.RedactedToday, &resp.HighRiskToday, &resp.OpenAlerts)
	if err != nil {
		log.Printf("overview: counts: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	evDemo := ""
	if !a.showDemo(ctx) {
		evDemo = " AND NOT e.is_demo"
	}
	rows, err := a.DB.Query(ctx, `
		SELECT e.ai_tool, count(*) AS n, t.sanctioned
		FROM events e LEFT JOIN ai_tools t ON t.name = e.ai_tool
		WHERE e.occurred_at >= $1 AND e.ai_tool IS NOT NULL`+evDemo+`
		GROUP BY e.ai_tool, t.sanctioned
		ORDER BY n DESC, e.ai_tool LIMIT 5`, now.Add(-dashboard.DefaultRange))
	if err != nil {
		log.Printf("overview: top tools: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var t topTool
		if err := rows.Scan(&t.AITool, &t.Count, &t.Sanctioned); err != nil {
			log.Printf("overview: scan: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		resp.TopAITools = append(resp.TopAITools, t)
	}
	writeJSON(w, http.StatusOK, resp)
}

// ---------------------------------------------------------------- endpoints

// endpoint is dashboard.schema.json#/$defs/endpoint.
type endpoint struct {
	ID            string  `json:"id"`
	Kind          string  `json:"kind"`
	Browser       *string `json:"browser"`
	Hostname      string  `json:"hostname"`
	OS            string  `json:"os"`
	OSVersion     string  `json:"os_version"`
	AgentVersion  string  `json:"agent_version"`
	EmployeeID    *string `json:"employee_id"`
	EmployeeName  *string `json:"employee_name"`
	LastSeen      *string `json:"last_seen"`
	Status        string  `json:"status"`
	Detail        *string `json:"detail"`
	PolicyVersion *int64  `json:"policy_version"`
}

// endpoints lists sensors, optionally for one employee, with online/degraded/offline worked out.
func (a *API) endpoints(ctx context.Context, employeeID string) ([]endpoint, error) {
	sql := `
		SELECT a.id::text, a.kind, a.browser, a.hostname, a.os, a.os_version, a.agent_version,
		       a.employee_id::text, emp.name, a.last_seen, a.status, a.detail, a.policy_version,
		       a.demo_status IS NOT NULL
		FROM agents a LEFT JOIN employees emp ON emp.id = a.employee_id`
	var args []any
	where := " WHERE TRUE"
	if employeeID != "" {
		where += " AND a.employee_id = $1::uuid"
		args = append(args, employeeID)
	}
	if !a.showDemo(ctx) {
		where += " AND NOT a.is_demo"
	}
	rows, err := a.DB.Query(ctx, sql+where+` ORDER BY a.hostname, a.kind`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now()
	out := []endpoint{}
	for rows.Next() {
		var e endpoint
		var lastSeen *time.Time
		var status string
		var demo bool
		if err := rows.Scan(&e.ID, &e.Kind, &e.Browser, &e.Hostname, &e.OS, &e.OSVersion, &e.AgentVersion,
			&e.EmployeeID, &e.EmployeeName, &lastSeen, &status, &e.Detail, &e.PolicyVersion, &demo); err != nil {
			return nil, err
		}
		e.EmployeeName = a.pseudoName(ctx, e.EmployeeID, e.EmployeeName)
		e.Status = dashboard.EndpointStatus(lastSeen, status, now)
		if lastSeen != nil {
			s := formatTime(*lastSeen)
			e.LastSeen = &s
		}
		if e.Status != "degraded" && !demo {
			e.Detail = nil // a reason only means something while the sensor is degraded
		} // demo seed rows always show their label ("demo seed: status simulated")
		out = append(out, e)
	}
	return out, rows.Err()
}

// ListAgents is GET /api/agents?kind=&status=.
func (a *API) ListAgents(w http.ResponseWriter, r *http.Request) {
	kind, status := r.URL.Query().Get("kind"), r.URL.Query().Get("status")
	if kind != "" && !contract.IsSensorKind(kind) {
		writeError(w, http.StatusBadRequest, "kind must be agent, extension, demo or edr")
		return
	}
	if status != "" && status != "online" && status != "degraded" && status != "offline" {
		writeError(w, http.StatusBadRequest, "status must be online, degraded or offline")
		return
	}
	all, err := a.endpoints(r.Context(), "")
	if err != nil {
		log.Printf("agents: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	out := []endpoint{}
	for _, e := range all {
		if (kind == "" || e.Kind == kind) && (status == "" || e.Status == status) {
			out = append(out, e)
		}
	}
	writeJSON(w, http.StatusOK, out)
}
