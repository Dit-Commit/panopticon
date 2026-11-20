package tests

// P1 · Scoring (internal/scoring). Pure, no database.

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/scoring"
)

var (
	noTool   = scoring.Tool{}
	unknown  = scoring.Tool{Named: true}
	copilot  = scoring.Tool{Named: true, InCatalog: true, Sanctioned: true, Rating: "low"}
	chatgpt  = scoring.Tool{Named: true, InCatalog: true, Rating: "high"}
	claude   = scoring.Tool{Named: true, InCatalog: true, Rating: "medium"}
	lowRated = scoring.Tool{Named: true, InCatalog: true, Rating: "low"}
)

func TestToolPoints(t *testing.T) {
	cases := []struct {
		name string
		tool scoring.Tool
		want int
	}{
		{"no tool named", noTool, 0},
		{"named but not in catalog", unknown, 30},
		{"sanctioned overrides rating", copilot, 0},
		{"low", lowRated, 10},
		{"medium", claude, 20},
		{"high", chatgpt, 30},
		{"unexpected rating scores as high", scoring.Tool{Named: true, InCatalog: true, Rating: "??"}, 30},
	}
	for _, c := range cases {
		if got := scoring.ToolPoints(c.tool); got != c.want {
			t.Errorf("%s: ToolPoints = %d, want %d", c.name, got, c.want)
		}
	}
}

// The examples are the architecture doc's own (Go server → Scoring, EDR, demo loop) and the seed's.
func TestScore(t *testing.T) {
	cases := []struct {
		name      string
		eventType string
		tool      scoring.Tool
		cats      []string
		wantRisk  int
		wantSev   string
	}{
		{"opens sanctioned Copilot", "ai_access", copilot, nil, 10, "low"},
		{"opens unknown tool", "ai_access", unknown, nil, 40, "medium"},
		{"opens high-risk tool", "ai_access", chatgpt, nil, 40, "medium"},
		{"IBAN into ChatGPT (demo step 2)", "dlp_match", chatgpt, []string{"iban"}, 65, "high"},
		{"card into ChatGPT", "dlp_match", chatgpt, []string{"credit_card"}, 75, "critical"},
		{"upload to ChatGPT", "upload", chatgpt, nil, 45, "medium"},
		{"api key + source code into ChatGPT", "dlp_match", chatgpt, []string{"api_key", "source_code"}, 80, "critical"},
		{"afm, amka, email into ChatGPT", "dlp_match", chatgpt, []string{"afm", "amka", "email"}, 80, "critical"},
		{"repeated category counts once", "dlp_match", chatgpt, []string{"iban", "iban"}, 65, "high"},
		{"IBAN + email into medium tool", "dlp_match", claude, []string{"iban", "email"}, 60, "high"},
		{"card + email into medium tool", "dlp_match", claude, []string{"credit_card", "email"}, 70, "high"},
		{"email into sanctioned tool", "dlp_match", copilot, []string{"email"}, 10, "low"},
		{"unknown category weighs 0", "dlp_match", chatgpt, []string{"national_id"}, 30, "medium"},
		{"name into ChatGPT", "dlp_match", chatgpt, []string{"person_name"}, 40, "medium"},
		{"confidential document into ChatGPT", "dlp_match", chatgpt, []string{"confidential_doc"}, 70, "high"},
		{"codename into ChatGPT", "dlp_match", chatgpt, []string{"codename"}, 60, "high"},
		{"address into ChatGPT", "dlp_match", chatgpt, []string{"address"}, 40, "medium"},
		{"phone + email into ChatGPT", "dlp_match", chatgpt, []string{"phone", "email"}, 45, "medium"},
		{"name next to an IBAN: +5 extra, +10 name bonus", "dlp_match", chatgpt, []string{"person_name", "iban"}, 80, "critical"},
		{"name next to an AFM", "dlp_match", claude, []string{"person_name", "afm"}, 75, "critical"},
		{"name + phone: no bonus (not identifying data)", "dlp_match", chatgpt, []string{"person_name", "phone"}, 45, "medium"},
		{"bonus counts once", "dlp_match", chatgpt, []string{"person_name", "iban", "credit_card"}, 95, "critical"},
		{"MCP server found (tool points 0 at ingest)", "mcp_server", noTool, nil, 10, "low"},
		{"taint flow to medium tool", "taint_flow", claude, nil, 60, "high"},
		{"taint flow by unknown tool (Claude Code)", "taint_flow", unknown, nil, 70, "high"},
		{"canary touched by high-risk tool", "canary_touch", chatgpt, nil, 90, "critical"},
		{"agent detected, unknown tool", "agent_detected", unknown, nil, 55, "high"},
		{"local model, no tool", "local_model", noTool, nil, 10, "low"},
		{"exposed local AI server, no tool", "local_ai_exposed", noTool, nil, 30, "medium"},
		{"capped at 100", "canary_touch", chatgpt, []string{"api_key", "credit_card", "afm", "amka"}, 100, "critical"},
	}
	for _, c := range cases {
		risk, sev := scoring.Score(c.eventType, scoring.ToolPoints(c.tool), c.cats)
		if risk != c.wantRisk || sev != c.wantSev {
			t.Errorf("%s: got %d %s, want %d %s", c.name, risk, sev, c.wantRisk, c.wantSev)
		}
	}
}

func TestSeverityBands(t *testing.T) {
	for risk, want := range map[int]string{0: "low", 24: "low", 25: "medium", 49: "medium",
		50: "high", 74: "high", 75: "critical", 100: "critical"} {
		if got := scoring.Severity(risk); got != want {
			t.Errorf("Severity(%d) = %s, want %s", risk, got, want)
		}
	}
}

func TestOnlyHighAndCriticalAlert(t *testing.T) {
	for sev, want := range map[string]bool{"low": false, "medium": false, "high": true, "critical": true} {
		if got := scoring.Alerts(sev); got != want {
			t.Errorf("Alerts(%s) = %v", sev, got)
		}
	}
}

func TestEmployeeRisk(t *testing.T) {
	cases := []struct{ max, hc, want int }{
		{0, 0, 0},
		{10, 0, 6},     // only Copilot visits
		{65, 2, 43},    // 39 + 4
		{80, 3, 54},    // 48 + 6 (the e2e run's netemployee7)
		{70, 4, 50},    // 42 + 8
		{100, 40, 100}, // 60 + 40, count term capped at 100
	}
	for _, c := range cases {
		if got := scoring.EmployeeRisk(c.max, c.hc); got != c.want {
			t.Errorf("EmployeeRisk(%d, %d) = %d, want %d", c.max, c.hc, got, c.want)
		}
	}
}

func TestLookup(t *testing.T) {
	catalog := []scoring.CatalogTool{
		{Name: "ChatGPT", Rating: "high", Domains: []string{"chatgpt.com", "chat.openai.com"}},
		{Name: "Microsoft Copilot", Rating: "low", Sanctioned: true, Domains: []string{"copilot.microsoft.com"}},
	}
	cases := []struct {
		name         string
		tool, domain *string
		want         scoring.Tool
	}{
		{"by name", str("ChatGPT"), nil, scoring.Tool{Named: true, InCatalog: true, Rating: "high"}},
		{"sanctioned flag comes along", str("Microsoft Copilot"), nil, scoring.Tool{Named: true, InCatalog: true, Sanctioned: true, Rating: "low"}},
		{"other name, catalog domain", str("OpenAI"), str("chatgpt.com"), scoring.Tool{Named: true, InCatalog: true, Rating: "high"}},
		{"subdomain of a catalog domain", str("x"), str("ab.chatgpt.com"), scoring.Tool{Named: true, InCatalog: true, Rating: "high"}},
		{"suffix that isn't a subdomain", str("x"), str("notchatgpt.com"), scoring.Tool{Named: true}},
		{"unknown name, no domain", str("Codex CLI"), nil, scoring.Tool{Named: true}},
		{"name is case-sensitive", str("chatgpt"), nil, scoring.Tool{Named: true}},
		{"no tool at all", nil, str("chatgpt.com"), scoring.Tool{}},
	}
	for _, c := range cases {
		if got := scoring.Lookup(catalog, c.tool, c.domain); got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestRateTool(t *testing.T) {
	yes, no := true, false
	eea, us := "eea", "us"
	d0, d30, d31 := 0, 30, 31
	cases := []struct {
		name    string
		attrs   scoring.ToolAttrs
		rating  string
		reasons string
	}{
		{"all safe", scoring.ToolAttrs{TrainsOnData: &no, DataRegion: &eea, RetentionDays: &d30}, "low", ""},
		{"zero retention", scoring.ToolAttrs{TrainsOnData: &no, DataRegion: &eea, RetentionDays: &d0}, "low", ""},
		{"retention 31", scoring.ToolAttrs{TrainsOnData: &no, DataRegion: &eea, RetentionDays: &d31}, "medium", "retention_over_30_days:5"},
		{"outside EEA", scoring.ToolAttrs{TrainsOnData: &no, DataRegion: &us, RetentionDays: &d30}, "medium", "outside_eea:10"},
		{"trains", scoring.ToolAttrs{TrainsOnData: &yes, DataRegion: &eea, RetentionDays: &d30}, "medium", "trains_on_data:15"},
		{"US + retention", scoring.ToolAttrs{TrainsOnData: &no, DataRegion: &us, RetentionDays: nil}, "medium", "outside_eea:10 retention_unknown:5"},
		{"trains + outside", scoring.ToolAttrs{TrainsOnData: &yes, DataRegion: &us, RetentionDays: &d30}, "high", "trains_on_data:15 outside_eea:10"},
		{"all unknown", scoring.ToolAttrs{}, "high", "trains_on_data_unknown:15 region_unknown:10 retention_unknown:5"},
		{"worst", scoring.ToolAttrs{TrainsOnData: &yes, DataRegion: &us, RetentionDays: &d31}, "high", "trains_on_data:15 outside_eea:10 retention_over_30_days:5"},
	}
	for _, c := range cases {
		rating, reasons := scoring.RateTool(c.attrs)
		var got []string
		for _, r := range reasons {
			got = append(got, fmt.Sprintf("%s:%d", r.Reason, r.Points))
		}
		if rating != c.rating || strings.Join(got, " ") != c.reasons {
			t.Errorf("%s: %s %v, want %s [%s]", c.name, rating, got, c.rating, c.reasons)
		}
		if reasons == nil {
			t.Errorf("%s: reasons is nil; the contract wants [] for none", c.name)
		}
	}
}

func TestAccountToolPoints(t *testing.T) {
	for _, c := range []struct {
		account    string
		tool, want int
	}{
		{"", 30, 30}, {"unknown", 20, 20}, // not reported or unknown: the tool decides
		{"corporate", 30, 0}, {"corporate", 0, 0}, // company tenant counts as sanctioned
		{"personal", 0, 20}, {"personal", 10, 20}, {"personal", 30, 30}, // at least 20
		{"anonymous", 0, 30}, {"anonymous", 10, 30},
	} {
		if got := scoring.AccountToolPoints(c.account, c.tool); got != c.want {
			t.Errorf("AccountToolPoints(%q, %d) = %d, want %d", c.account, c.tool, got, c.want)
		}
	}
}
