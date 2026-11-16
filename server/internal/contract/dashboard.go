package contract

import (
	"encoding/json"
	"errors"
	"unicode/utf8"
)

// Enum checks, for query parameters and dashboard bodies. The values are common.schema.json's.
var (
	severities  = set("low", "medium", "high", "critical")
	sensorKinds = set("agent", "extension", "demo", "edr")
	policyModes = set("monitor", "warn", "redact", "block")
	failModes   = set("open", "closed")
	alertStates = set("new", "reviewed", "dismissed")
)

// IsEventType: every stored event type, for dashboard filters. Includes the server-only
// sensor_silent, which ParseEvent rejects from sensors.
func IsEventType(s string) bool   { return eventTypes[s] || s == "sensor_silent" }
func IsAction(s string) bool      { return actions[s] }
func IsDLPCategory(s string) bool { return dlpCategories[s] }
func IsSeverity(s string) bool    { return severities[s] }
func IsSensorKind(s string) bool  { return sensorKinds[s] }
func IsUUID(s string) bool        { return uuidRe.MatchString(s) }
func IsAccount(s string) bool     { return accounts[s] }
func IsDomain(s string) bool      { return len(s) <= 253 && domainRe.MatchString(s) }

// Opt is a field that may be absent, null or set. Policy updates need all three:
// absent = "not sent", null = "inherit", value = override.
type Opt[T any] struct {
	Set   bool // the key was in the body
	Value *T   // nil when the body said null
}

func (o *Opt[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Value = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Value = &v
	return nil
}

// ---------------------------------------------------------------- policies

// PolicyFields are the editable fields of a policy record (policy.schema.json#/$defs/record).
type PolicyFields struct {
	Mode                Opt[string]   `json:"mode"`
	FailMode            Opt[string]   `json:"fail_mode"`
	AllowedAITools      Opt[[]string] `json:"allowed_ai_tools"`
	BlockedAITools      Opt[[]string] `json:"blocked_ai_tools"`
	DLPCategories       Opt[[]string] `json:"dlp_categories"`
	CoachMessage        Opt[string]   `json:"coach_message"`
	ApprovedAlternative Opt[string]   `json:"approved_alternative"`
	AllowedMCPServers   Opt[[]string] `json:"allowed_mcp_servers"` // may be left out: keeps its value
}

// validateValues checks every field that has a value; null and absent pass.
func (f PolicyFields) validateValues() error {
	if v := f.Mode.Value; v != nil && !policyModes[*v] {
		return errors.New("mode must be monitor, warn, redact or block")
	}
	if v := f.FailMode.Value; v != nil && !failModes[*v] {
		return errors.New("fail_mode must be open or closed")
	}
	for name, list := range map[string]*[]string{"allowed_ai_tools": f.AllowedAITools.Value, "blocked_ai_tools": f.BlockedAITools.Value} {
		if list == nil {
			continue
		}
		for _, tool := range *list {
			if tool == "" || utf8.RuneCountInString(tool) > 64 {
				return errors.New(name + " items must be 1-64 characters")
			}
		}
	}
	if v := f.DLPCategories.Value; v != nil {
		for _, c := range *v {
			if !dlpCategories[c] {
				return errors.New("dlp_categories has an unknown category")
			}
		}
	}
	if v := f.CoachMessage.Value; v != nil && utf8.RuneCountInString(*v) > 280 {
		return errors.New("coach_message must be at most 280 characters")
	}
	if v := f.ApprovedAlternative.Value; v != nil && (*v == "" || utf8.RuneCountInString(*v) > 64) {
		return errors.New("approved_alternative must be 1-64 characters")
	}
	if v := f.AllowedMCPServers.Value; v != nil {
		if len(*v) > 200 {
			return errors.New("allowed_mcp_servers holds at most 200 entries")
		}
		seen := map[string]bool{}
		for _, s := range *v {
			if s == "" || utf8.RuneCountInString(s) > 253 {
				return errors.New("allowed_mcp_servers items must be 1-253 characters")
			}
			if seen[s] {
				return errors.New("allowed_mcp_servers has a duplicate entry")
			}
			seen[s] = true
		}
	}
	return nil
}

// MissingForDefault names the first required field that is null; the default policy must
// define everything except approved_alternative (resolution needs a fallback for each field).
func (f PolicyFields) MissingForDefault() string {
	switch {
	case f.Mode.Value == nil:
		return "mode"
	case f.FailMode.Value == nil:
		return "fail_mode"
	case f.AllowedAITools.Value == nil:
		return "allowed_ai_tools"
	case f.BlockedAITools.Value == nil:
		return "blocked_ai_tools"
	case f.DLPCategories.Value == nil:
		return "dlp_categories"
	case f.CoachMessage.Value == nil:
		return "coach_message"
	}
	return ""
}

// PolicyCreateRequest is POST /api/policies (policy.schema.json#/$defs/create_request).
type PolicyCreateRequest struct {
	Scope   string `json:"scope"` // department | employee
	ScopeID string `json:"scope_id"`
	PolicyFields
}

func (r PolicyCreateRequest) Validate() error {
	switch r.Scope {
	case "department":
		if r.ScopeID == "" {
			return errors.New("scope_id must be a department name")
		}
	case "employee":
		if !uuidRe.MatchString(r.ScopeID) {
			return errors.New("scope_id must be an employee id")
		}
	default:
		return errors.New("scope must be department or employee (the default policy always exists)")
	}
	return r.validateValues()
}

// PolicyUpdateRequest is PUT /api/policies/{id} (policy.schema.json#/$defs/update_request).
// Every editable field must be sent (null = inherit); approved_alternative may be left out.
type PolicyUpdateRequest struct {
	ExpectedVersion *int64 `json:"expected_version"`
	PolicyFields
}

func (r PolicyUpdateRequest) Validate() error {
	if r.ExpectedVersion == nil || *r.ExpectedVersion < 1 {
		return errors.New("expected_version is required")
	}
	for name, set := range map[string]bool{
		"mode": r.Mode.Set, "fail_mode": r.FailMode.Set, "allowed_ai_tools": r.AllowedAITools.Set,
		"blocked_ai_tools": r.BlockedAITools.Set, "dlp_categories": r.DLPCategories.Set, "coach_message": r.CoachMessage.Set,
	} {
		if !set {
			return errors.New(name + " is required (send null to inherit)")
		}
	}
	return r.validateValues()
}

// ---------------------------------------------------------------- alerts

// AlertUpdateRequest is PATCH /api/alerts/{id} (dashboard.schema.json#/$defs/alert_update_request).
type AlertUpdateRequest struct {
	Status     string      `json:"status"`
	Note       Opt[string] `json:"note"`
	ReviewedBy *string     `json:"reviewed_by"`
}

func (r AlertUpdateRequest) Validate() error {
	if !alertStates[r.Status] {
		return errors.New("status must be new, reviewed or dismissed")
	}
	if v := r.Note.Value; v != nil && utf8.RuneCountInString(*v) > 1000 {
		return errors.New("note must be at most 1000 characters")
	}
	if r.ReviewedBy != nil && utf8.RuneCountInString(*r.ReviewedBy) > 100 {
		return errors.New("reviewed_by must be at most 100 characters")
	}
	return nil
}

// ---------------------------------------------------------------- AI tools

// AIToolUpdateRequest is PATCH /api/ai-tools/{name} (dashboard.schema.json#/$defs/ai_tool_update_request).
// The three attributes take null for "unknown"; risk_rating isn't settable (the server computes it).
type AIToolUpdateRequest struct {
	Sanctioned    *bool       `json:"sanctioned"`
	Domains       *[]string   `json:"domains"`
	TrainsOnData  Opt[bool]   `json:"trains_on_data"`
	DataRegion    Opt[string] `json:"data_region"`
	RetentionDays Opt[int]    `json:"retention_days"`
}

var dataRegions = set("eea", "us", "cn", "other")

func (r AIToolUpdateRequest) Validate() error {
	if r.Sanctioned == nil && r.Domains == nil && !r.TrainsOnData.Set && !r.DataRegion.Set && !r.RetentionDays.Set {
		return errors.New("send at least one of sanctioned, domains, trains_on_data, data_region, retention_days")
	}
	if r.DataRegion.Value != nil && !dataRegions[*r.DataRegion.Value] {
		return errors.New("data_region must be eea, us, cn, other or null")
	}
	if v := r.RetentionDays.Value; v != nil && (*v < 0 || *v > 36500) {
		return errors.New("retention_days must be 0 to 36500, or null")
	}
	if r.Domains != nil {
		if len(*r.Domains) == 0 {
			return errors.New("domains needs at least one domain")
		}
		for _, d := range *r.Domains {
			if !IsDomain(d) {
				return errors.New("domains must be lowercase hostnames")
			}
		}
	}
	return nil
}

// ---------------------------------------------------------------- login (D4)

// LoginRequest is POST /api/login (dashboard.schema.json#/$defs/login_request).
type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (r LoginRequest) Validate() error {
	if r.Username == "" || r.Password == "" {
		return errors.New("username and password are required")
	}
	if utf8.RuneCountInString(r.Username) > 64 || utf8.RuneCountInString(r.Password) > 200 {
		return errors.New("username or password too long")
	}
	return nil
}
