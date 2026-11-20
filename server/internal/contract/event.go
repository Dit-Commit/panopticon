// Package contract is the Go mirror of the sensor payloads in contract/schemas: the request
// types sensors send (register, heartbeat, events) and their validation. Handlers in
// internal/api decode with these and stay thin; tests in server/tests check them directly.
//
// Errors never repeat a field's value: snippets and file names must not reach logs or responses.
package contract

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Event is agent-event.schema.json. Pointers tell "missing" from zero values.
type Event struct {
	EventID         *string        `json:"event_id"`
	AgentID         *string        `json:"agent_id"`
	OccurredAt      *string        `json:"occurred_at"`
	EventType       *string        `json:"event_type"`
	AITool          *string        `json:"ai_tool"`
	Domain          *string        `json:"domain"`
	Process         *string        `json:"process"`
	ActionTaken     *string        `json:"action_taken"`
	DLPMatches      []DLPMatch     `json:"dlp_matches"`
	RedactedSnippet *string        `json:"redacted_snippet"`
	ContentHash     *string        `json:"content_hash"`
	PolicyVersion   *int64         `json:"policy_version"`
	Upload          *Upload        `json:"upload"`
	ProcessChain    []string       `json:"process_chain"`
	Evidence        []EvidenceItem `json:"evidence"`
	LocalAI         *LocalAI       `json:"local_ai"`
	MCP             *MCP           `json:"mcp"`
	Account         *string        `json:"account"` // optional; nil = not reported

	Occurred time.Time `json:"-"` // parsed OccurredAt, set by ParseEvent
}

type DLPMatch struct {
	Category string `json:"category"`
	Count    *int   `json:"count"`
}

type Upload struct {
	FileName  *string `json:"file_name"`
	SizeBytes *int64  `json:"size_bytes"`
	MimeType  *string `json:"mime_type,omitempty"`
	Scanned   *bool   `json:"scanned,omitempty"`
}

type EvidenceItem struct {
	Detector *string  `json:"detector"`
	Bits     *float64 `json:"bits"`
	Detail   *string  `json:"detail"`
}

// MCP is the mcp object of an mcp_server event: names only, never args, env or URL paths.
type MCP struct {
	Client    *string `json:"client"`
	Name      *string `json:"name"`
	Transport *string `json:"transport"`
	Target    *string `json:"target"`
	// Optional flags the agent decides (agent T24, A94): allowed is false when the server isn't in
	// the policy's allowed_mcp_servers (left out when there is no list); has_secret is true when
	// its config entry holds a secret. Each adds 20 points; a missing flag adds nothing.
	Allowed   *bool `json:"allowed"`
	HasSecret *bool `json:"has_secret"`
}

type LocalAI struct {
	Port        *int    `json:"port"`
	BindAddress *string `json:"bind_address"`
	Server      *string `json:"server,omitempty"`
}

var (
	uuidRe        = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	domainRe      = regexp.MustCompile(`^[a-z0-9.-]+$`)
	contentHashRe = regexp.MustCompile(`^hmac:[0-9a-f]{64}$`)

	eventTypes    = set("ai_access", "dlp_match", "upload", "local_ai_exposed", "mcp_server", "agent_detected", "taint_flow", "canary_touch", "local_model")
	edrTypes      = set("agent_detected", "taint_flow", "canary_touch", "local_model")
	toolTypes     = set("ai_access", "dlp_match", "upload", "taint_flow") // need ai_tool + domain keys
	actions       = set("logged", "warned", "redacted", "blocked")
	// address, codename, confidential_doc: in contract/schemas/common.schema.json since the agent's
	// T55-T57; the desktop agent sends them (codename also from tier 3, T73).
	dlpCategories = set("iban", "credit_card", "afm", "amka", "api_key", "email", "source_code", "person_name", "phone", "address", "codename", "confidential_doc")
	detectors     = set("agent_loop", "lineage", "taint", "canary", "model_load")
	accounts      = set("corporate", "personal", "anonymous", "unknown")
	transports    = set("stdio", "http", "sse")
)

// MaxFuture: an occurred_at further ahead than this is a broken clock (architecture doc, ingest).
const MaxFuture = 24 * time.Hour

// Keys the schema lets be null. Every other key, when present, must not be null.
var nullable = set("ai_tool", "domain", "process", "redacted_snippet", "content_hash", "account")

func set(items ...string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, s := range items {
		m[s] = true
	}
	return m
}

// EventIDOf pulls event_id out of an event that may not validate, for rejected[]. "" if none.
func EventIDOf(raw json.RawMessage) string {
	var probe struct {
		EventID any `json:"event_id"`
	}
	json.Unmarshal(raw, &probe)
	if s, ok := probe.EventID.(string); ok {
		return s
	}
	return ""
}

// ParseEvent decodes and validates one event against agent-event.schema.json. It never echoes field
// values in its errors, because snippets and file names must not end up in logs or responses.
func ParseEvent(raw json.RawMessage, now time.Time) (*Event, error) {
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(raw, &keys); err != nil {
		return nil, errors.New("event must be a JSON object")
	}
	for k, v := range keys {
		if !nullable[k] && bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
			return nil, fmt.Errorf("%s must not be null", k)
		}
	}

	var e Event
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&e); err != nil {
		return nil, fmt.Errorf("invalid event: %s", jsonErrorWithoutValue(err))
	}

	// required everywhere
	switch {
	case e.EventID == nil || !uuidRe.MatchString(*e.EventID):
		return nil, errors.New("event_id must be a lowercase UUID")
	case e.AgentID == nil || !uuidRe.MatchString(*e.AgentID):
		return nil, errors.New("agent_id must be a lowercase UUID")
	case e.OccurredAt == nil:
		return nil, errors.New("occurred_at is required")
	case e.EventType == nil || !eventTypes[*e.EventType]:
		return nil, errors.New("event_type is missing or unknown")
	case e.ActionTaken == nil || !actions[*e.ActionTaken]:
		return nil, errors.New("action_taken is missing or unknown")
	case e.PolicyVersion == nil || *e.PolicyVersion < 1:
		return nil, errors.New("policy_version must be an integer >= 1")
	case e.Account != nil && !accounts[*e.Account]:
		return nil, errors.New("account must be corporate, personal, anonymous or unknown")
	}
	t, err := ParseTimestamp(*e.OccurredAt)
	if err != nil {
		return nil, errors.New("occurred_at " + err.Error())
	}
	if t.After(now.Add(MaxFuture)) {
		return nil, errors.New("occurred_at is more than 24 h in the future")
	}
	e.Occurred = t

	// field formats
	if e.AITool != nil && (*e.AITool == "" || utf8.RuneCountInString(*e.AITool) > 64) {
		return nil, errors.New("ai_tool must be 1-64 characters")
	}
	if e.Domain != nil && (len(*e.Domain) > 253 || !domainRe.MatchString(*e.Domain)) {
		return nil, errors.New("domain must be a lowercase hostname")
	}
	if e.Process != nil && utf8.RuneCountInString(*e.Process) > 128 {
		return nil, errors.New("process must be at most 128 characters")
	}
	for _, m := range e.DLPMatches {
		if !dlpCategories[m.Category] {
			return nil, errors.New("dlp_matches has an unknown category")
		}
		if m.Count == nil || *m.Count < 1 {
			return nil, errors.New("dlp_matches count must be >= 1")
		}
	}
	if e.RedactedSnippet != nil && utf8.RuneCountInString(*e.RedactedSnippet) > 160 {
		return nil, errors.New("redacted_snippet must be at most 160 characters")
	}
	if e.ContentHash != nil && !contentHashRe.MatchString(*e.ContentHash) {
		return nil, errors.New("content_hash must look like hmac:<64 hex>")
	}
	if u := e.Upload; u != nil {
		switch {
		case u.FileName == nil || utf8.RuneCountInString(*u.FileName) > 255:
			return nil, errors.New("upload.file_name is required, at most 255 characters")
		case u.SizeBytes == nil || *u.SizeBytes < 0:
			return nil, errors.New("upload.size_bytes is required, >= 0")
		case u.MimeType != nil && utf8.RuneCountInString(*u.MimeType) > 127:
			return nil, errors.New("upload.mime_type must be at most 127 characters")
		}
	}
	if _, ok := keys["process_chain"]; ok {
		if len(e.ProcessChain) < 1 || len(e.ProcessChain) > 16 {
			return nil, errors.New("process_chain must have 1-16 items")
		}
		for _, p := range e.ProcessChain {
			if p == "" || utf8.RuneCountInString(p) > 128 {
				return nil, errors.New("process_chain items must be 1-128 characters")
			}
		}
	}
	if _, ok := keys["evidence"]; ok {
		if len(e.Evidence) < 1 || len(e.Evidence) > 8 {
			return nil, errors.New("evidence must have 1-8 items")
		}
		for _, ev := range e.Evidence {
			switch {
			case ev.Detector == nil || !detectors[*ev.Detector]:
				return nil, errors.New("evidence.detector is missing or unknown")
			case ev.Bits == nil:
				return nil, errors.New("evidence.bits is required")
			case ev.Detail == nil || utf8.RuneCountInString(*ev.Detail) > 120:
				return nil, errors.New("evidence.detail is required, at most 120 characters")
			}
		}
	}
	if l := e.LocalAI; l != nil {
		switch {
		case l.Port == nil || *l.Port < 1 || *l.Port > 65535:
			return nil, errors.New("local_ai.port must be 1-65535")
		case l.BindAddress == nil:
			return nil, errors.New("local_ai.bind_address is required")
		}
	}

	if m := e.MCP; m != nil {
		switch {
		case m.Client == nil || *m.Client == "" || utf8.RuneCountInString(*m.Client) > 64:
			return nil, errors.New("mcp.client must be 1-64 characters")
		case m.Name == nil || *m.Name == "" || utf8.RuneCountInString(*m.Name) > 128:
			return nil, errors.New("mcp.name must be 1-128 characters")
		case m.Transport == nil || !transports[*m.Transport]:
			return nil, errors.New("mcp.transport must be stdio, http or sse")
		case m.Target == nil || utf8.RuneCountInString(*m.Target) > 253:
			return nil, errors.New("mcp.target is required, at most 253 characters")
		}
	}

	// rules that depend on event_type (the schema's allOf)
	et := *e.EventType
	has := func(k string) bool { _, ok := keys[k]; return ok }
	if et == "dlp_match" {
		if len(e.DLPMatches) == 0 || !has("redacted_snippet") || !has("content_hash") {
			return nil, errors.New("dlp_match needs dlp_matches (at least one), redacted_snippet and content_hash")
		}
	}
	if et == "upload" && e.Upload == nil {
		return nil, errors.New("upload events need upload")
	}
	if et == "mcp_server" && e.MCP == nil {
		return nil, errors.New("mcp_server events need mcp")
	}
	// The schema says mcp is only for mcp_server; the database enforces it, so check here
	// rather than fail the whole batch with a constraint error.
	if et != "mcp_server" && e.MCP != nil {
		return nil, errors.New("mcp is only for mcp_server events")
	}
	if et == "local_ai_exposed" && e.LocalAI == nil {
		return nil, errors.New("local_ai_exposed events need local_ai")
	}
	if toolTypes[et] && (!has("ai_tool") || !has("domain")) {
		return nil, fmt.Errorf("%s events need ai_tool and domain", et)
	}
	if edrTypes[et] && (!has("process") || !has("process_chain") || !has("evidence")) {
		return nil, fmt.Errorf("%s events need process, process_chain and evidence", et)
	}
	if *e.ActionTaken == "redacted" && et != "dlp_match" {
		return nil, errors.New("action_taken redacted is only for dlp_match events")
	}
	return &e, nil
}

// jsonErrorWithoutValue keeps a decoder error useful (which field, which type) without the
// offending value, which could be a snippet.
func jsonErrorWithoutValue(err error) string {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		return fmt.Sprintf("%s has the wrong type (want %s)", typeErr.Field, typeErr.Type)
	}
	msg := err.Error()
	if strings.HasPrefix(msg, "json: unknown field") {
		return msg // names the field, not a value
	}
	return "malformed JSON"
}
