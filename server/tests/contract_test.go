package tests

// P1 · Sensor payload validation (internal/contract). Pure, no database.

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/contract"
)

// ---------------------------------------------------------------- timestamps

func TestParseTimestamp(t *testing.T) {
	for s, ok := range map[string]bool{
		"2026-11-16T09:41:07Z":      true,
		"2026-11-16T09:41:07.123Z":  true,
		"2026-11-16T09:41:07+02:00": false, // contract: UTC, ends in Z
		"2026-11-16 09:41:07Z":      false,
		"yesterdayZ":                false,
		"":                          false,
	} {
		if _, err := contract.ParseTimestamp(s); (err == nil) != ok {
			t.Errorf("ParseTimestamp(%q) err=%v, want ok=%v", s, err, ok)
		}
	}
}

// ---------------------------------------------------------------- register

func TestRegisterRequestValidate(t *testing.T) {
	base := contract.RegisterRequest{Kind: "agent", Hostname: "h", OS: "linux", AgentVersion: "0.1.0", OSUser: "u"}
	cases := []struct {
		name    string
		mutate  func(*contract.RegisterRequest)
		wantErr bool
	}{
		{"valid agent", func(r *contract.RegisterRequest) {}, false},
		{"valid extension with chrome", func(r *contract.RegisterRequest) { r.Kind = "extension"; r.Browser = str("chrome") }, false},
		{"valid extension with edge", func(r *contract.RegisterRequest) { r.Kind = "extension"; r.Browser = str("edge") }, false},
		{"extension without browser", func(r *contract.RegisterRequest) { r.Kind = "extension" }, false},
		{"edr", func(r *contract.RegisterRequest) { r.Kind = "edr" }, false},
		{"demo", func(r *contract.RegisterRequest) { r.Kind = "demo" }, false},
		{"unknown kind", func(r *contract.RegisterRequest) { r.Kind = "robot" }, true},
		{"firefox is not a contract browser", func(r *contract.RegisterRequest) { r.Kind = "extension"; r.Browser = str("firefox") }, true},
		{"browser on a desktop agent", func(r *contract.RegisterRequest) { r.Browser = str("chrome") }, true},
		{"bad os", func(r *contract.RegisterRequest) { r.OS = "netbsd" }, true},
		{"bad version", func(r *contract.RegisterRequest) { r.AgentVersion = "1.0" }, true},
		{"empty hostname", func(r *contract.RegisterRequest) { r.Hostname = "" }, true},
		{"long hostname", func(r *contract.RegisterRequest) { r.Hostname = strings.Repeat("h", 129) }, true},
		{"long os_version", func(r *contract.RegisterRequest) { r.OSVersion = strings.Repeat("v", 65) }, true},
		{"empty os_user", func(r *contract.RegisterRequest) { r.OSUser = "" }, true},
		{"254-character email is fine", func(r *contract.RegisterRequest) { r.OSUser = strings.Repeat("a", 242) + "@example.com" }, false},
	}
	for _, c := range cases {
		r := base
		c.mutate(&r)
		if err := r.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", c.name, err, c.wantErr)
		}
	}
}

func TestRegisterContractExamplesValidate(t *testing.T) {
	for _, ex := range []string{"register-request.agent.json", "register-request.extension.json", "register-request.edr.json"} {
		var r contract.RegisterRequest
		if err := json.Unmarshal([]byte(contractExample(t, ex)), &r); err != nil {
			t.Fatal(err)
		}
		if err := r.Validate(); err != nil {
			t.Errorf("%s: %v", ex, err)
		}
	}
}

// ---------------------------------------------------------------- heartbeat

func TestHeartbeatRequestValidate(t *testing.T) {
	n := func(i int) *int { return &i }
	ok := contract.HeartbeatRequest{Status: "ok", SentAt: str("2026-11-16T10:00:00Z")}
	cases := []struct {
		name    string
		mutate  func(*contract.HeartbeatRequest)
		wantErr bool
	}{
		{"valid", func(h *contract.HeartbeatRequest) {}, false},
		{"degraded with detail", func(h *contract.HeartbeatRequest) { h.Status = "degraded"; h.Detail = str("proxy down") }, false},
		{"queue depth 0", func(h *contract.HeartbeatRequest) { h.QueueDepth = n(0) }, false},
		{"bad status", func(h *contract.HeartbeatRequest) { h.Status = "fine" }, true},
		{"missing sent_at", func(h *contract.HeartbeatRequest) { h.SentAt = nil }, true},
		{"sent_at not UTC", func(h *contract.HeartbeatRequest) { h.SentAt = str("2026-11-16T10:00:00+02:00") }, true},
		{"negative queue depth", func(h *contract.HeartbeatRequest) { h.QueueDepth = n(-1) }, true},
		{"detail of 200 Greek characters fits", func(h *contract.HeartbeatRequest) { h.Detail = str(strings.Repeat("Ω", 200)) }, false},
		{"detail over 200", func(h *contract.HeartbeatRequest) { h.Detail = str(strings.Repeat("x", 201)) }, true},
	}
	for _, c := range cases {
		h := ok
		c.mutate(&h)
		if err := h.Validate(); (err != nil) != c.wantErr {
			t.Errorf("%s: Validate() = %v, wantErr %v", c.name, err, c.wantErr)
		}
	}
}

// ---------------------------------------------------------------- events

var validateNow = time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)

// baseEvent is a valid dlp_match event as a map, so each case can change one thing.
func baseEvent() map[string]any {
	return map[string]any{
		"event_id":         "6b4cb242-4a23-4596-a217-beaddbc496cb",
		"agent_id":         "90c192cf-d3ac-44af-8f21-ddb66cad4a26",
		"occurred_at":      "2026-11-16T09:58:00Z",
		"event_type":       "dlp_match",
		"ai_tool":          "ChatGPT",
		"domain":           "chatgpt.com",
		"process":          "chrome",
		"action_taken":     "redacted",
		"dlp_matches":      []any{map[string]any{"category": "iban", "count": 1}},
		"redacted_snippet": "Please check IBAN GR16 **** **** 4421",
		"content_hash":     "hmac:" + strings.Repeat("a", 64),
		"policy_version":   4,
	}
}

func edrEvent() map[string]any {
	return map[string]any{
		"event_id":       "3f9a2c71-5b8e-4d0a-9c6f-1e2d3b4a5c6d",
		"agent_id":       "90c192cf-d3ac-44af-8f21-ddb66cad4a26",
		"occurred_at":    "2026-11-16T09:58:00Z",
		"event_type":     "canary_touch",
		"ai_tool":        nil,
		"domain":         nil,
		"process":        "python3",
		"action_taken":   "logged",
		"policy_version": 4,
		"process_chain":  []any{"bash", "python3"},
		"evidence":       []any{map[string]any{"detector": "canary", "bits": 9.0, "detail": "fake .env opened"}},
	}
}

func parseMap(t *testing.T, m map[string]any) (*contract.Event, error) {
	t.Helper()
	raw, _ := json.Marshal(m)
	return contract.ParseEvent(raw, validateNow)
}

func TestContractExampleEventsAreValid(t *testing.T) {
	var batch []json.RawMessage
	if err := json.Unmarshal([]byte(contractExample(t, "events-batch-request.json")), &batch); err != nil {
		t.Fatal(err)
	}
	later := time.Date(2026, 11, 18, 0, 0, 0, 0, time.UTC) // the EDR example is dated 17 Nov
	for i, raw := range batch {
		if _, err := contract.ParseEvent(raw, later); err != nil {
			t.Errorf("example event %d: %v", i, err)
		}
	}
}

func TestParseEventKeepsParsedTime(t *testing.T) {
	e, err := parseMap(t, baseEvent())
	if err != nil {
		t.Fatal(err)
	}
	if !e.Occurred.Equal(time.Date(2026, 11, 16, 9, 58, 0, 0, time.UTC)) {
		t.Fatalf("Occurred = %v", e.Occurred)
	}
}

func TestParseEvent(t *testing.T) {
	type mod = func(map[string]any)
	cases := []struct {
		name    string
		base    func() map[string]any
		mutate  mod
		wantErr string // "" = valid
	}{
		{"valid dlp_match", baseEvent, func(e map[string]any) {}, ""},
		{"valid EDR event with null tool", edrEvent, func(e map[string]any) {}, ""},
		{"null content_hash is allowed when present", baseEvent, func(e map[string]any) { e["content_hash"] = nil }, ""},
		{"160 Greek characters fit (characters, not bytes)", baseEvent, func(e map[string]any) { e["redacted_snippet"] = strings.Repeat("Ω", 160) }, ""},
		{"old events are fine (offline queue)", baseEvent, func(e map[string]any) { e["occurred_at"] = "2026-10-01T00:00:00Z" }, ""},
		{"exactly 24 h ahead is fine", baseEvent, func(e map[string]any) { e["occurred_at"] = "2026-11-17T10:00:00Z" }, ""},
		{"upload with upload object", baseEvent, func(e map[string]any) {
			e["event_type"], e["action_taken"] = "upload", "logged"
			e["upload"] = map[string]any{"file_name": "a.csv", "size_bytes": 10, "scanned": false}
		}, ""},
		{"local_ai_exposed with local_ai", edrEvent, func(e map[string]any) {
			e["event_type"] = "local_ai_exposed"
			delete(e, "process_chain")
			delete(e, "evidence")
			e["local_ai"] = map[string]any{"port": 11434, "bind_address": "0.0.0.0", "server": "Ollama"}
		}, ""},

		{"account personal", baseEvent, func(e map[string]any) { e["account"] = "personal" }, ""},
		{"account null", baseEvent, func(e map[string]any) { e["account"] = nil }, ""},
		{"unknown account kind", baseEvent, func(e map[string]any) { e["account"] = "work" }, "account"},

		{"not an object", nil, nil, "JSON object"},
		{"unknown field", baseEvent, func(e map[string]any) { e["prompt"] = "x" }, "unknown field"},
		{"unknown nested field", baseEvent, func(e map[string]any) {
			e["dlp_matches"] = []any{map[string]any{"category": "iban", "count": 1, "value": "x"}}
		}, "unknown field"},
		{"missing event_id", baseEvent, func(e map[string]any) { delete(e, "event_id") }, "event_id"},
		{"uppercase UUID", baseEvent, func(e map[string]any) { e["event_id"] = strings.ToUpper(e["event_id"].(string)) }, "event_id"},
		{"bad agent_id", baseEvent, func(e map[string]any) { e["agent_id"] = "agent-1" }, "agent_id"},
		{"unknown event_type", baseEvent, func(e map[string]any) { e["event_type"] = "mcp_tool" }, "event_type"},
		{"person_name and phone categories", baseEvent, func(e map[string]any) {
			e["dlp_matches"] = []any{map[string]any{"category": "person_name", "count": 2}, map[string]any{"category": "phone", "count": 1}}
		}, ""},
		{"address, codename and confidential_doc categories", baseEvent, func(e map[string]any) {
			e["dlp_matches"] = []any{map[string]any{"category": "address", "count": 1}, map[string]any{"category": "codename", "count": 2}, map[string]any{"category": "confidential_doc", "count": 1}}
		}, ""},
		{"mcp on a dlp_match event", baseEvent, func(e map[string]any) {
			e["mcp"] = map[string]any{"client": "Cursor", "name": "github", "transport": "http", "target": "api.github.com"}
		}, "only for mcp_server"},
		{"sensors can't send sensor_silent", baseEvent, func(e map[string]any) { e["event_type"] = "sensor_silent" }, "event_type"},
		{"unknown action", baseEvent, func(e map[string]any) { e["action_taken"] = "ignored" }, "action_taken"},
		{"old category national_id", baseEvent, func(e map[string]any) {
			e["dlp_matches"] = []any{map[string]any{"category": "national_id", "count": 1}}
		}, "category"},
		{"zero count", baseEvent, func(e map[string]any) {
			e["dlp_matches"] = []any{map[string]any{"category": "iban", "count": 0}}
		}, "count"},
		{"dlp_matches null", baseEvent, func(e map[string]any) { e["dlp_matches"] = nil }, "must not be null"},
		{"policy_version null", baseEvent, func(e map[string]any) { e["policy_version"] = nil }, "must not be null"},
		{"policy_version 0", baseEvent, func(e map[string]any) { e["policy_version"] = 0 }, "policy_version"},
		{"dlp_match without content_hash key", baseEvent, func(e map[string]any) { delete(e, "content_hash") }, "dlp_match needs"},
		{"dlp_match without snippet key", baseEvent, func(e map[string]any) { delete(e, "redacted_snippet") }, "dlp_match needs"},
		{"dlp_match with empty matches", baseEvent, func(e map[string]any) { e["dlp_matches"] = []any{} }, "dlp_match needs"},
		{"snippet over 160", baseEvent, func(e map[string]any) { e["redacted_snippet"] = strings.Repeat("x", 161) }, "redacted_snippet"},
		{"plain sha256 hash", baseEvent, func(e map[string]any) { e["content_hash"] = strings.Repeat("a", 64) }, "content_hash"},
		{"uppercase domain", baseEvent, func(e map[string]any) { e["domain"] = "ChatGPT.com" }, "domain"},
		{"empty ai_tool", baseEvent, func(e map[string]any) { e["ai_tool"] = "" }, "ai_tool"},
		{"timestamp without Z", baseEvent, func(e map[string]any) { e["occurred_at"] = "2026-11-16T09:58:00+02:00" }, "occurred_at"},
		{"more than 24 h ahead", baseEvent, func(e map[string]any) { e["occurred_at"] = "2026-11-17T10:00:01Z" }, "24 h"},
		{"redacted on ai_access", baseEvent, func(e map[string]any) { e["event_type"] = "ai_access" }, "redacted"},
		{"ai_access without domain key", baseEvent, func(e map[string]any) {
			e["event_type"], e["action_taken"] = "ai_access", "logged"
			delete(e, "domain")
		}, "ai_tool and domain"},
		{"taint_flow without ai_tool key", edrEvent, func(e map[string]any) {
			e["event_type"] = "taint_flow"
			delete(e, "ai_tool")
		}, "ai_tool and domain"},
		{"upload without upload object", baseEvent, func(e map[string]any) { e["event_type"], e["action_taken"] = "upload", "logged" }, "upload"},
		{"upload missing size", baseEvent, func(e map[string]any) {
			e["event_type"], e["action_taken"] = "upload", "logged"
			e["upload"] = map[string]any{"file_name": "a.csv"}
		}, "size_bytes"},
		{"EDR without evidence", edrEvent, func(e map[string]any) { delete(e, "evidence") }, "evidence"},
		{"EDR without process key", edrEvent, func(e map[string]any) { delete(e, "process") }, "process"},
		{"empty process_chain", edrEvent, func(e map[string]any) { e["process_chain"] = []any{} }, "process_chain"},
		{"nine evidence items", edrEvent, func(e map[string]any) {
			items := []any{}
			for i := 0; i < 9; i++ {
				items = append(items, map[string]any{"detector": "taint", "bits": 1.0, "detail": "d"})
			}
			e["evidence"] = items
		}, "1-8"},
		{"unknown detector", edrEvent, func(e map[string]any) {
			e["evidence"] = []any{map[string]any{"detector": "gut_feeling", "bits": 1.0, "detail": "d"}}
		}, "detector"},
		{"evidence detail over 120", edrEvent, func(e map[string]any) {
			e["evidence"] = []any{map[string]any{"detector": "taint", "bits": 1.0, "detail": strings.Repeat("d", 121)}}
		}, "detail"},
		{"local_ai_exposed needs local_ai", edrEvent, func(e map[string]any) {
			e["event_type"] = "local_ai_exposed"
			delete(e, "process_chain")
			delete(e, "evidence")
		}, "local_ai"},
		{"local_ai port 0", edrEvent, func(e map[string]any) {
			e["event_type"] = "local_ai_exposed"
			delete(e, "process_chain")
			delete(e, "evidence")
			e["local_ai"] = map[string]any{"port": 0, "bind_address": "0.0.0.0"}
		}, "port"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var err error
			if c.base == nil {
				_, err = contract.ParseEvent(json.RawMessage(`[1,2]`), validateNow)
			} else {
				m := c.base()
				c.mutate(m)
				_, err = parseMap(t, m)
			}
			switch {
			case c.wantErr == "" && err != nil:
				t.Fatalf("want valid, got %v", err)
			case c.wantErr != "" && err == nil:
				t.Fatalf("want error containing %q, got valid", c.wantErr)
			case c.wantErr != "" && !strings.Contains(err.Error(), c.wantErr):
				t.Fatalf("error %q does not mention %q", err, c.wantErr)
			}
		})
	}
}

// Raw content must never travel: a rejected event's error can't echo the value it rejected.
func TestParseEventErrorsNeverEchoValues(t *testing.T) {
	secret := "GR1601101250000000012300695"
	for name, mutate := range map[string]func(map[string]any){
		"wrong type":     func(e map[string]any) { e["redacted_snippet"] = []any{secret} },
		"too long":       func(e map[string]any) { e["redacted_snippet"] = strings.Repeat(secret, 7) },
		"bad hash":       func(e map[string]any) { e["content_hash"] = secret },
		"bad domain":     func(e map[string]any) { e["domain"] = secret },
		"count as text":  func(e map[string]any) { e["dlp_matches"] = []any{map[string]any{"category": "iban", "count": secret}} },
		"bad event_type": func(e map[string]any) { e["event_type"] = secret },
	} {
		e := baseEvent()
		mutate(e)
		if _, err := parseMap(t, e); err == nil || strings.Contains(err.Error(), secret) {
			t.Errorf("%s: error %v is missing or echoes the value", name, err)
		}
	}
}

func TestEventIDOf(t *testing.T) {
	for raw, want := range map[string]string{
		`{"event_id":"abc","x":1}`: "abc",
		`{"event_id":5}`:           "",
		`{}`:                       "",
		`not json`:                 "",
	} {
		if got := contract.EventIDOf(json.RawMessage(raw)); got != want {
			t.Errorf("EventIDOf(%s) = %q, want %q", raw, got, want)
		}
	}
}

// The contract's mcp_server example, and what breaks it.
func TestParseMCPServerEvent(t *testing.T) {
	ex := contractExample(t, "agent-event.mcp-server.json")
	if e, err := contract.ParseEvent(json.RawMessage(ex), validateNow); err != nil || *e.MCP.Name != "filesystem" {
		t.Fatalf("contract example: %v", err)
	}
	for name, c := range map[string]struct {
		mutate  func(map[string]any)
		wantErr string
	}{
		"no mcp":           {func(e map[string]any) { delete(e, "mcp") }, "need mcp"},
		"bad transport":    {func(e map[string]any) { e["mcp"].(map[string]any)["transport"] = "websocket" }, "mcp.transport"},
		"empty name":       {func(e map[string]any) { e["mcp"].(map[string]any)["name"] = "" }, "mcp.name"},
		"name too long":    {func(e map[string]any) { e["mcp"].(map[string]any)["name"] = strings.Repeat("n", 129) }, "mcp.name"},
		"no target":        {func(e map[string]any) { delete(e["mcp"].(map[string]any), "target") }, "mcp.target"},
		"empty target ok":  {func(e map[string]any) { e["mcp"].(map[string]any)["target"] = "" }, ""},
		"both flags":       {func(e map[string]any) { m := e["mcp"].(map[string]any); m["allowed"] = false; m["has_secret"] = true }, ""},
		"old secret field": {func(e map[string]any) { e["mcp"].(map[string]any)["secret_in_config"] = true }, "unknown field"},
		"args not allowed": {func(e map[string]any) { e["mcp"].(map[string]any)["args"] = []string{"--token", "x"} }, "unknown field"},
		"env not allowed":  {func(e map[string]any) { e["mcp"].(map[string]any)["env"] = map[string]string{"K": "v"} }, "unknown field"},
	} {
		var m map[string]any
		json.Unmarshal([]byte(ex), &m)
		c.mutate(m)
		raw, _ := json.Marshal(m)
		_, err := contract.ParseEvent(raw, validateNow)
		switch {
		case c.wantErr == "" && err != nil:
			t.Errorf("%s: %v", name, err)
		case c.wantErr != "" && (err == nil || !strings.Contains(err.Error(), c.wantErr)):
			t.Errorf("%s: error %v, want %q", name, err, c.wantErr)
		}
	}
}
