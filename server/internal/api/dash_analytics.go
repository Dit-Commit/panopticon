package api

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
	"github.com/Dit-Commit/panopticon/server/internal/privacy"
)

// analyticsRange reads from/to for the charts: from defaults to 7 days ago, to to now.
// Unlike the event list, the response states its range, so to always has a value.
func analyticsRange(r *http.Request, now time.Time) (time.Time, time.Time, error) {
	q := r.URL.Query()
	from, err := dashboard.Time(q, "from")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	to, err := dashboard.Time(q, "to")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	f, t := now.Add(-dashboard.DefaultRange), now
	if from != nil {
		f = *from
	}
	if to != nil {
		t = *to
	}
	if !t.After(f) {
		return f, t, errors.New("to must be after from")
	}
	return f, t, nil
}

type timeseriesPoint struct {
	T        string `json:"t"`
	Low      int    `json:"low"`
	Medium   int    `json:"medium"`
	High     int    `json:"high"`
	Critical int    `json:"critical"`
}

type timeseriesResp struct {
	Bucket string            `json:"bucket"`
	From   string            `json:"from"`
	To     string            `json:"to"`
	Points []timeseriesPoint `json:"points"`
}

// Timeseries is GET /api/analytics/timeseries?from=&to=&bucket=hour|day&event_type=.
// Every bucket in [from, to) is present, zeros included. from is moved back to the start of
// its bucket so the first bar is a whole one; day buckets start at Athens midnight (D8).
func (a *API) Timeseries(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bucket := q.Get("bucket")
	if bucket == "" {
		bucket = "day"
	}
	if bucket != "hour" && bucket != "day" {
		writeError(w, http.StatusBadRequest, "bucket must be hour or day")
		return
	}
	from, to, err := analyticsRange(r, time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	starts, err := dashboard.Buckets(from, to, bucket)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	from = starts[0]
	f := dashboard.EventFilter{From: &from, To: &to, EventType: q.Get("event_type")}
	if f.EventType != "" && !contract.IsEventType(f.EventType) {
		writeError(w, http.StatusBadRequest, "event_type is not a contract event type")
		return
	}

	// Same bucket edges as dashboard.Truncate: UTC hours, Athens days.
	trunc := `date_trunc('hour', e.occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`
	if bucket == "day" {
		trunc = `date_trunc('day', e.occurred_at AT TIME ZONE 'Europe/Athens') AT TIME ZONE 'Europe/Athens'`
	}
	var args dashboard.Args
	where := f.Where(&args)
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	rows, err := a.DB.Query(r.Context(), `SELECT `+trunc+` AS b, e.severity, count(*)`+
		dashboard.EventsFrom+` WHERE `+where+` GROUP BY 1, 2`, args.Values...)
	if err != nil {
		log.Printf("timeseries: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()
	counts := map[int64]*timeseriesPoint{}
	resp := timeseriesResp{Bucket: bucket, From: formatTime(from), To: formatTime(to), Points: make([]timeseriesPoint, len(starts))}
	for i, s := range starts {
		resp.Points[i] = timeseriesPoint{T: formatTime(s)}
		counts[s.Unix()] = &resp.Points[i]
	}
	for rows.Next() {
		var b time.Time
		var sev string
		var n int
		if err := rows.Scan(&b, &sev, &n); err != nil {
			log.Printf("timeseries: scan: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		p := counts[b.Unix()]
		if p == nil {
			continue // can't happen with matching edges; never invent a bucket
		}
		switch sev {
		case "low":
			p.Low = n
		case "medium":
			p.Medium = n
		case "high":
			p.High = n
		case "critical":
			p.Critical = n
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

type breakdownItem struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type breakdownResp struct {
	By    string          `json:"by"`
	From  string          `json:"from"`
	To    string          `json:"to"`
	Items []breakdownItem `json:"items"`
}

// breakdownSQL: per dimension, the key, the label and anything extra after the FROM.
// Rows without a value for the dimension (no tool, unknown employee) are left out: their key
// couldn't be used to filter Logs.
var breakdownSQL = map[string]struct{ key, label, join, notNull string }{
	"ai_tool":      {"e.ai_tool", "e.ai_tool", "", "e.ai_tool IS NOT NULL"},
	"department":   {"emp.department", "emp.department", "", "emp.department IS NOT NULL"},
	"employee":     {"e.employee_id::text", "emp.name", "", "e.employee_id IS NOT NULL"},
	"action_taken": {"e.action_taken", "e.action_taken", "", "TRUE"},
	"account":      {"e.account", "e.account", "", "e.account IS NOT NULL"},
	// one row per (event, category): count(DISTINCT) counts events, not matches
	"dlp_category": {"m->>'category'", "m->>'category'", " CROSS JOIN LATERAL jsonb_array_elements(e.dlp_matches) m", "TRUE"},
}

// Breakdown is GET /api/analytics/breakdown?by=&from=&to=&event_type=&sanctioned=&severity=&account=&limit=.
// The brief's question "which teams sent client data to unapproved AI tools this week?" is
// ?by=department&event_type=dlp_match&sanctioned=false&from=<Monday 00:00 Athens>.
func (a *API) Breakdown(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	by := q.Get("by")
	dim, ok := breakdownSQL[by]
	if !ok {
		writeError(w, http.StatusBadRequest, "by must be ai_tool, department, dlp_category, employee, action_taken or account")
		return
	}
	from, to, err := analyticsRange(r, time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	limit, err := dashboard.Limit(q, 10, 50)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// Reuse the event filter for event_type, sanctioned and severity; from/to come from above.
	sub := map[string][]string{}
	for _, k := range []string{"event_type", "sanctioned", "severity", "account"} {
		if v := q.Get(k); v != "" {
			sub[k] = []string{v}
		}
	}
	f, err := dashboard.ParseEventFilter(sub, time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	f.From, f.To = &from, &to

	var args dashboard.Args
	where := f.Where(&args)
	if !a.showDemo(r.Context()) {
		where += " AND NOT e.is_demo"
	}
	sql := `SELECT ` + dim.key + `, coalesce(` + dim.label + `, ` + dim.key + `), count(DISTINCT e.event_id) AS n` +
		dashboard.EventsFrom + dim.join + ` WHERE ` + where + ` AND ` + dim.notNull +
		` GROUP BY 1, 2 ORDER BY n DESC, 2 LIMIT ` + strconv.Itoa(limit)
	rows, err := a.DB.Query(r.Context(), sql, args.Values...)
	if err != nil {
		log.Printf("breakdown: %v", err)
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()
	resp := breakdownResp{By: by, From: formatTime(from), To: formatTime(to), Items: []breakdownItem{}}
	for rows.Next() {
		var it breakdownItem
		if err := rows.Scan(&it.Key, &it.Label, &it.Count); err != nil {
			log.Printf("breakdown: scan: %v", err)
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		if by == "employee" && a.pseudonymous(r.Context()) {
			it.Label = privacy.Pseudonym(a.HashKey, it.Key)
		}
		resp.Items = append(resp.Items, it)
	}
	writeJSON(w, http.StatusOK, resp)
}
