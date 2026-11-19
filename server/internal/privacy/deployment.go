package privacy

// DemoHashKey is the public HASH_KEY in .env.example. Anyone can read it in the repository, so
// a deployment that keeps it has content hashes and pseudonyms anyone can recompute.
const DemoHashKey = "9670911603250151debb67a2bb0ff78800c0ec2e831b4881e56cca199ea03c33"

// Deployment is the part of the server's settings that decides whether employee data is
// protected by default (GDPR issue #5, Art. 25(2) privacy by default, Art. 32).
type Deployment struct {
	SeedDemo  bool   // SEED_DEMO=true: the demo with fake people, where open defaults are fine
	LoginOn   bool   // DASHBOARD_LOGIN=on
	EnrollOn  bool   // ENROLL_CODE set
	HashKey   string // HASH_KEY
	WebhookOn bool   // ALERT_WEBHOOK_URL set
}

// DeploymentWarnings lists what a real deployment (SeedDemo false) still leaves open, one
// sentence each, for the server to log at startup. The demo gets none: its people are fake.
// The server warns rather than refusing to start, because the dashboard has no login page yet.
func DeploymentWarnings(d Deployment) []string {
	if d.SeedDemo {
		return nil
	}
	var w []string
	if !d.LoginOn {
		w = append(w, "DASHBOARD_LOGIN is off: anyone who can reach the dashboard sees every employee's name and events")
	}
	if !d.EnrollOn {
		w = append(w, "ENROLL_CODE is empty: anyone who can reach the server can register a sensor as any employee and receive HASH_KEY")
	}
	if d.HashKey == DemoHashKey {
		w = append(w, "HASH_KEY is the public demo key from .env.example: content hashes and pseudonyms can be recomputed by anyone")
	}
	if d.WebhookOn {
		w = append(w, "ALERT_WEBHOOK_URL is set: pseudonymized alerts leave this server; record the recipient (and any transfer outside the EEA) in the DPIA")
	}
	return w
}
