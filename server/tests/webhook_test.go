package tests

// P3 · Alert webhook (internal/webhook): body, pseudonym and signature (pure), delivery and
// retries (a local httptest receiver), and ingest posting new alerts (needs TEST_DATABASE_URL).

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/Dit-Commit/panopticon/server/internal/webhook"
)

func TestWebhookPseudonym(t *testing.T) {
	a := webhook.Pseudonym(testHashKey, "8a1c2d3e-0000-4000-8000-000000000001")
	if len(a) != 8 || !strings.HasPrefix(a, "emp-") || strings.Trim(a[4:], "0123456789abcdef") != "" {
		t.Fatalf("pseudonym %q, want emp-<4 hex>", a)
	}
	if b := webhook.Pseudonym(testHashKey, "8a1c2d3e-0000-4000-8000-000000000001"); a != b {
		t.Error("same employee, different pseudonyms")
	}
	if b := webhook.Pseudonym(testHashKey, "8a1c2d3e-0000-4000-8000-000000000002"); a == b {
		t.Error("two employees share a pseudonym (possible with 4 hex, but not for these ids)")
	}
	other := strings.Repeat("ab", 32)
	if b := webhook.Pseudonym(other, "8a1c2d3e-0000-4000-8000-000000000001"); a == b {
		t.Error("pseudonym doesn't depend on the deployment's key")
	}
}

// Build reproduces the contract example from the same facts.
func TestWebhookBodyMatchesTheContractExample(t *testing.T) {
	var ex map[string]any
	json.Unmarshal([]byte(contractExample(t, "alert-webhook.json")), &ex)

	emp := "8a1c2d3e-0000-4000-8000-000000000001"
	p := webhook.Build(webhook.Alert{
		AlertID: ex["alert_id"].(string), EventID: ex["event_id"].(string), Severity: "critical", RiskScore: 80,
		EventType: "dlp_match", ActionTaken: "blocked", AITool: str("ChatGPT"),
		DLPMatches: []webhook.Match{{Category: "iban", Count: 1}, {Category: "credit_card", Count: 1}},
		EmployeeID: &emp, Department: str("Finance"),
		OccurredAt: time.Date(2026, 11, 16, 11, 41, 7, 0, time.FixedZone("EET", 2*3600)),
	}, testHashKey)
	body, _ := json.Marshal(p)
	sameKeys(t, "webhook body", body, "alert-webhook.json")

	pseudo := webhook.Pseudonym(testHashKey, emp)
	if p.Employee == nil || *p.Employee != pseudo {
		t.Errorf("employee %v, want %s", p.Employee, pseudo)
	}
	if p.OccurredAt != ex["occurred_at"] {
		t.Errorf("occurred_at %s, want %s (UTC, Z)", p.OccurredAt, ex["occurred_at"])
	}
	if want := strings.Replace(ex["text"].(string), "emp-3f2a", pseudo, 1); p.Text != want {
		t.Errorf("text\n got %q\nwant %q", p.Text, want)
	}
}

func TestWebhookBodyWithoutToolEmployeeOrMatches(t *testing.T) {
	p := webhook.Build(webhook.Alert{AlertID: "a", EventID: "e", Severity: "high", RiskScore: 70,
		EventType: "taint_flow", ActionTaken: "logged", OccurredAt: time.Now()}, testHashKey)
	if p.Employee != nil || p.Department != nil || p.AITool != nil || p.DLPMatches == nil {
		t.Errorf("nulls: %+v (dlp_matches must be [], not null)", p)
	}
	if want := "Panopticon: HIGH alert (risk 70): taint_flow, logged. no employee."; p.Text != want {
		t.Errorf("text %q, want %q", p.Text, want)
	}
	long := webhook.Build(webhook.Alert{Severity: "high", EventType: "dlp_match", ActionTaken: "logged",
		AITool: str(strings.Repeat("Ω", 64)), Department: str(strings.Repeat("D", 250))}, testHashKey)
	if n := utf8.RuneCountInString(long.Text); n > 300 {
		t.Errorf("text is %d characters, schema allows 300", n)
	}
}

func TestWebhookSignature(t *testing.T) {
	// RFC-style known vector: HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog")
	got := webhook.Sign("key", []byte("The quick brown fox jumps over the lazy dog"))
	if want := "sha256=f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"; got != want {
		t.Errorf("Sign = %s, want %s", got, want)
	}
}

func TestWebhookURLCheck(t *testing.T) {
	for u, ok := range map[string]bool{"https://hooks.example.com/x": true, "http://receiver:9000/": true,
		"ftp://x": false, "hooks.example.com/x": false, "https://": false, "::": false} {
		if err := webhook.CheckURL(u); (err == nil) != ok {
			t.Errorf("CheckURL(%q) ok=%v, want %v", u, err == nil, ok)
		}
	}
}

// receiver is a local webhook endpoint that records bodies and answers with codes in order.
type receiver struct {
	*httptest.Server
	mu     sync.Mutex
	bodies [][]byte
	sigs   []string
	codes  []int // answer for each call; after the last, 200
}

func newReceiver(t *testing.T, codes ...int) *receiver {
	r := &receiver{codes: codes}
	r.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		r.mu.Lock()
		n := len(r.bodies)
		r.bodies = append(r.bodies, b)
		r.sigs = append(r.sigs, req.Header.Get(webhook.SignatureHeader))
		code := 200
		if n < len(r.codes) {
			code = r.codes[n]
		}
		r.mu.Unlock()
		w.WriteHeader(code)
	}))
	t.Cleanup(r.Close)
	return r
}

func (r *receiver) calls() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.bodies)
}

func fastSender(url, secret string) *webhook.Sender {
	return &webhook.Sender{URL: url, Secret: secret, HashKey: testHashKey,
		Delays: []time.Duration{time.Millisecond, time.Millisecond}, Timeout: time.Second}
}

func TestWebhookRetriesThreeTimes(t *testing.T) {
	alert := webhook.Alert{AlertID: "a1", Severity: "high", EventType: "dlp_match", ActionTaken: "logged"}

	r := newReceiver(t, 500, 503) // fails twice, then 200
	s := fastSender(r.URL, "s3cret")
	s.Send([]webhook.Alert{alert})
	s.Wait()
	if r.calls() != 3 {
		t.Errorf("%d calls, want 3 (2 failures + success)", r.calls())
	}
	for i, sig := range r.sigs {
		if sig != webhook.Sign("s3cret", r.bodies[i]) {
			t.Errorf("call %d: signature %q doesn't match its body", i+1, sig)
		}
	}

	down := newReceiver(t, 500, 500, 500, 500)
	s = fastSender(down.URL, "")
	s.Send([]webhook.Alert{alert})
	s.Wait()
	if down.calls() != 3 {
		t.Errorf("%d calls to a dead receiver, want 3 then give up", down.calls())
	}
	if down.sigs[0] != "" {
		t.Error("signature sent without a secret")
	}
}

// Ingest posts every new alert once, pseudonymized, and nothing for duplicates.
func TestIngestPostsNewAlertsToTheWebhook(t *testing.T) {
	r := newReceiver(t)
	var sender *webhook.Sender
	e := newEnvWith(t, func(a *api.API) {
		sender = fastSender(r.URL, "")
		a.Webhook = sender
	})
	ag := e.registerAgent()
	batch := exampleBatch(t, ag.AgentID)
	if code, body := request(t, e.srv, "POST", "/api/events", ag.Token, batch); code != http.StatusOK {
		t.Fatalf("ingest: %d %s", code, body)
	}
	sender.Wait()
	if r.calls() != 4 {
		t.Fatalf("%d webhook calls, want 4 (one per high alert)", r.calls())
	}
	pseudo := webhook.Pseudonym(testHashKey, e.employeeID)
	for _, b := range r.bodies {
		sameKeys(t, "webhook body", b, "alert-webhook.json")
		var p map[string]any
		json.Unmarshal(b, &p)
		if p["employee"] != pseudo || p["department"] != "Finance" || p["severity"] != "high" {
			t.Errorf("body %s: want employee %s, Finance, high", b, pseudo)
		}
		if id, _ := p["alert_id"].(string); e.scalar(`SELECT count(*) FROM alerts WHERE id = $1`, id) != int64(1) {
			t.Errorf("alert_id %v not in alerts", p["alert_id"])
		}
		for _, leak := range []string{"Test Person", "test@example.com", "mpapadopoulou", mustHostname(t, "register-request.agent.json"), "GR16", "****"} {
			if strings.Contains(string(b), leak) {
				t.Errorf("webhook body leaks %q: %s", leak, b)
			}
		}
	}

	request(t, e.srv, "POST", "/api/events", ag.Token, batch) // resend: duplicates only
	sender.Wait()
	if r.calls() != 4 {
		t.Errorf("%d calls after a resend, want still 4", r.calls())
	}
}
