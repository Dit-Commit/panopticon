package jobs

import (
	"context"
	"log"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// DEMO ONLY. The seed's fake laptops have no running sensor (their tokens are thrown away), so
// without this they all show offline 90 s after start. With SEED_DEMO=true, main runs
// DemoKeepalive every DemoKeepaliveEvery: it moves last_seen to now for the rows the seed marked
// demo_status = 'online'. It touches nothing else: no events, no alerts, no scores, and never a
// real sensor (demo_status is NULL for those, and cleared if a real sensor registers into a seeded
// row). The Endpoints page shows those rows' detail, "demo seed: status simulated".

// DemoKeepaliveEvery stays well inside the 90 s online window.
const DemoKeepaliveEvery = 30 * time.Second

// Execer is what DemoKeepalive needs: a pool.
type Execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// DemoKeepalive refreshes the simulated laptops' last_seen; returns how many.
func DemoKeepalive(ctx context.Context, db Execer, now time.Time) (int64, error) {
	tag, err := db.Exec(ctx, `UPDATE agents SET last_seen = $1 WHERE demo_status = 'online'`, now)
	return tag.RowsAffected(), err
}

// RunDemoKeepalive runs DemoKeepalive now and then every DemoKeepaliveEvery until ctx ends.
func RunDemoKeepalive(ctx context.Context, db Execer) {
	n, err := DemoKeepalive(ctx, db, time.Now())
	if err != nil {
		log.Printf("jobs: demo keepalive: %v", err)
	}
	log.Printf("demo keepalive: on (SEED_DEMO=true): %d seeded laptops shown online, simulated", n)
	t := time.NewTicker(DemoKeepaliveEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			if _, err := DemoKeepalive(ctx, db, now); err != nil {
				log.Printf("jobs: demo keepalive: %v", err)
			}
		}
	}
}
