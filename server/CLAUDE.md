# Panopticon Go server (`server/`)

The only place that scores events. Sensors (desktop agent, browser extension, EDR sensor, demo agent)
call the sensor API with a bearer token; the React dashboard calls the dashboard API through nginx.
Design: `docs/Panopticon_Architecture.html` (sections "Go server", "API reference", "Data model").
Work list and schedule: `server/TODO.md`. Keep it up to date as items land.

## Source of truth

- **`contract/` defines every request and response.** `openapi.yaml` for paths, `schemas/` for shapes,
  `examples/` for what a response should look like. Match field names and enums exactly.
- If the server needs a field the contract lacks, stop and say so; don't invent it. Contract changes go
  through `contract/README.md` rule 1 (schema + example + `validate.py`), not through server code.
- Sensor payloads are strict: reject unknown fields (`DisallowUnknownFields`). Responses may add fields.
- Items marked *Proposal* in the architecture doc are not agreed until they're in the contract.

## Layout

```
main.go                 env config, migrate, optional seed, jobs, serve api.Routes()
cmd/hashpw/             bcrypt hash for a DASHBOARD_USERS entry (password on stdin)
internal/api/           HTTP handlers, one file per resource; api.go has Routes() and helpers
  auth.go               SensorAuth middleware (bearer token → agents row)
  session.go            dashboard login (D4): DashboardAuth, login/logout/session, reveal, pseudonym helpers
  events.go             POST /api/events: the ingest transaction
  dash_*.go             dashboard API (events + CSV, overview + endpoints, alerts, policies, people + tools, analytics)
internal/contract/      request types + validation for sensor and dashboard bodies, mirroring contract/schemas (pure)
internal/dashboard/     dashboard query logic: filters, cursors, SQL WHERE, buckets, endpoint status, CSV (pure)
internal/scoring/       risk score + severity + employee risk + catalog lookup (pure)
internal/policy/        effective policy from default/department/employee records (pure)
internal/ratelimit/     per-agent token buckets for POST /api/events (pure, fake clock in tests)
internal/jobs/          nightly retention + employee risk recompute (at startup, then 03:00 Athens); silent sensors (every minute)
internal/auth/          dashboard users (bcrypt), in-memory sessions, failed-login limit (pure but bcrypt)
internal/privacy/       employee pseudonym emp-xxxx (webhook + dashboard with login on)
internal/webhook/       alert webhook: body, pseudonym, signature (pure) + background sender with 3 tries
internal/db/            embedded migration runner + demo seed loader
internal/dbtest/        fresh migrated DB per test (needs TEST_DATABASE_URL)
tests/                  ALL tests, one package, one file per area (see Tests below)
migrations/NNN_*.sql    applied in filename order at startup, tracked in schema_migrations
seed/demo.sql           fake employees/agents/events; loaded when SEED_DEMO=true, once
```
Scoring and policy decisions made so far are listed in `TODO.md` → "Decisions made".

## Database rules

- The server owns the schema. Postgres gets no initdb scripts; the server migrates on start.
- **Never edit a migration that is on `main`.** Add `NNN+1_*.sql`. Each file runs in one transaction,
  so no `BEGIN`/`COMMIT` inside it.
- No raw sensitive content in any table: only categories, counts, masked snippets, `hmac:` hashes.
- The HMAC `hash_key` lives in the server's env (`HASH_KEY`), never in PostgreSQL.
- Agent tokens are stored as hex SHA-256 only.
- Reset a local DB: `podman compose down -v` (or `docker compose down -v`).

## Commands

```bash
cd server
go build ./... && go vet ./...
go test ./tests/                                # pure tests run; DB tests skip without TEST_DATABASE_URL
TEST_DATABASE_URL=postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable go test ./tests/
go test ./tests/ -run TestScore -v              # one test

# whole stack from the repo root (this machine has podman, not docker)
# docker-compose.dev.yaml publishes 5432 (DB tests) and 8080 (curl); the default file publishes only 3000
podman compose -f docker-compose.yaml -f docker-compose.dev.yaml up --build -d db server
curl -s localhost:8080/api/health
podman compose logs -f server
```

## Tests

- **Every test lives in `server/tests/`** (package `tests`), not next to the code. One file per area:
  `scoring_test.go`, `policy_test.go`, `contract_test.go`, `contract_dashboard_test.go`, `dashboard_test.go`,
  `ratelimit_test.go` (pure); `db_test.go`, `api_sensor_test.go`, `api_dashboard_test.go`, `jobs_test.go`
  (need Postgres); `webhook_test.go`, `auth_test.go` (both pure and Postgres). New areas get a new file.
- **Every TODO item lands with its tests.** Add them in the same change; the TODO line names the file.
- Tests see only exported APIs: pure packages directly, HTTP through `api.Routes()`. If logic is worth
  testing on its own, put it in a pure exported package (like `internal/contract`), don't export handler internals.
- Response shapes in tests are declared in `tests/helpers_test.go` from the contract, not imported from
  handlers. `sameKeys(...)` checks a response has exactly a contract example's keys.
- DB tests: `newEnvWith(t, func(*api.API))` sets optional parts (rate limit, webhook); `newEnv(t)` = fresh migrated DB + router + one Finance employee matching the agent
  register example. `newDashEnv(t)` adds that agent and the contract's 5-event batch, sent through
  the real ingest. Each test gets its own database, so tests never share state.
- Test data: published test values only (card `4111111111111111`, IBAN `GR16 0110 1250 0000 0001 2300 695`).

## Conventions

- Go 1.26, chi router, pgx/v5 pool, golang.org/x/time/rate, golang.org/x/crypto/bcrypt. No ORM. New dependencies: ask first.
- Errors: `writeError(w, status, msg)` → `{"error": "..."}`. Log the cause server-side, keep 500s generic.
- Timestamps out: UTC RFC 3339 ending in `Z`. "Today" and chart buckets: Europe/Athens (D8).
- Never log tokens, the hash key, snippets or request bodies.
- SQL values always go through `dashboard.Args` / `$n` placeholders, never into the SQL text.
- Any new response field with an employee's name or identity must go through `a.pseudoName` /
  `privacy.Pseudonym` when login is on (`a.pseudonymous(ctx)`); `TestDashboardLoginOnPseudonymsAndReveal` lists the routes.
- Editing hand-formatted contract JSON (`common.schema.json`, `agent-event.schema.json`, examples): text edits,
  not `json.dump`, so the diff shows only the change.
- Scoring, policy resolution and payload validation are pure functions with table-driven tests; handlers stay thin.
- Commit on a branch, small commits; don't push or merge unless asked.
