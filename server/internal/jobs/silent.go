package jobs

import (
	"context"
	"log"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/scoring"
	"github.com/Dit-Commit/panopticon/server/internal/webhook"
	"github.com/jackc/pgx/v5"
)

// Silent-sensor rule (architecture doc, "silent sensors"): a sensor is silent when it has sent
// nothing for SilentAfter while the laptop's desktop agent heartbeated within AgentOnline.
//   - extension: the agent of the same employee is online (a disabled extension, or a browser
//     profile without it);
//   - edr: the agent on the same host is online (the EDR sensor stopped).
const (
	SilentAfter = 10 * time.Minute
	AgentOnline = 5 * time.Minute
)

// SilentSensors creates one sensor_silent event (base 50 → a high alert) for each sensor that
// has gone silent and wasn't reported yet, in one transaction. agents.silent_since remembers the
// report until the sensor speaks again (heartbeat or events clear it), so a long silence is one
// event, not one a minute. Returns the new alerts, for the webhook.
func SilentSensors(ctx context.Context, db DB, now time.Time) ([]webhook.Alert, error) {
	var alerts []webhook.Alert
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		alerts = alerts[:0]
		rows, err := tx.Query(ctx, `
			SELECT x.id::text, x.employee_id::text, emp.department, coalesce(x.policy_version, 1)
			FROM agents x
			LEFT JOIN employees emp ON emp.id = x.employee_id
			WHERE x.silent_since IS NULL
			  AND coalesce(x.last_seen, x.registered_at) < $1
			  AND ((x.kind = 'extension' AND x.employee_id IS NOT NULL AND EXISTS (
			          SELECT 1 FROM agents g WHERE g.kind = 'agent' AND g.employee_id = x.employee_id
			                                   AND g.last_seen > $2))
			    OR (x.kind = 'edr' AND EXISTS (
			          SELECT 1 FROM agents g WHERE g.kind = 'agent' AND g.hostname = x.hostname
			                                   AND g.last_seen > $2)))`,
			now.Add(-SilentAfter), now.Add(-AgentOnline))
		if err != nil {
			return err
		}
		type silent struct {
			agentID          string
			employeeID, dept *string
			policyVersion    int64
		}
		var found []silent
		for rows.Next() {
			var s silent
			if err := rows.Scan(&s.agentID, &s.employeeID, &s.dept, &s.policyVersion); err != nil {
				return err
			}
			found = append(found, s)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		risk, severity := scoring.Score("sensor_silent", 0, nil)
		for _, s := range found {
			var eventID string
			if err := tx.QueryRow(ctx, `
				INSERT INTO events (event_id, agent_id, employee_id, occurred_at, event_type, action_taken,
				                    policy_version, severity, risk_score)
				VALUES (gen_random_uuid(), $1, $2, $3, 'sensor_silent', 'logged', $4, $5, $6)
				RETURNING event_id::text`,
				s.agentID, s.employeeID, now, s.policyVersion, severity, risk,
			).Scan(&eventID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE agents SET silent_since = $2 WHERE id = $1`, s.agentID, now); err != nil {
				return err
			}
			if !scoring.Alerts(severity) {
				continue
			}
			var alertID string
			if err := tx.QueryRow(ctx,
				`INSERT INTO alerts (event_id, severity) VALUES ($1, $2) RETURNING id::text`, eventID, severity,
			).Scan(&alertID); err != nil {
				return err
			}
			if s.employeeID != nil {
				if err := UpdateEmployeeRisk(ctx, tx, *s.employeeID, now); err != nil {
					return err
				}
			}
			alerts = append(alerts, webhook.Alert{
				AlertID: alertID, EventID: eventID, Severity: severity, RiskScore: risk,
				EventType: "sensor_silent", ActionTaken: "logged",
				EmployeeID: s.employeeID, Department: s.dept, OccurredAt: now,
			})
		}
		return nil
	})
	return alerts, err
}

// EveryMinute runs SilentSensors once a minute until ctx ends, and hands new alerts to send
// (the webhook; nil = none).
func EveryMinute(ctx context.Context, db DB, send func([]webhook.Alert)) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			alerts, err := SilentSensors(ctx, db, now)
			if err != nil {
				log.Printf("jobs: silent sensors: %v", err)
				continue
			}
			if len(alerts) > 0 {
				log.Printf("jobs: %d silent sensor(s) reported", len(alerts))
				if send != nil {
					send(alerts)
				}
			}
		}
	}
}
