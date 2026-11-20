package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// alert is dashboard.schema.json#/$defs/alert, with its event embedded.
type alert struct {
	ID         string      `json:"id"`
	Status     string      `json:"status"`
	Severity   string      `json:"severity"`
	CreatedAt  string      `json:"created_at"`
	ReviewedBy *string     `json:"reviewed_by"`
	ReviewedAt *string     `json:"reviewed_at"`
	Note       *string     `json:"note"`
	Event      storedEvent `json:"event"`

	created time.Time // exact, for the paging cursor
}

type alertPage struct {
	Items      []alert `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// queryAlerts selects alerts with their events. tail goes after the FROM/JOINs.
func (a *API) queryAlerts(ctx context.Context, tail string, args []any) ([]alert, error) {
	rows, err := a.DB.Query(ctx, `
		SELECT x.id::text, x.status, x.severity, x.created_at, x.reviewed_by, x.reviewed_at, x.note, `+
		storedEventCols+`
		FROM alerts x JOIN events e ON e.event_id = x.event_id
		JOIN agents a ON a.id = e.agent_id
		LEFT JOIN employees emp ON emp.id = e.employee_id
		LEFT JOIN ai_tools t ON t.name = e.ai_tool
		LEFT JOIN alerts al ON al.event_id = e.event_id `+tail, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []alert{}
	for rows.Next() {
		var x alert
		var reviewedAt *time.Time
		var received time.Time
		targets := append([]any{&x.ID, &x.Status, &x.Severity, &x.created, &x.ReviewedBy, &reviewedAt, &x.Note},
			x.Event.scanTargets(&received)...)
		if err := rows.Scan(targets...); err != nil {
			return nil, err
		}
		x.Event.finish(received)
		x.Event.EmployeeName = a.pseudoName(ctx, x.Event.EmployeeID, x.Event.EmployeeName)
		x.CreatedAt = formatTime(x.created)
		if reviewedAt != nil {
			s := formatTime(*reviewedAt)
			x.ReviewedAt = &s
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// ListAlerts is GET /api/alerts?status=&severity=&cursor=&limit=. status defaults to new.
func (a *API) ListAlerts(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	status := q.Get("status")
	if status == "" {
		status = "new"
	}
	if status != "new" && status != "reviewed" && status != "dismissed" {
		writeError(w, http.StatusBadRequest, "status must be new, reviewed or dismissed")
		return
	}
	sevs, err := dashboard.Severities(q.Get("severity"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	limit, err := dashboard.Limit(q, 50, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var args dashboard.Args
	where := "x.status = " + args.Add(status)
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	if len(sevs) > 0 {
		where += " AND x.severity = ANY(" + args.Add(sevs) + "::text[])"
	}
	if s := q.Get("cursor"); s != "" {
		c, err := dashboard.DecodeCursor(s)
		if err != nil || !contract.IsUUID(c.ID) {
			writeError(w, http.StatusBadRequest, "cursor is not one this server gave out")
			return
		}
		where += " AND (x.created_at, x.id) < (" + args.Add(c.T) + "::timestamptz, " + args.Add(c.ID) + "::uuid)"
	}
	items, err := a.queryAlerts(r.Context(),
		"WHERE "+where+" ORDER BY x.created_at DESC, x.id DESC LIMIT "+strconv.Itoa(limit+1), args.Values)
	if err != nil {
		log.Printf("alerts: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	page := alertPage{Items: items}
	if len(items) > limit {
		last := items[limit-1]
		next := dashboard.Cursor{T: last.created, ID: last.ID}.Encode()
		page.Items, page.NextCursor = items[:limit], &next
	}
	writeJSON(w, http.StatusOK, page)
}

// UpdateAlert is PATCH /api/alerts/{alert_id}: review, dismiss or reopen.
// Reviewing or dismissing stamps reviewed_at (and reviewed_by when sent); reopening clears both.
// A note is changed only when the body has the key; null clears it.
func (a *API) UpdateAlert(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "alert_id")
	var req contract.AlertUpdateRequest
	if err := decodeStrict(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "alert not found")
		return
	}
	var updated string
	err := a.DB.QueryRow(r.Context(), `
		UPDATE alerts SET
			status      = $2,
			reviewed_at = CASE WHEN $2 = 'new' THEN NULL ELSE now() END,
			reviewed_by = CASE WHEN $2 = 'new' THEN NULL ELSE coalesce($3, reviewed_by) END,
			note        = CASE WHEN $4 THEN $5 ELSE note END
		WHERE id = $1::uuid
		RETURNING id::text`,
		id, req.Status, reviewer(r.Context(), req.ReviewedBy), req.Note.Set, req.Note.Value,
	).Scan(&updated)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "alert not found")
		return
	}
	if err != nil {
		log.Printf("alerts: update: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	items, err := a.queryAlerts(r.Context(), "WHERE x.id = $1::uuid", []any{id})
	if err != nil || len(items) == 0 {
		log.Printf("alerts: reload: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, items[0])
}

// reviewer is who reviewed: the signed-in user when login is on (the body can't claim another
// name), otherwise the free text from the body.
func reviewer(ctx context.Context, fromBody *string) *string {
	if s, ok := sessionFrom(ctx); ok {
		return &s.User.Name
	}
	return fromBody
}
