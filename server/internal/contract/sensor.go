package contract

import (
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// ParseTimestamp accepts the contract's timestamps: RFC 3339, UTC, ending in Z.
func ParseTimestamp(s string) (time.Time, error) {
	if !strings.HasSuffix(s, "Z") {
		return time.Time{}, errors.New("must be UTC and end in Z")
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, errors.New("must be an RFC 3339 timestamp")
	}
	return t, nil
}

// RegisterRequest is register-request.schema.json.
type RegisterRequest struct {
	Kind         string  `json:"kind"` // agent | extension | demo | edr
	Hostname     string  `json:"hostname"`
	OS           string  `json:"os"`         // windows | macos | linux
	OSVersion    string  `json:"os_version"` // optional
	AgentVersion string  `json:"agent_version"`
	OSUser       string  `json:"os_user"`     // agent: OS login; extension: work email
	Browser      *string `json:"browser"`     // extension only: chrome | edge
	EnrollCode   *string `json:"enroll_code"` // D3: required when the server has ENROLL_CODE
}

var versionRe = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

func (req RegisterRequest) Validate() error {
	switch req.Kind {
	case "agent", "extension", "demo", "edr":
	default:
		return errors.New("kind must be agent, extension, demo or edr")
	}
	if len(req.Hostname) == 0 || len(req.Hostname) > 128 {
		return errors.New("hostname must be 1-128 characters")
	}
	switch req.OS {
	case "windows", "macos", "linux":
	default:
		return errors.New("os must be windows, macos or linux")
	}
	if len(req.OSVersion) > 64 {
		return errors.New("os_version must be at most 64 characters")
	}
	if !versionRe.MatchString(req.AgentVersion) {
		return errors.New("agent_version must look like 1.2.3")
	}
	if len(req.OSUser) == 0 || len(req.OSUser) > 254 {
		return errors.New("os_user must be 1-254 characters")
	}
	if req.EnrollCode != nil && (len(*req.EnrollCode) == 0 || len(*req.EnrollCode) > 128) {
		return errors.New("enroll_code must be 1-128 characters")
	}
	if req.Browser != nil {
		if req.Kind != "extension" {
			return errors.New("browser is only for kind extension")
		}
		switch *req.Browser {
		case "chrome", "edge":
		default:
			return errors.New("browser must be chrome or edge")
		}
	}
	return nil
}

// HeartbeatRequest is heartbeat.schema.json#/$defs/request.
type HeartbeatRequest struct {
	Status     string  `json:"status"` // ok | degraded
	SentAt     *string `json:"sent_at"`
	QueueDepth *int    `json:"queue_depth"`
	Detail     *string `json:"detail"`
}

func (req HeartbeatRequest) Validate() error {
	if req.Status != "ok" && req.Status != "degraded" {
		return errors.New("status must be ok or degraded")
	}
	if req.SentAt == nil {
		return errors.New("sent_at is required")
	}
	if _, err := ParseTimestamp(*req.SentAt); err != nil {
		return errors.New("sent_at " + err.Error())
	}
	if req.QueueDepth != nil && *req.QueueDepth < 0 {
		return errors.New("queue_depth must be >= 0")
	}
	if req.Detail != nil && utf8.RuneCountInString(*req.Detail) > 200 {
		return errors.New("detail must be at most 200 characters")
	}
	return nil
}
