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
main.go                 env config, migrate, optional seed, routes
internal/api/           HTTP handlers; one file per resource
internal/db/            embedded migration runner + demo seed loader
migrations/NNN_*.sql    applied in filename order at startup, tracked in schema_migrations
seed/demo.sql           fake employees/agents/events; loaded when SEED_DEMO=true, once
```
New packages as the plan needs them: `internal/scoring` and `internal/policy` (pure, table-tested),
`internal/auth`, `internal/jobs`.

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
go test ./...                                   # unit tests; DB tests skip without TEST_DATABASE_URL
TEST_DATABASE_URL=postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable go test ./...

# whole stack from the repo root (this machine has podman, not docker)
podman compose up --build -d db server
curl -s localhost:8080/api/health
podman compose logs -f server
```

## Conventions

- Go 1.26, chi router, pgx/v5 pool. No ORM. New dependencies: ask first.
- Errors: `writeError(w, status, msg)` → `{"error": "..."}`. Log the cause server-side, keep 500s generic.
- Timestamps out: UTC RFC 3339 ending in `Z`. "Today" and chart buckets: Europe/Athens (D8).
- Never log tokens, the hash key, snippets or request bodies.
- Scoring and policy resolution are pure functions with table-driven tests; handlers stay thin.
- Commit on a branch, small commits; don't push or merge unless asked.
