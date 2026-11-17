# Panopticon database and Docker: a beginner's guide

This explains how Panopticon's database runs, how to start it, look inside it, back it up and fix it.
No prior Docker or database knowledge is assumed. The design it follows is
`docs/Panopticon_Architecture.html` (sections "Data model" and "Deployment").

## 1. The five words you need

| Word | What it means here |
|---|---|
| **Image** | A packaged, read-only copy of a program plus everything it needs. `postgres:16` is the official PostgreSQL 16 image. Think "installer". |
| **Container** | A running copy of an image, isolated from your computer. Think "the installed program, running". Deleting a container doesn't delete its data if the data lives in a volume. |
| **Volume** | A folder Docker keeps for a container so its files survive restarts and rebuilds. Our database files live in the volume `pgdata`. |
| **Docker Compose** | A tool that reads `docker-compose.yaml` and starts several containers together, in the right order, on a private network. |
| **PostgreSQL** ("Postgres") | The database: it stores data in tables (like spreadsheets with strict columns) and answers questions written in SQL. |

## 2. What runs

`docker-compose.yaml` starts these containers on a private network called `panopticon-net`:

| Service | What it is | Address from your computer |
|---|---|---|
| `db` | PostgreSQL 16 (official image). Stores everything. | `localhost:5432`, this machine only |
| `server` | The Go API. The only program that talks to the database. | `localhost:8080`, this machine only |
| `dashboard` | The React website, served by nginx. Forwards `/api/...` to the server. | `http://localhost:3000`, also from the LAN |
| `mock-ai` | A fake AI endpoint for the demo (self-signed HTTPS). | not published |
| `agent-headless` | The real desktop agent in a container; registers as `demo-linux-01` and sends real events. | not published |
| `traffic-gen` | Sends labelled prompts through the agent's proxy every few seconds. | not published |

The Linux EDR sensor's services (`edr`, `agent-sim`, `edr-mock-ai`) come in from `edr/compose.yaml` through
`include:`; `tracee` starts only with `--profile ebpf`. None of them touches the database directly.

Inside the network, containers find each other by service name: the server connects to `db:5432`.
5432 and 8080 are bound to `127.0.0.1`, so other computers on the Wi-Fi can't reach the database. Everyone else
(agents, extensions, browsers) uses port 3000.

## 3. Start, stop, look

Run these from the repo root (the folder with `docker-compose.yaml`).

```bash
docker compose up --build -d      # build images if needed and start everything in the background (-d)
docker compose ps                 # what is running; db should say "(healthy)"
docker compose logs -f server     # follow the server's log (Ctrl+C to stop watching, it keeps running)
docker compose stop               # stop the containers; data stays
docker compose start              # start them again
docker compose down               # stop and remove the containers; data STAYS in the volume
docker compose down -v            # ...and delete the volume: ALL DATA IS GONE (fresh start)
```

Quick health check: `curl localhost:3000/api/health` should print `{"status":"ok","db":"ok",...}`.

### What happens on `up`
1. Docker starts `db`. On the very first start (empty volume) Postgres creates the user, password and database
   from `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB`.
2. Compose waits until `pg_isready` (the healthcheck) says the database accepts connections.
3. The server starts and **applies the migrations**: the SQL files in `server/migrations/`, in name order. Each one
   that already ran is recorded in the table `schema_migrations` and skipped next time.
4. If `SEED_DEMO=true`, the server loads `server/seed/demo.sql` once: 50 fake employees, one sensor each,
   14 days of fake events. On later starts it sees the data is there and skips it.
5. The dashboard and the demo services start.

You'll see this in `docker compose logs server`:
```
db: 10 migration(s) applied [001_init.sql 002_reference_data.sql ... 010_demo_status.sql]   ← first start
db: 0 migration(s) applied []                                                                ← every start after that
```

## 4. Look inside the database

Open the Postgres command line (`psql`) inside the container; nothing needs installing on your machine:

```bash
docker compose exec db psql -U sentinel -d sentinel
```

Useful commands at the `sentinel=#` prompt:

```sql
\dt                              -- list tables
\d events                        -- columns, indexes and rules of one table
SELECT * FROM schema_migrations; -- which migrations ran
SELECT count(*) FROM events;
SELECT name, department, risk_score FROM employees ORDER BY risk_score DESC LIMIT 5;
SELECT severity, count(*) FROM events GROUP BY severity;
SELECT status, severity, count(*) FROM alerts GROUP BY 1, 2;
\q                               -- quit
```

A GUI tool (DBeaver, pgAdmin, TablePlus) can connect to host `localhost`, port `5432`, user/password/database
`sentinel` (or your `.env` values).

## 5. The tables

Six tables, as in the architecture doc, plus `schema_migrations` (the migration log). None of them holds raw
sensitive data: only categories, counts, masked snippets (`GR16 **** **** 4421`) and keyed hashes. The HMAC key
(`HASH_KEY`) lives in `.env`, never in the database, so a stolen database can't be reversed on its own.

| Table | One row per | Notes |
|---|---|---|
| `employees` | person | `os_username` / `email` link a sensor to its person; `risk_score` 0–100 |
| `agents` | sensor (desktop agent, browser extension, EDR, demo) | `kind`; only the SHA-256 of its token is stored |
| `events` | thing a sensor reported | `severity` and `risk_score` are computed by the server; duplicates dropped by `event_id` |
| `alerts` | high or critical event | `status`: new, reviewed, dismissed |
| `policies` | scope (default, department, employee) | `version` comes from one global counter |
| `ai_tools` | AI tool in the catalog | domains, risk rating, sanctioned or not |

Old data is cleaned by the server every night at 03:00 Athens time (and once at startup): events after 90 days,
reviewed alerts after 180 days.

## 6. Changing the schema (migrations)

The schema lives only in `server/migrations/`. Rules:

1. **Never edit a migration that is already on `main`.** Other people's databases already ran it; editing it changes
   nothing for them and makes databases differ. Add a new file instead.
2. Name it with the next free number (today `011_short_description.sql`).
3. No `BEGIN`/`COMMIT` in the file: the server already runs each file in one transaction, so a failing file
   changes nothing.
4. Follow `contract/` (the agreed API). A new column for a field that isn't in the contract yet waits.
5. Try it: `docker compose up --build -d`, then check the log says `1 migration(s) applied [011_...]`.
6. Run the server tests (section 9) and tell the Go team.

A real example: `server/migrations/003_mcp_server.sql` adds the `mcp_server` event type and the `mcp` column,
after the contract gained them. It changes a rule (a CHECK constraint) and adds a column, without touching 001.

## 7. Backups

```bash
bash scripts/db-backup.sh                         # → ~/panopticon-backups/panopticon-<date-time>.dump
bash scripts/db-restore.sh ~/panopticon-backups/panopticon-20261116-181318.dump
```

- Backups go outside the repo on purpose: they contain employee names, so never commit one.
- Restore asks you to type `yes`, stops the server, replaces the tables, starts the server again. It's all or nothing.
- A backup is a good idea before `down -v`, before a risky migration, and before the demo.

## 8. Settings and passwords

- `.env.example` is public and holds demo values, so a fresh clone works without setup.
- `.env` (you create it, git ignores it) overrides them: `cp .env.example .env`, then edit.
- The database login is `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB`. Compose builds the server's
  `DATABASE_URL` from the same three values, so you change them in one place. Use letters and digits only in the
  password (it goes into a URL).
- **Postgres reads the password only when the volume is first created.** After changing it in `.env`, either
  wipe the data (`docker compose down -v`, then `up`) or keep the data and change it inside psql:
  `ALTER USER sentinel PASSWORD 'newpassword';` then `docker compose up -d` so the server picks up the new URL.
- For anything beyond a local demo also set a new `HASH_KEY` (`openssl rand -hex 32`). Changing it later makes
  old content hashes unmatchable.

## 9. Testing

The Go team's tests create a fresh, throw-away database per test inside the running Postgres:

```bash
cd server
TEST_DATABASE_URL='postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable' go test ./tests/
```

No Go installed? Run them in a Go container from the repo root:
```bash
docker run --rm --network host -v "$PWD":/repo -w /repo/server \
  -e TEST_DATABASE_URL='postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable' \
  golang:1.26 go test ./tests/
```

## 10. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `db` keeps restarting; log says *database files are incompatible with server* | The volume was created by another Postgres version (e.g. an old 17 setup) | Back up if needed, then `docker compose down -v` and `up` |
| Server log: *password authentication failed* | `.env` password differs from the one the volume was created with | See section 8 |
| *port is already allocated* / *address already in use* on 5432 | Another Postgres is running on your machine (or an old container) | `docker ps -a` to find it and stop it, or stop the local Postgres service |
| `db` stays "starting", never "healthy" | Postgres is still initializing or crashed | `docker compose logs db` |
| Dashboard loads but shows no data | Server isn't up or can't reach the DB | `docker compose logs server`, `curl localhost:8080/api/health` |
| Want a completely clean demo database | | `docker compose down -v && docker compose up --build -d` |
| Old containers clutter `docker ps -a` | Leftovers from earlier experiments | `docker rm <name>`; old volumes: `docker volume ls`, `docker volume rm <name>` |
