# Panopticon server

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · **Server** · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

The Go server (`server/`) is the only place that scores events. Sensors (desktop agent, browser
extension, EDR sensor, demo agent) send events with a bearer token; the React dashboard reads them.
Everything goes through one address, `http://<host>:3000`: nginx serves the dashboard and forwards
`/api/` to the server. Every request and response is defined in [`contract/`](../contract/)
(`openapi.yaml`, JSON Schemas, examples).

## Architecture

<p align="center"><img src="../docs/assets/diagrams/server-layout.svg" alt="Go server: sensors with a bearer token and the dashboard with a session cookie reach nginx on port 3000, which forwards /api/ to the Go server on 8080; the sensor and dashboard APIs use internal packages for contract validation, scoring, policy, privacy, webhook and jobs, and store everything in PostgreSQL 16" width="100%"></p>

<details><summary>Text version</summary>

```
 Sensors (agent, extension, EDR)          Browser (dashboard)
   Bearer token                              session cookie (login on by default)
        │                                         │
        └──────────────► nginx :3000 ◄────────────┘   serves the React app, forwards /api/
                              │
                              ▼
 server :8080 (Go, chi)  internal/api/
   sensor API     register · heartbeat · policy · POST /api/events (rate-limited per sensor)
   dashboard API  overview · events + CSV · alerts · policies · endpoints · employees ·
                  AI tools · MCP servers · analytics · login / session / reveal
        │
        ├─ internal/contract    validate every body against the contract (unknown fields refused)
        ├─ internal/scoring     risk 0–100 per event, severity, employee risk, AI-tool lookup
        ├─ internal/policy      effective policy = default → department → employee
        ├─ internal/privacy     pseudonyms (emp-xxxx) when login is on
        ├─ internal/webhook     signed alert webhook, 3 tries, always pseudonymised
        ├─ internal/jobs        nightly retention + risk recompute; silent-sensor check every minute
        ▼
 PostgreSQL 16 (official image)   migrations applied at start (internal/db), demo seed once
```

</details>

Every handler is thin; scoring, policy resolution and payload validation are pure functions with
table-driven tests in `server/tests/`. Layout and rules for contributors: [`CLAUDE.md`](CLAUDE.md).

## Run it

From the repo root:

```bash
docker compose up --build        # or: podman compose up --build
curl -s localhost:3000/api/health
```

A fresh clone works without any setup: compose loads `.env.example` (public demo values), then a
`.env` on top of it if you have one. The server creates its own schema (migrations run at start) and
loads fake demo data once (`SEED_DEMO=true`). Reset everything with `docker compose down -v`.

For anything beyond a local demo: `cp .env.example .env`, then set your own `HASH_KEY`
(`openssl rand -hex 32`), Postgres password and dashboard users.

## Settings (`.env`)

| Variable | Default (`.env.example`) | What it does |
|---|---|---|
| `HASH_KEY` | public demo key | 64 hex characters. HMAC key for content hashes (`hmac:…`) and employee pseudonyms. Sensors receive it at register; it is never stored in PostgreSQL. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `sentinel` | Database login; the server's `DATABASE_URL` is built from them. |
| `SEED_DEMO` | `true` | **Demo only.** Load 50 fake employees, their laptops and 14 days of events, once, and keep 45 of those laptops looking online (the other 5 are offline on purpose). Nothing real talks for them: the server refreshes their status every 30 s, and the dashboard's Devices page labels each one "demo seed: status simulated". Real sensors are never touched. Also seeds "Demo Workstation" (OS user `demo`, a block policy) for the demo services. Also loads about 60 more days of older synthetic history for the same 50 employees (`seed/demo_history.sql`, 10 of them risky) so the charts have data. Set `false` for anything real. |
| `DASHBOARD_LOGIN` | `on` | `on`: every dashboard route needs a sign-in, employees are shown as pseudonyms (`emp-3f2a`), reviewers can reveal a name (logged). |
| `DASHBOARD_USERS` | two demo accounts | `'user:role:bcrypt-hash,…'` (role `analyst` or `reviewer`; keep the single quotes). Make a hash with `cd server && go run ./cmd/hashpw`. Demo: `analyst`/`analyst-demo`, `reviewer`/`reviewer-demo`. |
| `ENROLL_CODE` | empty (off) | 8–128 characters. When set, sensors must send it to register (`enroll_code`); 401 otherwise, and wrong codes are limited per client IP. |
| `ALERT_WEBHOOK_URL` | empty (off) | New high and critical alerts are POSTed here as JSON (Slack and Teams show the `text` field). Pseudonymized. |
| `ALERT_WEBHOOK_SECRET` | empty | Signs each webhook body: `X-Panopticon-Signature: sha256=<HMAC>`. |
| `RATE_LIMIT_REQUESTS_PER_MIN` / `_BURST` | 60 / 20 | Per sensor, on `POST /api/events`. Over the limit: `429` + `Retry-After`. |
| `RATE_LIMIT_EVENTS_PER_MIN` / `_BURST` | 1500 / 1000 | Events per sensor, same endpoint. |

`PORT` (8080) and `DATABASE_URL` are set by compose.

## API

Full shapes: [`contract/openapi.yaml`](../contract/openapi.yaml).

| | Endpoints |
|---|---|
| Sensors (bearer token) | `POST /api/agents/register`, `POST /api/agents/{id}/heartbeat`, `GET /api/agents/{id}/policy`, `POST /api/events` (1–50 events per batch) |
| Dashboard | `GET /api/overview`, `GET /api/events` (filters, paging, live feed `?after_seq=`), `GET /api/events/{id}`, `GET /api/export/events.csv`, `GET /api/alerts`, `PATCH /api/alerts/{id}`, `GET /api/agents`, `GET/POST /api/policies`, `PUT/DELETE /api/policies/{id}`, `GET /api/employees`, `GET /api/employees/{id}`, `GET /api/departments`, `GET /api/ai-tools`, `PATCH /api/ai-tools/{name}`, `GET /api/mcp-servers`, `GET /api/analytics/timeseries`, `GET /api/analytics/breakdown` |
| Dashboard login | `POST /api/login`, `POST /api/logout`, `GET /api/session`, `POST /api/employees/{id}/reveal` (reviewers) |
| Outbound | Alert webhook (`webhooks.alertCreated` in the contract) |
| Demo only | `GET/PUT /api/demo-mode`: the dashboard's reversible **Show demo data** switch (not in the contract yet) |
| Ops | `GET /api/health` |
| Not built yet | The contract's fingerprint endpoints (`POST /api/fingerprints`, `GET /api/agents/{id}/fingerprints`): until they exist, agents get no fingerprint set from the server, so copied confidential documents are not detected through it |

## How events are scored

```
risk = min(100, base(event_type) + tool points + heaviest data weight + 5 × each extra category [+ 10 name bonus])
```

| Event type | Base | | Data category | Weight |
|---|---|---|---|---|
| `ai_access` | 10 | | `api_key`, `credit_card` | 45 |
| `upload` | 15 | | `afm`, `amka` (Greek tax and social security numbers), `confidential_doc`* | 40 |
| `dlp_match` | 0 | | `iban` | 35 |
| `local_ai_exposed` | 30 | | `source_code`, `codename`* | 30 |
| `mcp_server` | 10 (+ rules below) | | `email`, `person_name`, `phone`, `address`* | 10 |
| `agent_detected` | 25 | | | |
| `taint_flow` | 40 | | | |
| `canary_touch` | 60 | | | |
| `local_model` | 10 | | | |
| `sensor_silent` (server-made) | 50 | | | |

\* Accepted since Fri 20 Nov; these three weights are a proposal still to be confirmed
(`internal/scoring/scoring.go`).

- **Tool points:** sanctioned 0, low 10, medium 20, high 30; a tool not in the catalog counts as
  high (shadow AI). A tool's rating comes from its data facts: trains on your data +15, stored
  outside the EEA +10, keeps prompts over 30 days +5 (unknown counts as yes); 0 is low, 5–15
  medium, 20+ high.
- **MCP servers:** base 10 + the AI client's tool points + 20 when the agent reports the server
  isn't in the policy's `allowed_mcp_servers` (`mcp.allowed: false`; the agent compares names,
  URL hosts and package names, which never leave the laptop) + 20 when its config holds a secret
  (`mcp.has_secret: true`). No list in the policy: no "not allowed" points. Example: an unlisted
  server in Claude Desktop (medium) = 50, an alert.
- **Account**, when a sensor reports it, replaces the tool points: company account 0, personal
  account at least 20, not signed in 30.
- **Name bonus:** +10 once when a person's name comes with an AFM, AMKA, IBAN or card number.
- **Severity:** 0–24 low, 25–49 medium, 50–74 high, 75–100 critical. High and critical raise an
  alert. Blocking or redacting doesn't lower the score: a blocked attempt is still an attempt.
- **Employee risk:** 0.6 × their highest score in 30 days + 0.4 × min(100, 5 × high/critical events in 30 days).

Examples: an IBAN pasted into ChatGPT = 30 + 35 = 65 (high); a card number = 75 (critical).

## Privacy and retention

- The server never gets a whole prompt: only categories, counts, keyed hashes and a masked snippet
  (at most 160 characters). The snippet masks every detected value but keeps up to 40 characters
  of the prompt on each side of the first match **unmasked** (issue #6). The server never logs
  request bodies, snippets, tokens or keys.
- Sensor tokens are stored as SHA-256 only; dashboard passwords as bcrypt.
- With `DASHBOARD_LOGIN=on`, every view shows employees as pseudonyms; only a reviewer can reveal
  a name. Each reveal is written to the `audit_log` table (who, role, whom by id, when) in the same
  transaction that reads the name, and to the log. The alert webhook is always pseudonymized.

**How long each kind of data is kept** (nightly at 03:00 Athens, and at startup):

| Data | Kept | By |
|---|---|---|
| Events without an alert | 90 days | retention job |
| Open alerts (and their event) | 180 days, then dismissed by `retention` with a note | retention job |
| Reviewed / dismissed alerts (and their event) | 180 days after review | retention job |
| `audit_log` (reveals) | 2 years | retention job |
| Employees, sensors, `risk_score` | until deleted (no API yet, issue #9) | – |
| Container logs | 3 × 10 MB per service, rotated | `docker-compose.yaml` |
| Backups | until deleted; `scripts/db-backup.sh --keep-days 90` prunes | operator |

**Before a real deployment** (anything with real employees, `SEED_DEMO=false`). The server logs a
`WARNING (privacy)` line at startup for each of the first four that is still open:

- `DASHBOARD_LOGIN=on` (the default), with your own `DASHBOARD_USERS`, and the dashboard built with
  `VITE_DEMO_LOGIN=off` so the one-click demo sign-in is gone;
- `ENROLL_CODE` set, so only enrolled laptops can register;
- a new `HASH_KEY` (`openssl rand -hex 32`), not the public demo key;
- `ALERT_WEBHOOK_URL`: only if the recipient is in your DPIA (Slack and Teams are outside the EEA);
- new Postgres credentials, HTTPS in front of `:3000`, and backups on an encrypted disk, kept with `--keep-days`;
- access to the Docker host and to Postgres limited and logged: it bypasses every dashboard control.

## Background jobs

- **Nightly** (03:00 Europe/Athens, and once at startup): retention, then every employee's risk
  score is recomputed so it falls as events age.
- **Every 30 s, demo only (`SEED_DEMO=true`):** refresh the seeded fake laptops' status (labelled
  as simulated). No events, no scores.
- **Every minute:** silent sensors. An extension quiet for 10 minutes while the same employee's
  agent is online, or an EDR sensor quiet while its host's agent is up, gets one `sensor_silent`
  event (a high alert).

## Development

Details for contributors: [`CLAUDE.md`](CLAUDE.md) (layout, rules, tests),
[`TODO.md`](TODO.md) (work list and decisions), [`docs/P3_REVIEW.md`](docs/P3_REVIEW.md).

```bash
# from the repo root: Postgres for the DB tests; docker-compose.dev.yaml publishes its port 5432
docker compose -f docker-compose.yaml -f docker-compose.dev.yaml up -d db
cd server
go build ./... && go vet ./...
TEST_DATABASE_URL=postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable go test ./tests/
```
