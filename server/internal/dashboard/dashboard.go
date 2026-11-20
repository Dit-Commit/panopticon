// Package dashboard is the pure logic behind the dashboard API: reading filters from the query
// string, paging cursors, the SQL WHERE clause those filters become, chart buckets, endpoint
// status and CSV cells. No database and no HTTP here, so all of it is unit-tested directly.
package dashboard

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
)

// Athens is the dashboard's time zone for "today" and day buckets (contract decision D8).
// main imports time/tzdata, so this works in the distroless image too.
var Athens = mustLoad("Europe/Athens")

func mustLoad(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		panic(err)
	}
	return loc
}

// DefaultRange is how far back lists and charts look when the caller sends no from.
const DefaultRange = 7 * 24 * time.Hour

// OnlineWindow: a sensor with a heartbeat this recent is online (or degraded).
const OnlineWindow = 90 * time.Second

// ---------------------------------------------------------------- cursors

// Cursor marks the last row of a page. Opaque to clients: base64url of this JSON.
// Events page by (T = occurred_at, Seq); alerts by (T = created_at, ID).
type Cursor struct {
	T   time.Time `json:"t"`
	Seq int64     `json:"seq,omitempty"`
	ID  string    `json:"id,omitempty"`
}

func (c Cursor) Encode() string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func DecodeCursor(s string) (Cursor, error) {
	var c Cursor
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(b, &c) != nil || c.T.IsZero() {
		return Cursor{}, errors.New("cursor is not one this server gave out")
	}
	return c, nil
}

// ---------------------------------------------------------------- query parameters

// Limit reads ?limit=, between 1 and max, def when absent.
func Limit(q url.Values, def, max int) (int, error) {
	s := q.Get("limit")
	if s == "" {
		return def, nil
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 || n > max {
		return 0, fmt.Errorf("limit must be 1-%d", max)
	}
	return n, nil
}

// Time reads a contract timestamp parameter; nil when absent.
func Time(q url.Values, name string) (*time.Time, error) {
	s := q.Get(name)
	if s == "" {
		return nil, nil
	}
	t, err := contract.ParseTimestamp(s)
	if err != nil {
		return nil, fmt.Errorf("%s %s", name, err)
	}
	return &t, nil
}

// EventFilter is every filter GET /api/events takes. Breakdown, timeseries and the CSV export
// use subsets of it. Zero values mean "no filter".
type EventFilter struct {
	From         *time.Time
	To           *time.Time
	AfterSeq     *int64
	Severities   []string
	EventType    string
	ActionTaken  string
	AITool       string
	DLPCategory  string
	EmployeeID   string
	Department   string
	Source       string
	Account      string
	Sanctioned   *bool
	Q            string
	NoNameSearch bool // q doesn't match employee names (pseudonyms on: a match would reveal who is who)
}

// ParseEventFilter reads and validates the filters. from defaults to DefaultRange before now;
// to stays open unless given, so an event from a sensor whose clock runs a little fast still
// shows up in the live feed.
func ParseEventFilter(q url.Values, now time.Time) (EventFilter, error) {
	var f EventFilter
	var err error
	if f.From, err = Time(q, "from"); err != nil {
		return f, err
	}
	if f.From == nil {
		from := now.Add(-DefaultRange)
		f.From = &from
	}
	if f.To, err = Time(q, "to"); err != nil {
		return f, err
	}
	if f.To != nil && !f.To.After(*f.From) {
		return f, errors.New("to must be after from")
	}
	if s := q.Get("after_seq"); s != "" {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil || n < 0 {
			return f, errors.New("after_seq must be a non-negative integer")
		}
		f.AfterSeq = &n
	}
	if f.Severities, err = Severities(q.Get("severity")); err != nil {
		return f, err
	}
	f.EventType = q.Get("event_type")
	if f.EventType != "" && !contract.IsEventType(f.EventType) {
		return f, errors.New("event_type is not a contract event type")
	}
	f.ActionTaken = q.Get("action_taken")
	if f.ActionTaken != "" && !contract.IsAction(f.ActionTaken) {
		return f, errors.New("action_taken must be logged, warned, redacted or blocked")
	}
	f.DLPCategory = q.Get("dlp_category")
	if f.DLPCategory != "" && !contract.IsDLPCategory(f.DLPCategory) {
		return f, errors.New("dlp_category is not a contract category")
	}
	f.EmployeeID = q.Get("employee_id")
	if f.EmployeeID != "" && !contract.IsUUID(f.EmployeeID) {
		return f, errors.New("employee_id must be a UUID")
	}
	f.Source = q.Get("source")
	if f.Source != "" && !contract.IsSensorKind(f.Source) {
		return f, errors.New("source must be agent, extension, demo or edr")
	}
	f.Account = q.Get("account")
	if f.Account != "" && !contract.IsAccount(f.Account) {
		return f, errors.New("account must be corporate, personal, anonymous or unknown")
	}
	if s := q.Get("sanctioned"); s != "" {
		b, err := strconv.ParseBool(s)
		if err != nil {
			return f, errors.New("sanctioned must be true or false")
		}
		f.Sanctioned = &b
	}
	f.AITool = q.Get("ai_tool")
	f.Department = q.Get("department")
	f.Q = strings.TrimSpace(q.Get("q"))
	return f, nil
}

// Severities reads a comma-separated severity list ("high,critical").
func Severities(s string) ([]string, error) {
	if s == "" {
		return nil, nil
	}
	var out []string
	for _, v := range strings.Split(s, ",") {
		v = strings.TrimSpace(v)
		if !contract.IsSeverity(v) {
			return nil, errors.New("severity must be a comma-separated list of low, medium, high, critical")
		}
		out = append(out, v)
	}
	return out, nil
}

// ---------------------------------------------------------------- SQL

// EventsFrom is the FROM clause every event query uses. The aliases are what Where refers to:
// e events, a agents, emp employees, t ai_tools (by name), al alerts.
const EventsFrom = `
	FROM events e
	JOIN agents a ON a.id = e.agent_id
	LEFT JOIN employees emp ON emp.id = e.employee_id
	LEFT JOIN ai_tools t ON t.name = e.ai_tool
	LEFT JOIN alerts al ON al.event_id = e.event_id`

// Args collects positional SQL parameters: Add returns "$n" for a value.
type Args struct{ Values []any }

func (a *Args) Add(v any) string {
	a.Values = append(a.Values, v)
	return fmt.Sprintf("$%d", len(a.Values))
}

// Where turns the filter into SQL conditions joined with AND ("TRUE" when empty). Values go
// into args, never into the SQL text.
func (f EventFilter) Where(args *Args) string {
	var c []string
	if f.From != nil {
		c = append(c, "e.occurred_at >= "+args.Add(*f.From))
	}
	if f.To != nil {
		c = append(c, "e.occurred_at < "+args.Add(*f.To))
	}
	if f.AfterSeq != nil {
		c = append(c, "e.seq > "+args.Add(*f.AfterSeq))
	}
	if len(f.Severities) > 0 {
		c = append(c, "e.severity = ANY("+args.Add(f.Severities)+"::text[])")
	}
	if f.EventType != "" {
		c = append(c, "e.event_type = "+args.Add(f.EventType))
	}
	if f.ActionTaken != "" {
		c = append(c, "e.action_taken = "+args.Add(f.ActionTaken))
	}
	if f.AITool != "" {
		c = append(c, "e.ai_tool = "+args.Add(f.AITool))
	}
	if f.DLPCategory != "" {
		// containment uses the GIN index on dlp_matches
		c = append(c, "e.dlp_matches @> "+args.Add(fmt.Sprintf(`[{"category":%q}]`, f.DLPCategory))+"::jsonb")
	}
	if f.EmployeeID != "" {
		c = append(c, "e.employee_id = "+args.Add(f.EmployeeID)+"::uuid")
	}
	if f.Department != "" {
		c = append(c, "emp.department = "+args.Add(f.Department))
	}
	if f.Source != "" {
		c = append(c, "a.kind = "+args.Add(f.Source))
	}
	if f.Account != "" {
		c = append(c, "e.account = "+args.Add(f.Account))
	}
	if f.Sanctioned != nil {
		if *f.Sanctioned {
			c = append(c, "t.sanctioned IS TRUE")
		} else {
			// unapproved = a named tool that isn't sanctioned, including tools not in the catalog
			c = append(c, "e.ai_tool IS NOT NULL AND t.sanctioned IS NOT TRUE")
		}
	}
	if f.Q != "" {
		p := args.Add("%" + EscapeLike(f.Q) + "%")
		if f.NoNameSearch {
			c = append(c, "("+Contains("a.hostname", p)+" OR "+Contains("e.redacted_snippet", p)+")")
		} else {
			c = append(c, "("+Contains("a.hostname", p)+" OR "+Contains("emp.name", p)+" OR "+Contains("e.redacted_snippet", p)+")")
		}
	}
	if len(c) == 0 {
		return "TRUE"
	}
	return strings.Join(c, " AND ")
}

// Contains matches column against a LIKE pattern parameter ignoring case, accents and Greek final
// sigma (search_fold, migration 014), the way the dashboard's own search boxes compare.
func Contains(column, pattern string) string {
	return "search_fold(" + column + ") LIKE search_fold(" + pattern + ")"
}

// EscapeLike makes user text literal inside a LIKE pattern (backslash is Postgres's default escape).
func EscapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// ---------------------------------------------------------------- time buckets

// MaxBuckets caps a chart so one request can't ask for years of hourly points.
const MaxBuckets = 2000

// Truncate returns the start of t's bucket: hour buckets in UTC (Athens is a whole number of
// hours off UTC, so they're the same instants), day buckets at Athens midnight.
func Truncate(t time.Time, bucket string) time.Time {
	if bucket == "hour" {
		return t.UTC().Truncate(time.Hour)
	}
	l := t.In(Athens)
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, Athens)
}

// Next is the start of the bucket after start. Day steps use the calendar, so the 23- and
// 25-hour days at daylight-saving changes come out right.
func Next(start time.Time, bucket string) time.Time {
	if bucket == "hour" {
		return start.Add(time.Hour)
	}
	l := start.In(Athens)
	return time.Date(l.Year(), l.Month(), l.Day()+1, 0, 0, 0, 0, Athens)
}

// Buckets lists every bucket start in [Truncate(from), to).
func Buckets(from, to time.Time, bucket string) ([]time.Time, error) {
	var out []time.Time
	for t := Truncate(from, bucket); t.Before(to); t = Next(t, bucket) {
		if len(out) == MaxBuckets {
			return nil, fmt.Errorf("that range has more than %d %s buckets", MaxBuckets, bucket)
		}
		out = append(out, t)
	}
	return out, nil
}

// StartOfToday is 00:00 Europe/Athens of now's date, for the Overview's "today" numbers.
func StartOfToday(now time.Time) time.Time {
	return Truncate(now, "day")
}

// ---------------------------------------------------------------- endpoints

// EndpointStatus: online = heartbeat within 90 s and ok; degraded = within 90 s but degraded;
// offline = nothing for 90 s (dashboard.schema.json#/$defs/endpoint).
func EndpointStatus(lastSeen *time.Time, status string, now time.Time) string {
	if lastSeen == nil || now.Sub(*lastSeen) > OnlineWindow {
		return "offline"
	}
	if status == "degraded" {
		return "degraded"
	}
	return "online"
}

// ---------------------------------------------------------------- CSV

// CSVCell neutralizes spreadsheet formulas. Snippets are text the employee typed, so one that
// starts with = + - @ (or a tab/CR) would run as a formula when an analyst opens the export in
// Excel (CSV injection). A leading apostrophe makes the cell plain text.
func CSVCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

// Match is one dlp_matches entry as stored.
type Match struct {
	Category string `json:"category"`
	Count    int    `json:"count"`
}

// DLPMatchesCSV formats matches the way the contract's export does: "iban:1;afm:1".
func DLPMatchesCSV(matches []Match) string {
	parts := make([]string, len(matches))
	for i, m := range matches {
		parts[i] = fmt.Sprintf("%s:%d", m.Category, m.Count)
	}
	return strings.Join(parts, ";")
}
