## Proposal from the server side: D3 enrollment code
**Branch:** `agent/d3-enroll-code` (pushed, not merged; for Evgenii to review and merge)
**Files changed:** `panopticon_agent/sync.py`, `panopticon_agent/__main__.py`, `tests/test_sync.py`
**Tests:** 496 passed, 3 skipped, Python 3.14.10 (`.venv/bin/python -m pytest`)

**Process note, read first.** This did not go through the loop in `AGENTS.md`: there is no card, the test list
wasn't approved, and one agent (Claude, working for Dimitris on the server) wrote both the tests and the code.
The team lead asked for the sensor side to be ready for you on a branch. Treat it as a proposal: change or drop
anything. (MCP is **not** in here: that's your T24, A94–A98.)

### What it does
The server supports an optional enrollment code now (decision D3, on `main` since Mon 16 Nov): when the
deployment sets `ENROLL_CODE`, register needs it in `enroll_code` and answers 401 without it (wrong codes are
limited per IP, 429). The agent sends it from the `PANOPTICON_ENROLL_CODE` environment variable, never from a
flag, so the code doesn't show in `ps` or shell history. Without the variable nothing changes.

### Walkthrough
- `sync.py`: `Sync(..., enroll_code=None)`; `_register()` adds `enroll_code` to the body when set. Logging is
  unchanged (status codes only), so the code can't reach a log.
- `__main__.py`: passes `os.environ.get("PANOPTICON_ENROLL_CODE")` to `Sync`.
- `tests/test_sync.py`: code sent and valid against `register-request.schema.json`; left out when unset; not in
  the log after a 401.

### Constants and claims
| What | Value | Source | Sure? |
|---|---|---|---|
| `enroll_code` | optional string, 1–128 | `contract/schemas/register-request.schema.json` | sure |
| `PANOPTICON_ENROLL_CODE` | env var name | our choice (the EDR uses `SENTINEL_ENROLL_CODE`) | open to your naming |

### Questions for Evgenii
1. Environment variable, or a key in a config file? On a 401 the agent keeps retrying register every 30 s
   (REGISTER_RETRY); the server answers 429 after 5 wrong codes from one IP, which the agent already treats as a
   failure. A tray note "enrollment code wrong" could help; not done.
2. For T25: should `agent-headless` get `PANOPTICON_ENROLL_CODE` from `.env` in compose (empty = off)?
