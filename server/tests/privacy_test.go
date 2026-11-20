package tests

// Pure tests for internal/privacy's startup check (GDPR issue #5).

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/server/internal/privacy"
)

func TestDeploymentWarnings(t *testing.T) {
	safe := privacy.Deployment{LoginOn: true, EnrollOn: true, HashKey: strings.Repeat("ab", 32)}
	if w := privacy.DeploymentWarnings(safe); len(w) != 0 {
		t.Errorf("locked-down deployment: %q, want no warnings", w)
	}
	open := privacy.Deployment{HashKey: privacy.DemoHashKey, WebhookOn: true}
	w := privacy.DeploymentWarnings(open)
	for _, want := range []string{"DASHBOARD_LOGIN", "ENROLL_CODE", "HASH_KEY", "ALERT_WEBHOOK_URL"} {
		if !strings.Contains(strings.Join(w, "\n"), want) {
			t.Errorf("open deployment: no warning naming %s in %q", want, w)
		}
	}
	if len(w) != 4 {
		t.Errorf("open deployment: %d warnings, want 4", len(w))
	}
	open.SeedDemo = true
	if w := privacy.DeploymentWarnings(open); len(w) != 0 {
		t.Errorf("demo with fake people: %q, want no warnings", w)
	}
}

// The demo key constant must be the one .env.example ships, or the check never fires.
func TestDemoHashKeyIsTheExampleKey(t *testing.T) {
	b, err := os.ReadFile("../../.env.example")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?m)^HASH_KEY=([0-9a-f]{64})$`).FindSubmatch(b)
	if m == nil || string(m[1]) != privacy.DemoHashKey {
		t.Errorf(".env.example HASH_KEY = %q, privacy.DemoHashKey = %q", m, privacy.DemoHashKey)
	}
}
