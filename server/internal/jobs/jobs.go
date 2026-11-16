// Package jobs holds the server's background work: the nightly retention job (D9) and the
// employee risk recompute, which also runs at ingest.
//
// Nightly runs once when the server starts and then every night at 03:00 Europe/Athens. Every
// function takes "now" as a parameter, so tests can move the clock.
package jobs

import (
	"context"
	"log"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/scoring"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Retention periods (D9).
const (
	EventRetention       = 90 * 24 * time.Hour  // events, unless an alert keeps them
	ClosedAlertRetention = 180 * 24 * time.Hour // reviewed / dismissed alerts, counted from reviewed_at
	RiskWindow           = 30 * 24 * time.Hour  // employee risk looks at this many days of events
)

// NightlyHour is when Nightly runs, in the location passed to it (Europe/Athens).
const NightlyHour = 3

// Querier is what UpdateEmployeeRisk needs: a pool or a transaction.
type Querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// DB is a pool: the nightly work runs in its own transactions.
type DB interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// NextRun is the first hour:00 in loc strictly after now. Built from the calendar date, so a
// DST change still gives 03:00 local time.
func NextRun(now time.Time, loc *time.Location, hour int) time.Time {
	l := now.In(loc)
	next := time.Date(l.Year(), l.Month(), l.Day(), hour, 0, 0, 0, loc)
	if !next.After(now) {
		next = time.Date(l.Year(), l.Month(), l.Day()+1, hour, 0, 0, 0, loc)
	}
	return next
}

// RetentionResult counts what one Retention run deleted.
type RetentionResult struct {
	Alerts int64 // closed alerts reviewed more than 180 days ago
	Events int64 // events older than 90 days without an alert (incl. ones freed by the above)
}

// Retention deletes, in one transaction:
//  1. reviewed and dismissed alerts whose reviewed_at is more than 180 days before now;
//  2. events older than 90 days that have no alert.
//
// An open ('new') alert is never deleted, and it keeps its event: an analyst still has to look
// at it. Deleting an event cascades to its alert, which is why step 2 skips events with one.
func Retention(ctx context.Context, db DB, now time.Time) (RetentionResult, error) {
	var res RetentionResult
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM alerts
			WHERE status IN ('reviewed', 'dismissed') AND reviewed_at < $1`,
			now.Add(-ClosedAlertRetention))
		if err != nil {
			return err
		}
		res.Alerts = tag.RowsAffected()
		tag, err = tx.Exec(ctx, `
			DELETE FROM events e
			WHERE e.occurred_at < $1
			  AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.event_id = e.event_id)`,
			now.Add(-EventRetention))
		if err != nil {
			return err
		}
		res.Events = tag.RowsAffected()
		return nil
	})
	return res, err
}

// UpdateEmployeeRisk recomputes one employee's risk_score from their events in the 30 days
// before now (scoring.EmployeeRisk). Ingest calls it inside its transaction.
func UpdateEmployeeRisk(ctx context.Context, q Querier, employeeID string, now time.Time) error {
	var maxScore, highOrCritical int
	if err := q.QueryRow(ctx, `
		SELECT coalesce(max(risk_score), 0),
		       count(*) FILTER (WHERE severity IN ('high', 'critical'))
		FROM events
		WHERE employee_id = $1 AND occurred_at > $2`,
		employeeID, now.Add(-RiskWindow),
	).Scan(&maxScore, &highOrCritical); err != nil {
		return err
	}
	_, err := q.Exec(ctx, `UPDATE employees SET risk_score = $2 WHERE id = $1`,
		employeeID, scoring.EmployeeRisk(maxScore, highOrCritical))
	return err
}

// RecomputeRisk runs UpdateEmployeeRisk for every employee, so scores fall as events age past
// 30 days (ingest only updates the employee whose events just arrived). Returns how many
// scores changed.
func RecomputeRisk(ctx context.Context, db DB, now time.Time) (int, error) {
	changed := 0
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT emp.id::text, emp.risk_score,
			       coalesce(max(e.risk_score), 0),
			       count(e.event_id) FILTER (WHERE e.severity IN ('high', 'critical'))
			FROM employees emp
			LEFT JOIN events e ON e.employee_id = emp.id AND e.occurred_at > $1
			GROUP BY emp.id`, now.Add(-RiskWindow))
		if err != nil {
			return err
		}
		type update struct {
			id    string
			score int
		}
		var updates []update
		for rows.Next() {
			var id string
			var old, maxScore, highOrCritical int
			if err := rows.Scan(&id, &old, &maxScore, &highOrCritical); err != nil {
				return err
			}
			if s := scoring.EmployeeRisk(maxScore, highOrCritical); s != old {
				updates = append(updates, update{id, s})
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, u := range updates {
			if _, err := tx.Exec(ctx, `UPDATE employees SET risk_score = $2 WHERE id = $1`, u.id, u.score); err != nil {
				return err
			}
		}
		changed = len(updates)
		return nil
	})
	return changed, err
}

// RunNightly does one round: retention, then the risk recompute (after retention, so the two
// see the same events). Errors are logged; the next round tries again.
func RunNightly(ctx context.Context, db DB, now time.Time) {
	if r, err := Retention(ctx, db, now); err != nil {
		log.Printf("jobs: retention: %v", err)
	} else {
		log.Printf("jobs: retention deleted %d event(s), %d closed alert(s)", r.Events, r.Alerts)
	}
	if n, err := RecomputeRisk(ctx, db, now); err != nil {
		log.Printf("jobs: risk recompute: %v", err)
	} else {
		log.Printf("jobs: risk recompute changed %d employee(s)", n)
	}
}

// Nightly runs RunNightly now and then at every NightlyHour:00 in loc, until ctx ends.
// main starts it in a goroutine.
func Nightly(ctx context.Context, db DB, loc *time.Location) {
	for {
		RunNightly(ctx, db, time.Now())
		next := NextRun(time.Now(), loc, NightlyHour)
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Until(next)):
		}
	}
}
