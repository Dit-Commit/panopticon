package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/Dit-Commit/panopticon/server/internal/policy"
	"github.com/Dit-Commit/panopticon/server/internal/privacy"
	"github.com/Dit-Commit/panopticon/server/internal/scoring"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- employees

// employee is dashboard.schema.json#/$defs/employee.
type employee struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Email       *string `json:"email"` // null when pseudonymized
	Department  string  `json:"department"`
	OSUsername  *string `json:"os_username"` // null when pseudonymized
	RiskScore   int     `json:"risk_score"`
	DeviceCount int     `json:"device_count"`
	LastEventAt *string `json:"last_event_at"`
}

func (a *API) queryEmployees(ctx context.Context, where string, args []any) ([]employee, error) {
	subDemo := ""
	if !a.showDemo(ctx) {
		subDemo = " AND NOT is_demo"
	}
	rows, err := a.DB.Query(ctx, `
		SELECT emp.id::text, emp.name, emp.email, emp.department, emp.os_username, emp.risk_score,
		       (SELECT count(*) FROM agents WHERE employee_id = emp.id`+subDemo+`),
		       (SELECT max(occurred_at) FROM events WHERE employee_id = emp.id`+subDemo+`)
		FROM employees emp `+where+` ORDER BY emp.risk_score DESC, emp.name`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []employee{}
	for rows.Next() {
		var e employee
		var last *time.Time
		if err := rows.Scan(&e.ID, &e.Name, &e.Email, &e.Department, &e.OSUsername, &e.RiskScore,
			&e.DeviceCount, &last); err != nil {
			return nil, err
		}
		if last != nil {
			s := formatTime(*last)
			e.LastEventAt = &s
		}
		if a.pseudonymous(ctx) {
			e.Name = privacy.Pseudonym(a.HashKey, e.ID)
			e.Email, e.OSUsername = nil, nil
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ListEmployees is GET /api/employees?department=&q=, highest risk first.
func (a *API) ListEmployees(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var args dashboard.Args
	where := "WHERE TRUE"
	if !a.showDemo(r.Context()) {
		where += " AND NOT emp.is_demo"
	}
	if d := q.Get("department"); d != "" {
		where += " AND emp.department = " + args.Add(d)
	}
	search := strings.TrimSpace(q.Get("q"))
	pseudo := a.pseudonymous(r.Context())
	if search != "" && !pseudo {
		p := args.Add("%" + dashboard.EscapeLike(search) + "%")
		where += " AND (" + dashboard.Contains("emp.name", p) + " OR " + dashboard.Contains("emp.email", p) + " OR " +
			dashboard.Contains("emp.os_username", p) + ")"
	}
	list, err := a.queryEmployees(r.Context(), where, args.Values)
	if err != nil {
		log.Printf("employees: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	// With pseudonyms, search matches the pseudonym only: matching the real name would tell who
	// is behind "emp-3f2a".
	if search != "" && pseudo {
		kept := []employee{}
		for _, e := range list {
			if strings.Contains(e.Name, strings.ToLower(search)) {
				kept = append(kept, e)
			}
		}
		list = kept
	}
	writeJSON(w, http.StatusOK, list)
}

// employeeDetail is dashboard.schema.json#/$defs/employee_detail.
type employeeDetail struct {
	employee
	Agents          []endpoint       `json:"agents"`
	RecentEvents    []storedEvent    `json:"recent_events"`
	EffectivePolicy policy.Effective `json:"effective_policy"`
}

// GetEmployee is GET /api/employees/{employee_id}: devices, newest 20 events, effective policy.
func (a *API) GetEmployee(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "employee_id")
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "employee not found")
		return
	}
	ctx := r.Context()
	list, err := a.queryEmployees(ctx, "WHERE emp.id = $1::uuid", []any{id})
	if err == nil && len(list) == 0 {
		err = errNotFound
	}
	var d employeeDetail
	if err == nil {
		d.employee = list[0]
		d.Agents, err = a.endpoints(ctx, id)
	}
	if err == nil {
		d.RecentEvents, err = a.queryStoredEvents(ctx, "WHERE e.employee_id = $1::uuid"+eventOrder+" LIMIT 20", []any{id})
	}
	if err == nil {
		d.EffectivePolicy, err = a.effectivePolicy(ctx, &id)
	}
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusNotFound, "employee not found")
		return
	}
	if err != nil {
		log.Printf("employees: get: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, d)
}

type department struct {
	Name          string `json:"name"`
	EmployeeCount int    `json:"employee_count"`
}

// ListDepartments is GET /api/departments, for the policy scope picker.
func (a *API) ListDepartments(w http.ResponseWriter, r *http.Request) {
	where := ""
	if !a.showDemo(r.Context()) {
		where = "WHERE NOT is_demo "
	}
	rows, err := a.DB.Query(r.Context(),
		`SELECT department, count(*) FROM employees `+where+`GROUP BY department ORDER BY department`)
	if err != nil {
		log.Printf("departments: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()
	out := []department{}
	for rows.Next() {
		var d department
		if err := rows.Scan(&d.Name, &d.EmployeeCount); err != nil {
			log.Printf("departments: scan: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		out = append(out, d)
	}
	writeJSON(w, http.StatusOK, out)
}

// ---------------------------------------------------------------- AI tools

// aiTool is dashboard.schema.json#/$defs/ai_tool.
type aiTool struct {
	Name          string                 `json:"name"`
	Domains       []string               `json:"domains"`
	RiskRating    string                 `json:"risk_rating"`
	Sanctioned    bool                   `json:"sanctioned"`
	TrainsOnData  *bool                  `json:"trains_on_data"`
	DataRegion    *string                `json:"data_region"`
	RetentionDays *int                   `json:"retention_days"`
	RatingReasons []scoring.RatingReason `json:"rating_reasons"`
	FirstSeen     *string                `json:"first_seen"`
	Events30d     int                    `json:"events_30d"`
	Users30d      int                    `json:"users_30d"`
	InCatalog     bool                   `json:"in_catalog"`
}

func (a *API) queryTools(ctx context.Context, where string, args ...any) ([]aiTool, error) {
	evDemo := ""
	if !a.showDemo(ctx) {
		evDemo = " AND NOT is_demo"
		if where == "" {
			where = "WHERE NOT t.is_demo"
		}
	}
	rows, err := a.DB.Query(ctx, `
		SELECT t.name, t.domains, t.sanctioned, t.trains_on_data, t.data_region, t.retention_days,
		       (SELECT min(occurred_at) FROM events WHERE ai_tool = t.name`+evDemo+`),
		       (SELECT count(*) FROM events WHERE ai_tool = t.name AND occurred_at > now() - interval '30 days'`+evDemo+`) AS n,
		       (SELECT count(DISTINCT employee_id) FROM events
		         WHERE ai_tool = t.name AND occurred_at > now() - interval '30 days'`+evDemo+`)
		FROM ai_tools t `+where+` ORDER BY n DESC, t.name`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []aiTool{}
	for rows.Next() {
		var t aiTool
		var first *time.Time
		if err := rows.Scan(&t.Name, &t.Domains, &t.Sanctioned, &t.TrainsOnData, &t.DataRegion, &t.RetentionDays,
			&first, &t.Events30d, &t.Users30d); err != nil {
			return nil, err
		}
		t.InCatalog = true
		// Computed from the attributes on every read, so the rating and its reasons always agree.
		t.RiskRating, t.RatingReasons = scoring.RateTool(scoring.ToolAttrs{
			TrainsOnData: t.TrainsOnData, DataRegion: t.DataRegion, RetentionDays: t.RetentionDays})
		if first != nil {
			s := formatTime(*first)
			t.FirstSeen = &s
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// shadowTools are the tools sensors reported that match no catalog tool, by name or by domain
// (the same rule as scoring.Lookup): shadow AI. Nothing is known about them, so they rate like
// a tool with every attribute unknown.
func (a *API) shadowTools(ctx context.Context) ([]aiTool, error) {
	evDemo := ""
	if !a.showDemo(ctx) {
		evDemo = " AND NOT e.is_demo"
	}
	rows, err := a.DB.Query(ctx, `
		SELECT e.ai_tool,
		       coalesce(array_agg(DISTINCT e.domain) FILTER (WHERE e.domain IS NOT NULL), '{}'),
		       min(e.occurred_at),
		       count(*) FILTER (WHERE e.occurred_at > now() - interval '30 days') AS n,
		       count(DISTINCT e.employee_id) FILTER (WHERE e.occurred_at > now() - interval '30 days')
		FROM events e
		WHERE e.ai_tool IS NOT NULL`+evDemo+`
		  AND NOT EXISTS (SELECT 1 FROM ai_tools t WHERE t.name = e.ai_tool)
		  AND NOT EXISTS (SELECT 1 FROM ai_tools t, unnest(t.domains) d
		                  WHERE e.domain = d OR e.domain LIKE '%.' || d)
		GROUP BY e.ai_tool`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []aiTool{}
	for rows.Next() {
		var t aiTool
		var first time.Time
		if err := rows.Scan(&t.Name, &t.Domains, &first, &t.Events30d, &t.Users30d); err != nil {
			return nil, err
		}
		s := formatTime(first)
		t.FirstSeen = &s
		t.RiskRating, t.RatingReasons = scoring.RateTool(scoring.ToolAttrs{})
		out = append(out, t)
	}
	return out, rows.Err()
}

// ListAITools is GET /api/ai-tools: the catalog plus shadow AI, busiest first.
func (a *API) ListAITools(w http.ResponseWriter, r *http.Request) {
	list, err := a.queryTools(r.Context(), "")
	if err == nil {
		var shadow []aiTool
		if shadow, err = a.shadowTools(r.Context()); err == nil {
			list = append(list, shadow...)
			sort.SliceStable(list, func(i, j int) bool {
				if list[i].Events30d != list[j].Events30d {
					return list[i].Events30d > list[j].Events30d
				}
				return list[i].Name < list[j].Name
			})
		}
	}
	if err != nil {
		log.Printf("ai-tools: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// UpdateAITool is PATCH /api/ai-tools/{name}. Attributes (and so the rating), sanctioned flag
// and domains all change what sensors get or how events score, so the change also gives the
// default policy a new version in the same transaction, and every sensor re-pulls.
// The stored risk_rating is recomputed from the attributes here: ingest scores with it.
func (a *API) UpdateAITool(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if decoded, err := url.PathUnescape(name); err == nil {
		name = decoded // chi hands over the raw segment when the path had escapes like %2F
	}
	var req contract.AIToolUpdateRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	err := pgx.BeginFunc(ctx, a.DB, func(tx pgx.Tx) error {
		var attrs scoring.ToolAttrs
		err := tx.QueryRow(ctx, `
			UPDATE ai_tools SET sanctioned     = coalesce($2, sanctioned),
			                    domains        = coalesce($3, domains),
			                    trains_on_data = CASE WHEN $4 THEN $5 ELSE trains_on_data END,
			                    data_region    = CASE WHEN $6 THEN $7 ELSE data_region END,
			                    retention_days = CASE WHEN $8 THEN $9 ELSE retention_days END
			WHERE name = $1
			RETURNING trains_on_data, data_region, retention_days`,
			name, req.Sanctioned, req.Domains,
			req.TrainsOnData.Set, req.TrainsOnData.Value, req.DataRegion.Set, req.DataRegion.Value,
			req.RetentionDays.Set, req.RetentionDays.Value,
		).Scan(&attrs.TrainsOnData, &attrs.DataRegion, &attrs.RetentionDays)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		rating, _ := scoring.RateTool(attrs)
		if _, err := tx.Exec(ctx, `UPDATE ai_tools SET risk_rating = $2 WHERE name = $1`, name, rating); err != nil {
			return err
		}
		return bumpDefaultVersion(ctx, tx)
	})
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusNotFound, "no AI tool named "+name)
		return
	}
	if err != nil {
		log.Printf("ai-tools: update: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	list, err := a.queryTools(ctx, "WHERE t.name = $1", name)
	if err != nil || len(list) == 0 {
		log.Printf("ai-tools: reload: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, list[0])
}
