# Server TODO

Schedule: `docs/Panopticon_Architecture.html` → Build plan. API shapes: `contract/`.
`[x]` done and verified · `[~]` in progress · `[ ]` not started. Add new work at the bottom of the right phase,
and a line to the progress log when something lands.

Where the plan says we should be: **Sat 14** migrations, register, heartbeat, ingest ·
**Sun 15** scoring, alerts, policy resolver · **Mon 16** first end-to-end run (agent + extension → dashboard).

## Status (Sun 15 Nov, evening)

- **Done:** P0. The DB comes up with the schema and demo data, and `register` + `health` work against it.
- **Not committed yet:** P0 is in the working tree on `main`. Next step: branch + commit.
- **Behind schedule by:** heartbeat + ingest (Sat 14), scoring, alerts, policy resolver (Sun 15).
- **Next:** P1 in this order: scoring → policy resolver → auth → heartbeat → policy GET → events ingest.
- **Routes live:** `GET /api/health`, `POST /api/agents/register`. Nothing else yet.

## Progress log

| Date | What landed | Verified by |
|---|---|---|
| Sun 15 | P0: server-owned migrations, contract schema, seed, register to contract, health | `podman compose up --build`; 5/5 Go tests incl. DB tests (`TEST_DATABASE_URL`); restart = 0 migrations, seed skipped |

## P0 · Database works (step 0) · done Sun 15, not committed

- [x] Server applies embedded migrations at startup (`schema_migrations` table); no initdb mount
- [x] Schema matches the contract: `agents.kind/browser/os_user/detail/policy_version`, `events.seq`,
      EDR event types + `process_chain/evidence/upload/local_ai`, `afm`/`amka`, risk_rating low/medium/high,
      `policies.coach_message/approved_alternative`, `alerts.note`; no `hash_key` column in PostgreSQL
- [x] Reference data (tool catalog + default policy) loaded by migration 002
- [x] Demo seed loaded when `SEED_DEMO=true`, once
- [x] `/api/health` returns `{status, db, version}` and checks the DB
- [x] Register stores kind/browser/os_user, re-register of same (kind, hostname, os_user) keeps agent_id,
      returns the effective policy_version for the employee
- [x] `server/server` binary out of git
- [x] Test harness: `internal/dbtest` gives each test a fresh migrated DB (skips without `TEST_DATABASE_URL`)
- [x] Commit P0 on a branch (e.g. `server/db-bootstrap`) and merge
- [x] Tell the other teams: root `docker-compose.yaml` changed (no initdb mount, `pgdata` volume,
      `SEED_DEMO`); reset an old DB with `down -v`
- [x] IDE shows false "go.mod not found" errors when the repo root is open: add a root `go.work`
      (`go work init ./server`) or open `server/` as the workspace

## P1 · Sensor API (blocks Monday's end-to-end run)

- [x] `POST /api/agents/register` (done in P0; open to anyone until D3 is decided)
- [ ] Bearer auth middleware: SHA-256 token lookup, constant-time compare, 401 `{"error"}`; path agent_id must match token
- [ ] `POST /api/agents/{id}/heartbeat`: status, detail, queue_depth, last_seen → `{policy_version, server_time}`
- [ ] Policy resolver (`internal/policy`): default → department → employee, field by field, null = inherit;
      `ai_tool_domains` from `ai_tools`; `heartbeat_seconds` 30. Pure function + table tests
- [ ] `GET /api/agents/{id}/policy`: effective policy (contract `policy#effective`), records `agents.policy_version`
- [ ] Scoring (`internal/scoring`): pure, table-driven tests from the Go server section
      (ai_access 10 / upload 15 / dlp_match 0 / agent_detected 25 / taint_flow 40 / canary_touch 60 / local_model 10;
      tool sanctioned 0 / low 10 / medium 20 / high 30; data weights; +5 per extra category; severity bands)
- [ ] `POST /api/events`: strict validation (unknown fields rejected, conditional required fields from
      `agent-event.schema.json`, ≤50 per batch, ≤24 h in the future), enrich → score → insert ON CONFLICT DO NOTHING
      → alert for high/critical, one transaction; response `{accepted, duplicates, rejected[]}`
- [ ] After ingest: `agents.last_seen`, recompute `employees.risk_score`
- [ ] Contract check in Go tests: run `contract/examples/*` through the handlers and compare shapes

## P2 · Dashboard API (Steve needs these Mon–Tue)

- [ ] `GET /api/agents` (endpoint: online/degraded/offline from 90 s)
- [ ] `GET /api/overview` ("today" = Europe/Athens, D8)
- [ ] `GET /api/events`: live feed `?after_seq=`, filters, cursor paging; `GET /api/events/{id}`
- [ ] `GET /api/alerts`, `PATCH /api/alerts/{id}`
- [ ] `GET /api/policies`, `POST /api/policies`, `PUT /api/policies/{id}` (expected_version → 409), `DELETE`
- [ ] `GET /api/employees`, `GET /api/employees/{id}`, `GET /api/departments`
- [ ] `GET /api/ai-tools`, `PATCH /api/ai-tools/{name}` (bumps policy version)
- [ ] `GET /api/analytics/timeseries`, `GET /api/analytics/breakdown` (incl. the "which teams" query)
- [ ] `GET /api/export/events.csv` (max 50,000 rows)

## P3 · Hardening and proposals (Wed 18)

- [ ] Rate limit per agent on `/api/events` (429)
- [ ] Nightly retention: events 90 d, reviewed alerts 180 d (D9)
- [ ] Alert webhook (`ALERT_WEBHOOK_URL`, 3 tries, pseudonymized)
- [ ] Larger AI tool catalog (~100 tools) in a new migration
- [ ] `HASH_KEY` out of `docker-compose.yaml` into `.env` / `.env.example` (rules: secrets only via .env)
- [ ] Open decisions to settle with the team first: D3 enroll code, D4 dashboard login + pseudonyms,
      silent-sensor events (`sensor_silent` is not in the contract yet), tool attributes / computed rating

## P4 · Ship (Thu 19)

- [ ] Fresh clone `docker compose up --build` on a clean Linux VM
- [ ] Server section of the README: endpoints, env vars, scoring table
