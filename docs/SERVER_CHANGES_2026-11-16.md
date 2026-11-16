# Server changes, Mon 16 Nov: what each team needs to know

Everything below is merged to `main`. Every API change went through `contract/` first
(schema, example, `validate.py`). Background and the options we didn't take:
[`server/docs/P3_REVIEW.md`](../server/docs/P3_REVIEW.md). How to run, settings, scoring:
the [README's Server section](../README.md#server).

## Everyone

- **Settings come from `.env.example`, then your `.env`** (git-ignored), for the server's
  `HASH_KEY`, the webhook, rate limits and dashboard login. A fresh clone works with no `.env`.
  `cp .env.example .env` to change anything.
- **Reset an old database** after pulling: `docker compose down -v` (or `podman compose down -v`).
  The server adds migrations 004–007 itself, but the demo seed only loads into an empty database.
- **Podman users:** the dashboard's nginx now finds the server under podman too (it used to answer
  502 for every `/api` call).
- **Fresh-clone check:** `scripts/fresh-clone-check.sh` clones the repo, starts the stack with no
  cache and no `.env`, and runs 15 checks (health, dashboard, seed, a sensor's full round trip,
  scoring, CSV, no secrets in logs). It passes under podman; please run it on the clean Docker VM
  on Thursday.

## Steve (dashboard + extension)

Your full list, with details: [`dashboard/docs/REVIEW_2026-11-16.md`](../dashboard/docs/REVIEW_2026-11-16.md).
Run `npm run types` first.

1. **Breaking: AI tools rating dropdown → 400.** The rating is now computed from three facts. The
   PATCH takes `trains_on_data`, `data_region` (eea/us/cn/other) and `retention_days` (null =
   unknown) instead of `risk_rating`. Show `rating_reasons` ("why this rating").
2. **The AI tools list** now has 104 catalog tools, plus shadow-AI rows (`in_catalog: false`: tools
   seen in events but not in the catalog; not editable).
3. **New on events:** `account` (corporate/personal/anonymous/unknown, a filter and a breakdown),
   `mcp` on `mcp_server` events, and the server-made `sensor_silent` event type.
4. **New page data:** `GET /api/mcp-servers` (MCP servers found on employees' laptops).
5. **Policies page:** add `person_name` and `phone` to "Data to protect".
6. **Login (when you're ready):** the server side is done, behind `DASHBOARD_LOGIN` (off by default).
   Call `GET /api/session` first; if login is required, show a login page (`POST /api/login`),
   handle 401s, and show a Reveal button to reviewers. Demo accounts are in `.env.example`.
7. **Extension:** `POST /api/events` can answer **429** with `Retry-After` (a per-sensor rate limit).
   Keep the batch and retry later, like a network error.
8. Unrelated to the server: `tests/format.test.ts` fails on Node 22.23 / Fedora (`12.9k` vs `12.9K`).

## Agent team (desktop agent, proxy)

- **`mcp_server` events are accepted now.** Before today the server rejected every one
  (`unknown field "mcp"`). They show in `GET /api/mcp-servers`. Score (architecture doc and your
  T24, A94–A97): 10 + the client's tool risk + 20 for `mcp.allowed: false` + 20 for
  `mcp.has_secret: true`. The server follows your contract draft (reviewed), with one addition: a
  policy PUT that leaves `allowed_mcp_servers` out keeps it. Claude Desktop, Claude Code and VS Code
  are now catalog tools, and so is **Mock AI** (`mock-ai`) for T25 (A102). `mcp` must only be on
  `mcp_server` events, with `client`, `name`, `transport`, `target` and optionally `allowed`,
  `has_secret` (anything else is rejected).
- **`person_name` and `phone`** are accepted: 10 points each, +10 when a name comes with an AFM,
  AMKA, IBAN or card number in the same event.
- **`ai_tool_domains` grew from 9 to about 110 hostnames**, including API hosts (`api.openai.com`,
  `api.anthropic.com`, `generativelanguage.googleapis.com`). Check the proxy and the PAC file
  handle that many, and that intercepting the API hosts is what you want for CLIs and SDKs.
- **Optional `account`** on events (`corporate`/`personal`/`anonymous`/`unknown`). Send it when you
  know it, leave it out otherwise. It replaces the tool's points in scoring (company account 0,
  personal at least 20, not signed in 30).
- **429 + `Retry-After`** on `POST /api/events` (60 requests and 1,500 events a minute per sensor,
  with bursts). The outbox already keeps 429'd batches; reading `Retry-After` is optional.
- **D3:** `enroll_code` on register (send it when the deployment has one). Branch
  `agent/d3-enroll-code` is waiting for Evgenii's review (env `PANOPTICON_ENROLL_CODE`).
- **T25:** done on the server: "Mock AI" (`mock-ai`) is in the catalog (A102), and the seed adds
  "Demo Workstation" (OS user `demo`) with a **block** policy for the six tier-1 categories (A105).
  `agent-headless` now has **`USER=demo`** in compose, so it registers as that employee.
- **T25 run under podman (Mon 16, evening), two fixes in `docker-compose.yaml` for you to review:**
  (1) the image crash-looped with `FileNotFoundError: /contract/examples/policy-effective.json`
  (`proxy_addon.py` reads it at import and as the fallback policy; the build context is `./agent`
  only), so compose now mounts `./contract/examples` read-only at `/contract/examples` (`:z` for
  SELinux). A proper fix is yours: build from the repo root and `COPY` the file, or package it.
  (2) Under podman, `agent-headless` can't be recreated while `traffic-gen` shares its network
  namespace: `podman compose rm -sf traffic-gen` first. With both fixes: `demo-linux-01` registers
  as Demo Workstation, card/IBAN/API-key prompts are blocked (403, `tp`), clean ones pass (`tn`),
  and the events and alerts show on the dashboard. The seeded laptops
  are kept looking online by the server (demo only, labelled "demo seed: status simulated").
- **Silent sensors:** if the extension stays quiet for 10 minutes while the agent on the same
  employee's laptop heartbeats, the server raises a `sensor_silent` alert. Same for an EDR sensor
  quiet while its host's agent is up. Keep heartbeats going even when idle.

## EDR (Marios)

- EDR events are unchanged. One score change: "Claude Code" is a catalog tool now (medium), so
  the contract's taint example scores 60 instead of 70 (still high).
- D3: send `enroll_code` at register when the deployment sets one (a branch is waiting for you).
- An EDR sensor that stops while the desktop agent on the same host is online raises a
  `sensor_silent` alert (see above).
- 429 + `Retry-After` applies to the EDR sensor too.

## DB team

- Thanks for migration 003. One note: its comment lists `mcp` fields (command, package, env-variable
  names, a secret flag) that aren't in the contract, which has `client`, `name`, `transport` and
  `target`. Harmless (the column is JSONB), but it may confuse readers. Fix it in a later
  migration's comment or in the docs, not by editing 003, which is already on `main`.
- New migrations from the server: 004 (tool attributes), 005 (104-tool catalog), 006 (`account`),
  007 (`sensor_silent`, `agents.silent_since`).
- `docker-compose.yaml` points to `docs/DATABASE.md`, which isn't in the repo yet.

## Still to decide together

- **D3:** decided: an optional `ENROLL_CODE` (off by default). Sensors need to send it before we
  switch it on.
- **When to turn on `DASHBOARD_LOGIN`:** once the login page exists. The pen test will flag
  running without it.
