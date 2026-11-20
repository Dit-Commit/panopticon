# Proposal: switch the demo data off with one button

Status: **proposal**, not in the contract yet. From: dashboard and extension (frontend).
For: server team (endpoints), agent team (traffic-gen), EDR team (agent-sim), contract owners.
Date: 2026-11-19.

## In one paragraph

The dashboard's sidebar has a **Demo data** button. Today it can only show what is simulated and
the manual steps (`SEED_DEMO=false`, `docker compose down -v`, start without the demo containers).
With two small endpoints, it becomes one click: **Switch off demo data** → confirm → the seeded
laptops and the demo traffic's events are gone, the demo containers pause, and only real data
remains. **The dashboard side is done and tested.** It calls `GET /api/demo` and shows the button
when the server answers 200; on today's 404 it falls back to the manual steps. Nothing breaks
before the server has it.

## What "demo data" means here

| Source | What it is | After the switch |
|---|---|---|
| Seed (`SEED_DEMO=true`) | 50 made-up employees' laptops (`agents.demo_status` not null), 14 days of events and alerts, kept "online" by `jobs.DemoKeepalive` | Laptops, their events and alerts deleted; keepalive stops |
| `traffic-gen` → `agent-headless` (kind `demo`, `demo-linux-01`) | Made-up prompts every few seconds | Past events and alerts deleted; traffic-gen **pauses** |
| EDR demo (`edr` as `demo-linux-01`, `edr-replay` as `edr-replay-demo`; kind `edr`, OS user `demo`) | Scripted AI-agent behaviour watched by the real EDR | Past events and alerts deleted; `agent-sim` **pauses** (EDR team's call) |
| Try it page (`try`, through `agent-headless`) | **Real input** typed by a person | Keeps working: the demo employee's sensors stay enrolled and are not refused |

"The demo employee's sensors" means every sensor enrolled as OS user `demo` ("Demo Workstation", from
the seed): the kind `demo` agent and the EDR demo. That is how the dashboard tells them apart today.

## The API (contract patch ready: `demo-data-switch.contract.patch`)

```
GET  /api/demo        200 {"active": true,  "seeded_sensors": 50, "demo_sensors": 1}
POST /api/demo/stop   200 {"active": false, "seeded_sensors": 0,  "demo_sensors": 1}
```

- `active`: demo data is on. Suggested: `NOT stored_off AND (seeded_sensors > 0 OR demo_sensors > 0)`.
  A stack started with `SEED_DEMO=false` and no demo containers then reports `false` by itself.
- `GET /api/demo` needs **no login**, like `/api/health`. The demo containers read it and have no
  dashboard session; the answer is only a flag and two counts.
- `POST /api/demo/stop` runs in one transaction:
  1. Delete the alerts, then the events, of seeded sensors and of the demo employee's sensors.
  2. Delete the seeded sensors.
  3. Store the switch (e.g. a new `settings` table, migration 013), so it stays off after a restart.
  4. `DemoKeepalive` checks the stored switch and stops.

  It is idempotent and returns the new status. With dashboard login on: reviewers only (403 for
  analysts), like reveal.
- One way only. The demo comes back with `docker compose down -v` and `up` (a fresh database), which
  the dashboard panel says.

Apply and check the patch from the repo root:

```bash
git apply docs/proposals/demo-data-switch.contract.patch
python contract/validate.py                 # 35/35 examples valid (checked)
cd dashboard && npm run types               # gives S['demo_status'], same shape as the dashboard's DemoStatus
```

The patch touches only `contract/` and adds 62 lines:
- `openapi.yaml`: the 2 paths;
- `dashboard.schema.json`: `demo_status`;
- `examples/demo-status.json`;
- `validate.py`: one line.

## Who does what

| Team | Work | Size |
|---|---|---|
| Contract owners | Review and apply the patch (rule 1) | small |
| Server | The 2 handlers, migration 013 (stored switch), keepalive check, tests in `server/tests/api_dashboard_test.go` (stop deletes only demo rows; real sensors' events stay; idempotent; 403 for analysts with login on; GET without login) | ~half a day |
| Agent | `demo/traffic-gen`: before each pass, `GET http://server:8080/api/demo`; while `active` is false, sleep 30 s and ask again. A 404 (older server) means "keep going". | small |
| EDR | `agent-sim` loop: the same check (optional; its events are few) | small |
| Frontend | Done. After the patch: `npm run types`, then replace the hand-written `DemoStatus` in `dashboard/src/api/schema.ts` with `S['demo_status']` | 5 minutes |

## What the dashboard does (already built)

- `useDemoSwitch()` (`dashboard/src/api/hooks.ts`):
  - `GET /api/demo`;
  - a 404 means "this server has no switch", and it stops asking;
  - otherwise it re-reads every 30 s.
- **Demo data** panel (`dashboard/src/components/DemoData.tsx`):
  - **With the switch:** **Switch off demo data**, then a confirmation that says what is deleted.
    `POST /api/demo/stop` follows, then every view reloads and the sidebar says **Real data only**.
  - **Without it:** "This server doesn't have the one-click switch yet" and the 3 manual steps.
- The mock backend plays the proposed server with `?mock=demoswitch` (`npm run dev`, then
  `http://localhost:5173/?mock=demoswitch`). End-to-end tests cover both cases:
  - `dashboard/e2e/ui.spec.ts` → "demo data";
  - the confirmation, and that Cancel changes nothing;
  - no demo event left afterwards.

## Open questions for the server team

- Seeded **employees**: keep them as a directory, or delete those with no real sensor? A real browser
  extension enrolled as `netemployee11@example.com` belongs to a seeded employee, so deleting
  employees would orphan it. The proposal keeps them.
- "The demo employee" is found by OS user `demo` (the seed's Demo Workstation). If that should not
  depend on a seed value, a column on `employees` (or `agents.demo`) would make it explicit; an
  optional `"demo": boolean` on `endpoint` would also let the dashboard stop guessing.
