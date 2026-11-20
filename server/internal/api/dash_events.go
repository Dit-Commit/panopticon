package api

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// storedEvent is dashboard.schema.json#/$defs/stored_event: the sensor's fields plus what the
// server added. Optional objects are left out when empty (the schema has no null for them).
type storedEvent struct {
	EventID         string          `json:"event_id"`
	AgentID         string          `json:"agent_id"`
	OccurredAt      string          `json:"occurred_at"`
	EventType       string          `json:"event_type"`
	AITool          *string         `json:"ai_tool"`
	Domain          *string         `json:"domain"`
	Process         *string         `json:"process"`
	ActionTaken     string          `json:"action_taken"`
	DLPMatches      json.RawMessage `json:"dlp_matches"`
	RedactedSnippet *string         `json:"redacted_snippet"`
	ContentHash     *string         `json:"content_hash"`
	PolicyVersion   int64           `json:"policy_version"`
	Upload          json.RawMessage `json:"upload,omitempty"`
	ProcessChain    []string        `json:"process_chain,omitempty"`
	Evidence        json.RawMessage `json:"evidence,omitempty"`
	MCP             json.RawMessage `json:"mcp,omitempty"`
	LocalAI         json.RawMessage `json:"local_ai,omitempty"`
	Account         *string         `json:"account"`
	Seq             int64           `json:"seq"`
	ReceivedAt      string          `json:"received_at"`
	Severity        string          `json:"severity"`
	RiskScore       int             `json:"risk_score"`
	Source          string          `json:"source"`
	EmployeeID      *string         `json:"employee_id"`
	EmployeeName    *string         `json:"employee_name"`
	Department      *string         `json:"department"`
	Hostname        string          `json:"hostname"`
	Sanctioned      *bool           `json:"sanctioned"`
	AlertID         *string         `json:"alert_id"`

	occurred time.Time // exact, for the paging cursor
}

// storedEventCols matches scanStoredEvent, over dashboard.EventsFrom's aliases.
const storedEventCols = `
	e.event_id::text, e.agent_id::text, e.occurred_at, e.event_type, e.ai_tool, e.domain, e.process,
	e.action_taken, e.dlp_matches, e.redacted_snippet, e.content_hash, e.policy_version, e.upload,
	e.process_chain, e.evidence, e.mcp, e.local_ai, e.account, e.seq, e.received_at, e.severity, e.risk_score,
	a.kind, e.employee_id::text, emp.name, emp.department, a.hostname, t.sanctioned, al.id::text`

// scanTargets are the Scan destinations for storedEventCols, in the same order. Call finish
// after the scan to fill the formatted timestamps.
func (e *storedEvent) scanTargets(received *time.Time) []any {
	return []any{&e.EventID, &e.AgentID, &e.occurred, &e.EventType, &e.AITool, &e.Domain, &e.Process,
		&e.ActionTaken, &e.DLPMatches, &e.RedactedSnippet, &e.ContentHash, &e.PolicyVersion, &e.Upload,
		&e.ProcessChain, &e.Evidence, &e.MCP, &e.LocalAI, &e.Account, &e.Seq, received, &e.Severity, &e.RiskScore,
		&e.Source, &e.EmployeeID, &e.EmployeeName, &e.Department, &e.Hostname, &e.Sanctioned, &e.AlertID}
}

func (e *storedEvent) finish(received time.Time) {
	e.OccurredAt, e.ReceivedAt = formatTime(e.occurred), formatTime(received)
}

func scanStoredEvent(row pgx.Row) (storedEvent, error) {
	var e storedEvent
	var received time.Time
	err := row.Scan(e.scanTargets(&received)...)
	e.finish(received)
	return e, err
}

// queryStoredEvents runs SELECT storedEventCols FROM events ... with extra SQL after the FROM.
func (a *API) queryStoredEvents(ctx context.Context, tail string, args []any) ([]storedEvent, error) {
	rows, err := a.DB.Query(ctx, "SELECT "+storedEventCols+dashboard.EventsFrom+" "+tail, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []storedEvent{}
	for rows.Next() {
		e, err := scanStoredEvent(rows)
		if err != nil {
			return nil, err
		}
		e.EmployeeName = a.pseudoName(ctx, e.EmployeeID, e.EmployeeName)
		out = append(out, e)
	}
	return out, rows.Err()
}

// eventOrder is newest first by when it happened; seq breaks ties and makes paging stable.
const eventOrder = " ORDER BY e.occurred_at DESC, e.seq DESC"

type eventPage struct {
	Items      []storedEvent `json:"items"`
	NextCursor *string       `json:"next_cursor"`
}

// ListEvents is GET /api/events: the Logs page (filters + cursor) and the live feed (?after_seq=).
func (a *API) ListEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f, err := dashboard.ParseEventFilter(q, time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	f.NoNameSearch = a.pseudonymous(r.Context())
	limit, err := dashboard.Limit(q, 50, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var args dashboard.Args
	where := f.Where(&args)
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	if s := q.Get("cursor"); s != "" {
		c, err := dashboard.DecodeCursor(s)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		where += " AND (e.occurred_at, e.seq) < (" + args.Add(c.T) + "::timestamptz, " + args.Add(c.Seq) + "::bigint)"
	}
	items, err := a.queryStoredEvents(r.Context(),
		"WHERE "+where+eventOrder+" LIMIT "+strconv.Itoa(limit+1), args.Values)
	if err != nil {
		log.Printf("events: list: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	page := eventPage{Items: items}
	if len(items) > limit {
		last := items[limit-1]
		next := dashboard.Cursor{T: last.occurred, Seq: last.Seq}.Encode()
		page.Items, page.NextCursor = items[:limit], &next
	}
	writeJSON(w, http.StatusOK, page)
}

// GetEvent is GET /api/events/{event_id}.
func (a *API) GetEvent(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "event_id")
	if !contract.IsUUID(id) {
		writeError(w, http.StatusNotFound, "event not found")
		return
	}
	items, err := a.queryStoredEvents(r.Context(), "WHERE e.event_id = $1", []any{id})
	if err != nil {
		log.Printf("events: get: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	if len(items) == 0 {
		writeError(w, http.StatusNotFound, "event not found")
		return
	}
	writeJSON(w, http.StatusOK, items[0])
}

// maxExportRows is the contract's cap on one CSV export.
const maxExportRows = 50_000

// exportColumns are stored_event's fields in order. Nested objects go out as compact JSON.
var exportColumns = []string{
	"event_id", "agent_id", "occurred_at", "event_type", "ai_tool", "domain", "process", "action_taken",
	"dlp_matches", "redacted_snippet", "content_hash", "policy_version", "upload", "process_chain",
	"evidence", "mcp", "local_ai", "account", "seq", "received_at", "severity", "risk_score", "source", "employee_id",
	"employee_name", "department", "hostname", "sanctioned", "alert_id",
}

// ExportEvents is GET /api/export/events.csv: the same filters as GET /api/events, at most
// 50,000 rows, newest first. Starts with a UTF-8 byte order mark so Excel shows Greek correctly.
func (a *API) ExportEvents(w http.ResponseWriter, r *http.Request) {
	f, err := dashboard.ParseEventFilter(r.URL.Query(), time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	f.NoNameSearch = a.pseudonymous(r.Context())
	var args dashboard.Args
	where := f.Where(&args)
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	items, err := a.queryStoredEvents(r.Context(),
		"WHERE "+where+eventOrder+" LIMIT "+strconv.Itoa(maxExportRows), args.Values)
	if err != nil {
		log.Printf("export: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="events.csv"`)
	w.Write([]byte("\xef\xbb\xbf")) // UTF-8 byte order mark
	cw := csv.NewWriter(w)
	cw.Write(exportColumns)
	for _, e := range items {
		var matches []dashboard.Match
		json.Unmarshal(e.DLPMatches, &matches)
		cw.Write([]string{
			e.EventID, e.AgentID, e.OccurredAt, e.EventType, deref(e.AITool), deref(e.Domain),
			dashboard.CSVCell(deref(e.Process)), e.ActionTaken, dashboard.DLPMatchesCSV(matches),
			dashboard.CSVCell(deref(e.RedactedSnippet)), deref(e.ContentHash),
			strconv.FormatInt(e.PolicyVersion, 10), compact(e.Upload), strings.Join(e.ProcessChain, " > "),
			compact(e.Evidence), compact(e.MCP), compact(e.LocalAI), deref(e.Account), strconv.FormatInt(e.Seq, 10), e.ReceivedAt,
			e.Severity, strconv.Itoa(e.RiskScore), e.Source, deref(e.EmployeeID),
			dashboard.CSVCell(deref(e.EmployeeName)), dashboard.CSVCell(deref(e.Department)),
			dashboard.CSVCell(e.Hostname), boolCell(e.Sanctioned), deref(e.AlertID),
		})
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		log.Printf("export: write: %v", err)
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func boolCell(b *bool) string {
	if b == nil {
		return ""
	}
	return fmt.Sprint(*b)
}

// compact turns stored JSON into one CSV cell, with any formula prefix neutralized.
func compact(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return ""
	}
	b, _ := json.Marshal(v)
	return dashboard.CSVCell(string(b))
}

var errNotFound = errors.New("not found")
