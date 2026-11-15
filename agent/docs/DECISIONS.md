# Desktop agent decisions

Evgenii makes these. AI agents follow the decided ones (`A-n`) and stop at the open ones (`Q-n`) (see `../AGENTS.md`).
Ideas for later go in `BACKLOG.md`, not here.
To change a decided one, add a new entry that replaces it; don't edit the old one.

## Decided

A1–A10 were written down on Sun 15 Nov from what the code on `main` and the architecture doc already do. **Evgenii: read them once and fix any that don't match what you meant.**

| # | Decision | Why |
|---|---|---|
| A1 | A PAC file sends only AI domains to the proxy; everything else goes `DIRECT` and is never decrypted | Privacy (banking, health, personal sites untouched), and a proxy bug can only break AI sites. |
| A2 | Fixed local ports, all on `127.0.0.1`: `8897` local scan API, `8898` PAC server, `8899` mitmproxy | The extension and the PAC file need known addresses; nothing is reachable from the network. |
| A3 | `policy.decide(policy, ai_tool, categories, scan_failed)` is a pure function. Rule order: blocked tool → scan failed (`fail_mode`) → category the policy cares about (`mode`) → `logged` | One place decides the action; easy to test and to explain. |
| A4 | A blocked AI tool is refused at `CONNECT` with a 403, before TLS starts | Nothing is decrypted for a tool that is banned anyway. |
| A5 | `fail_mode: open` adds `; DIRECT` to the PAC rule; `closed` doesn't | If the proxy is down, open lets traffic through uninspected and closed blocks AI sites. |
| A6 | DLP has two tiers. Tier 1: a regex finds candidates, a checksum validator confirms them. Tier 2: Presidio | Tier 1 is fast and exact for numbers with checksums; tier 2 covers names, phones, addresses. |
| A7 | A card number is 13–19 digits, first digit 2–6, passes Luhn; spaces and dashes between digits are allowed | Cuts false alarms on phone and order numbers. |
| A8 | A host belongs to a tool when it equals one of the tool's domains or is a subdomain of it | Same rule as the PAC file (`dnsDomainIs`). |
| A9 | Only `POST`, `PUT` and `PATCH` bodies are scanned; `x-www-form-urlencoded` bodies are decoded first | A `GET` loads a page and carries no prompt; form encoding hides digits behind `+` and `%20`. |
| A10 | Until `sync.py` exists, the policy is `contract/examples/policy-effective.json` | Lets the proxy and tests run without the server. |
| A11 | `events.py` has one pure function per event type. T3 builds `ai_access_event` and `dlp_match_event`; `upload` and `local_ai_exposed` come with the code that produces them | Each function takes only what its type needs, so a `dlp_match` without a hash can't be built by mistake. (Evgenii, Sun 15 Nov) |
| A12 | The builder creates `event_id` (uuid4) and `occurred_at` (current UTC time) itself; both can be passed in | Simple for the proxy to call, fixed values in tests. (Evgenii, Sun 15 Nov) |
| A13 | DLP hands over `Match(category, value, start, end)` records. `events.py` makes the counts, the masked snippet and the hash from the text plus the matches. The raw value stays in memory only | Detecting and reporting stay separate; DLP never needs the `hash_key`. (Evgenii, Sun 15 Nov) |
| A14 | (was Q-5) Test dependencies go in a `test` extra in `pyproject.toml`: `pytest`, `jsonschema` | Same as `edr/`; one place to keep in sync. (Evgenii, Sun 15 Nov) |
| A15 | `redacted_snippet` raises `ValueError` when a match's positions are negative, reversed or past the end of the text. Other input checks (domain, category) wait for T6 | Bad positions are the one input that leaves a value unmasked. (Evgenii, Sun 15 Nov, on the advisor's recommendation) |

## Open

The advisor's recommendation is given for each; Evgenii decides.

| # | Question | Recommendation |
|---|---|---|
| Q-1 | What does the proxy do for `warned`? Today the request passes with no notice. | Let it through and show a tray notification; needs `tray.py`. |
| Q-2 | How does `redacted` change the body: what replaces the match, and what if the body can't be rewritten safely (compressed, multipart, streaming)? | Mask in place with a fixed token; if rewriting isn't safe, treat as scan failed and let `fail_mode` decide. |
| Q-3 | The `proxy_addon.py` docstring names a `websocket_message` hook that isn't written. In scope for v1? | Decide after checking which AI tools send prompts over WebSocket. Unverified which do. |
| Q-4 | Which Python do we target? `pyproject.toml` says `>=3.11`; the dev venv is 3.14. | Keep `>=3.11` and avoid newer features, to match `edr/`. |
| Q-6 | (from the T1 report and review) Should `tool_for_host` normalise the host first? Today `ChatGPT.com`, `chatgpt.com.` (trailing dot) and `chatgpt.com:443` give `None`, so the proxy would not treat them as an AI tool; `.chatgpt.com` gives `ChatGPT`. Whether mitmproxy's `pretty_host` can ever hand us those forms is **unverified**. | Lowercase and strip a trailing dot inside `tool_for_host`, with tests, as a small task. Cheap, and a missed host means an unscanned prompt. |
| Q-7 | (from the T1 review) The PAC tests check the text of the file, not that the rule matches the right hosts. A broken `dnsDomainIs` line would still pass. Do we want a test that runs the PAC logic? | Not now: it needs a JavaScript engine (new dependency). Add one test that the exact condition line is present, and put "run the PAC in a real engine" in the backlog. |
| Q-8 | How is a match masked in `redacted_snippet`? The contract only says "every match masked" and shows the last 4 characters left visible (`**** **** **** 1234`). Steve's `dlp.js` must mask the same way. | Letters and digits become `*`, separators stay, the last 4 stay visible; a match of 8 characters or fewer is masked completely. The T3 card assumes this. |
| Q-9 | How exactly is `content_hash` computed? The contract says HMAC-SHA256 of the matched values, sorted, joined with `\n`, keyed with `hash_key` (hex). Not said: is the key the 32 decoded bytes or the 64-character string, are values normalised (card digits only), are repeated values kept? The agent and the extension must agree or repeats won't match. | Key = the 32 bytes decoded from hex; values as the detector normalises them (`Match.value`); repeats kept. The T3 card assumes this. **Confirm with Steve.** |
