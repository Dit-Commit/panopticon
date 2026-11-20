// Package scoring turns one event into a risk score (0-100) and a severity. Pure functions, so
// the whole table is unit-tested and the server stays the only place that scores.
//
// Formula (architecture doc, Go server → Scoring, agreed as D5):
//
//	risk = min(100, base(event_type) + tool points + max(data weight) + 5 × (extra categories))
//
// action_taken never lowers the score: a blocked attempt is still an attempt.
package scoring

import "strings"

// base points per event_type. local_ai_exposed isn't in the doc's table; 30 was decided on
// Sun 15 Nov (medium on its own, no alert unless combined).
var base = map[string]int{
	"ai_access":        10,
	"upload":           15,
	"dlp_match":        0,
	"local_ai_exposed": 30,
	"agent_detected":   25,
	"taint_flow":       40,
	"canary_touch":     60,
	"local_model":      10,
	"mcp_server":       10, // + MCPPoints
	"sensor_silent":    50, // server-generated (jobs.SilentSensors): always a high alert
}

// dataWeight per DLP category. afm and amka are the doc's national_id (40), which the
// contract split in two.
var dataWeight = map[string]int{
	"api_key":     45,
	"credit_card": 45,
	"afm":         40,
	"amka":        40,
	"iban":        35,
	"source_code": 30,
	"email":       10,
	"person_name": 10, // agent tier 2 (Presidio); +10 more with a national ID, IBAN or card (NameBonus)
	"phone":       10,
	// Agent categories accepted since Fri 20 Nov (contract common.schema.json). Weights proposed
	// for Dimitris to confirm: a copied confidential document is about as bad as an ID number, a
	// company codename like source code, an address like a phone number.
	"confidential_doc": 40,
	"codename":         30,
	"address":          10,
}

// NameBonus: a name next to a national ID, IBAN or card in the same request identifies whose it
// is (architecture doc). Added once.
const NameBonus = 10

var identifying = []string{"afm", "amka", "iban", "credit_card"}

// UnknownToolPoints is what a tool that isn't in the ai_tools catalog scores. Decided on
// Sun 15 Nov: unknown tools are the shadow AI the brief is about, so they count as high risk.
const UnknownToolPoints = 30

// Tool is what the catalog says about the event's ai_tool.
type Tool struct {
	Named      bool   // the event named a tool (ai_tool not null)
	InCatalog  bool   // the name (or the domain) matched an ai_tools row
	Sanctioned bool   // ai_tools.sanctioned
	Rating     string // ai_tools.risk_rating: low | medium | high
}

// ToolPoints: no tool 0, sanctioned 0, low 10, medium 20, high 30, unknown 30.
func ToolPoints(t Tool) int {
	switch {
	case !t.Named:
		return 0 // e.g. local_ai_exposed for an unrecognized server: nothing to rate
	case !t.InCatalog:
		return UnknownToolPoints
	case t.Sanctioned:
		return 0
	}
	switch t.Rating {
	case "low":
		return 10
	case "medium":
		return 20
	default: // "high", and anything unexpected scores as high rather than low
		return 30
	}
}

// AccountToolPoints applies the account kind to the tool's points (architecture doc, "Company
// accounts"): corporate 0, personal max(tool, 20), anonymous 30. unknown or not reported (""):
// the tool's own points.
func AccountToolPoints(account string, toolPoints int) int {
	switch account {
	case "corporate":
		return 0
	case "personal":
		return max(toolPoints, 20)
	case "anonymous":
		return 30
	default:
		return toolPoints
	}
}

// MCPPoints are mcp_server's extra points (architecture doc; contract from agent T24): +20 when
// the agent says the server isn't allowed (allowed false), +20 when its config holds a secret
// (has_secret true). The agent decides both, because it compares package names that never leave
// the laptop; a missing flag adds nothing.
func MCPPoints(allowed, hasSecret *bool) int {
	p := 0
	if allowed != nil && !*allowed {
		p += 20
	}
	if hasSecret != nil && *hasSecret {
		p += 20
	}
	return p
}

// Score returns the risk score and severity for one event. categories may repeat; each
// distinct category beyond the heaviest adds 5.
func Score(eventType string, toolPoints int, categories []string) (int, string) {
	seen := map[string]bool{}
	heaviest := 0
	for _, c := range categories {
		if seen[c] {
			continue
		}
		seen[c] = true
		if w := dataWeight[c]; w > heaviest {
			heaviest = w
		}
	}
	extra := 0
	if len(seen) > 1 {
		extra = 5 * (len(seen) - 1)
	}
	bonus := 0
	if seen["person_name"] {
		for _, c := range identifying {
			if seen[c] {
				bonus = NameBonus
				break
			}
		}
	}
	risk := min(100, base[eventType]+toolPoints+heaviest+extra+bonus)
	return risk, Severity(risk)
}

// Severity bands: 0-24 low, 25-49 medium, 50-74 high, 75-100 critical.
func Severity(risk int) string {
	switch {
	case risk >= 75:
		return "critical"
	case risk >= 50:
		return "high"
	case risk >= 25:
		return "medium"
	default:
		return "low"
	}
}

// Alerts reports whether a severity raises an alert (high and critical).
func Alerts(severity string) bool {
	return severity == "high" || severity == "critical"
}

// EmployeeRisk is 0.6 × highest event score in the last 30 days
// + 0.4 × min(100, 5 × high-or-critical events in the last 30 days), rounded.
func EmployeeRisk(maxScore30d, highOrCritical30d int) int {
	v := 0.6*float64(maxScore30d) + 0.4*float64(min(100, 5*highOrCritical30d))
	return int(v + 0.5)
}

// CatalogTool is one ai_tools row.
type CatalogTool struct {
	Name       string
	Rating     string // low | medium | high
	Sanctioned bool
	Domains    []string
}

// Lookup finds an event's tool in the catalog: by name first, then by domain (exact or a
// subdomain), so "chatgpt.com" still rates as ChatGPT if a sensor names it differently.
// A nil name is "no tool"; a name found nowhere is an unknown tool.
func Lookup(tools []CatalogTool, name, domain *string) Tool {
	if name == nil {
		return Tool{}
	}
	found := func(t CatalogTool) Tool {
		return Tool{Named: true, InCatalog: true, Sanctioned: t.Sanctioned, Rating: t.Rating}
	}
	for _, t := range tools {
		if t.Name == *name {
			return found(t)
		}
	}
	if domain != nil {
		for _, t := range tools {
			for _, d := range t.Domains {
				if *domain == d || strings.HasSuffix(*domain, "."+d) {
					return found(t)
				}
			}
		}
	}
	return Tool{Named: true}
}

// ---------------------------------------------------------------- tool rating

// ToolAttrs are a catalog tool's data facts (ai_tools columns). nil = unknown.
type ToolAttrs struct {
	TrainsOnData  *bool
	DataRegion    *string // eea | us | cn | other
	RetentionDays *int
}

// RatingReason is one attribute that added points (contract dashboard.schema.json#/$defs/rating_reason).
type RatingReason struct {
	Reason string `json:"reason"`
	Points int    `json:"points"`
}

// RateTool computes a tool's risk rating from its attributes (architecture doc, "tool ratings"):
// trains on your data +15, stored outside the EEA +10, retention over 30 days +5. Unknown counts
// as the risky answer (decided Mon 16 Nov, like an unknown tool scoring as high risk).
// 0 points = low, 5-15 = medium, 20+ = high. Sanctioning doesn't change the rating; it makes
// ToolPoints 0.
func RateTool(a ToolAttrs) (string, []RatingReason) {
	reasons := []RatingReason{}
	switch {
	case a.TrainsOnData == nil:
		reasons = append(reasons, RatingReason{"trains_on_data_unknown", 15})
	case *a.TrainsOnData:
		reasons = append(reasons, RatingReason{"trains_on_data", 15})
	}
	switch {
	case a.DataRegion == nil:
		reasons = append(reasons, RatingReason{"region_unknown", 10})
	case *a.DataRegion != "eea":
		reasons = append(reasons, RatingReason{"outside_eea", 10})
	}
	switch {
	case a.RetentionDays == nil:
		reasons = append(reasons, RatingReason{"retention_unknown", 5})
	case *a.RetentionDays > 30:
		reasons = append(reasons, RatingReason{"retention_over_30_days", 5})
	}
	points := 0
	for _, r := range reasons {
		points += r.Points
	}
	switch {
	case points == 0:
		return "low", reasons
	case points < 20:
		return "medium", reasons
	default:
		return "high", reasons
	}
}
