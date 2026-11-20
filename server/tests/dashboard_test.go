package tests

// P2 · Dashboard query logic (internal/dashboard). Pure, no database.

import (
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/dashboard"
)

var dashNow = time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)

func TestCursorRoundTrip(t *testing.T) {
	c := dashboard.Cursor{T: time.Date(2026, 11, 16, 9, 58, 0, 123456000, time.UTC), Seq: 1035}
	got, err := dashboard.DecodeCursor(c.Encode())
	if err != nil || !got.T.Equal(c.T) || got.Seq != 1035 {
		t.Fatalf("round trip: %+v %v", got, err)
	}
	for _, bad := range []string{"", "not base64!", "e30", "eyJzZXEiOjEwMzV9"} { // {} and {"seq":1035}: no time
		if _, err := dashboard.DecodeCursor(bad); err == nil {
			t.Errorf("DecodeCursor(%q) accepted", bad)
		}
	}
}

func TestLimit(t *testing.T) {
	for in, want := range map[string]int{"": 50, "1": 1, "200": 200} {
		if got, err := dashboard.Limit(url.Values{"limit": {in}}, 50, 200); err != nil || got != want {
			t.Errorf("limit %q: %d %v", in, got, err)
		}
	}
	for _, bad := range []string{"0", "201", "-1", "ten"} {
		if _, err := dashboard.Limit(url.Values{"limit": {bad}}, 50, 200); err == nil {
			t.Errorf("limit %q accepted", bad)
		}
	}
}

func TestParseEventFilterDefaults(t *testing.T) {
	f, err := dashboard.ParseEventFilter(url.Values{}, dashNow)
	if err != nil {
		t.Fatal(err)
	}
	if !f.From.Equal(dashNow.Add(-7 * 24 * time.Hour)) {
		t.Errorf("from defaults to %v, want 7 days ago", f.From)
	}
	if f.To != nil {
		t.Error("to must stay open by default, so events from a fast clock still show")
	}
}

func TestParseEventFilterReadsEverything(t *testing.T) {
	q := url.Values{
		"from": {"2026-11-09T00:00:00Z"}, "to": {"2026-11-16T00:00:00Z"}, "after_seq": {"42"},
		"severity": {"high, critical"}, "event_type": {"dlp_match"}, "action_taken": {"blocked"},
		"ai_tool": {"ChatGPT"}, "dlp_category": {"iban"}, "employee_id": {"6513270e-269e-4d37-b2a7-4de452e6b438"},
		"department": {"Finance"}, "source": {"extension"}, "sanctioned": {"false"}, "q": {"  GR16  "},
	}
	f, err := dashboard.ParseEventFilter(q, dashNow)
	if err != nil {
		t.Fatal(err)
	}
	if *f.AfterSeq != 42 || !reflect.DeepEqual(f.Severities, []string{"high", "critical"}) || *f.Sanctioned ||
		f.Q != "GR16" || f.Source != "extension" || f.To == nil {
		t.Fatalf("got %+v", f)
	}
}

func TestParseEventFilterRejects(t *testing.T) {
	for name, q := range map[string]url.Values{
		"severity":       {"severity": {"high,urgent"}},
		"event_type":     {"event_type": {"mcp_tool"}},
		"action":         {"action_taken": {"ignored"}},
		"category":       {"dlp_category": {"national_id"}},
		"employee_id":    {"employee_id": {"maria"}},
		"source":         {"source": {"firefox"}},
		"sanctioned":     {"sanctioned": {"maybe"}},
		"after_seq":      {"after_seq": {"-1"}},
		"from not UTC":   {"from": {"2026-11-09T00:00:00+02:00"}},
		"to before from": {"from": {"2026-11-09T00:00:00Z"}, "to": {"2026-11-08T00:00:00Z"}},
	} {
		if _, err := dashboard.ParseEventFilter(q, dashNow); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestWhereKeepsValuesOutOfTheSQL(t *testing.T) {
	no := false
	f := dashboard.EventFilter{EventType: "dlp_match", Department: "Finance'; DROP TABLE events; --",
		Sanctioned: &no, Q: "50%_off", DLPCategory: "iban"}
	var args dashboard.Args
	sql := f.Where(&args)
	if strings.Contains(sql, "DROP") || strings.Contains(sql, "Finance") {
		t.Fatalf("a value reached the SQL text: %s", sql)
	}
	want := []any{"dlp_match", `[{"category":"iban"}]`, "Finance'; DROP TABLE events; --", `%50\%\_off%`}
	if !reflect.DeepEqual(args.Values, want) {
		t.Fatalf("args %#v, want %#v", args.Values, want)
	}
	for _, part := range []string{"e.event_type = $1", "e.dlp_matches @> $2::jsonb", "emp.department = $3",
		"t.sanctioned IS NOT TRUE", "search_fold(a.hostname) LIKE search_fold($4)"} {
		if !strings.Contains(sql, part) {
			t.Errorf("SQL %q lacks %q", sql, part)
		}
	}
}

func TestWhereEmptyIsTrue(t *testing.T) {
	var args dashboard.Args
	if sql := (dashboard.EventFilter{}).Where(&args); sql != "TRUE" || len(args.Values) != 0 {
		t.Fatalf("%q %v", sql, args.Values)
	}
}

func TestEscapeLike(t *testing.T) {
	if got := dashboard.EscapeLike(`a%b_c\d`); got != `a\%b\_c\\d` {
		t.Fatalf("got %s", got)
	}
}

func TestDayBucketsStartAtAthensMidnight(t *testing.T) {
	// 10:00 UTC on 16 Nov is 12:00 in Athens (UTC+2 in winter)
	got := dashboard.Truncate(dashNow, "day")
	if want := time.Date(2026, 11, 15, 22, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("day starts %v, want %v", got.UTC(), want)
	}
	// 23:30 UTC on 15 Nov is already 16 Nov in Athens
	if got := dashboard.Truncate(time.Date(2026, 11, 15, 23, 30, 0, 0, time.UTC), "day"); !got.Equal(time.Date(2026, 11, 15, 22, 0, 0, 0, time.UTC)) {
		t.Fatalf("late-evening UTC bucket %v", got.UTC())
	}
}

func TestDayBucketsAcrossDaylightSaving(t *testing.T) {
	// Europe/Athens leaves summer time on Sun 25 Oct 2026: that day has 25 hours.
	from := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
	to := time.Date(2026, 10, 27, 12, 0, 0, 0, time.UTC)
	b, err := dashboard.Buckets(from, to, "day")
	if err != nil || len(b) != 4 {
		t.Fatalf("%d buckets, %v", len(b), err)
	}
	if d := b[2].Sub(b[1]); d != 25*time.Hour {
		t.Fatalf("25 Oct bucket is %v long, want 25h", d)
	}
	for _, s := range b {
		if l := s.In(dashboard.Athens); l.Hour() != 0 || l.Minute() != 0 {
			t.Errorf("bucket %v doesn't start at Athens midnight", l)
		}
	}
}

func TestHourBuckets(t *testing.T) {
	b, err := dashboard.Buckets(dashNow.Add(-150*time.Minute), dashNow, "hour")
	if err != nil || len(b) != 3 || !b[0].Equal(time.Date(2026, 11, 16, 7, 0, 0, 0, time.UTC)) {
		t.Fatalf("%v %v", b, err)
	}
	if _, err := dashboard.Buckets(dashNow.Add(-24*100*time.Hour), dashNow, "hour"); err == nil {
		t.Fatal("2400 hourly buckets accepted")
	}
}

func TestStartOfToday(t *testing.T) {
	if got := dashboard.StartOfToday(dashNow); !got.Equal(time.Date(2026, 11, 15, 22, 0, 0, 0, time.UTC)) {
		t.Fatalf("%v", got.UTC())
	}
}

func TestEndpointStatus(t *testing.T) {
	recent, old := dashNow.Add(-30*time.Second), dashNow.Add(-91*time.Second)
	cases := []struct {
		last   *time.Time
		status string
		want   string
	}{
		{&recent, "ok", "online"},
		{&recent, "degraded", "degraded"},
		{&old, "ok", "offline"},
		{&old, "degraded", "offline"},
		{nil, "ok", "offline"},
	}
	for _, c := range cases {
		if got := dashboard.EndpointStatus(c.last, c.status, dashNow); got != c.want {
			t.Errorf("%v %s: %s, want %s", c.last, c.status, got, c.want)
		}
	}
}

func TestCSVCellStopsFormulas(t *testing.T) {
	for in, want := range map[string]string{
		`=HYPERLINK("http://x","click")`: `'=HYPERLINK("http://x","click")`,
		"+1+1":                           "'+1+1",
		"-2":                             "'-2",
		"@SUM(A1)":                       "'@SUM(A1)",
		"Please check IBAN GR16 ****":    "Please check IBAN GR16 ****",
		"":                               "",
	} {
		if got := dashboard.CSVCell(in); got != want {
			t.Errorf("CSVCell(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestDLPMatchesCSV(t *testing.T) {
	got := dashboard.DLPMatchesCSV([]dashboard.Match{{Category: "iban", Count: 1}, {Category: "afm", Count: 2}})
	if got != "iban:1;afm:2" {
		t.Fatalf("%q", got)
	}
	if dashboard.DLPMatchesCSV(nil) != "" {
		t.Fatal("no matches should be empty")
	}
}
