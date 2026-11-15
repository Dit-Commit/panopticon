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
| T3 | `events.py`: build `ai_access` and `dlp_match` payloads, validated against `contract/` | done (merged Sun 15 Nov; two review rounds by Antigravity `t4`, Gemini 4 Argon) | Q-8, Q-9 (as recommended) | Claude Code (`t5`, Fable 5.2) | Antigravity (`t6`, Claude Opus 5.5) |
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

### T3: event builder for `ai_access` and `dlp_match`

**Status:** started on Evgenii's word ("assign jobs and start"), Sun 15 Nov, with Q-8 and Q-9 as recommended. Branch `agent/T3-event-builder`, worktree `.worktrees/T3`. Reviewer: Antigravity (`t4`, Gemini 4 Argon). `jsonschema` is already installed in `agent/.venv`.
**Files:**
- Test writer: `agent/tests/test_events.py` (new), and `agent/pyproject.toml` (add the `test` extra only, A14; then `pip install -e '.[test]'` into the venv).
- Implementer: `agent/panopticon_agent/events.py`, and `agent/panopticon_agent/dlp/__init__.py` (add the `Match` dataclass only; leave `find_cards` alone).

**Relies on:** A11, A12, A13, A14; Q-8 (masking rule) and Q-9 (hash details) as recommended in `DECISIONS.md`. Schema: `contract/schemas/agent-event.schema.json`.

**Interface:**
```python
# panopticon_agent/dlp/__init__.py
@dataclass(frozen=True)
class Match:
    category: str   # a dlp_category from the contract: "credit_card", "iban", ...
    value: str      # the matched value as the detector normalises it (card: digits only). Never leaves the machine.
    start: int      # where the match starts in the scanned text
    end: int        # one past its last character: text[start:end] is the raw match

# panopticon_agent/events.py  (all pure, except the default id and time)
def count_by_category(matches: list[Match]) -> list[dict]
    # [{"category": "credit_card", "count": 2}, ...], categories in order of first appearance

def redacted_snippet(text: str, matches: list[Match]) -> str
    # Mask every match in the text (same length), then cut from 40 characters before the first match
    # to 40 after it. Never longer than 160.

def content_hash(matches: list[Match], hash_key: str) -> str
    # "hmac:" + HMAC-SHA256 hex of the values, sorted and joined with "\n". Key = bytes.fromhex(hash_key).

def ai_access_event(*, agent_id: str, policy_version: int, ai_tool: str, domain: str, action_taken: str,
                    process: str | None = None, event_id: str | None = None,
                    occurred_at: datetime | None = None) -> dict

def dlp_match_event(*, agent_id: str, policy_version: int, hash_key: str, ai_tool: str, domain: str,
                    action_taken: str, text: str, matches: list[Match],
                    process: str | None = None, event_id: str | None = None,
                    occurred_at: datetime | None = None) -> dict
```

**Rules the tests pin down:**
- Masking (Q-8): inside a match, letters and digits become `*`, spaces and dashes stay, the last 4 letters/digits stay visible. A match with 8 or fewer letters/digits is masked completely.
- Hash (Q-9): values are `Match.value`, sorted, joined with `\n`, repeats kept.
- `occurred_at` is written as UTC to the second, ending in `Z` (`2026-11-16T09:41:07Z`). A passed-in datetime must be timezone-aware.
- `ai_access` events carry `dlp_matches: []`, `redacted_snippet: null`, `content_hash: null`, like the contract example.
- The contract allows `redacted` only on `dlp_match`, so `ai_access_event(action_taken="redacted")` raises `ValueError`. `dlp_match_event` with no matches raises `ValueError`.

**Notes:**
- Validate with `validator_for("agent-event.schema.json")` from `contract/validate.py` (add `contract/` to `sys.path` in the test file; it is outside the package).
- Test values: card `4111 1111 1111 1111` and a made-up IBAN-shaped string. The `hash_key` is the one in `contract/examples/register-response.json`. No real data.
- Not in this card: calling the builder from the proxy (T6), lowercasing the domain (Q-6).

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_counts_group_by_category` | matches: card, iban, card | `[{"category": "credit_card", "count": 2}, {"category": "iban", "count": 1}]` |
| `test_snippet_masks_all_but_last_four` | `"card 4111 1111 1111 1111 exp 09/28"`, one card match | `"card **** **** **** 1111 exp 09/28"` |
| `test_snippet_masks_every_match` | two cards 10 characters apart | both masked in the snippet |
| `test_snippet_short_match_fully_masked` | a match of 8 letters/digits | all 8 are `*` |
| `test_snippet_keeps_40_chars_each_side` | 200 characters, the card, 200 characters | length = 40 + match length + 40; starts 40 before the match |
| `test_snippet_never_longer_than_160` | one match 200 characters long | length ≤ 160 |
| `test_snippet_never_contains_raw_value` | the card example | neither `text[start:end]` nor the digits-only value (after removing spaces and dashes from the snippet) appears |
| `test_hash_has_contract_format` | one match | matches `^hmac:[0-9a-f]{64}$` |
| `test_hash_equals_manual_hmac` | one card match | equals `hmac.new(bytes.fromhex(key), b"4111111111111111", sha256)` with the `hmac:` prefix |
| `test_hash_joins_sorted_values_with_newline` | values `b`, `a` | equals the manual HMAC of `"a\nb"` |
| `test_hash_ignores_match_order` | the same matches in two orders | same hash |
| `test_hash_changes_with_key` | same matches, two keys | different hashes |
| `test_ai_access_event_validates_against_contract` | ChatGPT, `chatgpt.com`, `logged` | no schema errors |
| `test_ai_access_event_has_empty_dlp_fields` | same | `dlp_matches == []`, `redacted_snippet is None`, `content_hash is None`, `event_type == "ai_access"` |
| `test_dlp_match_event_validates_against_contract` | one card match, `blocked` | no schema errors |
| `test_dlp_match_event_has_counts_snippet_hash` | same | the three fields equal what `count_by_category`, `redacted_snippet`, `content_hash` return |
| `test_dlp_match_event_has_no_raw_text` | same | `json.dumps(event)` contains neither the text, the raw match nor the digits |
| `test_event_id_is_new_uuid_each_call` | two calls, no `event_id` | two different ids, each a valid UUID |
| `test_event_id_and_time_can_be_passed` | fixed id and time | the event carries exactly those |
| `test_occurred_at_is_utc_ending_in_z` | `2026-11-16 12:00:00+02:00` | `"2026-11-16T10:00:00Z"` |
| `test_naive_time_raises` | a datetime with no timezone | `ValueError` |
| `test_dlp_match_event_without_matches_raises` | `matches=[]` | `ValueError` |
| `test_ai_access_event_rejects_redacted` | `action_taken="redacted"` | `ValueError` |

**Fix round (approved by Evgenii, Sun 15 Nov, after the review):** same branch, same roles. Test writer adds these 8 tests to `agent/tests/test_events.py`; they must fail (or, where marked, already pass) before the fix. Implementer then changes only `events.py` and `dlp/__init__.py`.

Rules added: a character is masked if **any** match masks it, judged on the original text, whatever order the matches come in. `redacted_snippet` raises `ValueError` (with no text in the message) when a match has `start < 0`, `start >= end` or `end > len(text)` (A15). `Match.value` is left out of `repr()`.

| Test | Given | Expected |
|---|---|---|
| `test_snippet_overlapping_matches_leak_nothing` | text `"4111 1111 2222 3333444455"`, card match (0, 19) and afm match (15, 24), in both list orders | `"**** **** **** *****44455"` both times |
| `test_snippet_nine_char_match_keeps_last_four` | `"afm 123456789 ok"`, match (4, 13) | `"afm *****6789 ok"` (may already pass) |
| `test_snippet_window_uses_earliest_match` | two cards 300 characters apart, handed over later-one-first | snippet starts 40 characters before the earlier card (may already pass) |
| `test_snippet_over_160_keeps_the_start` | 50 × `x`, then a 200-letter match, then 50 × `y` | exactly 40 × `x` followed by 120 × `*` (may already pass) |
| `test_snippet_bad_positions_raise` | `start=-5`; `start=10, end=5`; `end` past the text | `ValueError` each time, and the message does not contain the text or the value |
| `test_hash_keeps_repeated_values` | two matches with the same value | equals the manual HMAC of `"v\nv"`, and differs from the hash of one (may already pass) |
| `test_occurred_at_drops_fraction_of_second` | `09:41:07.500000` UTC | `"2026-11-16T09:41:07Z"` (may already pass) |
| `test_match_repr_hides_value` | the card `Match` | the digits appear in neither `repr(match)` nor `str([match])` |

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
