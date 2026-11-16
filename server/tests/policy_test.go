package tests

// P1 · Policy resolver (internal/policy). Pure, no database.

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/policy"
)

func defaultRecord() policy.Record {
	return policy.Record{
		Version:             1,
		Mode:                str("warn"),
		FailMode:            str("closed"),
		AllowedAITools:      []string{"Microsoft Copilot"},
		BlockedAITools:      []string{},
		DLPCategories:       []string{"iban", "credit_card"},
		CoachMessage:        str("default message"),
		ApprovedAlternative: str("Microsoft Copilot"),
	}
}

var testCatalog = map[string][]string{
	"ChatGPT":   {"chatgpt.com", "chat.openai.com"},
	"NoDomains": {},
}

func TestPolicyDefaultOnly(t *testing.T) {
	e := policy.Resolve(defaultRecord(), nil, nil, testCatalog)
	if e.Mode != "warn" || e.FailMode != "closed" || e.PolicyVersion != 1 || e.CoachMessage != "default message" {
		t.Fatalf("got %+v", e)
	}
	if e.HeartbeatSeconds != 30 {
		t.Fatalf("heartbeat_seconds = %d", e.HeartbeatSeconds)
	}
}

func TestPolicyToolsWithoutDomainsAreLeftOut(t *testing.T) {
	e := policy.Resolve(defaultRecord(), nil, nil, testCatalog)
	want := map[string][]string{"ChatGPT": {"chatgpt.com", "chat.openai.com"}}
	if !reflect.DeepEqual(e.AIToolDomains, want) {
		t.Fatalf("ai_tool_domains = %v", e.AIToolDomains)
	}
}

func TestPolicyDepartmentOverridesOnlyItsSetFields(t *testing.T) {
	dept := &policy.Record{Version: 5, Mode: str("block")}
	e := policy.Resolve(defaultRecord(), dept, nil, testCatalog)
	if e.Mode != "block" {
		t.Fatalf("mode = %s, want block", e.Mode)
	}
	if e.FailMode != "closed" || !reflect.DeepEqual(e.DLPCategories, []string{"iban", "credit_card"}) {
		t.Fatalf("inherited fields changed: %+v", e)
	}
}

func TestPolicyEmployeeBeatsDepartment(t *testing.T) {
	dept := &policy.Record{Version: 5, Mode: str("block"), FailMode: str("open")}
	emp := &policy.Record{Version: 3, Mode: str("monitor")}
	e := policy.Resolve(defaultRecord(), dept, emp, testCatalog)
	if e.Mode != "monitor" || e.FailMode != "open" {
		t.Fatalf("mode=%s fail_mode=%s, want monitor/open", e.Mode, e.FailMode)
	}
}

func TestPolicyVersionIsHighestOfApplyingRecords(t *testing.T) {
	if v := policy.Resolve(defaultRecord(), &policy.Record{Version: 7}, &policy.Record{Version: 4}, testCatalog).PolicyVersion; v != 7 {
		t.Fatalf("version = %d, want 7", v)
	}
}

func TestPolicyEmptyListOverridesButNilInherits(t *testing.T) {
	dept := &policy.Record{Version: 2, AllowedAITools: []string{}} // explicitly allow nothing
	e := policy.Resolve(defaultRecord(), dept, nil, testCatalog)
	if e.AllowedAITools == nil || len(e.AllowedAITools) != 0 {
		t.Fatalf("allowed = %#v, want empty non-nil", e.AllowedAITools)
	}
	if !reflect.DeepEqual(e.DLPCategories, []string{"iban", "credit_card"}) {
		t.Fatalf("nil dlp_categories didn't inherit: %v", e.DLPCategories)
	}
}

func TestPolicyArraysAreNeverNullInJSON(t *testing.T) {
	def := defaultRecord()
	def.BlockedAITools = nil
	raw, _ := json.Marshal(policy.Resolve(def, nil, nil, nil))
	var m map[string]any
	json.Unmarshal(raw, &m)
	for _, k := range []string{"allowed_ai_tools", "blocked_ai_tools", "dlp_categories", "ai_tool_domains"} {
		if m[k] == nil {
			t.Errorf("%s encodes as null", k)
		}
	}
}

func TestPolicyEffectiveHasTheContractKeys(t *testing.T) {
	raw, _ := json.Marshal(policy.Resolve(defaultRecord(), nil, nil, testCatalog))
	sameKeys(t, "effective policy", raw, "policy-effective.json")
}

func TestPolicyAllowedMCPServersInheritAndOverride(t *testing.T) {
	// no list on the default: effective null (the agent then leaves mcp.allowed out)
	if e := policy.Resolve(defaultRecord(), nil, nil, testCatalog); e.AllowedMCPServers != nil {
		t.Errorf("no list: %v, want nil (null in JSON)", e.AllowedMCPServers)
	}
	def := defaultRecord()
	def.AllowedMCPServers = []string{"filesystem"}
	if e := policy.Resolve(def, nil, nil, testCatalog); len(e.AllowedMCPServers) != 1 {
		t.Errorf("default list: %v", e.AllowedMCPServers)
	}
	dept := &policy.Record{Version: 5} // nil = inherit
	if e := policy.Resolve(def, dept, nil, testCatalog); len(e.AllowedMCPServers) != 1 {
		t.Errorf("department inherits: %v", e.AllowedMCPServers)
	}
	emp := &policy.Record{Version: 6, AllowedMCPServers: []string{}} // empty = allows none
	if e := policy.Resolve(def, dept, emp, testCatalog); e.AllowedMCPServers == nil || len(e.AllowedMCPServers) != 0 {
		t.Errorf("employee override to none: %v", e.AllowedMCPServers)
	}
}
