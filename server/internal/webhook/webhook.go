// Package webhook posts new high and critical alerts to ALERT_WEBHOOK_URL, so a SIEM or a chat
// channel can pick them up. The body is contract/schemas/alert-webhook.schema.json.
//
// Pseudonymized (architecture doc, Security & privacy): the employee appears only as
// "emp-" + 4 hex characters of an HMAC of their id. No name, email, hostname, OS user or
// snippet ever goes out. Build, Pseudonym and Sign are pure; Sender does the HTTP.
package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Match is one DLP category and its count.
type Match struct {
	Category string `json:"category"`
	Count    int    `json:"count"`
}

// Alert is what ingest knows about a new alert, before pseudonymizing.
type Alert struct {
	AlertID     string
	EventID     string
	Severity    string
	RiskScore   int
	EventType   string
	ActionTaken string
	AITool      *string
	DLPMatches  []Match
	EmployeeID  *string
	Department  *string
	OccurredAt  time.Time
}

// Payload is the webhook body (contract alert-webhook.schema.json).
type Payload struct {
	AlertID     string  `json:"alert_id"`
	EventID     string  `json:"event_id"`
	Severity    string  `json:"severity"`
	RiskScore   int     `json:"risk_score"`
	EventType   string  `json:"event_type"`
	ActionTaken string  `json:"action_taken"`
	AITool      *string `json:"ai_tool"`
	DLPMatches  []Match `json:"dlp_matches"`
	Employee    *string `json:"employee"`
	Department  *string `json:"department"`
	OccurredAt  string  `json:"occurred_at"`
	Text        string  `json:"text"`
}

// Pseudonym is "emp-" + the first 4 hex characters of HMAC-SHA256(hash key, employee id).
// hashKey is the deployment's HASH_KEY (64 hex characters); its bytes are the HMAC key.
func Pseudonym(hashKey, employeeID string) string {
	key, err := hex.DecodeString(hashKey)
	if err != nil {
		key = []byte(hashKey) // main only starts with a valid hex key
	}
	m := hmac.New(sha256.New, key)
	m.Write([]byte(employeeID))
	return "emp-" + hex.EncodeToString(m.Sum(nil))[:4]
}

// maxText is the schema's maxLength for text.
const maxText = 300

// Build turns an alert into the webhook body.
func Build(a Alert, hashKey string) Payload {
	p := Payload{
		AlertID: a.AlertID, EventID: a.EventID, Severity: a.Severity, RiskScore: a.RiskScore,
		EventType: a.EventType, ActionTaken: a.ActionTaken, AITool: a.AITool,
		DLPMatches: a.DLPMatches, Department: a.Department,
		OccurredAt: a.OccurredAt.UTC().Format("2006-01-02T15:04:05Z"),
	}
	if p.DLPMatches == nil {
		p.DLPMatches = []Match{}
	}
	if a.EmployeeID != nil {
		ps := Pseudonym(hashKey, *a.EmployeeID)
		p.Employee = &ps
	}
	p.Text = text(p)
	return p
}

// text: "Panopticon: CRITICAL alert (risk 80): dlp_match on ChatGPT, iban ×1, blocked. emp-3f2a, Finance."
func text(p Payload) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Panopticon: %s alert (risk %d): %s", strings.ToUpper(p.Severity), p.RiskScore, p.EventType)
	if p.AITool != nil {
		fmt.Fprintf(&b, " on %s", *p.AITool)
	}
	for _, m := range p.DLPMatches {
		fmt.Fprintf(&b, ", %s ×%d", m.Category, m.Count)
	}
	fmt.Fprintf(&b, ", %s. ", p.ActionTaken)
	if p.Employee != nil {
		b.WriteString(*p.Employee)
	} else {
		b.WriteString("no employee")
	}
	if p.Department != nil {
		fmt.Fprintf(&b, ", %s", *p.Department)
	}
	b.WriteString(".")
	s := b.String()
	if r := []rune(s); len(r) > maxText {
		s = string(r[:maxText-1]) + "…"
	}
	return s
}

// Sign is the X-Panopticon-Signature value: "sha256=" + hex HMAC-SHA256(secret, body).
func Sign(secret string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	return "sha256=" + hex.EncodeToString(m.Sum(nil))
}

// SignatureHeader carries Sign's value when a secret is set.
const SignatureHeader = "X-Panopticon-Signature"

// Sender posts payloads in the background, 3 tries each. Safe for concurrent use.
type Sender struct {
	URL     string
	Secret  string          // optional: signs each body
	HashKey string          // for Pseudonym
	Delays  []time.Duration // waits between tries; len+1 tries. Default 1 s, 4 s
	Timeout time.Duration   // per try; default 5 s
	Client  *http.Client

	wg sync.WaitGroup
}

// CheckURL accepts only absolute http(s) URLs, so a typo in .env fails at startup.
func CheckURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("ALERT_WEBHOOK_URL must be an http:// or https:// URL")
	}
	return nil
}

// Send builds and posts the alerts without blocking the caller. Call after the alerts' rows
// are committed, so a receiver that looks them up finds them.
func (s *Sender) Send(alerts []Alert) {
	for _, a := range alerts {
		p := Build(a, s.HashKey)
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.deliver(p)
		}()
	}
}

// Wait blocks until every Send so far has finished (tests, shutdown).
func (s *Sender) Wait() { s.wg.Wait() }

func (s *Sender) deliver(p Payload) {
	body, err := json.Marshal(p)
	if err != nil {
		log.Printf("webhook: alert %s: encode: %v", p.AlertID, err)
		return
	}
	delays := s.Delays
	if delays == nil {
		delays = []time.Duration{time.Second, 4 * time.Second}
	}
	for try := 0; ; try++ {
		status, err := s.post(body)
		if err == nil && status >= 200 && status < 300 {
			return
		}
		// Never log the URL (Slack-style URLs are secrets) or the body: an error class or status only.
		reason := fmt.Sprintf("status %d", status)
		if err != nil {
			reason = fmt.Sprintf("%T", errors.Unwrap(err))
		}
		if try >= len(delays) {
			log.Printf("webhook: alert %s: giving up after %d tries (%s)", p.AlertID, try+1, reason)
			return
		}
		log.Printf("webhook: alert %s: try %d failed (%s)", p.AlertID, try+1, reason)
		time.Sleep(delays[try])
	}
}

func (s *Sender) post(body []byte) (int, error) {
	timeout := s.Timeout
	if timeout == 0 {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Panopticon-Webhook/1")
	if s.Secret != "" {
		req.Header.Set(SignatureHeader, Sign(s.Secret, body))
	}
	client := s.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	resp.Body.Close()
	return resp.StatusCode, nil
}
