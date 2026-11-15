# Desktop agent task board

Status: `blocked` (waiting for a decision) → `card needed` → `ready` (test list approved) → `tests` → `code` → `review` → `done`.
Rules for working on a task are in `../AGENTS.md`. Decisions are in `DECISIONS.md` (decided `A-n`, open `Q-n`).

The order below is a proposal from the module list, not a plan Evgenii has agreed. Reorder freely.

| # | Task | Status | Needs | Tests by | Code by |
|---|---|---|---|---|---|
| – | `policy.decide()` | done (before this board) | | Evgenii | Evgenii |
| – | DLP tier 1: credit cards | done (before this board) | | Evgenii | Evgenii |
| – | PAC server, proxy block at `CONNECT` and on card match | done (before this board), `pac.py` and `proxy_addon.py` have no tests | | | Evgenii |
| T1 | Tests for `build_pac` and `tool_for_host` (existing code) | done (merged Sun 15 Nov; reviewed by Antigravity `t4`, Gemini 4 Argon) | | Antigravity (`t3`, Claude Opus 5.5) | – (code exists) |
| T2 | DLP tier 1: `iban`, `afm`, `amka`, `api_key`, `email`, and one `scan(text) -> list[category]` entry point | card needed | | | |
| T3 | `events.py`: build `agent-event` payloads, validated against `contract/` | card needed | Q-5 | | |
| T4 | `queue.py`: SQLite queue, batch flush with backoff | card needed | T3 | | |
| T5 | `sync.py`: register, heartbeat, policy pull, send batches | card needed | T4; the server must accept requests (ask Dimitris) | | |
| T6 | Proxy emits events and uses the synced policy instead of the example file | card needed | T3, T5 | | |
| T7 | `warned` and `redacted` in the proxy | blocked | Q-1, Q-2 | | |
| T8 | `tray.py`: notifications for warn, redact, block | card needed | Q-1 | | |
| T9 | `localscan.py`: `POST /scan`, `POST /scan-file` for the extension | card needed | T2; agree the shape with Steve | | |
| T10 | `osconf/`: system proxy, CA install (commands mocked in tests) | card needed | | | |
| T11 | `proc.py`, `local_ai.py`, `mcp_scan.py` | card needed | | | |
| T12 | `extract/`: text from PDF, Office, images (OCR); DLP tier 2 (Presidio) | card needed | dependency approval | | |
| T13 | `__main__.py`: start PAC server, proxy, sync loop and tray together | card needed | T5, T8 | | |

---

## Cards

### T1: tests for `build_pac` and `tool_for_host`

**Status:** test list approved by Evgenii, Sun 15 Nov. Branch `agent/T1-pac-host-tests`, worktree `../panopticon-T1`. Reviewer: Antigravity (`t4`). Tests committed as `d005e0d`, 21 passed.
**Files:** `agent/tests/test_pac.py`, `agent/tests/test_proxy_hosts.py` (new). No change to `pac.py` or `proxy_addon.py`: if a test fails, stop and report.
**Interface (existing):** `build_pac(policy: dict) -> str`, `tool_for_host(host: str, policy: dict) -> str | None`
**Relies on:** A1, A5, A8. Policy from `contract/examples/policy-effective.json` (`fail_mode` is `closed` there).
**Note:** this card is the exception to "tests must fail first": the code already exists, so the tests should pass.

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_pac_lists_every_ai_domain` | example policy | every domain in `ai_tool_domains` appears in the PAC text |
| `test_pac_closed_has_no_direct_fallback` | `fail_mode: closed` | AI rule returns `"PROXY 127.0.0.1:8899"`, with no `; DIRECT` after it (A5) |
| `test_pac_open_adds_direct_fallback` | copy with `fail_mode: open` | AI rule returns `"PROXY 127.0.0.1:8899; DIRECT"` (A5) |
| `test_pac_other_hosts_go_direct` | example policy | the function ends with `return "DIRECT";` (A1) |
| `test_pac_domain_listed_twice_appears_once` | copy where two tools share `claude.ai` | `"claude.ai"` appears once in the list |
| `test_exact_domain_matches_tool` | `chatgpt.com` | `ChatGPT` |
| `test_subdomain_matches_tool` | `api.chat.deepseek.com` | `DeepSeek` (A8) |
| `test_lookalike_domain_is_not_a_tool` | `notchatgpt.com`, `claude.ai.evil.com` | `None` for both |
| `test_parent_domain_is_not_a_tool` | `google.com` (only `gemini.google.com` is listed) | `None` |
| `test_unrelated_host_is_not_a_tool` | `example.com` | `None` |

---

A card looks like this (see `../AGENTS.md`, "The loop for every task"):

```markdown
### T<n>: <name>

**Files:** the files this task may touch, tests included
**Interface:** the function signatures, with types
**Relies on:** A-n, Q-n, other tasks

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_name_that_says_the_behaviour` | input or situation | result |
```
