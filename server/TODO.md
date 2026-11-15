# Server TODO

Schedule: `docs/Panopticon_Architecture.html` → Build plan. API shapes: `contract/`.
`[x]` done and verified · `[~]` in progress · `[ ]` not started. Add new work at the bottom of the right phase,
and a line to the progress log when something lands. **An item is done only with its tests in `server/tests/`**;
the `→ tests/...` note on each line says where they live.

Where the plan says we should be: **Sat 14** migrations, register, heartbeat, ingest ·
**Sun 15** scoring, alerts, policy resolver · **Mon 16** first end-to-end run (agent + extension → dashboard).

## Status (Sun 15 Nov, late)

- **Done:** P0 (committed `ee8492a`) and P1. The sensor API is complete: a real agent can register,
  heartbeat, pull its policy and send events that get scored and alerted. On schedule for Mon 16.
- **Not committed yet:** P1 on branch `server/p1-sensor-api`; `docker-compose.yaml` + `.gitignore`
  from P0 also still uncommitted (main is broken without them: Postgres no longer gets initdb scripts).
- **Next:** P2, starting with what the dashboard's Overview and live feed need: `GET /api/agents`,
  `GET /api/overview`, `GET /api/events?after_seq=`, alerts.
- **Routes live:** `GET /api/health`, `POST /api/agents/register`, `POST /api/agents/{id}/heartbeat`,
  `GET /api/agents/{id}/policy`, `POST /api/events`.

## Progress log

| Date | What landed | Verified by |
|---|---|---|
| Sun 15 | P0: server-owned migrations, contract schema, seed, register to contract, health | `podman compose up --build`; 5/5 Go tests incl. DB tests (`TEST_DATABASE_URL`); restart = 0 migrations, seed skipped |
| Sun 15 | P1: scoring, policy resolver, sensor auth, heartbeat, policy GET, events ingest + alerts + employee risk | 25 Go tests (16 pure, 9 DB); the agent team's real `Sync`/outbox/DLP code against the container: register → policy → Finance set to block → re-pull → IBAN+card event scored 80 critical with alert, no raw value stored |
| Sun 15 | Tests moved to `server/tests/` (40 tests: 24 pure, 16 DB); validation moved to `internal/contract`, catalog lookup to `scoring.Lookup` | all pass; a deliberate scoring bug (unknown tool 30→20) fails 4 tests across unit and HTTP levels |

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

## P1 · Sensor API · done Sun 15, on branch `server/p1-sensor-api`

- [x] `POST /api/agents/register` (done in P0; open to anyone until D3 is decided)
- [x] Bearer auth middleware (`api/auth.go`) → `tests/api_sensor_test.go`: SHA-256 token lookup, 401 `{"error"}`; path agent_id must match token
      (lookup by hash makes a separate constant-time compare unnecessary; see the comment there)
- [x] `POST /api/agents/{id}/heartbeat`: status, detail, queue_depth, last_seen → `{policy_version, server_time}` → `tests/api_sensor_test.go`
- [x] Policy resolver (`internal/policy`): default → department → employee, field by field, null = inherit;
      `ai_tool_domains` from `ai_tools`; `heartbeat_seconds` 30. Pure function → `tests/policy_test.go`
- [x] `GET /api/agents/{id}/policy`: effective policy (contract `policy#effective`), records `agents.policy_version` → `tests/api_sensor_test.go`
- [x] Scoring (`internal/scoring`): pure, table-driven tests from the Go server section
      (ai_access 10 / upload 15 / dlp_match 0 / agent_detected 25 / taint_flow 40 / canary_touch 60 / local_model 10;
      tool sanctioned 0 / low 10 / medium 20 / high 30; data weights; +5 per extra category; severity bands) → `tests/scoring_test.go`
- [x] `POST /api/events`: strict validation (unknown fields rejected, conditional required fields from
      `agent-event.schema.json`, ≤50 per batch, ≤24 h in the future), enrich → score → insert ON CONFLICT DO NOTHING
      → alert for high/critical, one transaction; response `{accepted, duplicates, rejected[]}`
      → `tests/contract_test.go` (validation), `tests/api_sensor_test.go` (ingest)
- [x] After ingest: `agents.last_seen`, recompute `employees.risk_score` → `tests/api_sensor_test.go`
- [x] Contract check in Go tests: contract examples go through the handlers; responses have the examples' keys

## Decisions made (Sun 15)

- Unknown tool (named, not in the catalog) scores 30 tool points, like high risk. `ai_tool: null` scores 0.
- `local_ai_exposed` base score 30 (not in the design's table).
- A tool is found by name first, then by domain (exact or subdomain).
- Token for agent A on agent B's path → 401 (the contract defines no 403 for sensor routes).
- Bad batch shape (not an array, 0 or >50 events) → 400; one bad event → `rejected[]`, the rest are stored.
- Error messages never repeat a field's value (snippets must not reach logs or responses).

## P2 · Dashboard API (Steve needs these Mon–Tue)

Tests for P2 go in `tests/api_dashboard_test.go` (HTTP) plus a pure-package file for any new logic.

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
