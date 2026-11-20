# Sentinel contract

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · **Contract** · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

The one place where the desktop agent, the browser extension, the EDR sensor, the Go server, the database and the dashboard agree on what goes over the wire.

```
contract/
├─ openapi.yaml            every endpoint, its parameters and responses
├─ schemas/                JSON Schema (draft 2020-12), referenced by openapi.yaml
│  ├─ common.schema.json        shared types and enums
│  ├─ register-*.schema.json    POST /api/agents/register
│  ├─ heartbeat.schema.json     POST /api/agents/{id}/heartbeat
│  ├─ agent-event.schema.json   one event as a sensor sends it
│  ├─ events-batch.schema.json  POST /api/events
│  ├─ policy.schema.json        effective policy (sensors) + policy records (dashboard)
│  ├─ alert-webhook.schema.json what the server POSTs to ALERT_WEBHOOK_URL (outbound)
│  └─ dashboard.schema.json     everything else the React app reads
├─ examples/               one valid example per payload; also the dashboard's mock data
└─ validate.py             checks every example against its schema
```

## Rules

1. **Contract first.** To change a field: edit the schema, update the example, run `python contract/validate.py`, open a PR. Code changes come after.
2. **CI runs `validate.py`** on every push (`pip install jsonschema`).
3. **Sensors send strictly.** Sensor payloads reject unknown fields, so a typo fails loudly. Server responses may gain fields; clients ignore what they don't know.
4. **Conventions:** snake_case, UTC timestamps ending in `Z`, UUID ids, lowercase enums, errors as `{"error": "..."}`.
5. **Raw content never travels.** No schema has a field for prompt text. Keep it that way.

## How each person uses it

| Who | Start with | Tooling |
|---|---|---|
| Desktop agent | `agent-event`, `register-*`, `heartbeat`, `policy#effective` | Validate outgoing payloads in tests with `validate.validator_for(...)`. Optional: generate Pydantic models with `datamodel-code-generator`. |
| Go backend | `openapi.yaml` | Implement the paths in order: sensor API, then dashboard API. Optional: `oapi-codegen` for types. Respond exactly like `examples/`. |
| DB + Docker + security | `stored_event`, `endpoint`, `policy#record`, `ai_tool` in `dashboard.schema.json` | Every field the server returns must come from a column or a query. Seed data should look like `examples/`. |
| Dashboard + extension (Steve) | `openapi.yaml` | `npx openapi-typescript contract/openapi.yaml -o dashboard/src/api/types.ts` (tested with 7.4.4). Mock with `examples/`. See `FRONTEND.md`. |

## Changes from the first data contract doc

| Change | Why |
|---|---|
| `national_id` split into `afm` and `amka` | Analysts can see which Greek ID leaked; the brief names both. |
| `redact` added to policy `mode`, `redacted` to `action_taken` | The brief asks for allow, redact, warn or block. |
| `kind` on register (`agent`, `extension`, `demo`), `source` on stored events | One server, three kinds of sensor. |
| `seq` on stored events, live feed uses `?after_seq=` | Event ids are random UUIDs, so they can't say "newer than". |
| `hash_key` from register, `content_hash` as `hmac:<hex>` | A plain SHA-256 of an AFM can be reversed by trying all values. |
| `fail_mode`, `ai_tool_domains`, `coach_message`, `approved_alternative` in the policy | Sensors need the domain list; banners and tray popups need a message. |
| `expected_version` on policy updates (409 on conflict) | Two people editing the same policy won't silently overwrite each other. |
| New endpoints: `POST/DELETE /api/policies`, `GET /api/departments`, `GET/PATCH /api/ai-tools`, `GET /api/health` | Per-department overrides, the AI tool inventory the brief asks for, the Docker healthcheck. |
| `upload` and `local_ai` objects on events | The fields those event types need. |
| `edr` in `sensor_kind`; event types `agent_detected`, `taint_flow`, `canary_touch`, `local_model`; optional `process_chain` and `evidence` (required on those four types) | The Linux EDR sensor (architecture doc, open decisions 17–18). It uses the same four calls. Base scores for the server: 25 / 40 / 60 / 10. |
| `alert-webhook.schema.json` and `webhooks: alertCreated` in openapi.yaml | The server posts new high/critical alerts to `ALERT_WEBHOOK_URL` (SIEM or chat), pseudonymized. Outbound only: no sensor or dashboard change. |
| `mcp_server` event type and `mcp` object; `person_name` and `phone` in `dlp_category` | The agent lists MCP servers from AI clients' config files (architecture doc, "MCP servers") and finds names and phone numbers with Presidio (tier 2). Server: store `mcp` and show MCP servers; accept the two categories (agent A64, A80, A84) |
| `ai_tool`: `trains_on_data`, `data_region`, `retention_days`, `rating_reasons`; `risk_rating` computed, no longer in the PATCH body | Tool risk from facts instead of a hand-picked label (architecture doc, "tool ratings"). **Dashboard:** the AI tools page edits the three attributes instead of the rating, and can show `rating_reasons`. |
| `account` on events (`corporate`/`personal`/`anonymous`/`unknown`, optional); `?account=` filter; `by=account` breakdown | Which kind of account a tool was used with (architecture doc, "Company accounts"). Scoring replaces the tool risk: 0 / max(tool, 20) / 30. **Sensors:** send it when you know it, leave it out otherwise. Only the kind, never the address. |
| `in_catalog` on `ai_tool`; GET /api/ai-tools also lists tools seen in events but not in the catalog | Shadow AI is what the brief is about: the inventory shows it. **Dashboard:** mark `in_catalog: false` rows (no PATCH for them). |
| `sensor_silent` in `event_type` (server-generated; sensors must not send it) | A disabled extension or a stopped EDR sensor on a laptop that is still online (architecture doc, "silent sensors"). Base score 50: always a high alert. The event's `agent_id` and `source` are the silent sensor's. |
| Dashboard login (D4): `POST /api/login`, `POST /api/logout`, `GET /api/session`, `POST /api/employees/{id}/reveal`; `employee.email`/`os_username` nullable | Analyst and reviewer roles, pseudonyms in every view, logged reveal (architecture doc, "Dashboard access"). Behind `DASHBOARD_LOGIN`, on by default since Fri 20 Nov; the dashboard has its sign-in page. **Dashboard:** call `GET /api/session` first; on `login_required` show a login page, handle 401, show the Reveal button to reviewers. |
| `GET /api/mcp-servers` (`mcp_server` in dashboard.schema.json) | An inventory of the MCP servers the agents report, deduplicated, with how many employees and devices have each. **Dashboard:** an "MCP servers" page or section. |
| `enroll_code` on register (D3) | Register needs the deployment's code when the server sets `ENROLL_CODE` (off by default). **Sensors:** send `enroll_code` when configured (branches `agent/d3-enroll-code`, `edr/d3-enroll-code`). |
| `allowed_mcp_servers` in the policy (optional; effective, record, create and update); optional `allowed` and `has_secret` on `mcp` (agent T24, A94–A97) | The two +20s of MCP scoring (architecture doc, scoring table). The agent compares each server with the list and looks for a secret in its config, then sends two booleans; the package name and the secret stay on the laptop. **Server:** resolves and returns the list like the other policy fields; +20 when `mcp.allowed` is `false`, +20 when `mcp.has_secret` is `true`; a missing field adds nothing. A PUT that leaves the list out keeps it. **Dashboard:** an "Allowed MCP servers" list on the Policies page. |
| Heartbeat `policy_version`: a sensor pulls the policy when it is **different** from its cached version, not only higher | After a database reset the server starts again at version 1, and sensors holding a cached higher version never pulled again. **Agent:** done (T41, A129). **EDR:** already compares with `!=` (`runner.py`). **Extension:** done (`sw.js` compares with `!==`). **Server:** no change. |

## Team decisions

Agreed at the start of the week; the status column says where each one stands now.

| # | Decision | Default in this contract | Status |
|---|---|---|---|
| D1 | This folder is the source of truth; PRs change schema + example together | Yes | Agree |
| D2 | DLP categories for v1 | `iban`, `credit_card`, `afm`, `amka`, `api_key`, `email`; `source_code` is a stretch | Agree |
| D3 | Can anyone call register? | Optional `ENROLL_CODE` (off by default); sensors send `enroll_code` | Decided Mon 16 |
| D4 | Dashboard login | Built behind `DASHBOARD_LOGIN`: analyst/reviewer, pseudonyms, logged reveal | Decided Mon 16; on by default since Fri 20 Nov, with the dashboard's sign-in page |
| D5 | Severity and risk scoring weights | The table on the architecture page | Agree |
| D6 | Policy resolution | Most specific scope wins field by field; `null` = inherit; one global version counter | Agree |
| D7 | Does the server use an LLM (the brief says "GenAI-powered")? | No LLM in the server: rules + checksums | As built. The AI runs on the laptop: the desktop agent's optional tiers 2 and 3 use local language models (Presidio, GLiNER) |
| D8 | Time zone for "today" and chart buckets | Europe/Athens | Agree |
| D9 | Event retention | 90 days, reviewed alerts 180 days | Agree |
| D10 | Browser extension in Chrome/Edge + `X-Panopticon-Ext` header so the agent skips what the extension handled | Yes | Agree |
| D11 | One public address, `http://<host>:3000/api/...` | Yes | Agree |
| D12 | Dashboard language | English | As built: English, with Greek data (ΑΦΜ, ΑΜΚΑ, names) and Greek search |

## Still open in the schemas

Search the schemas for `OPEN` to find them.

- `source_code` detection (stretch).
- `approved_alternative` in policies: keep or drop.
- `reviewed_by` is free text until there is a login (D4).
- ~~Scanning file contents on upload~~: done. The desktop agent and the extension read uploaded files and report `upload.scanned`; `false` now means a file that could not be read.
- Prompt injection detection (bonus in the brief): no event type yet. Add `prompt_injection` to `event_type` if someone builds it.

## Agent roadmap additions (T54–T57; approved by Evgenii, Wed 18 Nov)

- `dlp_category` gains `address`, `codename` and `confidential_doc`; `dlp_match` entries for `confidential_doc` carry a `label` (the document's label, never its text).
- The policy gains optional `keywords` (codenames), `tenants` (per AI tool, the tenant-restriction header the sensor sets) and `fingerprints_version`.
- `fingerprints.schema.json`, `GET /api/agents/{agent_id}/fingerprints` (sensor) and `POST /api/fingerprints` (dashboard upload; bumps `fingerprints_version`).
- **Server:** accept the three categories (done Fri 20 Nov, with weights address 10, codename 30, confidential_doc 40, proposed and still to be confirmed; this list first said 20 / 25 / 40); store and resolve `keywords` / `tenants` per scope, store fingerprint sets and bump `fingerprints_version` (not built yet). **Dashboard:** edit keywords and tenants on the Policies page; upload a fingerprint file (not built yet; waits for the server). **Extension:** may ignore all of it.
- **Not in the contract yet:** `GET/PUT /api/demo-mode`, the server and dashboard's reversible demo-data switch.
