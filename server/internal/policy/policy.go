// Package policy resolves the effective policy a sensor enforces from the stored policy records.
//
// Scopes are default, department and employee. The most specific scope wins field by field;
// a null (nil) field in a department or employee record means "inherit". Every save takes the
// next value of one global counter, and the effective version is the highest version among the
// records that apply, so an edit at any of those scopes makes sensors re-pull. (D6)
package policy

// HeartbeatSeconds is how often sensors heartbeat. Fixed for now; the contract allows 30-300.
const HeartbeatSeconds = 30

// Record is one row of the policies table. Pointer or nil-slice fields are "inherit".
type Record struct {
	Version             int64
	Mode                *string
	FailMode            *string
	AllowedAITools      []string
	BlockedAITools      []string
	DLPCategories       []string
	CoachMessage        *string
	ApprovedAlternative *string
	AllowedMCPServers   []string // nil = inherit (on the default record: no list)
}

// Effective is contract policy.schema.json#/$defs/effective.
type Effective struct {
	PolicyVersion       int64               `json:"policy_version"`
	Mode                string              `json:"mode"`
	FailMode            string              `json:"fail_mode"`
	AllowedAITools      []string            `json:"allowed_ai_tools"`
	BlockedAITools      []string            `json:"blocked_ai_tools"`
	DLPCategories       []string            `json:"dlp_categories"`
	AIToolDomains       map[string][]string `json:"ai_tool_domains"`
	HeartbeatSeconds    int                 `json:"heartbeat_seconds"`
	CoachMessage        string              `json:"coach_message"`
	ApprovedAlternative *string             `json:"approved_alternative"`
	AllowedMCPServers   []string            `json:"allowed_mcp_servers"` // null = the company keeps no list
}

// Resolve layers dept and emp (either may be nil) over def. def must be the full default
// record (the database enforces that every field is set). toolDomains is the ai_tools
// catalog, name → domains; tools without domains are left out (the contract needs ≥1).
func Resolve(def Record, dept, emp *Record, toolDomains map[string][]string) Effective {
	e := Effective{
		PolicyVersion:       def.Version,
		Mode:                deref(def.Mode),
		FailMode:            deref(def.FailMode),
		AllowedAITools:      def.AllowedAITools,
		BlockedAITools:      def.BlockedAITools,
		DLPCategories:       def.DLPCategories,
		CoachMessage:        deref(def.CoachMessage),
		ApprovedAlternative: def.ApprovedAlternative,
		AllowedMCPServers:   def.AllowedMCPServers,
		HeartbeatSeconds:    HeartbeatSeconds,
		AIToolDomains:       map[string][]string{},
	}
	for _, r := range []*Record{dept, emp} { // order matters: employee applies last and wins
		if r == nil {
			continue
		}
		e.PolicyVersion = max(e.PolicyVersion, r.Version)
		if r.Mode != nil {
			e.Mode = *r.Mode
		}
		if r.FailMode != nil {
			e.FailMode = *r.FailMode
		}
		if r.AllowedAITools != nil {
			e.AllowedAITools = r.AllowedAITools
		}
		if r.BlockedAITools != nil {
			e.BlockedAITools = r.BlockedAITools
		}
		if r.DLPCategories != nil {
			e.DLPCategories = r.DLPCategories
		}
		if r.CoachMessage != nil {
			e.CoachMessage = *r.CoachMessage
		}
		if r.ApprovedAlternative != nil {
			e.ApprovedAlternative = r.ApprovedAlternative
		}
		if r.AllowedMCPServers != nil {
			e.AllowedMCPServers = r.AllowedMCPServers
		}
	}
	// JSON arrays, never null, in the response.
	e.AllowedAITools = nonNil(e.AllowedAITools)
	e.BlockedAITools = nonNil(e.BlockedAITools)
	e.DLPCategories = nonNil(e.DLPCategories)
	for name, domains := range toolDomains {
		if len(domains) > 0 {
			e.AIToolDomains[name] = domains
		}
	}
	return e
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}
