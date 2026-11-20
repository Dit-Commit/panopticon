# Desktop agent task board

Status: `blocked` (waiting for a decision) → `card needed` → `ready` (test list approved) → `tests` → `code` → `review` → `done`.
Rules for working on a task are in `../AGENTS.md`. Decisions are in `DECISIONS.md` (decided `A-n`, open `Q-n`).

The order below is a proposal from the module list, not a plan Evgenii has agreed. Reorder freely.

| # | Task | Status | Needs | Tests by | Code by |
|---|---|---|---|---|---|
| – | `policy.decide()` | done (before this board) | | Evgenii | Evgenii |
| – | DLP tier 1: credit cards | done (before this board) | | Evgenii | Evgenii |
| – | PAC server, proxy block at `CONNECT` and on card match | done (before this board); tests since T1 (`pac.py`) and T6b (`proxy_addon.py`, rewritten) | | | Evgenii |
| T1 | Tests for `build_pac` and `tool_for_host` (existing code) | done (merged Sun 15 Nov; reviewed by Antigravity `t4`, Gemini 4 Argon) | | Antigravity (`t3`, Claude Opus 5.5) | – (code exists) |
| T2a | DLP tier 1: `scan(text) -> list[Match]` with `credit_card`, `iban`, `afm`, `amka` | reviewed (Antigravity `t4`: matches the card, but `scan()` misses some IBANs); second fix round (A20): tests `94b480b`, code `ae134be`, 92 passed; reviewed by Claude Code (herdr `t1f`, Opus 5.5): approve; leftovers to A21, B9, B12; rebased onto `main` Sun 15 Nov (head `27fff19`, was `ae134be`; backup branch `backup/T2a-before-rebase`), 99 passed; done (merged Sun 15 Nov, `527686c`) | | Claude Code (`t5`) | Antigravity (`t6`, Claude Opus 5.5) |
| T2b | DLP tier 1: `api_key` (known prefixes, A18) and `email` | test list approved (Sun 15 Nov), A22–A26; tests `1158f03`, `f0c3822`, `3606d78`; code `0f1388a`; 119 passed; reviewed by Antigravity `t1k` (approve; overlap leak found → A27); fix round (A27): tests `e068e28`, code `6c058ef`, 125 passed; reviewed by Antigravity `t1m`: approve, leftovers B17–B19; done (merged Sun 15 Nov, `f2e080c`) | T2a (branch starts from the rebased T2a branch; merge T2a first) | Antigravity (herdr `t1d`, Gemini 4 Argon) | Claude Code (herdr `t1h`, Opus 5.5) |
| T3 | `events.py`: build `ai_access` and `dlp_match` payloads, validated against `contract/` | done (merged Sun 15 Nov; two review rounds by Antigravity `t4`, Gemini 4 Argon) | Q-8, Q-9 (as recommended) | Claude Code (`t5`, Fable 5.2) | Antigravity (`t6`, Claude Opus 5.5) |
| T4 | `outbox.py` (was `queue.py`, A32): SQLite queue, batch flush with backoff | test list approved (Sun 15 Nov), A28–A32; tests `cf3a33a`, `4ba7119` (cap row corrected); code `a4c2a4d`; 144 passed; reviewed by Antigravity `t1n`: approve, leftovers B20–B23; done (merged Sun 15 Nov) | T3 | Antigravity (herdr `t1d`) | Claude Code (herdr `t1h`) |
| T5 | `sync.py`: register, heartbeat, policy pull, send batches (covers B20) | test list approved (Sun 15 Nov), A33–A38; tests `0ec5eac`, `dca0f73` (proxy row corrected), `8010374` (A39); code `be375b4`, `b9de37f`; 170 passed; reviewed by Antigravity `t1q`: approve, but 401 loop and bad-policy crash found → A40, B24–B27; fix round (A40): tests `9c4872b`, `37cb8d3`, code `c925a67`, 175 passed; reviewed by Antigravity `t1r`: approve, leftovers B28–B30; done (merged Sun 15 Nov) | T4; server endpoints beyond register **unverified** (ask Dimitris) | Antigravity (herdr `t1d`) | Claude Code (herdr `t1h`) |
| T6a | `extract/body.py`: text out of JSON and form bodies (fixes B14) | tests `4136e0a`, `8e77a4a` (offset fix); code `d600887`; 186 passed; reviewed by Antigravity `t1t`: approve, but a slow-body stall and missed text found → A48; fix round (A48): tests `6aa1250`, code `4b9d985`, 192 passed; reviewed by Antigravity `t1w`: approve, leftovers B33; done (merged Sun 15 Nov, with T6b) | | Antigravity (herdr `t1d`) | Claude Code (herdr `t1s`) |
| T6b | Proxy uses `scan()`, the synced policy and the outbox; emits events (covers B28, Q-6) | test list approved (Sun 15 Nov), A41–A47, A49; tests `1e6a91e`; T6a merged into the branch; code `1b1957d`; T6a fix merged in, 213 passed; reviewed by Antigravity `t1w`: changes needed (fail-open on hook errors, snippet leak, Host spoofing) → A50; fix round (A50): tests `c36421e`, code `f4d7091`, 223 passed; reviewed by Antigravity `t1y` (Gemini 4 Hydrogen; Argon quota ran out): approve, leftovers B34–B36; done (merged Sun 15 Nov) | T5, T6a | Antigravity (herdr `t1d`) | Claude Code (new herdr session) |
| T7a | `redact.py`: `mask_text`, `redact_body` (A62, A70) | test list approved (Mon 16 Nov); tests `e42d78d`, fixture fix `1370fe5` (row 11); code `ab6e612`; 268 passed; reviewed by Antigravity (Hydrogen): approve, leftovers B54; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | | Antigravity (Hydrogen) | Claude Code (Opus) |
| T7b | `warned` and `redacted` in the proxy; `notify` hook (A61, A62) | test list approved (Mon 16 Nov); **merged** Mon 16 Nov (board row updated Tue 17 Nov) | T7a | | |
| T8 | `tray.py`: notifications through the OS (A63) | test list approved (Mon 16 Nov); tests `9f10d47`; code `190a2c2`; 269 passed; reviewed by Antigravity (Hydrogen): approve, leftovers B51; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | | Antigravity (Hydrogen) | Claude Code (Opus) |
| T9 | `localscan.py` (A67, A68) | test list approved (Mon 16 Nov); tests `a589035` committed (19 failing as expected); code waits for T7a on main; shape to confirm with Steve; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | T7a, T12 | Antigravity (Hydrogen) | |
| T10 | `osconf/` (macOS and Linux GNOME, A56): `install` / `uninstall` set the auto-proxy URL and trust the CA; commands mocked in tests | test list approved (Sun 15 Nov), A56–A60; tests `7c80776`; code `d73b9de`; 256 passed; reviewed by Antigravity `t23` (Hydrogen): approve, leftovers B40–B44; done (merged Sun 15 Nov); **next: Evgenii's first `install` run** | T13 | Antigravity (Hydrogen) | Claude Code |
| T11a | `proc.py`: process for a source port (A65, A71) | tests `64bf367`; code `da6f7ed`; review: changes needed (`OSError`); fix round: tests `50d9c44`, code `8997c56`; 267 passed; re-review: approve, leftovers B49; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | | Antigravity (Hydrogen) | Claude Code (Opus) |
| T11b | `local_ai.py` + `events.local_ai_event` (A65, A72) | tests `9aba411`; code `fae1b46`; review: approve but no macOS fallback; fix round: tests `cafded9`, `d3d4746` (access-denied row), code `5ed0dec`; 273 passed; re-review: approve, leftovers B50, B55; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | | Antigravity (Hydrogen) | Claude Code (Opus) |
| T11c | `mcp_scan.py`, sends nothing until the contract change (A64, A73) | tests `2edc3b2`; code `0ed30d9`; review: changes needed (args leak, watch key); fix round: tests `1b0478b`, code `e8c6427`; 274 passed; re-review: approve, leftovers B52, B57; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | contract change (Evgenii) for events | Antigravity (Hydrogen) | Claude Code (Opus) |
| T12 | `extract/files.py` (A66, A74, A75) | tests `cc35d0c`; code `9543569`; review: changes needed (PDF stall); fix round: tests `02afbf2`, code `4ef5a9c`; 279 passed; re-review: approve, leftovers B53, B56; **ready to merge**; **merged** Mon 16 Nov (board row updated Tue 17 Nov) | | Antigravity (Hydrogen) | Claude Code (Opus) |
| T13 | `__main__.py`: start the PAC server, embedded mitmproxy and the sync loop in one process (A41; tray is T8, OS settings T10) | test list approved (Sun 15 Nov), A51–A55; tests `7fadb9b`, `a2bcfbf` (no network in `main()` tests); code `f106aa6`; 236 passed; reviewed by Antigravity `t21` (Hydrogen): approve, leftovers B39; done (merged Sun 15 Nov); **next: Evgenii's first live run** | T6b; covers B22, B26 (B25 stays in the backlog, A54) | Antigravity (Hydrogen) | Claude Code |
| T14 | `events.py`: mask per category (A19) | done (merged Sun 15 Nov; reviewed by Claude Code `t5`) | | Claude Code (`t2`) | Antigravity (`t3`, Gemini 4 Argon) |
| T15 | Wire T7b–T12 into `__main__` | review: approve; **merged** | | Antigravity (Hydrogen) | Claude Code |
| T16 | Contract: `mcp_server` event, `person_name` / `phone` (A84) | drafted by the advisor; merged into main with T19 (Evgenii, Mon 16 Nov); **server side: Dimitris** | | advisor | advisor |
| T17 | PDF page OCR + worker-process timeout (A81, A89; closes B53) | tests, code, review: changes needed; fix round (A89) finished by Gemini after a Claude quota stop; Claude re-review: approve; **merged** | | Antigravity (Hydrogen) | Claude Code, then Gemini |
| T18 | Presidio tier 2 `dlp/tier2.py` (A80, A86, A87) | review: changes needed; fix round (A87); re-review: approve, leftovers B58; **merged** | | Antigravity (Hydrogen) | Claude Code + Antigravity (Claude) |
| T19 | MCP project folders + `mcp_server` event (A83, A84, A88) | review: changes needed; fix round (A88); re-review: approve; **merged** (with the contract) | T16 | Antigravity (Hydrogen) | Claude Code |
| T20 | Tray icon + scan-failed message (A82, A90) | review: changes needed; fix round (A90); re-review: approve; **merged** | | Antigravity (Hydrogen) | Claude Code + Antigravity (Claude) |
| T21 | Redacted images `extract/image_redact.py` (A85) | review: approve; **merged** | | Antigravity (Hydrogen) | Claude Code |
| T22a | Tier 2 + redacted images in proxy and `:8897` (A91, A93) | review: changes needed; fix round (A93); re-review: approve; **merged** | | Antigravity (Hydrogen) | Claude Code |
| T22b | Tray on the main thread, Presidio load, flags (A92) | review: approve; **merged**; leftovers → T23 after the live run | | Antigravity (Hydrogen) | Claude Code |
| T23 | Tier 2 on each extracted string, not the joined text (smoke run: false name, missed name, redact → block); second redaction pass; tier-2 start line, quiet Presidio log | test list approved (Mon 16 Nov), A113; branch `agent/T23-tier2-per-piece`; tests `bad6906`, `4c6f049` (Antigravity; 13 fail; the tail limit corrected to A91's 8 KB); code `e6027d4` (Claude Code, Opus 5.5), 532 passed; checked by the advisor with the real Presidio model (the four smoke-run prompts: false name gone, name and phone found); reviewed by Antigravity: approve with leftovers (B62); **merged Tue 17 Nov** | | | |
| T24 | MCP allow-list and secret flag: contract (`allowed_mcp_servers`, `mcp.allowed`, `mcp.has_secret`) + agent (asked by Dimitris for the two +20s) | test list approved (Mon 16 Nov), A94–A98, A107; contract part done (Dimitris merged `server/mcp-align-t24`, which follows our draft); agent part: branch `agent/T24-mcp-flags`; tests `1dc00c8`, `2c1a6ec` (Antigravity; 20 fail, the contract test passes already; one old assertion that pinned the four `mcp` keys loosened); five older tests brought in line with the card (`f49a9be`, `cf74801`); code `48d560d` (Claude Code, Opus 5.5); fix round (A110–A112): tests `5232491`, code `1db7292`, 537 passed; reviewed by Antigravity (Hydrogen): approve, open questions to B60; main merged in (548 passed); **merged Tue 17 Nov** | | | |
| T25 | Demo services in Compose: `mock-ai`, `agent-headless`, `traffic-gen` (asked by Dimitris; due Wed 18 Nov) | test list approved (Mon 16 Nov), A99–A103; tests `01fa537` (Antigravity, Hydrogen); code `6c576a3` (Claude Code, Opus), 506 passed; A104–A106 from the code report; reviewed by Antigravity (Hydrogen): approve with leftovers; fix round (five tests, approved Mon 16 Nov): tests `a936d49`, code `1cf81ad`, 511 passed; re-review by Antigravity (Hydrogen): approve, leftovers to the backlog; **merged Mon 16 Nov (`bcbbfb7`)**. Run by Dimitris under podman on Mon 16 Nov with a `contract/examples` mount (see T27): `demo-linux-01` registers, traffic-gen 5 tp / 6 tn / 0 fp / 0 fn; the shared network namespace works there (A99). Docker on the clean VM: Thursday | "Mock AI" is in the catalog (migration 009, on main); still open with Dimitris: the demo policy must block all six tier-1 categories (A105) | | |
| T26 | `enroll_code` at register (D3): adopt Dimitris's proposal branch `agent/d3-enroll-code` | test list approved (Mon 16 Nov), A108; branch `agent/T26-enroll-code` (starts from Dimitris's `agent/d3-enroll-code`); tests `c3fbe78`, `ab19881` (Antigravity); Compose line `b74475c` (Claude Code); main merged in (`5766223`); 518 passed; reviewed by Antigravity (Hydrogen): approve with leftovers; proposal note dropped (`4fe3634`); **merged Mon 16 Nov (`270230a`)**; Compose conflict with Dimitris's `USER: demo` resolved by keeping both variables | | proposal: Claude (for Dimitris) | proposal: the same agent, so it needs an independent review |
| T27 | The agent package imports without the repo around it (B38, first half): no file read at import in `proxy_addon.py`. Dimitris hit the crash under podman and works around it with a read-only mount of `contract/examples` on agent-headless | test list approved (Mon 16 Nov), A109; tests `037ef3f` (Antigravity); code `576414c` (Claude Code, Opus 5.5), 522 passed; reviewed by Antigravity (Hydrogen): approve with leftovers (docs only); **merged Mon 16 Nov**. For Dimitris: the reviewer advises removing the `contract/examples` mount (the example policy has no `mock-ai`, so it doesn't help before the first sync); its comment is out of date either way | | | |
| T28 | Separators inside numbers (B9): grouped ΑΦΜ/ΑΜΚΑ, non-breaking space, tab, en dash, dots, zero-width and full-width characters | test list approved (Mon 16 Nov), A114; branch `agent/T28-separators`; tests `cd84426` (Antigravity; 9 fail, 5 guards pass); code `cd0ff2f` (Claude Code, Opus 5.5); review: **changes needed** (26 card regressions); fix round approved (A117): tests `0eb8e88`, code `5d2b625`; re-review by Antigravity: approve with leftovers (0 regressions on the 73 inputs; B63); **merged Tue 17 Nov** | | | |
| T29 | Fewer false ΑΦΜ and ΑΜΚΑ alarms (B8, B10): decimals dropped, context words | test list approved (Mon 16 Nov), A115; tests `bdcbe9f`, `e71d3df` (Antigravity; two older tests given a context word); code `e3350aa` (Claude Code, Opus 5.5); reviewed by Antigravity: approve with leftovers (false alarms on 300 ordinary numbers 205 → 0; recall on 75 realistic texts 75 → 62, 5 of the misses the accepted trade-off; B65); **merged Tue 17 Nov** | T28 (same file) | | |
| T30 | Only AI hosts are decrypted: mitmproxy `allow_hosts` from the policy (B3) | test list approved (Mon 16 Nov), A116; branch `agent/T30-allow-hosts`; tests `4fbeb9d` (Antigravity; 8 fail); code `5ab3dfd` (Claude Code, Opus 5.5), 526 passed; reviewed by Antigravity: approve with leftovers; fix round (trailing dot, approved Tue 17 Nov): test `7dd1f29`, code `832c1ca`; re-review by Antigravity: approve; **merged Tue 17 Nov** | | | |
| T31 | Tray "last action" line wired (never fed today); log whether the tray is up (so a smoke run can tell if Ctrl+C was tested under pystray) | test list approved (Tue 17 Nov), A118; tests `951baf2`, `2760d8a` (Antigravity; one older notifier test now checks behaviour, not the type); code `3658e23` (Claude Code, Opus 5.5); reviewed by Antigravity: approve with leftovers (B64); merged Tue 17 Nov, then **reverted** (`a218f98`): the smoke run crashed on the first warn on macOS (SIGTRAP: `record()` calls pystray `update_menu()` from the proxy thread, AppKit sets the status menu off the main thread); fix round (tests `1dac618`, code `db603f4`: on macOS every AppKit call goes to the main thread through `AppHelper.callAfter`; `_setup` logs first and cannot die silently); re-review by Antigravity: approve with leftovers (B64); smoke run on this Mac: all four modes, notices, "tray icon running" logged, SIGINT with the tray up → exit 0, no crash report; **merged again Tue 17 Nov** (`ef83e71`, after reapplying the revert) | | | |
| T32 | More ΑΦΜ/ΑΜΚΑ context words (Latin dotted, `Tax-ID`, nominative, `SSN`, combining accents) and `drop_overlaps` in linear time (B65) | test list approved (Tue 17 Nov), A119; tests `0037f99` (Antigravity); code `3494e69` (Claude Code, Opus 5.5); reviewed by Antigravity: approve (old and new `drop_overlaps` identical on 20,000 random inputs; 100,000 matches 157 s → 0.015 s; 0 new false alarms on 200 ordinary sentences; the 8 word-form misses found); **merged Tue 17 Nov** | | | |
| T33 | One bad request can't stall or exhaust the proxy: scan in a worker thread, capped decompression (B63, B32) | test list approved (Tue 17 Nov), A120; branch `agent/T33-proxy-no-stall`; tests `1b7d4d5`, `3b88dcb` (Antigravity); code `af4baa8` (Claude Code, Opus 5.5), 657 passed; questions answered (A126); reviewed by Antigravity (Hydrogen): **changes needed** (charset names a compression → uncapped decode; second Content-Type; empty body with unknown encoding; the worker thread doesn't stop a long regex call → T38); main merged in (`9518476`); fix round approved (A127): tests `78abc68` (Antigravity), code `517b88f` (Claude Code, Opus 5.5), 704 passed; re-review by Antigravity (Hydrogen): approve with leftovers (B71); **merged Tue 17 Nov** (`fa3f449`); **next: smoke run on this Mac** | | | |
| T34 | Redaction and snippet edges (B54, B62, B34, B36) | test list approved (Tue 17 Nov), A121; branch `agent/T34-redact-snippet`; tests `59db543` (Antigravity); code `0c3d13c` (Claude Code, Opus 5.5), 655 passed; reviewed by Antigravity (Hydrogen): approve (three trivial fail-safe notes); **merged Tue 17 Nov** | | | |
| T35 | Fewer false alarms and a hidden IBAN (B12, B13, B18) | test list approved (Tue 17 Nov), A122; branch `agent/T35-false-alarms`; tests `e0e3af8` (Antigravity); code `d04e304` (Claude Code, Opus 5.5), 655 passed; questions answered (A124); reviewed by Antigravity (Hydrogen): approve (200 ordinary texts: 0 emails lost; red-team regression unchanged); **merged Tue 17 Nov** | | | |
| T36 | Sync hardening, and tests for code that works untested (B25, B39, B29, B21; B15, B23, B27, B30) | test list approved (Tue 17 Nov), A123; branch `agent/T36-sync-tests`; tests `136987b`, `8084f44` (Antigravity); code `b6e4356` (Claude Code, Opus 5.5), 669 passed; reviewed by Antigravity (Hydrogen): approve with leftovers (B69); **merged Tue 17 Nov** | | | |
| T37 | Redteam round: percent-encoded and base64 text, any ΑΦΜ/ΑΜΚΑ grouping, zero-width API keys, look-alike characters (B66) | test list approved (Tue 17 Nov), A125; branch `agent/T37-redteam` (from main after T35 and T34); tests `8714b12` (Antigravity); main merged in (`f695e49`); code `b921501` (Claude Code, Opus 5.5), 702 passed; red team on the branch: bypass 44.4% → 12.3%, all 60 left are B66 (`split_lines`, spaced keys); questions answered (A131); reviewed by Antigravity (Hydrogen): **changes needed** (look-alike chains cross a space into `or`/`οι`/`|`: false `credit_card` on Greek phone numbers); fix round approved (A132): tests `6ecdec5`, code `f10eee1`; re-review by Antigravity (Hydrogen): approve with leftovers (B73); **merged Tue 17 Nov** (`d989e32`) | T35 (same file) | | |
| T38 | No single regex call can stall the proxy: candidates found inside number runs, long runs in windows (B63, A127) | test list approved (Tue 17 Nov); branch `agent/T38-regex-no-stall`; tests `66bbd7b` (Antigravity; frozen reference `tests/_scan_reference.py`); code `26670ea` (Claude Code, Opus 5.5), 757 passed; 10 MB `"4\u200b"` 9.6 s → 0.7 s, event-loop pause 5.7 s → 80 ms; reviewed by Antigravity (Hydrogen): approve with leftovers (B74); **merged Tue 17 Nov** | T37 (same file), T33 | | |
| T39 | Linux NSS database checked by `cert9.db`, not the folder (B40) | test list approved (Tue 17 Nov); branch `agent/T39-nssdb-file`; tests `c835374` (Antigravity); code `9e54e0d` (Claude Code, Opus 5.5), 690 passed; reviewed by Antigravity (Hydrogen): approve (leftovers B70); **merged Tue 17 Nov** | | | |
| T40 | `X-Panopticon-Ext` honoured only from a browser process (B31, A128) | test list approved (Tue 17 Nov); branch `agent/T40-ext-header-browser`; tests `bf8eb39`, `7e71367` (Antigravity; the old header test now comes from a browser); code `fd18b9e` (Claude Code, Opus 5.5), 719 passed; reviewed by Antigravity (Hydrogen): approve with leftovers (B72); **merged Tue 17 Nov**; browser names to check in the smoke run | T33 (same file) | | |
| T41 | Policy pulled when the announced version differs, once per announced version (B24, A129); contract text "higher" → "different" | test list approved (Tue 17 Nov); branch `agent/T41-policy-version-differs`; tests `e33b2a2` (Antigravity); code `e95c511` (Claude Code, Opus 5.5), 688 passed; reviewed by Antigravity (Hydrogen): approve (leftovers B70); **merged Tue 17 Nov**; contract text ("higher" → "different") still to start (Evgenii) | contract change (Evgenii) | | |
| T42 | demo MCP config for agent-headless (NEXT_STEPS 4.6) | test list approved (Tue 17 Nov); branch `agent/T42-demo-mcp`; tests, code and review all by Antigravity (Gemini); review: approve; **merged Tue 17 Nov** | | | |
| T43 | CI for the agent and the contract (NEXT_STEPS 4.7, B74) | test list approved (Tue 17 Nov); branch `agent/T43-ci`; tests, code and review all by Antigravity (Gemini); review: approve with leftovers (unscaled older timing tests may trip a slow runner); **merged Tue 17 Nov** | | | |
| T44 | WebSocket prompts scanned (Q-3, NEXT_STEPS 4.3) | approved Tue 17 Nov (Opus implementer); branch `agent/T44-websocket`; tests `7258d70`, code `24d2eaa`, 845 passed; review: approve with leftovers (A78 not kept on WebSockets); fix round: tests `593290d`, code `1fa3a5e`, 850 passed; re-review: approve; **merged Wed 18 Nov** (`f2ae596`); leftovers B86 | | | |
| T45 | pinned apps reported (B2, NEXT_STEPS 4.3) | **merged Tue 17 Nov**; tests Gemini, code Opus 5.5, review Gemini (approve with leftovers, B75) | | | |
| T46 | file uploads scanned in the proxy (NEXT_STEPS 4.3) | **merged Wed 18 Nov**; one fix round; leftovers B84 | | | |
| T47 | blocks look like the provider's errors, one event per retried prompt (NEXT_STEPS 4.3) | **merged Wed 18 Nov**; leftovers B77 | | | |
| T48 | Presidio and Tesseract in the agent image (NEXT_STEPS 4.3, 4.6; A103) | test list approved (Tue 17 Nov); branch `agent/T48-image-tier2`; tests, code and review all by Antigravity (Gemini); review: approve with leftovers (image not built yet: check on the clean VM); **merged Tue 17 Nov** | | | |
| T49 | command-line tools through the proxy (B1, A59, NEXT_STEPS 4.3) | approved Wed 18 Nov (with T52); review approve with leftovers; fix round; re-review: approve with leftovers; **merged Wed 18 Nov** (`756ff43`); leftovers B88 | | | |
| T50 | Windows OS setup (NEXT_STEPS 4.3) | approved Wed 18 Nov; tests `ae39e5c`; implementer stopped (A141, A142); fix round: tests `0a57138`, code `7bde479`, 890 passed; re-review: approve with leftovers (B92); **merged Wed 18 Nov** (`b082674`); live Windows checks still to do | | | |
| T51 | Firefox trusts the CA (NEXT_STEPS 4.3) | approved Wed 18 Nov; review: changes needed; fix round (A139, A140); re-review: approve with leftovers; **merged Wed 18 Nov** (`441d4d6`, conflict with T49 in `osconf/__init__.py` resolved: Firefox before the service); leftovers B87 | | | |
| T52 | the agent runs as a service (NEXT_STEPS 4.3) | on the T49 branch; **merged Wed 18 Nov** (`756ff43`); leftovers B88 | | | |
| T53 | the token in the OS keyring (NEXT_STEPS 4.3, A33) | approved Wed 18 Nov; A137, A138; two fix rounds; re-review: approve with leftovers; **merged Wed 18 Nov** (`0d68e7a`); live keychain check still to do | | | |
| T54 | company vs personal accounts (NEXT_STEPS 4.3; contract first) | contract and card approved Wed 18 Nov; review: changes needed; fix round (A143, A144); re-review: approve with leftovers (B93); **merged Wed 18 Nov** (`6f93981`); Google/ChatGPT refusal bodies after the smoke run | | | |
| T55 | codenames (NEXT_STEPS 4.3; contract first) | contract and card approved Wed 18 Nov; review: approve with leftovers; fix round (A145); re-review: approve with leftovers (B93); **merged Wed 18 Nov** (`40f3036`) | | | |
| T56 | document fingerprints (NEXT_STEPS 4.3; contract first) | contract and card approved Wed 18 Nov; review: privacy issue in snippets; fix round (A146, wired into proxy and local scan); fix round 2 (merge with T55, `__main__.py` wiring); review 3: approve; **merged Wed 18 Nov** (`a3bd678`); leftovers B94; needs server storage (Dimitris) | | | |
| T57 | addresses (NEXT_STEPS roadmap; contract first) | contract and card approved Wed 18 Nov; review: approve with leftovers; fix round (A147): 0/50 false alarms; re-review: approve with leftovers (B93); **merged Wed 18 Nov** (`161597b`) | | | |
| T58 | unknown API keys by entropy (B7) | **merged Wed 18 Nov**; one fix round; leftovers B76 | | | |
| T59 | the local scan API for local tools such as `clipctl` | **merged Wed 18 Nov**; one fix round; A133, leftovers B80 | | | |
| T60 | proxy cleanups (B61, B67, B68, B71, B72) | **merged Wed 18 Nov**; leftovers B78 | | | |
| T61 | DLP cleanups (B65, B73, B74, B58) | **merged Wed 18 Nov**; leftovers B79 | | | |
| T62 | start-up, sync and tray cleanups (B51, B55, B64, B69, B70) | **merged Wed 18 Nov**; one fix round; leftovers B83 | | | |
| T63 | OS setup cleanups before the first real run (B41, B42, B43, B70) | **merged Wed 18 Nov**; one fix round; leftovers B81 | | | |
| T64 | file extraction cleanups (B33, B35, B56) | **merged Wed 18 Nov**; leftovers B85 | | | |
| T65 | MCP scan cleanups (B52, B57, B60) | **merged Wed 18 Nov**; three fix rounds; A134, A135, leftovers B82 | | | |
| T66 | Pre-demo cleanups: timing tests that flake under load (B74, B85); PAC host case (B78) | approved Wed 18 Nov; tests `b51fa4e`, code `9c11bb5`; review: approve with leftovers (B91); **merged Wed 18 Nov** (`cf5ba1d`) | | | |
| T67 | Linux browsers trust the CA (Firefox snap/Flatpak/classic, Chromium snap); `install` stops before any change when `certutil` is missing; PAC node tests skip without node | approved Thu 19 Nov; one fix round (card conflict on the Chromium fixture found by the implementer); re-review: approve with leftovers (B95); **merged Thu 19 Nov** | | Antigravity (Gemini) | Claude Code (Opus 5.5) |
| T68 | Firefox folders the agent may not read (macOS privacy) no longer crash `install` | approved Thu 19 Nov; tests `75ff476`, code `1a6f8b4`; review: approve with leftovers (B96); **merged Thu 19 Nov** | | Antigravity (Gemini) | Claude Code (Opus 5.5) |
| T69 | traffic-gen sends fresh random valid values every pass (demo feed stops repeating) | approved Thu 19 Nov (Evgenii: "start the tasks"); A148; tests `41e333a`, code `c69ed51`; review: approve with leftovers (B97); **merged Thu 19 Nov** | | Antigravity (Gemini) | Claude Code (Opus 5.5) |
| T70 | "Try it" page on :3200 and `scripts/try.sh`: your own text or file through the real agent in Docker | approved Thu 19 Nov (Evgenii: "approve, start T70"); tests `a9e4492`, code `5970c97`; review: changes needed; fix round: tests `1f0b3c5`, code `7c5b2aa`; re-review: approve; **merged Thu 19 Nov**; port moved to 3200 | | Antigravity (Gemini) | Claude Code (Opus 5.5) |
| T71 | Try page v2: policy settings on the page, real design, "Try it" link in the dashboard nav | approved Thu 19 Nov; tests `6ae0864`, code `3418daa`; review: changes needed (the server refuses keywords/tenants); fix round: tests `c8a4711`, code `b73a264`; re-review: approve with leftovers (B99); **merged Thu 19 Nov** | | Antigravity (Gemini) | Claude Code (Opus 5.5) |
| T72 | Unredact: numbered placeholders, real values put back into the AI's answer (whole, SSE, WebSocket) | approved Thu 19 Nov (Evgenii: "approve, start T72"); tests `4cf0e59`, Q1 fix `8347520`; code `ca4f19a`; review: approve (4 low leftovers, B102); 1037 passed on 3.14 and 3.12; **merged Fri 20 Nov** | T71 | | |
| T73 | Tier 3, GLiNER: project names, codenames, company names, passwords from context; in Docker | approved Thu 19 Nov (Evgenii: "ok"); tests `105dbd8`, code `96fdd70`; review: approve with leftovers (placeholder re-scan, speed); fix round (Evgenii: "yes"): tests `624c76b`, code `510ef6c`; re-review (Argon): approve; 3.14 and 3.12 pass; **merged Fri 20 Nov** | T72; server accepts `codename` (Dimitris, B99) | Antigravity (Gemini Hydrogen) | Antigravity (Claude Opus 5.5) |
| T74 | Backlog sweep: 11 easy corner cases and leftovers (B4, B16, B19, B59, B83, B91, B97, B98, B99 try half, B102 (1)(3)) | approved Fri 20 Nov (Evgenii: "merge T72 and push, approve T74"); tests `61b7050`, Q1/Q2 fix `8b4f8b4`; code `6011b46`; review (Argon): approve with leftovers (B105); 3.14 and 3.12 pass; **merged Fri 20 Nov** | T72 | Antigravity (Gemini Hydrogen) | Antigravity (Claude Opus 5.5) |
| T75 | Redact values in escaped JSON (`\uXXXX`): Greek names redacted, not blocked (A70 revisited) | approved Fri 20 Nov (Evgenii: "you'll do that"); tests `5d80b63`, code `74e5e09`; review (Argon): approve with leftovers (B106); 3.14 and 3.12 pass; **merged Fri 20 Nov** | T72 | Antigravity (Gemini Hydrogen) | Claude Code (Opus 5.5) |
| T76 | DLP quality: false-positive benchmark (200 EN/GR texts), spaced API keys, tier 3 head and tail, "Project X" is not a person | card approved Fri 20 Nov (Evgenii: "approve"); started Fri 20 Nov after T75 merged (Evgenii: "start T76"); tests `0da2767`, code `7919314`; review: approve with leftovers; fix round: `73072ad`, `d2b95e2`; re-review: approve with leftovers; fix round 2 (Evgenii: "b"): `1b4f061`, `3641084`; review 3 (Argon, real Presidio): approve with leftovers (B107, B108); 1113 passed, 3.12 too; **merged Fri 20 Nov** | T75 | Antigravity (Gemini Hydrogen) | Claude Code (Opus 5.5) |
| T77 | Try page: project names (tier 3), addresses, confidential documents can be switched on; project samples | approved and started Fri 20 Nov (Evgenii: "approve T77 and start it"); tests `a6b0661`, code `32bba94`; review (Argon): approve, no leftovers; 1109 passed on 3.14 and 3.12; **merged Fri 20 Nov** | PR #17 | Antigravity (Gemini Hydrogen) | Claude Code (Opus 5.5) |
| T78 | Red team: values split across lines, spread keys, the LLM attacker's tricks (number words, keycap emoji, table cells, hex) | approved and started Fri 20 Nov (Evgenii: "approve T78 and start it"); tests `f2b8bb0`, `3771d4d`, `2b91c5f`; code `2c790a0`; review (Argon): approve with leftovers (B110); red team 0/486, regress 27/759, tier 1 false alarms 0/224; 1144 passed on 3.14 and 3.12; **merged Fri 20 Nov** (Evgenii: "b") | T76 | Antigravity (Gemini Hydrogen) | Claude Code (Opus 5.5) |
| T79 | Try page: settings apply the moment Save is pressed (agent refreshes its policy on request), Send waits for "applied", honest "nothing switched on" message | approved and started Fri 20 Nov (Evgenii: "start T79"); tests `bc72aa3`, code `77ceedb`; review (Argon): approve with leftovers (B109); 1134 passed on 3.14 and 3.12; **merged Fri 20 Nov** | T77 | Antigravity (Gemini Hydrogen) | Claude Code (Opus 5.5) |
| T80 | Make T78's new checks cheap on huge inputs (2 s scan budget) | **dropped** Fri 20 Nov: Evgenii chose "realistic headroom" instead; the timing tests got realistic limits (commit `6858aca`); the T78 slowdown on 10 MB inputs stays as a known cost | T78 | | |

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
- Not in this card: calling the builder from the proxy (T6), lowercasing the domain (A47).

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

### T2a: `scan()` and the checksum detectors

**Files:**
- Test writer: `agent/tests/test_validators.py`, `agent/tests/test_scan.py` (both new).
- Implementer: `agent/panopticon_agent/dlp/__init__.py`, `agent/panopticon_agent/dlp/validators.py`. Leave `find_cards`, `luhn_ok`, `card_ok` and `Match` as they are (the proxy and `tests/test_dlp.py` use them).

**Relies on:** A6, A7, A13, A16, A17. Rules from the DLP table in `docs/Panopticon_Architecture.html`.

**Interface:**
```python
# panopticon_agent/dlp/validators.py   (pure; input is already normalised: no spaces, IBAN in capitals)
def iban_ok(iban: str) -> bool    # 15-34 characters, 2 letters + 2 digits + letters/digits, ISO 13616 mod-97 == 1
def afm_ok(digits: str) -> bool   # 9 digits, not all zeros; (sum of digit i x 2^(9-i), i = 1..8) mod 11 mod 10 == digit 9
def amka_ok(digits: str) -> bool  # 11 digits, the first 6 a real date DDMMYY, Luhn passes on all 11

# panopticon_agent/dlp/__init__.py
def drop_overlaps(matches: list[Match]) -> list[Match]   # A17: longer wins, tie -> earlier start; result sorted by start
def scan(text: str) -> list[Match]                        # every detector, then drop_overlaps
```

**Rules the tests pin down:**
- `Match.value` is normalised: card, AFM, AMKA as digits only; IBAN in capitals with no spaces. `start`/`end` cover the raw text, separators included.
- Card: as `find_cards` today (A7).
- IBAN candidate: 2 capital letters, 2 digits, then capital letters and digits, with single spaces allowed between them. If the whole candidate fails mod-97, drop the last space-separated group and try again, down to 15 characters (so a capital word after the IBAN doesn't hide it).
- AFM: exactly 9 digits, AMKA: exactly 11 digits, neither glued to another digit.
- Test values: IBANs `GR16 0110 1250 0000 0001 2300 695`, `DE89 3704 0044 0532 0130 00`, `GB82 WEST 1234 5698 7654 32` (the published examples from the IBAN registry); AFM `123456783` (made up, passes the check); AMKA `01018012342` (made up: 1 Jan 1980, passes Luhn); card `4111 1111 1111 1111`. **The AFM formula is the standard one but unverified against an official source: say so in the code comment.**

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_iban_ok_accepts_registry_examples` | the three IBANs without spaces | `True` each |
| `test_iban_ok_rejects_wrong_check_digit` | `GR1601101250000000012300696` | `False` |
| `test_iban_ok_rejects_wrong_shape` | 14 characters; 35 characters; starts with digits; lowercase | `False` each |
| `test_afm_ok_accepts_valid` | `123456783` | `True` |
| `test_afm_ok_rejects_wrong_check_digit` | `123456789` | `False` |
| `test_afm_ok_rejects_all_zeros_and_wrong_length` | `000000000`, 8 digits, 10 digits, letters | `False` each |
| `test_amka_ok_accepts_valid` | `01018012342` | `True` |
| `test_amka_ok_rejects_impossible_date` | `32028012345` (32 February; passes Luhn) | `False` |
| `test_amka_ok_rejects_bad_luhn` | `01018012343` | `False` |
| `test_amka_ok_rejects_wrong_length` | 10 digits, 12 digits | `False` each |
| `test_scan_finds_card` | `"card 4111 1111 1111 1111 exp 09/28"` | one `Match("credit_card", "4111111111111111", 5, 24)` |
| `test_scan_finds_iban_with_spaces` | `"IBAN GR16 0110 1250 0000 0001 2300 695 thanks"` | one `iban` match, value `GR1601101250000000012300695`, `text[start:end]` is the spaced IBAN |
| `test_scan_finds_iban_without_spaces` | the same IBAN written together | one `iban` match |
| `test_scan_finds_iban_before_capital_word` | `"GR16 0110 1250 0000 0001 2300 695 OK"` | one `iban` match that ends at `695` |
| `test_scan_finds_afm` | `"ΑΦΜ 123456783"` | one `afm` match, value `123456783` |
| `test_scan_finds_amka` | `"ΑΜΚΑ 01018012342"` | one `amka` match |
| `test_scan_ignores_lookalikes` | `"order 123456789, tel 6912345678, ref 4111111111111112"` | `[]` |
| `test_scan_number_glued_to_digits_is_not_afm` | a valid AFM inside a 12-digit number | no `afm` match |
| `test_scan_returns_matches_in_text_order` | AMKA, then card, then IBAN in one text | three matches, sorted by `start` |
| `test_scan_iban_is_not_also_a_card` | the Greek IBAN with spaces | exactly one match, category `iban` |
| `test_scan_empty_text` | `""` | `[]` |
| `test_drop_overlaps_longer_wins` | hand-built matches (0, 19) and (15, 24) | only (0, 19) |
| `test_drop_overlaps_tie_keeps_earlier` | (0, 9) and (5, 14) | only (0, 9) |
| `test_drop_overlaps_keeps_separate_matches` | (0, 5) and (5, 10) (touching, not overlapping) | both, sorted by `start` |
| `test_find_cards_unchanged` | the card text | `find_cards` still returns `["4111111111111111"]` |

**Fix round for T2a (started by the advisor on Evgenii's standing answer from T3, "fix before merge"; the new IBAN rule is the advisor's proposal and Evgenii has not read it yet):** same branch. Tests: Claude Code `t5`. Code: Antigravity `t3` (Gemini 4 Argon), because `t6` ran out of quota. Review: Claude Code `t2`. The review showed the IBAN candidate rule on this card is too weak: a second IBAN right after the first is missed, so is an IBAN after a token like `FY26`, a lowercase IBAN and one written with dashes; and a long text in capitals makes the retry loop slow.

New IBAN rule (replaces the candidate rule above):
- A candidate may start at every place where 2 letters and 2 digits begin and the character before is not a letter or digit. Capitals or lowercase.
- From there take letters and digits, with a single space or a single dash allowed between them, up to 34 letters/digits (the longest IBAN).
- Try the whole candidate, then shorter ones cut at a space or dash, down to 15 letters/digits. The first that passes `iban_ok` is the match.
- If none passes, move on one position and look again, so a failed start never hides an IBAN after it. After a match, continue after its end.
- `Match.value` is in capitals without separators. `iban_ok` is unchanged.

| Test | Given | Expected |
|---|---|---|
| `test_scan_finds_two_ibans_in_a_row` | the Greek IBAN, a space, `DE89 3704 0044 0532 0130 00` | two `iban` matches with the two values |
| `test_scan_finds_iban_after_code_like_token` | `"FY26 GR16 0110 1250 0000 0001 2300 695"` | one `iban` match starting at 5 |
| `test_scan_finds_lowercase_iban` | `"gr16 0110 1250 0000 0001 2300 695"` | one match, value `GR1601101250000000012300695` |
| `test_scan_finds_iban_with_dashes` | `"GR16-0110-1250-0000-0001-2300-695"` | one match, same value |
| `test_scan_long_capital_text_is_fast` | `"FY26 " + "REPORT " * 5000` | `[]`, in under 1 second |
| `test_scan_afm_inside_iban_is_reported_once` | `"GB77 WEST 123456783 AB"` (made up: an IBAN-shaped value with a valid AFM inside) | exactly one match, category `iban`, (0, 22) (already passes; pins A17 inside `scan`) |
| `test_afm_ok_check_digit_zero_when_remainder_is_ten` | `100000090` (made up; its sum mod 11 is 10) | `True` (already passes; pins the `mod 10`) |
| change `test_scan_finds_iban_without_spaces` and `test_scan_finds_amka` | they check only the category | also check `value`, `start`, `end` |

Not in this round (backlog B9, B10): IBAN glued to capital letters, double spaces or a line break inside an IBAN, AFM/AMKA written with spaces or dashes.

**Second fix round for T2a (A20, decided by Evgenii after the second review):** same branch. Tests: Claude Code `t5`. Code: Antigravity `t3` (Gemini 4 Argon). Review: Claude Code (herdr `t1f`; approved, see A21 and B12). The "New IBAN rule" above is replaced by this one.

IBAN rule (A20):
- `validators.py` gets a table `IBAN_LENGTHS`: country code -> total length. `iban_ok` now also needs the country to be in the table and the length to be exactly that country's; then mod-97 as before.
- Detector: a candidate may start wherever 2 letters + 2 digits begin and the character before is not an ASCII letter or digit (capitals or lowercase). The 2 letters must be a country in the table. Take exactly that country's number of letters/digits, with a single space or a single dash allowed between them. The character after the last one must not be an ASCII letter or digit (A21). One try: if it is not there or `iban_ok` fails, move on one position. After a match, continue after its end.
- The table (89 countries; copied on Sun 15 Nov 2026 from the "IBAN formats by country" table on Wikipedia's "International Bank Account Number" page, which follows the SWIFT IBAN registry; GR, DE, GB, FR, IT, ES, NL, BE, NO, MT, CH, PL, CY spot-checked by the advisor, the rest **unverified** against the registry itself; say so in the comment):

```
AL=28 AD=24 AT=20 AZ=28 BH=22 BY=28 BE=16 BA=20 BR=29 BG=22 BI=27 CR=22 HR=21 CY=28 CZ=24
DK=18 DJ=27 DO=28 TL=23 EG=29 SV=28 EE=20 FK=18 FO=18 FI=18 FR=27 GE=22 DE=22 GI=23 GR=27
GL=18 GT=28 HN=28 HU=28 IS=26 IQ=23 IE=22 IL=23 IT=27 JO=30 KZ=20 XK=20 KW=30 LV=21 LB=28
LY=25 LI=21 LT=20 LU=20 MT=31 MR=27 MU=30 MC=27 MD=24 MN=20 ME=22 NL=18 NI=28 MK=19 NO=15
OM=23 PK=24 PS=29 PL=28 PT=25 QA=29 RO=24 RU=33 LC=32 SM=27 ST=25 SA=24 RS=22 SC=31 SK=24
SI=19 SO=23 ES=24 SD=18 SE=24 CH=21 TN=24 TR=26 UA=29 AE=23 GB=22 VA=22 VG=24 YE=30
```

| Test | Given | Expected |
|---|---|---|
| `test_iban_ok_rejects_unknown_country` | `XX3901101250000000012300695` (passes mod-97; `XX` is no country) | `False` |
| `test_iban_ok_rejects_wrong_length_for_country` | `GR560110125000000001230069` (26 characters, passes mod-97; GR is 27) | `False` |
| `test_iban_ok_accepts_norway_15` | `NO9386011117947` | `True` |
| `test_iban_lengths_table_spot_check` | `IBAN_LENGTHS` | GR 27, DE 22, GB 22, NO 15, MT 31; 89 entries; every length between 15 and 34 |
| `test_scan_reference_number_before_iban` | `"WN45 6233 3780 GR16 0110 1250 0000 0001 2300 695"` | one `iban`, the Greek value, `start == 15`, `end` at the end of the text |
| `test_scan_ignores_iban_lookalikes` | `"FY26 REPORT ON SALES AND MARKETING COSTS"`, `"4da60990-bd0d-8cfe-ee59-b397cd751e08"`, `"AB12-3456-7890-1234-5678"` | `[]` each |
| `test_scan_finds_norwegian_iban` | `"NO93 8601 1117 947 thanks"` | one `iban` at (0, 18) |
| `test_scan_iban_glued_to_letters_is_not_found` | the Greek IBAN written together, followed directly by `OK` | `[]` (known gap, backlog B9) |
| change `test_scan_afm_inside_iban_is_reported_once` | the old value is 19 characters, no longer a GB IBAN | text becomes `"GB77 WEST 123456783 ABCDE"` (22 letters/digits), one `iban` at (0, 25) |
| change `test_scan_long_capital_text_is_fast` | the old input was fast even with the slow code | input becomes `("GR12 " + "C " * 30) * 1500`, `[]` in under 1 second |
| tighten `test_scan_finds_two_ibans_in_a_row`, `..._lowercase_iban`, `..._with_dashes`, `..._after_code_like_token` | they don't check everything | each also checks `value`, `start` and `end` |

### T2b: `api_key` and `email` detectors

**Branch:** `agent/T2b-apikey-email`, from `agent/T2a-scan-checksum` after its rebase onto `main` (`27fff19`), in the worktree `.worktrees/T2b`. Merge T2a before T2b.

**Files:**
- Test writer: `agent/tests/test_scan.py` (add the tests below; nothing else in it), `agent/tests/test_events.py` (add the two snippet tests at the end of the list).
- Implementer: `agent/panopticon_agent/dlp/__init__.py` (two detectors, added to `scan()`), `agent/panopticon_agent/events.py` (one row in `VISIBLE_ENDS`, A25). `validators.py` is not touched: neither category has a checksum.

**Relies on:** A13 (Match), A17 (overlaps), A18 (`api_key` = known prefixes only), A19 (masking; "`api_key` gets its own row with T2b"), Q-9 (hash of `Match.value`). Rows `api_key` and `email` of the DLP table in `docs/Panopticon_Architecture.html`. Decided: A22–A25 (were Q-10 to Q-13 below, all as recommended).

**Interface:** no new public function. `scan(text)` now also returns `Match("api_key", ...)` and `Match("email", ...)`; tests go through `scan()` and `redacted_snippet()` only.

**Rules the tests pin down:**

`api_key`: one regex per prefix. A key may not start right after a letter, digit, `_` or `-` (so `task-…`, `desk-…` and `mask-…` never start a key), and may not be followed by one of those (so a key is taken whole). `Match.value` is the key exactly as written (keys are case-sensitive).

| Prefix | Rest of the key | Source / sure? |
|---|---|---|
| `sk-` (OpenAI; also covers `sk-ant-`, `sk-proj-`) | 20 or more of `[A-Za-z0-9_-]`, **at least one digit** (A22) | Architecture doc lists the prefix; the 20 minimum and the digit rule are ours. Real lengths (OpenAI 48+, Anthropic ~100) **unverified** |
| `AKIA` (AWS access key id) | exactly 16 of `[0-9A-Z]` | Architecture doc; AWS IAM docs (20-character key id). Sure |
| `ghp_` (GitHub classic token) | exactly 36 of `[A-Za-z0-9]` | GitHub blog "Behind GitHub's new authentication token formats" (2021). **Unverified** length |
| `github_pat_` (GitHub fine-grained) | 20 or more of `[A-Za-z0-9_]` | Prefix from GitHub docs; minimum is ours. **Unverified** |
| `xoxb-`, `xoxa-`, `xoxp-` (Slack) | 20 or more of `[A-Za-z0-9-]` | Prefix from the architecture doc; minimum is ours. **Unverified** |
| `AIza` (Google API key) | exactly 35 of `[A-Za-z0-9_-]` | Common secret-scanner rule (39 characters in all). **Unverified** against Google docs |

`email`: local part `[A-Za-z0-9._%+-]+`, then `@`, then one or more labels each followed by a dot (a label is letters/digits/dashes, not starting or ending with a dash, at most 63), then a top-level domain of **2 to 63 letters** (A23). Not started right after a local-part character, so a long run of letters with no `@` is scanned once (speed test). A sentence's final `.` is not part of the match. `Match.value` is the address in **lowercase** (A24).

Test values: AWS's documented example key `AKIAIOSFODNN7EXAMPLE`; every other key is made up and contains `TEST` (e.g. `sk-proj-TEST0123456789abcdefXYZ`, `ghp_TESTONLY` + 28 zeros, `AIza` + `TESTONLY` + 27 zeros, `xoxb-0000000000-TESTONLYexample`). Emails use `example.com` / `example.org` (reserved for documentation, RFC 2606).

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_scan_finds_openai_key` | `"export OPENAI_KEY=sk-proj-TEST0123456789abcdefXYZ"` | one `api_key`, value the whole key, `start` at the `s` of `sk-`, `end` at the end |
| `test_scan_finds_anthropic_key` | `"key: sk-ant-api03-TEST0000example0000KEY0000 ok"` | one `api_key` covering the key only |
| `test_scan_finds_aws_key_id` | `"aws AKIAIOSFODNN7EXAMPLE done"` | one `api_key`, value `AKIAIOSFODNN7EXAMPLE` |
| `test_scan_finds_github_classic_token` | `ghp_` + 36 made-up characters, in a sentence | one `api_key` |
| `test_scan_finds_github_fine_grained_token` | `github_pat_` + 30 made-up characters | one `api_key` |
| `test_scan_finds_slack_token` | `"xoxb-0000000000-TESTONLYexample"` | one `api_key` |
| `test_scan_finds_google_api_key` | `AIza` + 35 made-up characters | one `api_key` |
| `test_scan_ignores_sk_words` | `"sk-learn-pipeline-tutorial-notes"`, `"use sk-learn"`, `"task-0123456789abcdefghij"`, `"risk-free-0123456789abcdefghij"` | `[]` each (no digit in the first; too short; glued to a word in the last two) |
| `test_scan_ignores_wrong_length_fixed_keys` | `AKIA` + 15 characters; `AKIA` + 17 characters; `ghp_` + 35 characters; `AKIA` + 16 with a lowercase letter | `[]` each |
| `test_scan_card_inside_key_is_reported_once` | `"sk-TEST4111111111111111abcdef"` (made up) | exactly one match, `api_key` (A17: the longer wins) |
| `test_scan_finds_email` | `"write to jane.doe@example.com today"` | one `email`, value `jane.doe@example.com`, `text[start:end]` the address |
| `test_scan_email_value_is_lowercase` | `"Jane.Doe@Example.COM"` | value `jane.doe@example.com`, positions cover the raw text |
| `test_scan_email_without_final_dot` | `"mail jane@example.org."` | `end` is before the final `.` |
| `test_scan_finds_email_with_subdomain_and_plus` | `"a.b+tag@mail.example.co.uk"` | one `email`, the whole address |
| `test_scan_ignores_email_lookalikes` | `"@jane"`, `"jane@localhost"`, `"jane@example"`, `"jane@example.c"`, `"jane@example.123"`, `"jane@-example.com"`, `"x @ y.com"` | `[]` each |
| `test_scan_afm_inside_email_is_reported_once` | `"123456783@example.com"` (made-up AFM as the local part) | exactly one match, `email` |
| `test_scan_long_text_without_at_is_fast` | `"a" * 200_000`, then `("a." * 100_000)`, then `"x" * 100_000 + "@"` | `[]` each, all three in under 1 second |
| `test_scan_returns_all_six_categories_in_order` | AMKA, card, IBAN, email, AFM, key in one text | six matches, sorted by `start`, one per category |
| `test_snippet_api_key_keeps_prefix_and_last_four` (in `test_events.py`) | `"key sk-proj-TEST0123456789abcdefXYZ ok"`, the `api_key` match | `"key sk-****-*******************fXYZ ok"` (A25: `sk` and the last 4 letters/digits visible, dashes kept) |
| change `test_snippet_nine_char_match_keeps_last_four` and `test_snippet_unknown_category_keeps_last_four` (in `test_events.py`; added Sun 15 Nov, Evgenii approved, found by the test writer) | they use category `api_key` to test the (0, 4) fallback; A25 gives `api_key` (2, 4), which would mask them fully | switch their category to `email` (stays on the fallback, A25); expected strings unchanged; fix the comment that says `api_key` has no row |
| change `test_snippet_over_160_keeps_the_start` (in `test_events.py`; added Sun 15 Nov, Evgenii approved, found by the implementer) | uses `api_key`, so under A25 the first 2 letters now show | switch its category to `email`; expected string unchanged |
| `test_snippet_email_keeps_last_four` (in `test_events.py`) | `"to jane@example.com ok"`, the `email` match | `"to ****@******e.com ok"` (fallback (0, 4); `@` and `.` kept; already passes) |

**Questions asked of Evgenii (answered: recommendation taken for all four, now A22–A25):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-10 | `sk-` is also a common word start (`sk-learn`). How do we avoid false alarms? | (a) at least 20 characters after `sk-` and at least one digit; (b) length only; (c) require a context word (`key`, `token`) nearby | (a): random keys almost always contain a digit, words almost never; no context logic (that is tier 2) |
| Q-11 | "Valid TLD" for `email`: how strict? | (a) 2–63 letters; (b) the full IANA TLD list (~1,450 entries, needs a source and updates) | (a): simple and explainable; `jane@example.c` and `x@y.123` are still rejected |
| Q-12 | `email` `Match.value`: lowercase or as written? It feeds `content_hash` (Q-9), so Steve's extension must do the same | (a) lowercase all of it; (b) as written | (a): the same address typed twice matches. Add to the Q-9 note for Steve |
| Q-13 | Masking (A19 promised `api_key` a row): | `api_key` (2, 4) shows the first 2 letters, which for every A18 prefix are part of the fixed prefix (`sk`, `AK`, `gh`, `gi`, `xo`, `AI`), and the last 4, close to the contract's `sk-****…a9f2`; `email` keeps the fallback (0, 4). The contract's shortened forms (`…`, `g***@example.com`) stay in B6/B11 | (2, 4) for `api_key`, no row for `email` |

**Fix round for T2b (A27, decided by Evgenii after the review by Antigravity `t1k`):** same branch and worktree. Tests: Antigravity (`t1d`). Code: Claude Code (`t1h`). Review: a fresh Antigravity session. Files as above; the code change is `drop_overlaps` in `dlp/__init__.py` only.

Rule (A27, replaces A17): sort longest first (same length: earlier start first). Keep a match unless it lies **wholly inside** one already kept (`k.start <= m.start and m.end <= k.end`). An `api_key` is **always** kept. Return sorted by `start`, then longer first. Update the docstring and the `scan()` / module docstring that cite A17.

| Test | Given | Expected |
|---|---|---|
| change `test_drop_overlaps_longer_wins` → rename `test_drop_overlaps_partial_overlap_keeps_both` | card (0, 19) and afm (15, 24), handed over afm first | both, sorted by start |
| change `test_drop_overlaps_tie_keeps_earlier` → rename `test_drop_overlaps_same_length_partial_keeps_both` | afm (0, 9) and afm (5, 14) | both |
| `test_drop_overlaps_contained_match_is_dropped` | card (0, 19) and afm (5, 14), afm first | only the card |
| `test_drop_overlaps_never_drops_api_key` | email (0, 40) and api_key (5, 30) | both: email first (same order rule: start, then longer) |
| `test_scan_key_then_spaced_card_both_found` | `"sk-proj-TEST0123456789abcdef-4111 1111 1111 1111"` | `api_key` (0, 33) and `credit_card` (29, 48); `redacted_snippet(text, scan(text))` is `"sk-****-********************-**** **** **** 1111"` |
| `test_scan_card_glued_to_email_both_found` | `"4111 1111 1111 1111@mail.example.com"` | `credit_card` (0, 19) and `email` (15, 36); snippet `"**** **** **** ****@****.******e.com"` |
| `test_scan_key_and_iban_same_length_both_found` | `"sk-proj-TEST0123456789abcdef-GR16 0110 1250 0000 0001 2300 695"` | `api_key` (0, 33) and `iban` (29, 62); snippet `"sk-****-********************-GR16 **** **** **** **** ***0 695"` |
| `test_scan_key_in_url_credentials_is_reported_as_api_key` | `"https://user:sk-proj-TEST0123456789abcdefXYZ@api.example.com/v1"` | `email` (13, 60) and `api_key` (13, 44), in that order; `count_by_category` has `api_key` 1 |

Unchanged and still expected to pass: `test_scan_card_inside_key_is_reported_once`, `test_scan_afm_inside_email_is_reported_once`, `test_scan_afm_inside_iban_is_reported_once`, `test_scan_iban_is_not_also_a_card` (all wholly-inside cases). Backlog from this review: B13–B16.

### T4: the event queue (never lose an event)

**Goal:** the proxy hands every built event to the queue and moves on. The queue keeps it on disk until the server has taken it, sends in batches the contract allows, and waits longer and longer while the server is down. It does no HTTP itself (A28): `sync.py` (T5) gives it a `send` function.

**Branch:** `agent/T4-queue`, from `main`.

**Files:**
- Test writer: `agent/tests/test_outbox.py` (new).
- Implementer: `agent/panopticon_agent/outbox.py` (new); delete the stub `agent/panopticon_agent/queue.py` with `git rm` (A32; nothing imports it).

**Relies on:** A11–A13 (events are plain dicts from `events.py`), A14 (test extra). Contract: `events-batch.schema.json` (1–50 events per request; "send when 50 are queued or 5 seconds after the first one"; on 200 "remove accepted and duplicate ids … drop rejected ones and log them"). Architecture doc, `queue.py` row: table `pending(event_id, body, attempts, next_try)`, backoff 5 s to 5 min, "the server drops duplicates". Decided: A28–A32 (were Q-14 to Q-18 below, all as recommended).

**Interface:**
```python
# panopticon_agent/outbox.py
BATCH_MAX = 50          # contract: maxItems 50
BATCH_WAIT = 5.0        # seconds; contract: "5 seconds after the first one"
BACKOFF_FIRST = 5.0     # seconds; architecture doc
BACKOFF_MAX = 300.0     # seconds (5 min); architecture doc
QUEUE_CAP = 10_000      # rows; ours (A30)

class BatchRejected(Exception):
    """send() raises this for a 400: the server will never take this batch (A31)."""

class EventQueue:
    def __init__(self, path: str | Path, *, now: Callable[[], float] = time.time) -> None
    def put(self, event: dict) -> None          # store; same event_id twice -> stored once
    def pending_count(self) -> int
    def flush(self, send: Callable[[list[dict]], dict]) -> int
        # Sends at most ONE batch, if one is due; returns how many events left the queue.
        # send(batch) returns the parsed 200 body {"accepted", "duplicates", "rejected"},
        # raises BatchRejected for a 400, raises anything else for "try later"
        # (no network, timeout, 401, 429, 5xx).
```

**Rules the tests pin down:**
- **Storage:** one SQLite file at `path`, table `pending(event_id TEXT PRIMARY KEY, body TEXT, created REAL, attempts INTEGER, next_try REAL)`. `body` is the event as JSON, exactly as handed in. Events survive closing and reopening the file. Each call opens its own connection (A29), so the proxy thread and the sync loop can both use the queue.
- **When a batch is due:** take the due rows (`next_try <= now`), oldest first (by `created`), at most 50. Send them if there are 50, or if the oldest has waited at least 5 s since `put`. Otherwise send nothing.
- **On a 200:** the whole batch leaves the queue (accepted, duplicates and rejected alike). For each rejected one, log a warning with its `event_id` and the server's `error` text, and nothing from the body.
- **On `BatchRejected` (400):** drop the batch and log its `event_id`s at error level (A31).
- **On any other exception:** keep the batch; each of its rows gets `attempts + 1` and `next_try = now + min(5 × 2^(attempts − 1), 300)`, so the waits are 5, 10, 20, 40, 80, 160, 300, 300 … s. Log one warning with the exception's class name only (an exception message could carry a URL or a body).
- **Cap:** when a `put` would make more than 10,000 rows, delete the oldest first and log how many were dropped (A30).
- **Privacy:** nothing from an event body reaches a log line. (Bodies are already masked, but the rule in AGENTS.md is "no matched value or snippet in a log".)

**Test list (approve before writing):** every test uses a file under pytest's `tmp_path`, a fake clock (`now` returns a number the test sets) and a fake `send` that records what it got. Events are built with `events.dlp_match_event` / `ai_access_event` from the example policy values, so they are real contract events.

| Test | Given | Expected |
|---|---|---|
| `test_put_then_pending_count` | 3 events put | `pending_count() == 3` |
| `test_put_same_event_id_twice_stores_once` | the same event put twice | `pending_count() == 1` |
| `test_events_survive_reopen` | 2 events put, queue object dropped, a new `EventQueue` on the same file | `pending_count() == 2`, and a flush sends both, unchanged |
| `test_flush_on_empty_queue_sends_nothing` | empty queue | `send` not called, returns 0 |
| `test_flush_waits_five_seconds_for_a_small_batch` | 1 event put at t=0 | flush at t=4.9: `send` not called; at t=5.0: called with that one event |
| `test_flush_sends_at_once_when_fifty_are_queued` | 50 events put at t=0 | flush at t=0 sends all 50 |
| `test_flush_sends_at_most_fifty_oldest_first` | 60 events put at t=0, 1, 2 … | first flush at t=100 sends the first 50 in put order; `pending_count() == 10` |
| `test_sent_event_equals_what_was_put` | one `dlp_match` event | the dict `send` gets equals the dict put and validates against `agent-event.schema.json` |
| `test_ok_response_removes_whole_batch` | 3 events, `send` returns `{"accepted": 2, "duplicates": 1, "rejected": []}` | flush returns 3; `pending_count() == 0` |
| `test_rejected_events_are_dropped_and_logged_by_id` | 2 events, `send` rejects one with `"error": "bad domain"` | both gone; the log (caplog, WARNING) has that `event_id` and `bad domain`; the event's `redacted_snippet` text is in no log line |
| `test_batch_rejected_drops_batch_and_logs_ids` | `send` raises `BatchRejected` | queue empty; every `event_id` of the batch in an ERROR log line |
| `test_send_failure_keeps_events` | `send` raises `ConnectionError` | flush returns 0; `pending_count()` unchanged |
| `test_failure_log_has_no_exception_message` | `send` raises `ConnectionError("http://srv/?q=SECRETTEXT")` | a WARNING mentions `ConnectionError`; `SECRETTEXT` is in no log line |
| `test_backoff_waits_five_seconds_after_first_failure` | 1 event due at t=5, `send` fails at t=5 | flush at t=9.9: not called; at t=10: called |
| `test_backoff_doubles_up_to_five_minutes` | `send` always fails; flush exactly when due, 9 times | the gaps between calls are 5, 10, 20, 40, 80, 160, 300, 300 s |
| `test_success_after_failure_empties_queue` | fail once, then succeed at the next due time | queue empty |
| `test_new_events_are_not_held_back_by_an_old_failure` | event A fails at t=5 (waits until t=10); event B put at t=6 | flush at t=11.5: one batch with A and B (both due, A first) |
| `test_cap_drops_oldest` | `QUEUE_CAP` patched to 3 (monkeypatch), 5 events put | 3 left, the 3 newest; two WARNINGs (the 4th and 5th `put`), each saying 1 was dropped. (Corrected Sun 15 Nov by the advisor after the test writer's question: puts come one at a time, so no single put drops 2; A30 unchanged) |
| `test_put_from_two_threads` | 2 threads put 100 events each into one queue | `pending_count() == 200` |

**Questions asked of Evgenii (answered: recommendation taken for all five, now A28–A32):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-14 | Who does the HTTP? | (a) the queue takes a `send(batch) -> dict` function; `sync.py` (T5) provides the real one; (b) `queue.py` makes the request itself | (a): the queue is tested without a server or a network library, and all HTTP (token, URL, 401 handling) stays in one module |
| Q-15 | Threads: the proxy puts events from mitmproxy's thread, the sync loop flushes from another | (a) a new SQLite connection per call (SQLite does the locking); (b) one shared connection plus a `threading.Lock`; (c) puts go through an in-memory `queue.Queue` to one writer thread | (a): no shared state and no extra thread; a few ms per call is nothing next to a network request |
| Q-16 | The server is down for days: does the queue grow forever? | (a) cap at 10,000 rows, drop the oldest, log how many; (b) no cap; (c) cap at 500 like the extension | (a): about 10–20 MB at most; a demo or a laptop never fills its disk, and the loss is logged |
| Q-17 | A whole batch gets a 400 (malformed request) | (a) drop the batch and log its ids; (b) keep it and back off | (a): a 400 never passes on retry, and keeping it would block every newer event behind it forever (the oldest-first batch would fail again and again) |
| Q-18 | mitmproxy puts `panopticon_agent/` first on `sys.path` while it loads the addon (checked: `mitmproxy/addons/script.py:31`). So an `import queue` that runs during that load gets our file instead of the standard library's `queue`. Today it is masked because the standard `queue` is already imported by then (**unverified** that this always holds) | (a) rename to `outbox.py` now, while nothing imports it; (b) keep `queue.py` | (a): a cheap rename removes a trap that would fail in a confusing way; update the architecture doc's module table later |

### T5: `sync.py`, talking to the server

**Goal:** the agent enrolls itself once, says "I'm alive" every 30 s, picks up a newer policy when the server has one, and gives the outbox (T4) the `send` function that posts event batches. Everything the server says is checked before it is used, and the token never reaches a log.

**Branch:** `agent/T5-sync`, from `main`.

**Files:**
- Test writer: `agent/tests/test_sync.py` (new).
- Implementer: `agent/panopticon_agent/sync.py` (today a one-line stub). Nothing else: `outbox.py` is used, not changed.

**Relies on:** A28 (the outbox gets `send` from here), A31 (`BatchRejected` for a 400), B20 (check the 200 body), A10 (the example policy stays the fallback until T6 wires the cached one in). Contract: `openapi.yaml` (sensor API), `register-request`, `register-response`, `heartbeat`, `events-batch`, `policy#effective` schemas, README rule 3 (sensors send strictly, responses may gain fields). Decided: A33–A38 (were Q-19 to Q-24 below, all as recommended).

**Server status (checked Sun 15 Nov, read-only):** `server/main.go:54` has `POST /api/agents/register` and `/api/health`. Heartbeat, policy and events are in the contract but **not in the server yet**: everything here is tested against the contract with a fake transport; the live run waits for Dimitris.

**Interface:**
```python
# panopticon_agent/sync.py
SERVER_URL_DEFAULT = "http://localhost:3000"   # contract: openapi.yaml servers
AGENT_VERSION = "0.1.0"                         # must match ^\d+\.\d+\.\d+$ (register-request)
HEARTBEAT_DEFAULT = 30                          # seconds, until a policy says heartbeat_seconds
REGISTER_RETRY = 30.0                           # seconds between failed register attempts (ours)
HTTP_TIMEOUT = 10.0                             # seconds per request (ours)

class SendFailed(Exception):
    """Retryable: the outbox keeps the batch and backs off (network error, 401, 429, 5xx, malformed 200)."""

# (method, url, json_body or None, bearer token or None) -> (status, parsed JSON or None).
# Raises only for "no answer at all" (connection refused, timeout).
Transport = Callable[[str, str, dict | None, str | None], tuple[int, Any]]

def http_transport(method: str, url: str, body: dict | None, token: str | None) -> tuple[int, Any]
    # urllib, explicitly NO proxy (A38), HTTP_TIMEOUT. Thin; not unit-tested beyond make_opener().
def make_opener() -> urllib.request.OpenerDirector   # the opener http_transport uses
def os_name(system: str) -> str                       # platform.system() -> "macos" | "windows" | "linux"

class Sync:
    def __init__(self, *, server_url: str, state_path: str | Path, outbox: EventQueue,
                 transport: Transport = http_transport, now: Callable[[], float] = time.time,
                 identity: dict | None = None,          # register body; default from socket/platform/getpass
                 health: Callable[[], tuple[str, str | None]] = lambda: ("ok", None)) -> None
    agent_id: str | None; hash_key: str | None; policy: dict | None   # read-only properties
    def tick(self) -> None                     # does whatever is due: register, heartbeat (+ policy), outbox.flush(self.send)
    def send(self, batch: list[dict]) -> dict  # POST /api/events; the function handed to outbox.flush
```

**Rules the tests pin down:**
- **State (A33):** one JSON file at `state_path` with `agent_id`, `token`, `hash_key`, `policy_version` and `policy` (the cached effective policy). Written whole to a temp file then renamed (a crash never leaves half a file), mode `0600`. A state file present at start means no register.
- **Register:** when there is no state, `POST {server}/api/agents/register` with `kind: "agent"`, `hostname`, `os`, `os_version`, `agent_version`, `os_user`; the body validates against `register-request.schema.json`. On 201 with a body that has `agent_id`, `token`, `hash_key` (64 hex), `policy_version`: save state. Anything else: log the status only, try again `REGISTER_RETRY` s later.
- **Order inside one `tick()`:** register if needed → heartbeat if due (due at once right after a register or a start, so the policy arrives quickly) → policy fetch if the heartbeat says so → `outbox.flush(self.send)`.
- **Heartbeat:** every `heartbeat_seconds` (from the cached policy, else 30): `POST /api/agents/{agent_id}/heartbeat` with `Authorization: Bearer <token>` and `{"status", "sent_at", "queue_depth", "detail"?}` from `health()` and `outbox.pending_count()`; validates against the heartbeat request schema. `sent_at` is UTC with `Z`, no fraction.
- **Policy (A37):** when the heartbeat answer's `policy_version` is higher than the cached one (or there is no cached policy), `GET /api/agents/{agent_id}/policy`. Use it only if it has every key the `effective` schema requires and an integer `policy_version`; otherwise keep the old one and log a warning (no body). Saved to the state file, so it survives a restart.
- **401 anywhere (A36):** drop the token and register again on the next tick (same `hostname` and `os_user`, so the server returns the same `agent_id`, per `openapi.yaml`).
- **`send(batch)` (B20):** `POST /api/events` with the token. 200 → return the body **only if** it is a dict with integer `accepted`, integer `duplicates` and a list `rejected` whose items are dicts with `event_id`; otherwise raise `SendFailed`. 400 → raise `BatchRejected`. 401 → raise `SendFailed` and re-register next tick. Anything else, or no answer → raise `SendFailed`. Not registered yet → raise `SendFailed` without a request.
- **Logs:** never the token, never a response body, never an exception message: status codes and exception class names only.
- **Proxy (A38):** server calls never go through a proxy, whatever `HTTPS_PROXY` / system settings say.

**Test list (approve before writing):** fake transport (records `(method, url, body, token)`, answers from a script), fake clock, `tmp_path` for the state file and a real `EventQueue`. Request bodies are validated with `jsonschema` against `contract/schemas/`; canned answers come from `contract/examples/`.

| Test | Given | Expected |
|---|---|---|
| `test_first_tick_registers_and_saves_state` | no state file; register answers 201 with `register-response.json` | one `POST …/api/agents/register`; state file has `agent_id`, `token`, `hash_key`; `sync.agent_id` set |
| `test_register_body_follows_contract` | identity given (`hostname`, `os`, `os_user` …) | body validates against `register-request.schema.json`, `kind == "agent"`, no token sent |
| `test_state_file_is_private` | after register | file mode is `0o600` (skipped on Windows) |
| `test_existing_state_skips_register` | state file already there | first tick sends a heartbeat, no register |
| `test_register_failure_retries_after_30s` | transport raises `ConnectionError` at t=0 | no state; tick at t=29: no request; at t=30: register again |
| `test_register_bad_answer_is_not_saved` | 201 with `hash_key` too short; then 400 | no state file either time |
| `test_heartbeat_every_30s_by_default` | registered at t=0 | heartbeats at t=0 and t=30, none at t=29 |
| `test_heartbeat_uses_policy_interval` | cached policy with `heartbeat_seconds: 10` | heartbeats 10 s apart |
| `test_heartbeat_body_and_token` | outbox holds 2 events; `health()` returns `("degraded", "proxy down")` | URL `…/api/agents/<agent_id>/heartbeat`, token sent, body validates against the heartbeat request schema with `queue_depth: 2`, `status: "degraded"`, `detail: "proxy down"` |
| `test_newer_policy_version_fetches_policy` | cached version 4, heartbeat answers 5 | `GET …/api/agents/<agent_id>/policy`; `sync.policy` is the new one; state file has it |
| `test_same_policy_version_does_not_fetch` | cached 4, heartbeat answers 4 | no `GET` |
| `test_invalid_policy_keeps_old` | policy answer missing `ai_tool_domains` | `sync.policy` unchanged; a WARNING logged |
| `test_policy_survives_restart` | policy fetched, then a new `Sync` on the same state file | `sync.policy` equals it with no request |
| `test_401_on_heartbeat_registers_again` | heartbeat answers 401 | next tick registers; new token saved; `agent_id` unchanged |
| `test_send_posts_batch_with_token` | 2 events, answer 200 `events-batch-response.json` | `POST …/api/events`, token sent, body is the batch; returns the answer |
| `test_send_400_raises_batch_rejected` | answer 400 | `BatchRejected` |
| `test_send_retryable_answers_raise_send_failed` | 401, 429, 500, 503, and `ConnectionError` | `SendFailed` each |
| `test_send_malformed_ok_raises_send_failed` | 200 with `None`, `[]`, `{}`, `{"accepted": 1, "duplicates": 0, "rejected": None}`, `{"accepted": 1, "duplicates": 0, "rejected": ["x"]}` | `SendFailed` each |
| `test_malformed_ok_keeps_events_in_outbox` | outbox with 1 due event; send answers 200 `{}`; `tick()` | `outbox.pending_count() == 1` (B20 closed end to end) |
| `test_send_before_register_raises_without_request` | no state | `SendFailed`; transport not called |
| `test_tick_flushes_outbox` | registered; 1 event due in the outbox; send answers 200 | event sent and gone from the outbox |
| `test_token_and_bodies_never_logged` | a full run: register, heartbeat 401, re-register, send with `ConnectionError("…SECRET…")` | no log line contains the token, `SECRET`, or the `hash_key` |
| `test_opener_ignores_proxy_settings` | `HTTPS_PROXY` and `HTTP_PROXY` set (monkeypatch) | no handler in `make_opener().handlers` is a `ProxyHandler` with non-empty `proxies` (the effect: env proxies are not used). (Corrected Sun 15 Nov by the advisor after the implementer's report: urllib never registers an empty `ProxyHandler`, it only stops the default one, checked in the venv) |
| `test_os_name_mapping` | `"Darwin"`, `"Windows"`, `"Linux"` | `"macos"`, `"windows"`, `"linux"` |

**Follow-up in T5 (A39, decided by Evgenii after the implementer's question):** same branch. Tests: Antigravity (`t1d`). Code: Claude Code (`t1p`). Code change: `make_opener()` in `sync.py` only.

| Test | Given | Expected |
|---|---|---|
| `test_opener_does_not_follow_redirects` | `make_opener()` | it has an `HTTPRedirectHandler`, and every `HTTPRedirectHandler` in it returns `None` from `redirect_request(req, fp, 302, "Found", headers, "http://other.example/")` (urllib then reports the 302 instead of following it, so the token never goes to `other.example`) |
| `test_send_redirect_raises_send_failed` | the transport answers 301, 302, 307, 308 | `SendFailed` each; the token is kept (the next tick does not register) |

**Fix round for T5 (A40, decided by Evgenii after the review by Antigravity `t1q`):** same branch. Tests: Antigravity (`t1d`). Code: Claude Code (`t1p`). Review: a fresh Antigravity session. Code change in `sync.py` only.

| Test | Given | Expected |
|---|---|---|
| change `test_heartbeat_uses_policy_interval` | it uses `heartbeat_seconds: 10`, below the contract's minimum 30, which A40 now rejects | use `60`; heartbeats 60 s apart |
| `test_policy_with_bad_values_keeps_old` | cached valid policy v4; heartbeat says 5; the policy answer is v5 with one bad value, one at a time: `heartbeat_seconds` `10**400`, `10`, `301`, `"60"`, `True`; `mode` `"unknown"`; `fail_mode` `"maybe"`; `ai_tool_domains` `None`, `{"ChatGPT": []}`, `{"ChatGPT": "chatgpt.com"}`; `blocked_ai_tools` `None`; `allowed_ai_tools` `"ChatGPT"`; `dlp_categories` `None`; `coach_message` `None`; `policy_version` `0`, `True` | each time: `tick()` does not raise, `sync.policy` is still v4, a WARNING is logged |
| `test_register_answer_with_bad_values_is_not_saved` | 201 answers with `agent_id` `"../other"`; `policy_version` `0`; `token` 31 characters | no state file each time; `sync.agent_id` is `None` |
| `test_bad_state_file_means_register_again` | a state file with, one at a time: `token` `""`, `hash_key` `"not-hex"`, `agent_id` `"../other"`, `policy_version` `0` | the first tick registers |
| `test_reregister_after_401_waits_30s` | no state file; register always answers 201; heartbeat always answers 401; `tick()` every second from t=0 to t=120 | registers at t=0, 30, 60, 90, 120 only (5 in all), never more than once per 30 s |
| `test_policy_interval_applies_from_first_pull` | no state file; the policy from the first pull has `heartbeat_seconds: 60` | heartbeats at t=0 and t=60, none at t=30 |
| change `test_401_on_heartbeat_registers_again` and `test_token_and_bodies_never_logged` (added Sun 15 Nov, found by the test writer) | they re-register 1 s and 5 s after a 401; A40 makes the agent wait 30 s | move the clock of the tick after the 401 to t=30; expectations unchanged |

**Questions asked of Evgenii (answered: recommendation taken for all six, now A33–A38):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-19 | Where do the token, `agent_id`, `hash_key` and the cached policy live? The architecture doc says "OS keyring" | (a) one `state.json`, mode `0600`, path chosen by T13; (b) OS keyring for the token (new dependency `keyring`), file for the rest | (a) for v1: no dependency, easy to show; keyring to the backlog. The doc's module table needs a note |
| Q-20 | HTTP library | (a) standard library `urllib`; (b) `httpx` or `requests` (new dependency) | (a): four JSON calls don't need a library |
| Q-21 | Who runs the loop? | (a) `Sync.tick()` does what is due; the loop (a thread calling `tick()` every second) is T13's; (b) `sync.py` starts its own thread | (a): tested with a fake clock, no threads in tests; same shape as `outbox.flush` |
| Q-22 | What to do on a 401 | (a) register again on the next tick (contract: "Sensors re-register"; same `agent_id`); (b) stop and report degraded | (a): follows the contract; the agent heals after a server reset |
| Q-23 | How much to check the policy before using it | (a) the `effective` schema's required keys plus an integer `policy_version`, else keep the old one; (b) full JSON Schema check (makes `jsonschema` a runtime dependency); (c) trust the server | (a): a broken policy can't replace a good one, no new dependency |
| Q-24 | Should server calls follow proxy settings? | (a) never use a proxy for the server; (b) follow `HTTPS_PROXY` / system settings | (a): backlog B1 plans to set `HTTPS_PROXY` for CLI tools, which would send our own sync through our own mitmproxy |

### T6a: text out of a request body

**Goal:** turn a request body into the text `scan()` reads, the way the architecture doc says ("Getting text out of a request"): walk JSON and collect every string, decode forms, and walk JSON hidden inside strings (Gemini's `f.req`). A generic walk survives the providers changing their web APIs. It also fixes B14: JSON escapes like `\n` are decoded, so they no longer glue an `n` onto a key or an email.

**Branch:** `agent/T6a-body-text`, from `main`. Can run at the same time as T6b's tests.

**Files:** test writer `agent/tests/test_body_text.py` (new); implementer `agent/panopticon_agent/extract/body.py` (new). `extract/__init__.py` stays as it is (files and OCR are T12).

**Interface:**
```python
# panopticon_agent/extract/body.py   (pure, standard library only)
MAX_JSON_DEPTH = 20   # ours: deeper nesting is read as plain text instead
def body_text(content_type: str, body: str) -> str
```

**Rules:**
- `application/json` (or any `…+json`): parse; collect every string value and every int/float (as `str()`) in document order, joined with `"\n"`. Keys, `true`, `false`, `null` are left out. If it doesn't parse, or nests deeper than `MAX_JSON_DEPTH`: return the body unchanged (scan the raw text: safer than scanning nothing).
- `application/x-www-form-urlencoded`: split into fields, URL-decode each value (`+` is a space); a value that is valid JSON is walked as above; values joined with `"\n"`.
- Any collected string that starts with `[` or `{` and parses as JSON is walked too (Gemini puts JSON inside a string inside a form), within the same depth limit.
- Anything else (`text/plain`, `multipart/…`, missing): the body unchanged. Multipart is T12.

| Test | Given | Expected |
|---|---|---|
| `test_json_collects_string_values` | `{"a": "one", "b": {"c": "two"}, "d": ["three"]}` | `"one\ntwo\nthree"` |
| `test_json_chatgpt_shape` | `{"messages": [{"content": {"parts": ["my IBAN GR16 0110 1250 0000 0001 2300 695"]}}]}` | the text contains the spaced IBAN |
| `test_json_escapes_are_decoded` | `{"p": "key:\nsk-proj-TEST0123456789abcdefXYZ"}` written with a JSON `\n` escape | text has a real line break, and `scan()` on it finds the `api_key` (B14) |
| `test_json_numbers_are_kept` | `{"card": 4111111111111111}` | text contains `4111111111111111` |
| `test_json_keys_and_literals_left_out` | `{"secret_key_name": true, "x": null}` | `""` |
| `test_form_values_are_decoded` | `prompt=card+4111+1111+1111+1111&x=%20ok` | text contains `card 4111 1111 1111 1111` |
| `test_form_value_with_json_inside_json_string` | `f.req=` + URL-encoded `[null,"[[\"my afm 123456783\"]]"]` | text contains `my afm 123456783` |
| `test_content_type_with_charset` | `application/json; charset=utf-8` | parsed as JSON |
| `test_invalid_json_is_scanned_raw` | content type JSON, body `{"p": "4111 1111 1111 1111"` (cut off) | the body unchanged |
| `test_too_deep_json_is_scanned_raw` | 10,000 nested lists around `"x"` | the body unchanged, no exception |
| `test_plain_and_multipart_unchanged` | `text/plain`, `multipart/form-data; boundary=x`, `""` | body unchanged each time |

**Fix round for T6a (A48, decided by Evgenii after the review by Antigravity `t1t`):** same branch. Tests: Antigravity (`t1d`). Code: Claude Code (`t1s`). Review: a fresh Antigravity session (it also reviews T6b, which has T6a merged in). Code change in `extract/body.py` only.

| Test | Given | Expected |
|---|---|---|
| `test_unclosed_quote_with_escapes_is_fast` | three bodies: JSON `{"messages": [{"content": {"parts": ['[log] "' + '\\"word\\" ' * 5000]}}]}` (made with `json.dumps`), JSON `'{"a": "' + '\\"' * 20000`, form `'p="' + '\\"' * 20000` | all three together in under 1 second |
| `test_form_without_equals_keeps_text` | form `4111+1111+1111+1111`; form `a=1&4111+1111+1111+1111` | text contains `4111 1111 1111 1111` both times (and `1` in the second) |
| `test_form_body_that_is_json_is_walked` | content type form, body `{"prompt": "4111 1111 1111 1111"}` | text contains `4111 1111 1111 1111`, and `scan()` finds the card |
| `test_numbers_keep_their_exact_text` | form `x=4111111111111111.123456783`; JSON `{"x": 4111111111111111.123456783}`; JSON `{"x": 4111111111111111110.0}`; JSON `{"x": 4111111111111111e500}` | text contains `4111111111111111.123456783`, `4111111111111111.123456783`, `4111111111111111110.0`, `4111111111111111e500` |
| `test_huge_integer_does_not_break_parsing` | JSON `{"big": <5,000 nines>, "p": "key:\nsk-proj-TEST0123456789abcdefXYZ"}` | JSON is parsed (real line break), and `scan()` finds the `api_key` |
| `test_inner_json_with_leading_space_is_walked` | JSON `{"p": " {\"k\": \"key:\\nsk-proj-TEST0123456789abcdefXYZ\"}"}` (made with `json.dumps`) | `scan()` finds the `api_key` |

### T6b: the proxy emits events and uses the synced policy

**Goal:** the proxy becomes the real pipeline: AI host → body text (T6a) → `scan()` → `decide()` → event → outbox, with the policy from `Sync` (T5). No more `print`, no more `find_cards`.

**Branch:** `agent/T6b-proxy-events`, from `main` after T6a is merged (it imports `body_text`).

**Files:** test writer `agent/tests/test_proxy_addon.py` (new; `tests/test_proxy_hosts.py` stays and must keep passing); implementer `agent/panopticon_agent/proxy_addon.py`.

**Relies on:** A1, A3 (`decide()` unchanged), A4 (block at `CONNECT`), A8, A9, A13, A27, A28, A40, Q-6 (decided here), B28. Architecture doc: "mitmproxy hooks" table, "Working with the agent" (`X-Panopticon-Ext`), size cap 10 MB. Not in T6b: warn notification (T8), real redaction (T7, Q-2), `websocket_message` (Q-3), `tls_failed_client` (B2), process name (`process` stays `None` until T11), file uploads (T12). Decided: A41–A47 (were Q-25 to Q-30 and Q-6 below, all as recommended).

**Interface:**
```python
# panopticon_agent/proxy_addon.py
MAX_SCAN_BYTES = 10 * 1024 * 1024    # architecture doc: "scan at most 10 MB"; more follows fail_mode
AI_ACCESS_EVERY = 300.0               # seconds; at most one allowed-use ai_access per tool (A43)

def tool_for_host(host: str, policy: dict) -> str | None   # now lowercases, drops a trailing dot and a :port, skips empty domains (A47, B28)

class PanopticonAddon:
    def __init__(self, *, sync, outbox: EventQueue | None,
                 now: Callable[[], float] = time.time,
                 fallback_policy: dict | None = None) -> None
        # sync: anything with .policy, .agent_id, .hash_key (the real Sync, or a fake in tests)
    def http_connect(self, flow: http.HTTPFlow) -> None
    def request(self, flow: http.HTTPFlow) -> None

addons = [...]   # dev run with `mitmdump -s`: example policy (A10), no outbox, logs only
```

**Rules:**
- **Policy:** `sync.policy` if there is one, else `fallback_policy` (the example policy, A10, until T13 decides). `policy_version` in events comes from the policy used.
- **`http_connect`:** not an AI host → nothing. Blocked tool → 403 and an `ai_access` event `blocked` (every time). Allowed tool → an `ai_access` event `logged`, at most once per tool per `AI_ACCESS_EVERY` (A43).
- **`request`:** not an AI host, or not `POST`/`PUT`/`PATCH` (A9) → nothing. Header `X-Panopticon-Ext` present → remove it, no scan, no event (A45). Body over `MAX_SCAN_BYTES`, or the body can't be decoded → `decide(..., scan_failed=True)`; act on it and send an `ai_access` event with that action. Otherwise `body_text()` → `scan()` → keep only matches whose category is in `policy["dlp_categories"]` (A46) → `decide(policy, tool, categories)`.
- **Acting:** `blocked` → 403 JSON answer, nothing goes upstream. `warned`, `logged` → passes. `redacted` → **blocked** until T7 (A44), and the event says `blocked`.
- **Events:** matches kept → one `dlp_match` event (counts, masked snippet, keyed hash from `sync.hash_key`) with the action actually taken. No matches → no event from `request`. Not registered yet (`sync.agent_id` or `hash_key` is `None`) or no outbox → no event, one WARNING per skipped event without content, and **blocking still works** (A42).
- **Logs:** tool, host, method, action, category names and counts only. Never the body, the text, a value, a snippet or a path with a query string.

**Test list (approve before writing):** flows from `mitmproxy.test.tflow` / `tutils` (shipped with mitmproxy; **unverified** that they build CONNECT flows, the test writer checks and reports), a fake `sync` object, a real `EventQueue` in `tmp_path`, a fake clock, the example policy copied and changed per test. Every queued event validates against `agent-event.schema.json`.

| Test | Given | Expected |
|---|---|---|
| `test_connect_non_ai_host_untouched` | CONNECT `example.org` | no response set, no event |
| `test_connect_blocked_tool_refused_with_event` | a tool in `blocked_ai_tools` | 403; one `ai_access` `blocked` queued |
| `test_connect_allowed_tool_logged_once_per_five_minutes` | CONNECT to an allowed tool at t=0, 100, 299, 300 | `ai_access` `logged` at t=0 and t=300 only |
| `test_host_is_normalised` | `ChatGPT.com`, `chatgpt.com.`, `chatgpt.com:443` | each maps to `ChatGPT` (A47) |
| `test_empty_domain_in_policy_never_matches` | a policy with `{"X": [""]}`; host `evil.` | `None` (B28) |
| `test_get_is_not_scanned` | GET with a card in the query | passes, no event |
| `test_monitor_mode_passes_and_reports` | mode `monitor`; POST JSON with the Greek IBAN | passes; one `dlp_match` `logged`; snippet does not contain the full IBAN; `content_hash` starts with `hmac:` |
| `test_block_mode_refuses_and_reports` | mode `block`; POST with the test card | 403; `dlp_match` `blocked`; nothing upstream (`flow.response` set) |
| `test_warn_mode_passes_and_reports_warned` | mode `warn` | passes; `dlp_match` `warned` |
| `test_redact_mode_blocks_until_t7` | mode `redact` | 403; `dlp_match` `blocked` (A44) |
| `test_category_not_in_policy_is_not_reported` | policy without `email`; body with an email only | passes; no event (A46) |
| `test_only_policy_categories_are_counted` | body with a card and an email; policy has `credit_card` only | `dlp_matches == [{"category": "credit_card", "count": 1}]` |
| `test_json_body_is_walked` | ChatGPT-shaped JSON with an `api_key` after a JSON `\n` | `dlp_match` with `api_key` (T6a + B14) |
| `test_form_body_is_decoded` | form body `prompt=4111+1111+1111+1111` | `dlp_match` with `credit_card` |
| `test_extension_header_skips_scan` | header `X-Panopticon-Ext: 1`, body with the card, mode `block` | passes; header removed; no event (A45) |
| `test_oversized_body_follows_fail_mode` | body over `MAX_SCAN_BYTES` (monkeypatch it to 100 bytes); `fail_mode` `closed`, then `open` | closed: 403 + `ai_access` `blocked`; open: passes + `ai_access` `logged` |
| `test_no_events_before_register_but_block_still_works` | fake sync with `agent_id = None`; mode `block`; card | 403; outbox empty; a WARNING with no card digits |
| `test_synced_policy_wins_over_fallback` | `sync.policy` blocks ChatGPT, fallback allows it | CONNECT to ChatGPT refused |
| `test_fallback_policy_used_before_sync_has_one` | `sync.policy = None`, fallback blocks ChatGPT | refused |
| `test_event_carries_policy_version_and_agent` | synced policy v7, fake agent id | event has `policy_version: 7` and that `agent_id` |
| `test_nothing_sensitive_in_logs` | a block, a pass and a monitor flow with the card, the IBAN and an `api_key` in JSON | no log line contains any of the three values, the snippet, or the body |

**Fix round for T6b (A50, decided by Evgenii after the review by Antigravity `t1w`):** same branch. Tests: Antigravity (`t1d`). Code: Claude Code (`t1v`). Review: a fresh Antigravity session. Files: `proxy_addon.py`, and `events.py` for the `also_mask` parameter only; tests in `test_proxy_addon.py` and `test_events.py`.

| Test | Given | Expected |
|---|---|---|
| `test_snippet_also_masks_extra_matches` (in `test_events.py`) | `dlp_match_event(..., text="card 4111 1111 1111 1111 email jane@example.com", matches=[card], also_mask=[email])` | snippet contains neither `jane@example.com` nor the full card; `dlp_matches == [{"category": "credit_card", "count": 1}]`; `content_hash` equals `content_hash([card], key)` |
| `test_snippet_masks_categories_outside_the_policy` | example policy (no `email`), mode `monitor`; body with the card and `jane@example.com` | one `dlp_match`; `dlp_matches` has `credit_card` only; the snippet does not contain `jane@example.com` |
| `test_hook_error_follows_fail_mode` | `proxy_addon.scan` monkeypatched to raise `RuntimeError`; mode `block`; `fail_mode` `closed`, then `open` | no exception leaves `request()`; closed: 403 + `ai_access` `blocked`; open: passes + `ai_access` `logged` |
| `test_bytes_charset_does_not_fail_open` | mode `block`, `fail_mode` `closed`; `Content-Type: application/json; charset=identity`; body with the card | 403 |
| `test_json_is_read_as_utf8_whatever_the_charset` | mode `block`; `Content-Type: application/json; charset=utf-16le`; UTF-8 body with the card | 403 and a `dlp_match` `blocked` with `credit_card` |
| `test_undecodable_json_is_scan_failed` | `fail_mode` `closed`; JSON content type; body `b'{"p": "\xff\xfe"}'` (not UTF-8) | 403 + `ai_access` `blocked` |
| `test_faked_host_header_does_not_skip_the_check` | request whose real host is `chatgpt.com` with header `Host: example.org`, mode `block`, card; and a CONNECT to a blocked tool's domain with `Host: example.org` | 403 both times |
| `test_event_domain_is_the_policy_domain` | real host `sub_1.chatgpt.com`, mode `monitor`, card | the event's `domain` is `chatgpt.com` and the event validates against the schema |
| `test_tool_blocked_mid_session_refuses_everything` | flows to `chatgpt.com` after `sync.policy` puts ChatGPT in `blocked_ai_tools`: a GET, and a POST with `X-Panopticon-Ext: 1` | 403 both; an `ai_access` `blocked` for each |
| `test_first_content_type_is_used` | two `Content-Type: application/json` headers; JSON body with an `api_key` after a JSON `\n` | `dlp_match` with `api_key` |

**Questions asked of Evgenii (answered: recommendation taken for all seven, now A41–A47):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-25 | How does the proxy get the policy, the agent id and the outbox? | (a) the addon object is built with `sync` and `outbox` passed in, mitmproxy runs inside our own process (architecture doc: "mitmproxy embedded with DumpMaster"; how T13 embeds it is **unverified**); (b) `mitmdump` runs as its own process and the addon reads `state.json` and writes `outbox.db` | (a): one process, nothing read twice, and the addon is tested with fakes. A dev `addons = [...]` keeps `mitmdump -s` working with the example policy |
| Q-26 | Events before the agent has registered (no `agent_id`, no `hash_key`) | (a) skip them, log a WARNING, keep enforcing; (b) hold them in memory until registered | (a): events need both values when they are built; blocking never waits for the server |
| Q-27 | When is `ai_access` sent? The doc names it only for a blocked `CONNECT` and a pinned app | (a) also for allowed use, at most once per tool every 5 min; (b) only blocked; (c) every `CONNECT` | (a): Firefox, Safari and desktop apps have no extension, so without it the dashboard never sees that they used an AI tool; the cap keeps the volume low |
| Q-28 | `redact` mode before T7 can rewrite bodies | (a) block, and report `blocked`; (b) let it through and report `logged` | (a): fail safe, and the event tells the truth about what happened |
| Q-29 | `X-Panopticon-Ext` (the doc: skip the scan, the extension already reported). Any program can send that header to skip the scan | (a) follow the doc now, backlog a signed header; (b) ignore the header and accept double reports from Chrome | (a) for the demo; write the bypass down in the backlog |
| Q-30 | Matches in categories the policy doesn't list | (a) not reported and not counted; (b) reported with `logged` | (a): the policy says what the company cares about; `decide()` already ignores them, and the event would be noise |
| Q-6 | (open since T1) normalise the host? | lowercase, drop a trailing dot and a `:port`, skip empty domains (also B28) | decide it here, with the two tests above |

### T10: `install` / `uninstall` on macOS and Linux (system proxy and CA)

**Goal:** `python -m panopticon_agent install` does once what the live run needs by hand today: point the system at `http://127.0.0.1:8898/proxy.pac` (macOS: every enabled network service; Linux: GNOME's proxy settings), and trust mitmproxy's CA (macOS: login keychain; Linux: the user's NSS store, which Chrome uses). `uninstall` puts both back exactly as they were. Running the agent (T13) never touches OS settings.

**Not in T10 (A56, A59):** Windows (a later card), KDE and other Linux desktops (GNOME only; documented), the Linux system-wide CA store (`update-ca-certificates` needs root), the proxy environment variables and combined CA bundle for command-line tools (B1, a later card), Firefox's own certificate store (needs admin rights: documented, not automated).

**Branch:** `agent/T10-osconf`, from `main`.

**Files:**
- Test writer: `agent/tests/test_osconf.py` (new); `agent/tests/test_main.py` (add the two subcommand tests; nothing else).
- Implementer: `agent/panopticon_agent/osconf/__init__.py`, `agent/panopticon_agent/osconf/macos.py` and `agent/panopticon_agent/osconf/linux.py` (new), `agent/panopticon_agent/__main__.py` (subcommands only).

**Relies on:** A2 (PAC on `127.0.0.1:8898`), A53 (data folder), AGENTS.md "Never change the machine's network setup … Code in `osconf/` is written and unit-tested with the commands mocked; only Evgenii runs it for real." Architecture doc, "OS setup" table (macOS and Linux rows). Decided: A56–A60 (were Q-36 to Q-40 below; Q-36 changed by Evgenii to macOS **and Linux**). **Linux can't be live-tested on Evgenii's Mac: everything Linux is unverified until it runs on a GNOME machine.**

**macOS commands (from the architecture doc; flags to be checked against `man networksetup` / `man security` by the implementer, **unverified** until then):**
- list services: `networksetup -listallnetworkservices` (first line is a notice; a name starting with `*` is disabled)
- read: `networksetup -getautoproxyurl <service>` → `URL: <url or (null)>` / `Enabled: Yes|No`
- set: `networksetup -setautoproxyurl <service> <url>` (also turns it on); off: `networksetup -setautoproxystate <service> off`
- trust: `security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db <ca.pem>` (macOS asks for the password)
- untrust: `security delete-certificate -Z <SHA-1 of the cert> ~/Library/Keychains/login.keychain-db`

**Linux (GNOME) commands (architecture doc's Linux row; **unverified** until run on GNOME):**
- read: `gsettings get org.gnome.system.proxy mode` → `'none'` / `'auto'` / `'manual'`; `gsettings get org.gnome.system.proxy autoconfig-url` → `''` or `'http://…'` (values come back in single quotes)
- set: `gsettings set org.gnome.system.proxy autoconfig-url http://127.0.0.1:8898/proxy.pac`, then `gsettings set org.gnome.system.proxy mode auto` (as argv: no shell, no extra quotes)
- trust (Chrome/Chromium's per-user NSS store): if `<home>/.pki/nssdb` doesn't exist, `certutil -d sql:<home>/.pki/nssdb -N --empty-password` first; then `certutil -d sql:<home>/.pki/nssdb -A -t C,, -n Panopticon -i <ca.pem>`
- untrust: `certutil -d sql:<home>/.pki/nssdb -D -n Panopticon`
- `certutil` comes from the `libnss3-tools` package; `gsettings` exists only where GNOME's settings do

**Interface:**
```python
# panopticon_agent/osconf/__init__.py
Runner = Callable[[list[str]], tuple[int, str]]          # argv -> (exit code, stdout); never a shell string
def run_command(argv: list[str]) -> tuple[int, str]      # subprocess.run(argv, capture_output=True, text=True, timeout=60), no shell; program not found -> (127, "")
def install(*, data_dir: Path, ca_cert: Path, pac_url: str, home: Path,
            run: Runner = run_command, system: str = platform.system()) -> list[str]   # problems; [] = all done
def uninstall(*, data_dir: Path, home: Path,
              run: Runner = run_command, system: str = platform.system()) -> list[str]
OSCONF_STATE = "osconf.json"   # in data_dir: what install changed, so uninstall can undo exactly that (A58)

# panopticon_agent/osconf/macos.py
def list_services(run: Runner) -> list[str]               # enabled services only
def read_autoproxy(run: Runner, service: str) -> tuple[str | None, bool]
def cert_sha1(ca_cert: Path) -> str                       # uppercase hex, as `security -Z` takes it

# panopticon_agent/osconf/linux.py
def read_gnome_proxy(run: Runner) -> tuple[str, str | None]   # (mode, autoconfig url or None), quotes stripped
NSS_NICKNAME = "Panopticon"

# panopticon_agent/__main__.py
#   python -m panopticon_agent [run]   (default, unchanged)
#   python -m panopticon_agent install | uninstall   [--data-dir]  -> prints the problems, exit 0 if none else 1
```

**Rules:**
- **Install:** for each enabled service, read its current auto-proxy URL and state, save them to `osconf.json`, then set ours. If `osconf.json` already exists (a second install), keep the saved originals: never overwrite them with our own URL. Then trust the CA and save its SHA-1.
- **CA file (A57):** `~/.mitmproxy/mitmproxy-ca-cert.pem`. If it doesn't exist yet, create it with mitmproxy's own `CertStore` (the implementer checks the call in the venv's `mitmproxy/certs.py`). The agent never reads the private key file; AI agents never read `~/.mitmproxy/` at all (AGENTS.md).
- **Uninstall:** for each service in `osconf.json`: put the saved URL back and turn it on, or turn it off if it was off / `(null)`. Remove the CA by its saved SHA-1. Delete `osconf.json` only when every step succeeded.
- **Failures:** a command with a non-zero exit is a problem `"<command name> failed for <service>"`; the next steps still run. No stdout or stderr goes into a problem or a log line (it can hold paths and names).
- **Linux install:** read and save GNOME's `mode` and `autoconfig-url`, set ours and `mode auto`; create the NSS store if missing; add the CA as `Panopticon`. **Linux uninstall:** put the saved URL and mode back; remove `Panopticon` from the NSS store.
- **Missing tools (Linux):** `gsettings` not found (exit 127) → problem `"GNOME settings not found (only GNOME is supported)"`; `certutil` not found → problem `"certutil not found (install libnss3-tools)"`; the other half still runs.
- **Other systems:** `install` / `uninstall` on anything but `Darwin` and `Linux` return `["only macOS and Linux (GNOME) are supported for now"]` and run nothing.

**Test list (approve before writing):** a fake runner that records every argv and answers from a script; `tmp_path` as data folder and home; a throwaway self-signed certificate made in the test with `cryptography` (a dependency of mitmproxy). No test runs a real command.

| Test | Given | Expected |
|---|---|---|
| `test_list_services_skips_notice_and_disabled` | output `"An asterisk (*) denotes…\nWi-Fi\n*Bluetooth PAN\nThunderbolt Bridge"` | `["Wi-Fi", "Thunderbolt Bridge"]` |
| `test_read_autoproxy_parses_url_and_state` | `"URL: http://x/p.pac\nEnabled: Yes"`; `"URL: (null)\nEnabled: No"` | `("http://x/p.pac", True)`; `(None, False)` |
| `test_install_sets_pac_on_every_enabled_service` | two enabled services | for each: `["networksetup", "-setautoproxyurl", <svc>, "http://127.0.0.1:8898/proxy.pac"]`; returns `[]` |
| `test_install_saves_previous_settings` | Wi-Fi had `http://corp/p.pac` on, Ethernet had none | `osconf.json` holds both originals and the CA's SHA-1 |
| `test_second_install_keeps_the_originals` | install twice (second time the services already show our URL) | `osconf.json` still has `http://corp/p.pac` and `None` |
| `test_install_trusts_the_ca` | a CA file | one `["security", "add-trusted-cert", "-r", "trustRoot", "-k", "<home>/Library/Keychains/login.keychain-db", "<ca path>"]` |
| `test_install_creates_missing_ca` | no file at the CA path (point the CA path into `tmp_path`) | a CA file exists afterwards and is trusted |
| `test_uninstall_restores_previous_settings` | `osconf.json` from the install above | Wi-Fi: `-setautoproxyurl Wi-Fi http://corp/p.pac`; Ethernet: `-setautoproxystate Ethernet off` |
| `test_uninstall_removes_the_ca_by_hash` | saved SHA-1 | `["security", "delete-certificate", "-Z", <sha1>, "<home>/Library/Keychains/login.keychain-db"]`; `osconf.json` deleted |
| `test_failed_command_is_reported_and_others_still_run` | the runner fails `-setautoproxyurl` for one service and prints `"secret /Users/x"` | the problem names the command and the service, not `secret`; the other service and the CA are still done; `osconf.json` kept on a failed uninstall |
| `test_other_systems_do_nothing` | `system="Windows"`, `"FreeBSD"` | `["only macOS and Linux (GNOME) are supported for now"]`; the runner was never called |
| `test_read_gnome_proxy_strips_quotes` | `"'auto'"` and `"'http://x/p.pac'"`; `"'none'"` and `"''"` | `("auto", "http://x/p.pac")`; `("none", None)` |
| `test_linux_install_sets_gnome_auto_proxy` | `system="Linux"`; GNOME had mode `'manual'`, url `''` | `["gsettings", "set", "org.gnome.system.proxy", "autoconfig-url", "http://127.0.0.1:8898/proxy.pac"]` then `[... "mode", "auto"]`; `osconf.json` saved `manual` and `None` |
| `test_linux_install_creates_nss_store_and_trusts_ca` | no `<home>/.pki/nssdb` | `certutil -d sql:<home>/.pki/nssdb -N --empty-password`, then `-A -t C,, -n Panopticon -i <ca>` |
| `test_linux_uninstall_restores_gnome_and_removes_ca` | `osconf.json` from the install above | `mode manual` set back, url set back to empty; `certutil -d sql:<home>/.pki/nssdb -D -n Panopticon`; `osconf.json` deleted |
| `test_linux_missing_tools_are_reported` | the runner answers 127 for `certutil`; then for `gsettings` | the matching problem text each time; the other half still ran |
| `test_run_command_missing_program_returns_127` | `run_command(["no-such-program-xyz"])` with `subprocess.run` monkeypatched to raise `FileNotFoundError` | `(127, "")`, no exception |
| `test_run_command_uses_no_shell` | `run_command` with `subprocess.run` monkeypatched | called with a list and without `shell=True` |
| `test_main_install_subcommand` (in `test_main.py`) | `main(["install", "--data-dir", X])` with `osconf.install` monkeypatched | `install` called with the data folder and `http://127.0.0.1:8898/proxy.pac`; no proxy or PAC server started; exit `0` when it returns `[]`, `1` otherwise |
| `test_main_uninstall_subcommand` (in `test_main.py`) | `main(["uninstall", …])` with `osconf.uninstall` monkeypatched | called; exit code as above |

**Questions asked of Evgenii (answered Sun 15 Nov: Q-36 changed to macOS and Linux; Q-37 to Q-40 as recommended; now A56–A60):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-36 | Which systems in T10? | (a) macOS only (your machine and the demo); Windows and Linux as later cards; (b) all three now | (a): each OS is different commands and different traps; only macOS can be live-tested now |
| Q-37 | When is the OS changed? The doc says the PAC is set "at start and removed on exit" | (a) separate `install` / `uninstall` commands, once; running the agent never touches OS settings; (b) set on every start, clear on exit | (a): trusting the CA asks for a password, so it can't happen on every start; a crash can't leave the system half-changed mid-session; if the agent isn't running the PAC is unreachable and browsers go direct either way |
| Q-38 | What does `uninstall` put back? | (a) exactly what was there before (saved in `osconf.json`); (b) turn auto-proxy off everywhere | (a): never wipe a company's own PAC setting |
| Q-39 | Command-line tools (B1: `HTTPS_PROXY`, combined CA bundle) | (a) a later card; (b) in T10 | (a): T10 is already the riskiest card (real system changes); B1 adds shell profiles and LaunchAgents |
| Q-40 | The CA file doesn't exist before the first proxy run | (a) `install` creates it with mitmproxy's `CertStore`; (b) `install` fails and says "run the agent once first" | (a): one command does everything; the implementer checks the call in the venv |

### T13: start the agent (`python -m panopticon_agent`)

**Goal:** one command starts the whole agent in one process (A41): the outbox and `Sync` on files in a private data folder, the PAC server on `127.0.0.1:8898` serving the **current** policy, mitmproxy embedded on `127.0.0.1:8899` with our addon, and a sync loop thread calling `Sync.tick()` every second. Ctrl+C or SIGTERM stops everything cleanly. This gives the first live end-to-end run.

**Not in T13:** the tray (T8), setting the system proxy or installing the CA (T10: for the live run Evgenii points the system or browser at `http://127.0.0.1:8898/proxy.pac` by hand), process names (T11).

**Branch:** `agent/T13-main`, from `main`.

**Files:**
- Test writer: `agent/tests/test_main.py` (new).
- Implementer: `agent/panopticon_agent/__main__.py` (today a one-line stub), `agent/panopticon_agent/pac.py` (`serve_pac` takes a policy getter, Q-32; `build_pac` unchanged).

**Relies on:** A2 (fixed loopback ports), A10 (example policy until synced, Q-31), A33 (state file), A35 (the loop belongs to T13), A41 (one process, DumpMaster), B22 (private folder), B26 (catch everything from `tick()`). Decided: A51–A55 (were Q-31 to Q-35 below, all as recommended).

**mitmproxy (checked Sun 15 Nov in the venv, mitmproxy 12.3.1):** `mitmproxy.tools.dump.DumpMaster(options, loop=None, with_termlog=True, with_dumper=True)`, `async run()`, `shutdown()` (`tools/dump.py`, `master.py`). Whether it can be built outside a running asyncio loop is **unverified**: the implementer checks and writes down how. No test starts mitmproxy, the PAC server or a real thread that keeps running (AGENTS.md); `main()` takes the starters as parameters so tests pass fakes.

**Interface:**
```python
# panopticon_agent/__main__.py
PROXY_HOST, PROXY_PORT = "127.0.0.1", 8899      # A2
TICK_SECONDS = 1.0                               # how often the loop calls Sync.tick() (ours)

def default_data_dir(system: str, home: Path, env: Mapping[str, str]) -> Path
    # Darwin: ~/Library/Application Support/Panopticon; Linux: $XDG_DATA_HOME/panopticon or ~/.local/share/panopticon;
    # Windows: %LOCALAPPDATA%\Panopticon (A53)
def ensure_data_dir(path: Path) -> Path           # creates it with mode 0700 (B22), returns it
def parse_args(argv: list[str]) -> Config         # --server (default sync.SERVER_URL_DEFAULT), --data-dir, --fallback-policy
@dataclass class Config: server_url: str; data_dir: Path; fallback_policy_path: Path | None

class Agent:                                      # everything wired, nothing started
    outbox: EventQueue; sync: Sync; addon: PanopticonAddon
    def current_policy(self) -> dict | None       # sync.policy, else the fallback (A10, Q-31)
    def proxy_options(self) -> dict               # {"listen_host": "127.0.0.1", "listen_port": 8899, ...}
def build_agent(config: Config) -> Agent

def run_sync_loop(sync, stop: threading.Event, *, interval: float = TICK_SECONDS,
                  wait: Callable[[float], bool] | None = None) -> None
    # until stop is set: sync.tick() inside try/except Exception, log the exception class only (B26)

def main(argv: list[str] | None = None, *, serve_pac=pac.serve_pac, run_proxy=<embeds DumpMaster>) -> int
    # build → serve_pac(agent.current_policy) → start run_sync_loop in a daemon thread → run_proxy(agent) (blocks)
    # → on return, KeyboardInterrupt or SIGTERM: stop.set(), join the thread, pac server .shutdown(); returns 0

# panopticon_agent/pac.py
def serve_pac(get_policy: Callable[[], dict | None]) -> ThreadingHTTPServer
    # builds the PAC from get_policy() on every GET /proxy.pac (A52); no policy yet -> a PAC that returns "DIRECT"
def pac_for(get_policy: Callable[[], dict | None]) -> str
    # what the handler serves: build_pac(policy), or the all-DIRECT PAC when get_policy() is None
```

**Test list (approve before writing):** `tmp_path` for the data folder, fakes for `serve_pac` and `run_proxy`, a fake `wait` for the loop, `caplog`. No real server, socket or long-running thread.

| Test | Given | Expected |
|---|---|---|
| `test_default_data_dir_per_os` | `"Darwin"`, `"Linux"` (with and without `XDG_DATA_HOME`), `"Windows"` with `LOCALAPPDATA` | the four paths in the interface comment |
| `test_data_dir_is_private` | `ensure_data_dir(tmp_path / "p")` | the folder exists, mode `0o700` (skipped on Windows) |
| `test_parse_args_defaults` | `[]` | `server_url == SERVER_URL_DEFAULT`, `data_dir == default_data_dir(...)` for this machine, fallback = the contract example policy path |
| `test_parse_args_overrides` | `--server http://srv:3000 --data-dir X --fallback-policy Y` | those values |
| `test_build_agent_wires_one_outbox_and_one_sync` | a config on `tmp_path` | `outbox.db` and `state.json` paths are in the data folder; `agent.addon` uses the same `sync` and the same outbox object |
| `test_current_policy_prefers_synced` | `agent.sync.policy` set (monkeypatch the property or use a state file with a valid policy) | `current_policy()` is it; with no synced policy it is the fallback |
| `test_missing_fallback_file_means_none` | `--fallback-policy` pointing at a missing file | `build_agent` does not raise; `current_policy()` is `None` until synced; a WARNING without the path's contents |
| `test_proxy_options_are_loopback` | `agent.proxy_options()` | `listen_host == "127.0.0.1"`, `listen_port == 8899` |
| `test_sync_loop_survives_exceptions` | fake sync whose `tick()` raises `RuntimeError("…SECRET…")` twice, then works; fake `wait` that sets `stop` after 4 calls | `tick()` called 4 times; a WARNING names `RuntimeError`; no log line contains `SECRET` |
| `test_sync_loop_waits_interval` | fake `wait` recording its arguments | every wait is `TICK_SECONDS` |
| `test_main_starts_and_stops_everything` | `main([...tmp_path...], serve_pac=fake, run_proxy=fake that returns at once)` | fake PAC server got a getter that returns `current_policy()`; the sync thread was started and has stopped; the PAC server's `shutdown()` was called; returns `0` |
| `test_main_stops_on_keyboard_interrupt` | `run_proxy` fake raises `KeyboardInterrupt` | same clean stop; returns `0` |
| change `test_main_starts_and_stops_everything` and `test_main_stops_on_keyboard_interrupt` (added Sun 15 Nov, found by the implementer) | they run the real `Sync`, whose thread may call `tick()` once and reach `http://localhost:3000` | `monkeypatch.setattr(Sync, "tick", <records calls, does nothing>)`, so no test opens a connection |
| tighten `test_sync_loop_survives_exceptions` (advisor) | it checks only WARNING lines for `SECRET` | no log line of any level contains `SECRET` |
| `test_pac_follows_the_current_policy` | `serve_pac` given a getter; the getter's policy changes (call the handler's PAC builder through a public helper, e.g. `pac.pac_for(get_policy)`, no socket) | the PAC text changes with the policy; `None` gives a PAC that returns `"DIRECT"` for every host |

**Questions asked of Evgenii (answered: recommendation taken for all five, now A51–A55):**

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q-31 | Which policy before the first sync? | (a) the contract example file (A10), path overridable with `--fallback-policy`; (b) a copy bundled inside the package; (c) none: the proxy does nothing until synced | (a) for the demo; packaging (b) goes to the backlog |
| Q-32 | The PAC must follow policy changes (new AI domains, `fail_mode`) | (a) `serve_pac` takes a getter and builds the PAC on every request; (b) restart the PAC server when the policy changes | (a): building it is microseconds, no restart logic |
| Q-33 | Where do `state.json` and `outbox.db` live, and how is the agent configured? | (a) a per-OS user data folder (mode `0700`) and command-line flags, no config file yet; (b) a config file | (a): nothing to parse or document yet |
| Q-34 | B25 (monotonic clock for scheduling) is on the T13 row, but fixing it needs `Sync` to split its clock (scheduling vs `sent_at`) | (a) leave it in the backlog; (b) add a `sync.py` change to T13 | (a): low impact (a wall-clock jump back pauses heartbeats), and T13 stays about starting things |
| Q-35 | Threads | (a) main thread runs mitmproxy's asyncio loop; the sync loop is a daemon thread; the PAC server keeps its own thread; SIGINT/SIGTERM stop all three; (b) everything in asyncio | (a): matches what each piece already is; `Sync` and `EventQueue` are thread-safe by A29 |

### T14: mask per category in `redacted_snippet`

**Files:**
- Test writer: `agent/tests/test_events.py` (add the tests below, and change the two existing tests named in the last two rows; nothing else).
- Implementer: `agent/panopticon_agent/events.py` only.

**Relies on:** A19 (replaces Q-8), A15. No change to any function's signature.

**Rule:** a table in `events.py`, category -> (visible at the start, visible at the end), counted in letters/digits: `iban` (4, 4), `credit_card` (0, 4), `afm` (0, 2), `amka` (0, 2), anything else (0, 4). A match with no more than twice that many letters/digits is masked completely. Everything else in `redacted_snippet` stays as merged (masking judged on the original text, any match hides, window, 160 cap, bad positions raise).

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_snippet_iban_keeps_first_and_last_four` | `"IBAN GR16 0110 1250 0000 0001 2300 695 ok"`, iban match | `"IBAN GR16 **** **** **** **** ***0 695 ok"` |
| `test_snippet_afm_keeps_last_two` | `"afm 123456783 ok"`, afm match | `"afm *******83 ok"` |
| `test_snippet_amka_keeps_last_two` | `"amka 01018012342 ok"`, amka match | `"amka *********42 ok"` |
| `test_snippet_card_keeps_last_four` | the card text | `"card **** **** **** 1111 exp 09/28"` (already passes) |
| `test_snippet_unknown_category_keeps_last_four` | category `api_key`, 12 letters/digits | last 4 visible (already passes) |
| `test_snippet_short_iban_shaped_match_fully_masked` | category `iban`, 16 letters/digits (= 2 x 8) | every letter/digit is `*` |
| `test_snippet_short_afm_shaped_match_fully_masked` | category `afm`, 4 digits (= 2 x 2) | all `*` |
| change `test_snippet_nine_char_match_keeps_last_four` | it uses category `afm`, which now keeps 2 | switch its category to `api_key`; expected string unchanged |
| change `test_snippet_overlapping_matches_leak_nothing` | card (0, 19) + afm (15, 24) | expected becomes `"**** **** **** *******455"` in both orders |

### T7a: `redact.py`, mask text and rewrite a body (pure)

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T7a-redact`.
**Files:** `agent/panopticon_agent/redact.py` (new), `agent/tests/test_redact.py` (new).
**Relies on:** A62 (token, replace + rescan), A70 (two body forms only), A27 (`scan()` already drops overlaps), `Match` from `dlp/__init__.py`.
**Why first:** T7b (proxy) and T9 (local scan API) both use these two functions, so they must agree on the token.

**Interface:**
```python
# panopticon_agent/redact.py  (pure, standard library only)
REDACT_TOKEN = "[REDACTED:{category}]"

class RedactFailed(Exception):
    """A matched value can't be found in the body. The message never contains the value."""

def token(category: str) -> str
    # "credit_card" -> "[REDACTED:credit_card]"

def mask_text(text: str, matches: list[Match]) -> str
    # Replace text[m.start:m.end] with token(m.category) for each match, working from
    # the end so earlier positions stay valid. Overlapping spans are merged into one
    # span, which gets the token of the match that starts first. A match outside the
    # text raises ValueError (as events._check_positions does).

def redact_body(body: str, text: str, matches: list[Match]) -> str
    # body: the decoded request body (proxy_addon.read_body). text: body_text(...) of it,
    # which the matches point into. For each match, raw = text[m.start:m.end]; the body
    # forms tried, in this order: raw, urllib.parse.quote_plus(raw) (form bodies).
    # (A70: the JSON-escaped form was dropped). Every occurrence of the first form found is
    # replaced with token(m.category). None found -> RedactFailed. No matches -> body unchanged.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_token_names_category` | `"credit_card"` | `"[REDACTED:credit_card]"` |
| `test_mask_text_replaces_each_match` | `"card 4111111111111111 mail a@example.com"` with the card and email matches from `scan()` | `"card [REDACTED:credit_card] mail [REDACTED:email]"` |
| `test_mask_text_order_of_matches_does_not_matter` | the same matches in reverse order | same result |
| `test_mask_text_without_matches_returns_text` | any text, `[]` | the text unchanged |
| `test_mask_text_overlapping_matches_leave_nothing` | hand-made card `(0, 19)` and afm `(15, 24)` over a 24-character text | no character of either span is left; one `[REDACTED:credit_card]` |
| `test_mask_text_match_outside_text_raises` | a match with `end` past `len(text)` | `ValueError` |
| `test_redact_body_json_value` | body `{"prompt": "pay 4111111111111111 now"}`, text from `body_text("application/json", body)` | `json.loads` of the result gives `"pay [REDACTED:credit_card] now"` |
| `test_redact_body_every_occurrence` | the same card twice in the body | both replaced; `4111` not in the result |
| `test_redact_body_form_encoded_value` | body `q=card+4111+1111+1111+1111`, text from `body_text("application/x-www-form-urlencoded", body)` | `"q=card+[REDACTED:credit_card]"` |
| `test_redact_body_value_not_found_raises` | JSON body with the card's **second** digit as a JSON escape: `4\u0031` followed by fourteen `1` (corrected Mon 16 Nov: escaping the first digit, `\u0034…`, leaves `4111111111111111` in the raw body) | `RedactFailed` |
| `test_redact_failed_message_has_no_value` | the case above | `"4111" not in str(exc)` and not in `repr(exc)` |
| `test_redact_body_without_matches_unchanged` | any body, `[]` | the body, unchanged |

### T7b: the proxy redacts, and tells the notifier

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T7b-proxy-redact`, **starts after T7a is merged**.
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/tests/test_proxy_addon.py` (test writer: replace `test_redact_mode_blocks_until_t7`, add the tests below; use the existing helpers `make_policy`, `request_flow`, `drain_events`).
**Relies on:** A61, A62 (replaces A44), A46, A50 (1) and (4), T7a.

**Interface (changes only):**
```python
class PanopticonAddon:
    def __init__(self, *, sync, outbox, now=time.time, fallback_policy=None,
                 notify: Callable[[str, str, list[str]], None] | None = None) -> None
    # notify(tool, action, categories) is called for every "blocked", "warned" or
    # "redacted" decision: request() and the CONNECT block (categories [] there).
    # Never for "logged". categories: sorted policy categories found. An exception
    # from notify is logged (class name only) and changes nothing: the action stands.
```

**Behaviour for `redacted` (A62):** `redact_body(body, text, matches)` with the policy's matches only (A46: other categories stay as they are). Set the body back: JSON types `req.content = new.encode("utf-8")`, others `req.text = new` (mitmproxy re-applies Content-Encoding and charset; Content-Length follows). Then rescan: `read_body` → `body_text` → `scan()`; any policy-category match left, or `RedactFailed`, or `ScanFailed` → `_scan_failed` (fail_mode decides). Otherwise pass and queue the `dlp_match` event with `action_taken: "redacted"` built from the **original** text and matches.

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_redact_mode_rewrites_json_body` | `mode: redact`, JSON POST to `claude.ai` with a card | no `flow.response`; body JSON valid; holds `[REDACTED:credit_card]`, no `4111`; one `dlp_match` event, `action_taken: "redacted"`, validates against the schema |
| `test_redact_mode_keeps_gzip` | as above, body gzip-compressed with `Content-Encoding: gzip` | header still `gzip`; `flow.request.get_content()` holds the token, no `4111` |
| `test_redact_mode_rewrites_form_body` | form body `q=card+4111+1111+1111+1111` | passes; body is `q=card+[REDACTED:credit_card]` |
| `test_redact_leaves_other_categories` | policy without `email`, body with a card and an email | card replaced, email unchanged in the body |
| `test_redact_mode_clean_body_untouched` | `mode: redact`, no match | body bytes identical; no event |
| `test_redact_not_possible_fail_closed_refuses` | `fail_mode: closed`, card written as `4111...` | 403; one `ai_access` event `blocked` |
| `test_redact_not_possible_fail_open_passes` | same with `fail_mode: open` | no `flow.response`; body unchanged; `ai_access` event with the action `decide(..., scan_failed=True)` gives |
| `test_notify_on_warn` | `mode: warn`, card | `notify` called once with `("Claude", "warned", ["credit_card"])` |
| `test_notify_on_block_and_redact` | `mode: block`, then `mode: redact`, each with a card | `("Claude", "blocked", ["credit_card"])`, then `("Claude", "redacted", ["credit_card"])` |
| `test_notify_on_connect_block` | `CONNECT chat.deepseek.com:443` | `("DeepSeek", "blocked", [])` |
| `test_no_notify_on_logged` | `mode: monitor`, card | `notify` not called |
| `test_notify_error_changes_nothing` | `mode: warn`, `notify` raises `RuntimeError` | request passes (no `flow.response`), event still queued, log has `RuntimeError` but no body text |

### T8: `tray.py`, notifications through the OS

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T8-notify`.
**Files:** `agent/panopticon_agent/tray.py`, `agent/tests/test_tray.py` (new).
**Relies on:** A61, A63. Wiring into the agent is T15.

**Interface:**
```python
# panopticon_agent/tray.py
NOTIFY_EVERY = 30.0     # seconds, per (tool, action) (A63)

def message(tool: str, action: str, categories: list[str], policy: dict | None) -> tuple[str, str]
    # (title, body). Title "Panopticon: <tool> <word>", word: blocked / warning / redacted.
    # Body: the categories (sorted, unique, joined ", "), or "<tool> is not allowed by
    # company policy." when there are none; then policy["coach_message"] if present,
    # cut to 200 characters. Never anything else.

def command_for(system: str, title: str, body: str) -> list[str] | None
    # "Darwin": ["osascript", "-e", "on run argv", "-e",
    #            "display notification (item 2 of argv) with title (item 1 of argv)",
    #            "-e", "end run", title, body]
    #   (text goes in as arguments, never inside the script: no quoting to get wrong)
    # "Linux": ["notify-send", "--app-name=Panopticon", title, body]
    # anything else: None

class Notifier:
    def __init__(self, *, system: str | None = None,        # default platform.system()
                 run: Callable[[list[str]], object] | None = None,  # default: subprocess.Popen, stdout/stderr to DEVNULL, never waited on
                 now: Callable[[], float] = time.monotonic,
                 get_policy: Callable[[], dict | None] = lambda: None) -> None
    def __call__(self, tool: str, action: str, categories: list[str]) -> None
    # Never raises. "logged" or an unsupported OS: nothing. FileNotFoundError/OSError
    # from run: one WARNING (class name only) for the life of the Notifier, then silent.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_message_warn_names_tool_and_categories` | `("ChatGPT", "warned", ["iban", "credit_card"], None)` | title `"Panopticon: ChatGPT warning"`; body starts `"credit_card, iban"` |
| `test_message_block_without_categories` | `("DeepSeek", "blocked", [], None)` | body starts `"DeepSeek is not allowed by company policy."` |
| `test_message_adds_coach_message` | example policy | body ends with the policy's `coach_message` |
| `test_message_coach_message_is_cut` | `coach_message` of 500 characters | body no longer than categories + 200 characters of it |
| `test_command_macos_passes_text_as_arguments` | `"Darwin"`, title with `"` and `\` | the exact list above; title and body are the last two items, unchanged |
| `test_command_linux` | `"Linux"` | `["notify-send", "--app-name=Panopticon", title, body]` |
| `test_command_other_os_is_none` | `"Windows"` | `None` |
| `test_notifier_runs_command` | fake `run`, `"Darwin"` | called once with `command_for(...)` |
| `test_notifier_limits_same_tool_and_action` | two calls 10 s apart, then one 31 s after the first | 2 runs in total |
| `test_notifier_other_action_not_limited` | `warned` then `blocked` for the same tool at once | 2 runs |
| `test_notifier_ignores_logged` | action `"logged"` | no run |
| `test_notifier_unsupported_os_does_nothing` | `system="Windows"` | no run, no exception |
| `test_notifier_missing_command_warns_once` | `run` raises `FileNotFoundError` on two calls 60 s apart | no exception; exactly one WARNING record |

### T9: `localscan.py`, scan API for the extension on `127.0.0.1:8897`

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T9-localscan`. Tests can start now; the code **starts after T7a is merged** (it uses `mask_text`). The shape is a draft (A68): **Evgenii confirms it with Steve.**
**Files:** `agent/panopticon_agent/localscan.py`, `agent/tests/test_localscan.py` (new).
**Relies on:** A46, A62, A67, A68, T7a (`mask_text`), T12's interface (passed in, so tests use a fake). Starting it is T15.

**Interface:**
```python
# panopticon_agent/localscan.py
LOCALSCAN_HOST = "127.0.0.1"
LOCALSCAN_PORT = 8897
MAX_TEXT_BYTES = 1 * 1024 * 1024      # ours, for a prompt
MAX_FILE_BYTES = 10 * 1024 * 1024     # same as the proxy's MAX_SCAN_BYTES

def handle(method: str, path: str, headers: Mapping[str, str], body: bytes, *,
           extension_ids: set[str], get_policy: Callable[[], dict | None],
           file_text: Callable[[bytes, str | None], "FileText"]) -> tuple[int, dict[str, str], bytes]
    # Pure: everything the HTTP handler does, minus the socket. Returns (status, headers, body).
    # Header names case-insensitive. Response bodies are JSON; errors {"error": "..."} with no content from the request.
    # Order: Origin check (403) -> path (404) -> method (405) -> policy (503) -> size (413) -> parse (400) -> scan.
    # OPTIONS from an allowed origin: 204 with Access-Control-Allow-Origin/-Methods (POST)/-Headers (Content-Type, X-File-Name).
    # Every 2xx carries Access-Control-Allow-Origin: <that origin>.
    # Counts and masking use only the policy's dlp_categories (A46).

def serve_localscan(*, extension_ids: set[str], get_policy, file_text=None) -> ThreadingHTTPServer
    # Like pac.serve_pac: ThreadingHTTPServer on (LOCALSCAN_HOST, LOCALSCAN_PORT) in a daemon
    # thread; no request logging. file_text=None -> extract.files.file_text (T12).
```

**Test list (approve before writing):** all through `handle()`; policy is the example policy; allowed id `abcdefghijklmnopabcdefghijklmnop`.

| Test | Given | Expected |
|---|---|---|
| `test_scan_returns_counts_and_masked_text` | `POST /scan` `{"text": "pay 4111111111111111"}` | 200; `{"matches": [{"category": "credit_card", "count": 1}], "masked_text": "pay [REDACTED:credit_card]"}` |
| `test_scan_only_policy_categories` | text with a card and an email (not in policy) | email not counted and left as it is in `masked_text` |
| `test_scan_clean_text` | `{"text": "hello"}` | `{"matches": [], "masked_text": "hello"}` |
| `test_origin_missing_refused` | no Origin header | 403 |
| `test_origin_other_extension_refused` | `chrome-extension://zzzz...` | 403 |
| `test_origin_web_page_refused` | `https://chatgpt.com` | 403 |
| `test_cors_header_echoes_allowed_origin` | allowed origin, `POST /scan` | `Access-Control-Allow-Origin` is that origin |
| `test_preflight_allowed` | `OPTIONS /scan` from the allowed origin | 204 with the three CORS headers |
| `test_bad_json_is_400_without_content` | body `{"text": "4111111111111111"` (cut) | 400; `4111` not in the response |
| `test_text_not_a_string_is_400` | `{"text": 5}` | 400 |
| `test_text_too_big_is_413` | body longer than `MAX_TEXT_BYTES` | 413 |
| `test_unknown_path_is_404` | `POST /other` | 404 |
| `test_get_is_405` | `GET /scan` | 405 |
| `test_no_policy_is_503` | `get_policy` returns `None` | 503 |
| `test_scan_file_uses_file_text` | `POST /scan-file`, `X-File-Name: a.pdf`; fake returns text with a card, scanned | 200; `{"matches": [{"category": "credit_card", "count": 1}], "scanned": true}`; fake got the bytes and `"a.pdf"` |
| `test_scan_file_not_scanned` | fake returns `scanned=False` | `{"matches": [], "scanned": false}` |
| `test_scan_file_too_big_is_413` | body longer than `MAX_FILE_BYTES` | 413; fake not called |
| `test_nothing_logged_has_content` | the first test with `caplog` at DEBUG | no record contains `4111` |
| `test_listens_on_loopback_8897` | constants | `LOCALSCAN_HOST == "127.0.0.1"`, `LOCALSCAN_PORT == 8897` |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T9 review and A76):** the HTTP layer gets small pure helpers so it can be tested; `handle()` is unchanged except CORS on errors.
```python
REQUEST_TIMEOUT = 10.0                       # A76
class BadRequest(Exception): ...             # -> 400, fixed message
def read_body(headers: email.message.Message, rfile: BinaryIO, limit: int) -> bytes
    # Content-Length missing and no Transfer-Encoding -> b"". Negative, non-numeric, repeated
    # Content-Length, or any Transfer-Encoding -> BadRequest. Reads at most limit + 1 bytes;
    # fewer bytes than Content-Length (and not over the limit) -> BadRequest.
def single_header(headers: email.message.Message, name: str) -> str | None
    # The value if the header appears exactly once, else None (two Origin headers = no Origin -> 403).
class LocalScanHandler(BaseHTTPRequestHandler): timeout = REQUEST_TIMEOUT   # module level
```

| Test | Given | Expected |
|---|---|---|
| `test_read_body_negative_length` | `Content-Length: -5` | `BadRequest` |
| `test_read_body_non_numeric_length` | `Content-Length: abc` | `BadRequest` |
| `test_read_body_repeated_length` | two `Content-Length` headers | `BadRequest` |
| `test_read_body_chunked` | `Transfer-Encoding: chunked` | `BadRequest` |
| `test_read_body_truncated` | `Content-Length: 10`, stream holds 4 bytes | `BadRequest` |
| `test_read_body_missing_length_is_empty` | no `Content-Length`, no `Transfer-Encoding` | `b""` |
| `test_read_body_over_limit_reads_limit_plus_one` | `Content-Length: 100`, limit 10, 100 bytes | 11 bytes returned |
| `test_two_origin_headers_count_as_none` | two `Origin` headers, the second allowed | `single_header` gives `None` |
| `test_handler_timeout_is_ten_seconds` | `LocalScanHandler.timeout` | `10` |
| `test_errors_carry_cors_for_allowed_origin` | allowed origin: bad JSON (400), too big (413), no policy (503) | each has `Access-Control-Allow-Origin` = that origin |
| `test_forbidden_has_no_cors` | other origin | 403 without `Access-Control-Allow-Origin` |

### T11a: `proc.py`, which process made a request

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T11a-proc`.
**Files:** `agent/panopticon_agent/proc.py`, `agent/tests/test_proc.py` (new). (`psutil` is added to `pyproject.toml` on the docs branch, A65; `pip install -e '.[test]'`.) Using it in the proxy is T15.
**Relies on:** A65.

**Interface:**
```python
# panopticon_agent/proc.py
PROXY_PORT = 8899

def process_for_port(port: int, *,
                     list_connections: Callable[[], Iterable[Any]] | None = None,
                     process_name: Callable[[int], str] | None = None) -> str | None
    # The name of the process whose TCP socket has local port `port` and remote port
    # PROXY_PORT on 127.0.0.1 (the client side of a connection to our proxy). Items
    # look like psutil's sconn: .laddr (ip, port), .raddr (ip, port) or (), .pid.
    # None when not found, pid is None, or psutil raises AccessDenied / NoSuchProcess /
    # ZombieProcess. Names longer than 128 characters are cut (contract maxLength).
    # Defaults: list_connections = _all_tcp_connections, process_name = psutil.Process(pid).name()

def _all_tcp_connections() -> list[Any]
    # psutil.net_connections("tcp"); on AccessDenied (macOS without root) fall back to
    # each process of psutil.process_iter() and its .net_connections("tcp") with .pid
    # taken from that process, skipping processes that refuse. (Default lister; tested
    # with psutil monkeypatched.)
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_finds_client_process` | fake connection laddr `("127.0.0.1", 50123)`, raddr `("127.0.0.1", 8899)`, pid 42; name `"Safari"` | `"Safari"` |
| `test_ignores_other_remote_port` | same local port, raddr port `443` | `None` |
| `test_no_connection_returns_none` | empty list | `None` |
| `test_pid_none_returns_none` | pid `None` | `None` |
| `test_access_denied_returns_none` | lister raises `psutil.AccessDenied` | `None` |
| `test_process_gone_returns_none` | `process_name` raises `psutil.NoSuchProcess(42)` | `None` |
| `test_long_name_is_cut` | 300-character name | 128 characters |
| `test_default_lister_falls_back_per_process` | `psutil.net_connections` monkeypatched to raise `AccessDenied`; `process_iter` gives two fake processes, one raising `AccessDenied` | connections of the other process, each with its pid |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T11a review):** psutil can raise a plain `OSError` (not only its own errors); A65 says the answer is `None`, never an exception.

| Test | Given | Expected |
|---|---|---|
| `test_os_error_returns_none` | lister raises `OSError(22, "Invalid argument")`; separately `process_name` raises it | `None` both times |
| `test_fallback_skips_process_with_os_error` | `net_connections` raises `AccessDenied`; `process_iter` gives 3 processes, the middle one's `net_connections` raises `OSError` | the other two processes' connections are kept |
| `test_listening_socket_skipped` | a connection with `raddr=()` on the same local port | `None`, no exception |

### T11b: `local_ai.py`, local AI servers open to the network

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T11b-local-ai`.
**Files:** `agent/panopticon_agent/local_ai.py`, `agent/panopticon_agent/events.py` (add `local_ai_event` only), `agent/tests/test_local_ai.py` (new). Scheduling every 5 minutes is T15.
**Relies on:** A65, architecture doc (ports, name check), contract `local_ai_exposed`.

**Interface:**
```python
# panopticon_agent/local_ai.py
# port -> (server name for the event, words of which one must be in the process identity)
# Ports from the architecture doc; process names unverified (check with a real install).
KNOWN_SERVERS: dict[int, tuple[str, tuple[str, ...]]] = {
    11434: ("Ollama", ("ollama",)),
    1234:  ("LM Studio", ("lm studio", "lmstudio", "lms")),
    1337:  ("Jan", ("jan",)),
    4891:  ("GPT4All", ("gpt4all",)),
    8000:  ("vLLM", ("vllm",)),
}

@dataclass(frozen=True)
class Listener:
    ip: str; port: int
    process: str | None      # process name, goes into the event
    identity: str            # name + command line, lowercased; used to match only, never sent or logged

@dataclass(frozen=True)
class Exposure:
    port: int; bind_address: str; server: str; process: str | None

def find_exposed(listeners: Iterable[Listener]) -> list[Exposure]
    # Known port, a word of KNOWN_SERVERS in identity, and an address that is not loopback
    # (127.0.0.0/8, ::1). Sorted by port.

def list_listeners() -> list[Listener]
    # psutil.net_connections("tcp") with status LISTEN; AccessDenied -> [] (A65).

class LocalAIWatch:
    def new_exposures(self, listeners: Iterable[Listener]) -> list[Exposure]
    # Only exposures not seen in the previous call (in memory): one event when a server
    # appears, again only after it went away and came back.

# panopticon_agent/events.py
def local_ai_event(*, agent_id: str, policy_version: int, exposure: "Exposure",
                   event_id: str | None = None, occurred_at: datetime | None = None) -> dict
    # event_type "local_ai_exposed", ai_tool = server, domain None, process = exposure.process,
    # action_taken "logged", dlp_matches [], redacted_snippet None, content_hash None,
    # local_ai {"port", "bind_address", "server"}.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_ollama_on_all_interfaces` | `Listener("0.0.0.0", 11434, "ollama", "ollama serve")` | one `Exposure(11434, "0.0.0.0", "Ollama", "ollama")` |
| `test_ipv6_any` | `"::"`, 11434 | reported with `bind_address "::"` |
| `test_lan_address` | `"192.168.1.5"`, 1234, LM Studio | reported |
| `test_loopback_not_reported` | `127.0.0.1` and `::1` on 11434 | `[]` |
| `test_django_on_8000_not_reported` | `"0.0.0.0"`, 8000, identity `"python manage.py runserver"` | `[]` |
| `test_vllm_on_8000_reported` | identity `"python -m vllm.entrypoints.openai.api_server"` | `server "vLLM"` |
| `test_other_process_on_known_port` | 11434 by `"nc -l 11434"` | `[]` |
| `test_unknown_port_ignored` | `"0.0.0.0"`, 5000, `"ollama"` | `[]` |
| `test_watch_reports_once` | same listener in two calls | first call one exposure, second `[]` |
| `test_watch_reports_again_after_gone` | present, absent, present | reported in calls 1 and 3 |
| `test_list_listeners_access_denied` | `psutil.net_connections` monkeypatched to raise `AccessDenied`, and `psutil.process_iter` to yield only processes that raise `AccessDenied` (corrected in the fix round: with the per-process fallback, stubbing only `net_connections` reads the real machine) | `[]` |
| `test_local_ai_event_validates` | an Exposure | validates against `agent-event.schema.json`; `local_ai == {"port": 11434, "bind_address": "0.0.0.0", "server": "Ollama"}` |
| `test_local_ai_event_has_no_identity` | identity with `--api-key=sk-test` | the string `sk-test` is nowhere in the event |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T11b review and A72):** on macOS without root `net_connections` is refused, so `list_listeners()` must fall back per process as `proc.py` does (A65); words match with non-letter/digit boundaries; `process` cut to 128 (A72); `Listener.identity` hidden from `repr`.

| Test | Given | Expected |
|---|---|---|
| `test_list_listeners_falls_back_per_process` | `psutil.net_connections` raises `AccessDenied`; `process_iter` gives an Ollama process with a LISTEN socket on `0.0.0.0:11434` and one process that raises `AccessDenied` | one `Listener("0.0.0.0", 11434, "ollama", ...)` |
| `test_underscore_name_matches` | identity `"ollama_serve"` on 11434, `0.0.0.0` | reported as Ollama |
| `test_process_cut_to_128` | Exposure with a 300-character process | event `process` has 128 characters and validates |
| `test_listener_repr_has_no_identity` | Listener whose identity holds `--api-key=sk-test` | `"sk-test"` not in `repr(listener)` |

### T11c: `mcp_scan.py`, MCP servers from client config files

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T11c-mcp-scan`. Sends nothing until the contract change (A64) is accepted.
**Files:** `agent/panopticon_agent/mcp_scan.py`, `agent/tests/test_mcp_scan.py` (new).
**Relies on:** A64; architecture doc, "Discovery from config files" (paths **unverified**: "confirm each path"). Project-folder search goes to the backlog.

**Interface:**
```python
# panopticon_agent/mcp_scan.py
@dataclass(frozen=True)
class McpServer:
    client: str      # "Claude Desktop", "Claude Code", "Cursor", "VS Code", "Windsurf"
    name: str        # the key in the config file
    transport: str   # "stdio" (has "command"), "http" or "sse" ("type" if given, else "http" for a "url")
    target: str      # stdio: basename of "command" ("/usr/local/bin/npx" -> "npx"); http/sse: URL host only
    # Never kept: args, env, headers, URL path or query.

def config_paths(system: str, home: Path, env: Mapping[str, str]) -> list[tuple[str, Path]]
    # Darwin: Claude Desktop ~/Library/Application Support/Claude/claude_desktop_config.json;
    # all: Claude Code ~/.claude.json, Cursor ~/.cursor/mcp.json, Windsurf ~/.codeium/windsurf/mcp_config.json;
    # VS Code user mcp.json: Darwin ~/Library/Application Support/Code/User/mcp.json,
    # Linux $XDG_CONFIG_HOME (else ~/.config)/Code/User/mcp.json. Windows: %APPDATA% for Claude Desktop and VS Code.

def parse_config(client: str, data: Any) -> list[McpServer]
    # "mcpServers" (Claude Desktop, Claude Code, Cursor, Windsurf) or "servers" (VS Code);
    # Claude Code also "projects" -> {path: {"mcpServers": ...}}. Anything not a dict is skipped.

def scan(paths: list[tuple[str, Path]]) -> list[McpServer]
    # Missing, unreadable or invalid files skipped (DEBUG log: client and exception class only).
    # Duplicates dropped; sorted by (client, name).

class McpWatch:
    def changes(self, servers: list[McpServer]) -> list[McpServer]
    # Servers new or changed since the previous call (by (client, name)).

def mcp_event(*, agent_id: str, policy_version: int, server: McpServer,
              event_id: str | None = None, occurred_at: datetime | None = None) -> dict
    # The **proposed** shape (A64): event_type "mcp_server", ai_tool = client, domain None,
    # process None, action_taken "logged", dlp_matches [], redacted_snippet None,
    # content_hash None, mcp {"client", "name", "transport", "target"}. Not validated
    # against the contract until it lands.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_claude_desktop_stdio_server` | `{"mcpServers": {"fs": {"command": "/usr/local/bin/npx", "args": ["-y", "pkg", "/Users/x/secret"], "env": {"TOKEN": "t0ken"}}}}` | `[McpServer("Claude Desktop", "fs", "stdio", "npx")]` |
| `test_args_and_env_never_kept` | the case above | `"secret"` and `"t0ken"` not in `repr()` of the result |
| `test_url_server_keeps_host_only` | `{"mcpServers": {"r": {"url": "https://mcp.example.com/sse?key=k3y"}}}` | transport `"http"`, target `"mcp.example.com"`; `"k3y"` not in `repr()` |
| `test_type_sse_kept` | `"type": "sse"` with a url | transport `"sse"` |
| `test_vscode_servers_key` | `{"servers": {"gh": {"command": "docker"}}}` as VS Code | one server, target `"docker"` |
| `test_claude_code_project_servers` | `~/.claude.json` with `mcpServers` and `projects` -> `{"/p": {"mcpServers": {...}}}` | servers from both |
| `test_malformed_entries_skipped` | `"mcpServers": []`, a server that is a string | `[]`, no exception |
| `test_invalid_json_file_skipped` | a file with `{` | skipped; other files still read |
| `test_missing_file_skipped` | path that doesn't exist | `[]` |
| `test_config_paths_macos` | `"Darwin"`, home `/h` | includes `("Claude Desktop", /h/Library/Application Support/Claude/claude_desktop_config.json)` and `("Claude Code", /h/.claude.json)` |
| `test_config_paths_linux_xdg` | `"Linux"`, `XDG_CONFIG_HOME=/x` | VS Code path `/x/Code/User/mcp.json`; no Claude Desktop |
| `test_watch_new_and_changed_once` | call 1: A; call 2: A; call 3: A with a new target, plus B | `[A]`, `[]`, `[A', B]` |
| `test_mcp_event_shape` | a server | `event_type "mcp_server"`, `mcp` has exactly the four keys, `action_taken "logged"` |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T11c review and A73):**

| Test | Given | Expected |
|---|---|---|
| `test_command_with_arguments_has_empty_target` | `"command": "uvx --token=s3cret"` | one server, transport `"stdio"`, `target ""`; `"s3cret"` not in `repr()` nor in `mcp_event` |
| `test_command_with_newline_has_empty_target` | `"command": "npx\n--secret"` | `target ""` |
| `test_watch_same_name_two_targets_stable` | Claude Code global `fs`→`npx` and project `fs`→`uvx`, same list passed twice | call 1 both, call 2 `[]` |
| `test_empty_server_name_skipped` | `{"mcpServers": {"": {"command": "npx"}}}` | `[]` |
| `test_empty_command_falls_back_to_url` | `{"command": "", "url": "https://mcp.example.com/x"}` | one server, transport `"http"`, target `"mcp.example.com"` |

### T12: `extract/files.py`, text out of files

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T12-files`.
**Files:** `agent/panopticon_agent/extract/files.py` (new), `agent/tests/test_files.py` (new). (`pypdf` is added to `pyproject.toml` on the docs branch, A66.) Test fixtures are built in the test (zip + XML written by hand; a minimal PDF with a text layer); no binary files in the repo.
**Relies on:** A66; architecture doc ("Chooses by magic bytes, not by file extension"; "10 OCR pages and 3 s per file").

**Interface:**
```python
# panopticon_agent/extract/files.py
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_UNZIPPED_BYTES = 50 * 1024 * 1024   # ours: sum of declared sizes of all entries (A75)
MAX_ZIP_ENTRIES = 2000                  # ours
OCR_SECONDS = 3.0                        # architecture doc
OCR_LANG = "eng+ell"                     # architecture doc; unverified that ell is installed

@dataclass(frozen=True)
class FileText:
    text: str
    scanned: bool        # False: nothing could be read (too big, broken, unknown, no OCR)
    kind: str            # "text", "pdf", "docx", "xlsx", "pptx", "image", "unknown"

def sniff(data: bytes) -> str
    # %PDF -> pdf; PK\x03\x04 with word/document.xml -> docx, xl/workbook.xml -> xlsx,
    # ppt/presentation.xml -> pptx, other zip -> unknown; \x89PNG, \xff\xd8\xff, RIFF....WEBP -> image;
    # valid UTF-8 without NUL bytes -> text; anything else unknown.

def file_text(data: bytes, file_name: str | None = None, *,
              ocr: Callable[[bytes], str | None] | None = None) -> FileText
    # Never raises. file_name is not used to choose the reader (magic bytes only).
    # docx: every w:t; xlsx: xl/sharedStrings.xml t elements + every sheet's v/is t values;
    # pptx: every a:t in ppt/slides/slide*.xml; joined with "\n".
    # pdf: pypdf text layer of every page; no text at all -> scanned False (page OCR is backlog).
    # image: ocr(data) (default _tesseract: `tesseract stdin stdout -l OCR_LANG`, timeout
    # OCR_SECONDS, None when the command is missing, fails or times out); None -> scanned False.
    # Never logs content; DEBUG log of kind and exception class only.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_plain_text` | UTF-8 bytes `"card 4111111111111111"` | `FileText("card 4111111111111111", True, "text")` |
| `test_json_and_csv_are_text` | JSON bytes, CSV bytes | kind `"text"`, text unchanged |
| `test_kind_from_bytes_not_name` | PDF bytes with `file_name="notes.txt"` | kind `"pdf"` |
| `test_pdf_text_layer` | minimal PDF with text `IBAN GR16 0110 1250 0000 0001 2300 695` | text contains `GR16` |
| `test_broken_pdf_not_scanned` | `b"%PDF-1.4 garbage"` | `scanned False`, kind `"pdf"` |
| `test_docx_text` | zip with `word/document.xml` holding two `w:t` runs | both runs in text |
| `test_xlsx_text_and_numbers` | shared string `"card"` and a numeric cell `4111111111111111` | both in text |
| `test_pptx_text` | `ppt/presentation.xml` + `ppt/slides/slide1.xml` with `a:t` | text found |
| `test_other_zip_not_scanned` | zip with `a.txt` only | `scanned False`, kind `"unknown"` |
| `test_zip_too_big_unzipped_not_scanned` | docx whose entries add up to more than `MAX_UNZIPPED_BYTES` (highly compressible zeros) | `scanned False`, returns in under 2 s |
| `test_zip_too_many_entries_not_scanned` | docx with `MAX_ZIP_ENTRIES + 1` entries | `scanned False` |
| `test_xml_entity_bomb_not_scanned` | `document.xml` with a nested-entity DOCTYPE | `scanned False`, returns in under 2 s |
| `test_image_with_ocr` | PNG magic bytes; `ocr` fake returns `"card 4111111111111111"` | `scanned True`, kind `"image"`, text from the fake |
| `test_image_ocr_unavailable` | `ocr` fake returns `None` | `scanned False`, kind `"image"` |
| `test_default_ocr_missing_command` | `shutil.which` / `subprocess.run` monkeypatched as missing | `scanned False`, no exception |
| `test_default_ocr_timeout` | `subprocess.run` monkeypatched to raise `TimeoutExpired` | `scanned False` |
| `test_too_big_not_scanned` | `MAX_FILE_BYTES + 1` bytes | `scanned False` |
| `test_binary_unknown` | `b"\x00\x01\x02"` | `scanned False`, kind `"unknown"` |
| `test_nothing_logged_has_content` | docx with a card, `caplog` at DEBUG | no record contains `4111` |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T12 review, A74, A75):** new constants `PDF_SECONDS = 3.0` and `MAX_TEXT_CHARS = 2_000_000`, read from the module at call time so tests can change them with `monkeypatch`.

| Test | Given | Expected |
|---|---|---|
| `test_pdf_time_budget_not_scanned` | `monkeypatch.setattr(files, "PDF_SECONDS", 0.0)`; a valid 3-page PDF with text | `scanned False`, kind `"pdf"` |
| `test_pdf_text_cap_not_scanned` | `monkeypatch.setattr(files, "MAX_TEXT_CHARS", 10)`; a PDF whose text is longer | `scanned False`, kind `"pdf"` |
| `test_too_big_file_is_not_sniffed` | `MAX_FILE_BYTES + 1` bytes; `files.sniff` monkeypatched to raise | no exception, `scanned False` |
| `test_sniff_zip_entry_cap` | a zip with `word/document.xml` plus `MAX_ZIP_ENTRIES` other entries | `sniff()` returns `"unknown"` |

### T15: wire it all into `python -m panopticon_agent`

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T15-wiring`, **starts after T7b, T8, T9, T11a, T11b, T11c and T12 are merged** (last task of the day).
**Files:** `agent/panopticon_agent/__main__.py`, `agent/panopticon_agent/proxy_addon.py` (`client_connected` / `client_disconnected` and `process` on events only), `agent/tests/test_main.py`, `agent/tests/test_proxy_addon.py` (add the tests below).
**Relies on:** A55 (threads), A61–A68, all tasks above.

**Interface (changes only):**
```python
# __main__.py
SCAN_EVERY = 300.0     # local AI + MCP, architecture doc ("every 5 min")
# Config gains extension_ids: tuple[str, ...]   (--extension-id, repeatable, A67)
def scanner_tick(*, sync, outbox, local_watch, mcp_watch, list_listeners, mcp_paths) -> None
    # Never raises (exception class logged). local_ai: one local_ai_event per new exposure,
    # queued only when registered (agent_id and policy known), as proxy_addon does (A42).
    # MCP: changes logged as "<client>: <n> MCP servers" (count only); no event until A64 lands.
# build_agent: addon gets notify=tray.Notifier(get_policy=agent.current_policy).
# main(): starts serve_localscan(...) only when extension_ids is not empty; starts a daemon
#   thread running scanner_tick every SCAN_EVERY (first run at start); stops both on exit.

# proxy_addon.py
class PanopticonAddon:
    def __init__(..., process_for_port: Callable[[int], str | None] | None = None)
    def client_connected(self, client) -> None   # look up client.peername[1] once per connection
    def client_disconnected(self, client) -> None  # forget it
    # Events from a flow carry that process name, or None.
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_extension_id_flag_repeatable` | `--extension-id a --extension-id b` | `extension_ids == ("a", "b")` |
| `test_localscan_not_started_without_ids` | no flag; `serve_localscan` monkeypatched | not called |
| `test_localscan_started_with_ids` | one id | called once with `extension_ids={"<id>"}` |
| `test_addon_gets_notifier` | `build_agent(config)` | `addon` was given a `tray.Notifier` |
| `test_scanner_tick_queues_local_ai_events` | registered fake sync, one exposure | one `local_ai_exposed` event in the outbox, valid against the schema |
| `test_scanner_tick_skips_when_not_registered` | `agent_id None` | no event, no exception |
| `test_scanner_tick_mcp_logs_count_only` | two MCP servers with names `secret-a`, `secret-b` | no event; log has `2`, not `secret-a` |
| `test_scanner_tick_survives_errors` | `list_listeners` raises `RuntimeError` | no exception; MCP part still runs |
| `test_event_carries_process_name` | `process_for_port` fake returns `"Safari"`; `client_connected`, then a warn-mode request with a card | the `dlp_match` event has `process: "Safari"` |
| `test_process_unknown_is_null` | fake returns `None` | `process: null` |
| `test_process_lookup_error_is_null` | fake raises | `process: null`; request handled as usual |


### T16: contract draft, `mcp_server` event and `person_name` / `phone` (advisor)

**Status:** drafted by the advisor on branch `contract/mcp-and-pii` (A84). Needs Evgenii's PR and Dimitris's server change before the agent sends either.
**Files:** `contract/schemas/common.schema.json`, `contract/schemas/agent-event.schema.json`, `contract/examples/`, `contract/README.md` (changes table). Checked with `python contract/validate.py`.

### T17: OCR of scanned PDF pages, and a hard PDF timeout

**Status:** test list waiting for approval (Mon 16 Nov). Branch `agent/T17-pdf-ocr`.
**Files:** `agent/panopticon_agent/extract/files.py`, `agent/tests/test_files.py`, `agent/pyproject.toml` (add `pypdfium2`, A79).
**Relies on:** A66, A74, A79, A81. Closes B53.

**Interface (changes only):**
```python
PDF_OCR_PAGES = 10          # A81 / architecture doc
PDF_OCR_SECONDS = 10.0      # A81
PDF_RENDER_DPI = 200        # A81
def _pdf(data: bytes, ocr) -> FileText
    # Pages with no text from pypdf are rendered with pypdfium2 at PDF_RENDER_DPI to PNG
    # bytes and passed to ocr(); at most PDF_OCR_PAGES; text-only PDFs keep PDF_SECONDS (A74),
    # PDFs needing OCR get PDF_OCR_SECONDS. Over a budget -> scanned False.
def _run_in_worker(fn, args, seconds: float) -> object
    # Runs fn(*args) in a separate process (multiprocessing "spawn" context) and kills it
    # after `seconds`; raises _NotScanned on timeout or a crash in the worker. Used for the
    # whole PDF extraction so one heavy page can't stall the caller (B53).
```
The `ocr` passed to the worker must be picklable: the default `_tesseract` is a module-level function; tests pass module-level fakes.

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_scanned_pdf_page_is_ocred` | a PDF page with an image only and no text (built with pypdfium2 or a hand-written PDF); `ocr` fake returns `"card 4111111111111111"` | `scanned True`, text holds the card, the fake got PNG bytes (`\x89PNG`) |
| `test_text_pages_are_not_ocred` | a text-layer PDF; `ocr` fake that records calls | `ocr` never called |
| `test_ocr_page_limit` | 12 image-only pages, fake `ocr` | `ocr` called 10 times; `scanned False` |
| `test_no_ocr_available_pdf_not_scanned` | image-only PDF, `ocr` returns `None` | `scanned False`, kind `"pdf"` |
| `test_worker_timeout_kills` | `_run_in_worker` with a module-level function that sleeps 5 s, budget 0.5 s | raises within 2 s |
| `test_worker_returns_result` | `_run_in_worker` with a function returning `"ok"` | `"ok"` |
| `test_worker_crash_not_scanned` | function that raises `RuntimeError` | raises `_NotScanned`, message has no input content |
| `test_heavy_single_page_pdf_bounded` | `PDF_SECONDS` monkeypatched to 0.5; a 1-page PDF whose `/Contents` repeats one stream 200 times | `file_text` returns `scanned False` in under 3 s |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T17 review, A89):**

| Test | Given | Expected |
|---|---|---|
| `test_worker_does_not_print_pdf_content` | a PDF whose `/Resources` is the string `SECRET_4111111111111111` (pypdf warns about it); `capfd` | `"SECRET"` not in captured stdout/stderr |
| `test_timeout_kills_worker_children` | module-level fake `ocr` that starts `python -c "import time; time.sleep(5)"` and writes its pid to a file; `PDF_OCR_SECONDS` 2.0 (corrected Mon 16 Nov: 0.5 s is shorter than starting the two spawn workers, ~0.8 s, so the child never started) | after `file_text` returns, that pid is gone within 1 s |
| `test_huge_page_render_is_capped` | an image-only page of 14400 x 14400 pt; fake `ocr` records the PNG size | width x height <= `MAX_RENDER_PIXELS` |
| `test_no_ocr_worker_when_budget_spent` | `PDF_OCR_SECONDS` monkeypatched to the time the text pass takes (e.g. 0); count `_run_in_worker` calls | 1 call, `scanned False` |

### T18: Presidio tier 2, `dlp/tier2.py`

**Status:** test list waiting for approval (Mon 16 Nov). Branch `agent/T18-presidio`.
**Files:** `agent/panopticon_agent/dlp/tier2.py` (new), `agent/tests/test_tier2.py` (new), `agent/pyproject.toml` (add `presidio-analyzer`, `spacy`; the two model wheels go in a `tier2` extra with their URLs, A79). Wiring into the proxy and `:8897` is T22.
**Relies on:** A46, A79, A80.

**Interface:**
```python
# panopticon_agent/dlp/tier2.py
ENTITIES = {"PERSON": "person_name", "PHONE_NUMBER": "phone"}   # A80
SCORE_MIN = {"PERSON": 0.6, "PHONE_NUMBER": 0.4}               # A86 (per entity)
MAX_PROXY_TEXT = 64 * 1024                                      # A80: proxy bodies above this skip tier 2
GREEK = re.compile("[Ͱ-Ͽἀ-῿]")

class Tier2:
    def __init__(self, analyzer=None) -> None
        # analyzer=None -> build presidio AnalyzerEngine with an NlpEngineProvider for
        # en_core_web_sm ("en") and el_core_news_sm ("el"). Any failure -> self.ready False,
        # one WARNING with the exception class only (A80: tier 1 alone then).
    ready: bool
    def scan(self, text: str) -> list[Match]
        # "en" always, "el" too when GREEK finds a letter; entities ENTITIES, score >= SCORE_MIN[entity];
        # Match(category, value=text[start:end], start, end); overlapping results: keep the
        # higher score, then the longer; sorted by start. Not ready -> []. Never raises (logs class only).
```

**Test list (approve before writing):** fakes for the analyzer, except the two `real_` tests (skipped when the models aren't installed).

| Test | Given | Expected |
|---|---|---|
| `test_person_maps_to_person_name` | fake analyzer returns PERSON (0, 10, 0.85) | `[Match("person_name", text[0:10], 0, 10)]` |
| `test_phone_maps_to_phone` | fake returns PHONE_NUMBER | category `"phone"` |
| `test_low_score_dropped` | PERSON with score 0.5 (below 0.6) | `[]` |
| `test_phone_kept_at_base_score` | PHONE_NUMBER with score 0.4 (A86) | one `phone` match |
| `test_other_entities_ignored` | LOCATION, EMAIL_ADDRESS | `[]` |
| `test_greek_text_also_runs_el` | text with Greek letters; fake records languages | called with `"en"` and `"el"` |
| `test_latin_text_runs_en_only` | ASCII text | only `"en"` |
| `test_overlap_keeps_higher_score` | two PERSON results over the same span, 0.7 and 0.9 | one match (the 0.9 span) |
| `test_analyzer_error_returns_empty` | fake raises `RuntimeError("John Smith")` | `[]`; log has `RuntimeError`, not `John` |
| `test_not_ready_returns_empty` | analyzer factory raises at init | `ready False`, `scan()` → `[]`, one WARNING |
| `test_real_english_name_and_phone` | real engine: `"Call John Smith on +1 212 555 0100"` | categories include `person_name` and `phone` |
| `test_real_greek_name` | real engine: `"Ο Γιώργος Παπαδόπουλος έστειλε"` | `person_name` found (unverified accuracy of the small model: if it fails, report, don't change the row) |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T18 review, A87):** fakes except the `real_` row.

| Test | Given | Expected |
|---|---|---|
| `test_bare_digit_run_not_phone` | fake PHONE_NUMBER 0.4 over `1731767440` in `{"t": 1731767440}` | `[]` |
| `test_plus_prefixed_phone_kept` | fake PHONE over `+30 210 6543210` | one `phone` |
| `test_separated_phone_kept` | fake PHONE over `210-654-3210` | one `phone` |
| `test_context_word_phone_kept` | `tel 2106543210`, fake PHONE over the digits | one `phone` |
| `test_greek_context_word_phone_kept` | `τηλ. 2106543210`, fake PHONE over the digits | one `phone` |
| `test_real_greek_landline` | real engine: `Τηλ: 210 1234567` | a `phone` match |
| `test_mostly_greek_skips_english` | Greek-only text; fake records languages | only `"el"` |
| `test_long_text_is_chunked` | 1,200,000 characters, a name near the end; fake records each text length and returns a PERSON in the last chunk | every analyzed text ≤ 500 KB; the Match offset points at the name in the full text |
| `test_presidio_logger_held_at_warning` | `Tier2(analyzer=fake)` | `logging.getLogger("presidio-analyzer").level >= logging.WARNING` |
| `test_bad_positions_dropped` | fake results with start -1, start == end, end > len(text) | `[]` |
| `test_partial_overlap_keeps_both` | PERSON (0, 10, 0.7) and PHONE (5, 12, 0.9, with a `+` at 5) | both kept |

### T19: MCP project folders and the final `mcp_server` event

**Status:** test list waiting for approval (Mon 16 Nov). Branch `agent/T19-mcp-folders`.
**Files:** `agent/panopticon_agent/mcp_scan.py`, `agent/tests/test_mcp_scan.py`. Sending the events (`--send-mcp-events`) and `--code-dir` are wired in T22.
**Relies on:** A64, A73, A83, A84 (the schema on branch `contract/mcp-and-pii`).

**Interface (changes only):**
```python
DEFAULT_CODE_DIRS = ("code", "workspace", "projects", "src", "dev", "Developer")   # under home, A83
PROJECT_FILES = ((".mcp.json", "Claude Code"), (".cursor/mcp.json", "Cursor"), (".vscode/mcp.json", "VS Code"))
MAX_DEPTH = 3; MAX_FOLDERS = 2000; SKIP = {".git", "node_modules", ".venv"}        # + any name starting with "."
def project_config_paths(roots: list[Path]) -> list[tuple[str, Path]]
    # Walk each root to MAX_DEPTH (root = depth 0), skipping SKIP and hidden folders, never
    # following symlinks, stopping after MAX_FOLDERS folders in total; return (client, file) for
    # every PROJECT_FILES entry that exists. Unreadable folders skipped.
def default_code_dirs(home: Path) -> list[Path]   # those of DEFAULT_CODE_DIRS that exist
# mcp_event: shape exactly as contract/schemas/agent-event.schema.json on branch contract/mcp-and-pii
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_finds_project_files` | `tmp/code/app/.mcp.json`, `tmp/code/web/.cursor/mcp.json`, `tmp/code/x/.vscode/mcp.json` | three `(client, path)` pairs with the right clients |
| `test_depth_limit` | `.mcp.json` at depth 4 | not found |
| `test_skips_node_modules_git_venv_hidden` | `.mcp.json` inside `node_modules/`, `.git/`, `.venv/`, `.cache/` | none found |
| `test_does_not_follow_symlinks` | a symlinked folder pointing outside the root | not walked |
| `test_folder_cap` | 2,100 folders, the file in the last one | stops; at most `MAX_FOLDERS` folders visited (count via a monkeypatched counter or by the result) |
| `test_default_code_dirs_only_existing` | home with `code/` and `src/` only | `[home/code, home/src]` |
| `test_project_servers_parsed` | `.mcp.json` with one stdio server | `scan()` on the found paths returns it with client `"Claude Code"` |
| `test_mcp_event_validates_against_contract` | load the schema from the contract draft (path in the test, skip if the file lacks `mcp_server`) | `mcp_event(...)` validates |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T19 review, A88):**

| Test | Given | Expected |
|---|---|---|
| `test_mcp_event_cuts_long_name` | server name of 300 characters | event `mcp.name` has 128 characters and validates |
| `test_mcp_event_cuts_long_target` | target of 300 characters | `mcp.target` has 253 characters and validates |

### T20: tray icon (`pystray`) and the scan-failed message

**Status:** test list waiting for approval (Mon 16 Nov). Branch `agent/T20-tray-icon`.
**Files:** `agent/panopticon_agent/tray.py`, `agent/tests/test_tray.py`, `agent/pyproject.toml` (add `pystray`, `Pillow`, A79). Moving mitmproxy to a thread is T22.
**Relies on:** A63, A77, A82.

**Interface (changes only):**
```python
def message(tool, action, categories, policy, *, reason: str | None = None) -> tuple[str, str]
    # reason "unscanned": body "<tool>: the request could not be scanned." (A82; T7b review)
class TrayIcon:
    def __init__(self, *, on_quit: Callable[[], None], status: Callable[[], str],
                 backend=None) -> None
        # backend=None -> pystray (imported lazily). Icon image drawn with Pillow (a 64x64
        # circle; no files). Menu: status() text (disabled item), last action (disabled), Quit.
    def record(self, tool: str, action: str, categories: list[str]) -> None
        # last action text "<tool>: <action>, <cats>" (never a value); menu refreshed
    def run(self) -> bool
        # blocks on the main thread; returns False at once if the backend can't start
        # (ImportError, no display) so the caller runs headless (A82). Never raises.
    def stop(self) -> None
# Notifier gains reason passthrough: __call__(tool, action, categories, reason=None)
```

**Test list (approve before writing):** fake backend, never a real icon.

| Test | Given | Expected |
|---|---|---|
| `test_message_unscanned_reason` | `("Claude", "blocked", [], None, reason="unscanned")` | body starts `"Claude: the request could not be scanned."`, no "not allowed" |
| `test_notifier_passes_reason` | `Notifier(...)("Claude", "blocked", [], reason="unscanned")` with fake run | the command's body has "could not be scanned" |
| `test_tray_menu_has_status_last_and_quit` | fake backend | menu texts: status(), "No action yet", "Quit" |
| `test_tray_record_updates_last_action` | `record("Claude", "blocked", ["credit_card"])` | menu shows `"Claude: blocked, credit_card"` |
| `test_tray_quit_calls_on_quit` | click Quit on the fake | `on_quit` called once, backend stopped |
| `test_tray_run_without_backend_returns_false` | backend factory raises `ImportError` | `run()` returns `False`, no exception |
| `test_tray_icon_image_is_drawn` | default image | a Pillow image 64x64, no file read |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T20 review, A90):** fake backend only.

| Test | Given | Expected |
|---|---|---|
| `test_tray_quit_twice_calls_on_quit_once` | Quit clicked twice | `on_quit` called once |
| `test_tray_stop_before_run_builds_no_icon` | `stop()` then `run()` | `run()` returns `True`; the fake backend built no Icon |
| `test_tray_icon_dropped_after_run` | `run()` returns; then `record(...)` | no `update_menu` call on the old icon |
| `test_unscanned_notice_has_no_coach_message` | `message(..., policy=example, reason="unscanned")` | body is only `"<tool>: the request could not be scanned."` |
| `test_rate_limit_keys_on_reason` | `blocked` then `blocked` with `reason="unscanned"` for the same tool within 30 s | 2 runs |

### T21: redacted images, `extract/image_redact.py`

**Status:** test list waiting for approval (Mon 16 Nov). Branch `agent/T21-image-redact`.
**Files:** `agent/panopticon_agent/extract/image_redact.py` (new), `agent/tests/test_image_redact.py` (new). Returning it from `/scan-file` is T22.
**Relies on:** A62, A79, A85.

**Interface:**
```python
@dataclass(frozen=True)
class Word:
    text: str; left: int; top: int; width: int; height: int
def ocr_words(data: bytes) -> list[Word] | None
    # `tesseract stdin stdout -l eng+ell tsv` (timeout 3 s), rows with conf >= 0 and non-empty
    # text; None when tesseract is missing, fails or times out. Never logs text.
def words_text(words: list[Word]) -> tuple[str, list[tuple[int, int]]]
    # words joined with single spaces, plus each word's (start, end) in that text
def redact_image(data: bytes, words: list[Word], matches: list[Match]) -> bytes | None
    # every word whose span overlaps a match is painted black (box padded 2 px); PNG bytes;
    # None when no word overlaps or the image can't be opened (Pillow). Never raises.
```

**Test list (approve before writing):** images made with Pillow in the test; `ocr_words` tested with `subprocess.run` / `shutil.which` monkeypatched.

| Test | Given | Expected |
|---|---|---|
| `test_words_text_offsets` | words "card", "4111111111111111" | text `"card 4111111111111111"`, spans `[(0,4),(5,21)]` |
| `test_redact_paints_matched_word_black` | white 200x50 PNG, word box (60,10,100,20), match over it | returned PNG: pixels inside the box are black, a pixel outside is white |
| `test_redact_card_split_over_words` | words "4111", "1111", "1111", "1111", one match over all four | all four boxes black |
| `test_redact_nothing_matched_returns_none` | match on no word | `None` |
| `test_redact_bad_image_returns_none` | `b"not an image"` | `None`, no exception |
| `test_ocr_words_parses_tsv` | fake `subprocess.run` returning a small TSV (header + 3 rows, one with conf -1) | 2 `Word`s with the right boxes |
| `test_ocr_words_missing_tesseract` | `shutil.which` returns `None` | `None` |
| `test_ocr_words_timeout` | `subprocess.run` raises `TimeoutExpired` | `None` |


### T22a: tier 2 and redacted images in the proxy and `:8897`

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T22a-scan-wiring`, after T17 and T18 are merged.
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/localscan.py`, `agent/panopticon_agent/extract/image_redact.py`, their tests.
**Relies on:** A46, A62, A80, A85, A86, A87; T18 (`Tier2`), T21 (`ocr_words`, `redact_image`); leftovers from the T9, T21 reviews.

**Interface (changes only):**
```python
# proxy_addon.py
PanopticonAddon(..., tier2: Tier2 | None = None)
    # after tier 1, when tier2 is ready: tier 2 on the last PROXY_TIER2_TAIL = 8 * 1024 characters of text
    # (A91), offsets shifted back to the full text: matches += those
    # (then the usual A46 filter by policy categories, decide, redact, events)
# localscan.py
handle(..., tier2: Tier2 | None = None, redact_image_fn=None)
    # /scan: tier 1 + tier 2 (any length; Tier2 chunks); /scan-file: same on the file text, and for kind
    # "image" with policy matches: {"redacted_image": base64 PNG or null} (A85)
    # T9 review: a Content-Length longer than 4300 digits -> 400 (not a ValueError);
    # the Origin is checked before the body is read (no body read for a refused origin)
# image_redact.py (T21 review): transparent images composited onto white before painting;
#   a bad word box (negative size, huge numbers) is skipped, not the whole image; conf "nan"/"inf" rows dropped
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_proxy_tier2_adds_matches` | warn policy listing `person_name`; fake Tier2 returning a person over "John Smith" | `dlp_match` event counts `person_name`; notify called with it |
| `test_proxy_tier2_scans_only_the_tail` | 20 KB of text, a name in the last 1 KB; fake Tier2 records the text it got and returns the name | it got at most 8 KB; the event's match points at the name in the full text (A91) |
| `test_proxy_tier2_category_not_in_policy_ignored` | policy without `person_name` | no event (A46) |
| `test_scan_includes_tier2` | `/scan` with a fake Tier2 match on `phone`, policy lists `phone` | count and `[REDACTED:phone]` in `masked_text` |
| `test_scan_file_image_returns_redacted_image` | `/scan-file` PNG; fake `file_text` (kind image, text with a card) and fake `redact_image_fn` returning PNG bytes | `redacted_image` is that PNG in base64 |
| `test_scan_file_image_without_matches_has_null_image` | image, no matches | `redacted_image` is `null` |
| `test_huge_content_length_is_400` | `Content-Length` of 5,000 digits | `BadRequest` (400) |
| `test_refused_origin_reads_no_body` | other Origin, `Content-Length: 10` | 403; the stream was not read |
| `test_transparent_image_background_white` | RGBA PNG with a transparent background | an unpainted pixel of the output is white, not black |
| `test_bad_word_box_skipped` | one good word box over a match, one with negative width | output PNG returned; the good box is black |
| `test_nan_confidence_row_dropped` | TSV with conf `nan` | that row is not a `Word` |

**Fix round (approved by Evgenii, Mon 16 Nov; from the T22a review, A93):** adds `agent/panopticon_agent/events.py` (VISIBLE_ENDS only) and `tests/test_events.py` to the card's files.

| Test | Given | Expected |
|---|---|---|
| `test_proxy_tier2_bad_offsets_ignored` | warn mode; fake Tier2 returns Matches at (-5, 2), (0, 10_000), (3, 3) | request passes (no `flow.response`), no 403, no tier-2 category in the event |
| `test_scan_tier2_bad_offsets_ignored` | `/scan` with the same fake | 200; `masked_text` unchanged by those matches |
| `test_proxy_tier2_scan_returning_none_ignored` | fake `scan()` returns `None` | request handled as tier 1 alone |
| `test_tier2_ready_raising_ignored` | fake whose `ready` property raises; proxy request and `/scan` | proxy passes as tier 1; `/scan` 200 |
| `test_tier2_error_mid_iteration_ignored` | fake `scan()` returns a generator that yields one Match then raises | proxy passes as tier 1 alone (the partial result is dropped) |
| `test_person_name_snippet_fully_masked` | `redacted_snippet("Hi John Smith", [Match("person_name", ..., 3, 13)])` | no letter of "John Smith" in the snippet; `phone` keeps only its last 2 digits |

### T22b: tray on the main thread, Presidio load, flags

**Status:** test list approved by Evgenii (Mon 16 Nov). Branch `agent/T22b-main-wiring`, after T17 and T18 are merged.
**Files:** `agent/panopticon_agent/__main__.py`, `agent/panopticon_agent/tray.py` (the start race only), their tests.
**Relies on:** A55 (changed by A82), A80, A82, A83, A84; leftovers from the T15 and T20 reviews.

**Interface (changes only):**
```python
# __main__.py
# Config gains code_dirs (--code-dir, repeatable; default mcp_scan.default_code_dirs(home)) and
# send_mcp_events (--send-mcp-events, default off, A84).
# --extension-id with an empty value is refused at parse time (T15 review).
# build_agent: Tier2() loaded once, passed to the addon and to serve_localscan (A80).
# scanner_tick: mcp paths = config_paths(...) + project_config_paths(code_dirs); with send_mcp_events
#   one mcp_event per change when registered (A42), else count-only logs as today.
# main(): mitmproxy's loop runs in a "panopticon-proxy" thread; the main thread runs TrayIcon.run();
#   TrayIcon(on_quit=stop everything, status=registered/waiting); if run() returns False -> wait on
#   the proxy thread as before (headless). Quit, SIGINT and SIGTERM stop proxy, sync, scanner, PAC,
#   local scan (A82). If serve_localscan fails at start, the PAC server is shut down too (T15 review).
# tray.py (T20 review): icon.run(setup=...) marks the icon running, so a stop() during start is not lost.
# A92: run_proxy(agent) sets agent.stop_proxy when mitmproxy is built; main(..., make_tray=tray.TrayIcon);
#   test_main.py autouse fixture = headless fake tray; T22a merged first.
```

**Test list (approve before writing):** no real tray, proxy or servers; fakes as in `test_main.py`.

| Test | Given | Expected |
|---|---|---|
| `test_code_dir_flag_repeatable` | `--code-dir /a --code-dir /b` | `code_dirs == (Path("/a"), Path("/b"))` |
| `test_code_dirs_default` | no flag; home with `code/` | `code_dirs` from `default_code_dirs` |
| `test_send_mcp_events_flag` | `--send-mcp-events` | `send_mcp_events is True`; default `False` |
| `test_empty_extension_id_refused` | `--extension-id ""` | `SystemExit` (argparse error) |
| `test_scanner_tick_sends_mcp_events_when_enabled` | registered; `send_mcp_events=True`; one MCP change | one `mcp_server` event, valid against the contract |
| `test_scanner_tick_no_mcp_events_by_default` | `send_mcp_events=False` | no event; count logged |
| `test_build_agent_loads_tier2_once` | `Tier2` monkeypatched to count | built once; the addon and the local scan API get the same object |
| `test_main_runs_tray_on_main_thread` | fake TrayIcon whose `run()` records the thread and returns at once; fake proxy | `run()` called on the main thread; proxy ran in another thread |
| `test_main_headless_when_tray_cannot_start` | fake TrayIcon `run()` returns `False` | `main()` waits for the proxy thread and returns normally |
| `test_quit_stops_everything` | fake TrayIcon calls `on_quit` | proxy shutdown, sync and scanner stop events set, PAC and local scan servers shut down |
| `test_localscan_start_failure_stops_pac` | `serve_localscan` raises `OSError` | PAC server `shutdown()` called; `main()` exits non-zero |
| `test_tray_stop_during_start_not_lost` | fake pystray whose `stop()` is a no-op until `setup` ran; `stop()` from another thread right after `run()` starts | `run()` returns within 2 s |


### T23: tier 2 on each extracted string, not on the joined text

**Status:** card drafted by the advisor, Mon 16 Nov, from the smoke run. **Approved by Evgenii, Mon 16 Nov (A113).** Branch `agent/T23-tier2-per-piece`. The tray and shutdown leftovers of the T22b review moved to T31 (they still need the live run).
**Files:** `agent/panopticon_agent/extract/body.py`, `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/__main__.py` (two log lines), `agent/tests/test_body_text.py`, `agent/tests/test_proxy_addon.py`, `agent/tests/test_main.py`. `localscan.py` is not touched: `/scan` gets one text from the extension, not a body.
**Relies on:** A62 (redact, then scan again), A80, A91 (tier 2 on the last 8 KB in the proxy, `PROXY_TIER2_TAIL`), A93 (a tier-2 fault never changes the action), A48 (the JSON walk).

**What is wrong (smoke run, reproduced offline):** `body_text` joins the JSON strings with `\n` and tier 2 reads the joined text, so the model sees `user\nSummarise the Q3 marketing plan…`:
- "Summarise the Q3 marketing plan in three bullets." → `person_name` = "Summarise" (a false warning). Alone, the sentence gives nothing.
- "Please call Maria Papadopoulou on +30 694 123 4567 about her loan." → the phone only. Alone, the sentence gives the name and the phone.
- In `redact` mode the second prompt is blocked: the phone is replaced, the re-scan now finds the name, "match left after redaction", and `fail_mode: closed` answers "could not be scanned".

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | What does tier 2 read? | Each extracted string on its own. `body.py` gets `body_pieces(content_type, body) -> list[str]`; `body_text` stays and is exactly `"\n".join(body_pieces(...))`, so tier 1, the snippet, the hash and redaction are unchanged. The proxy runs tier 2 per piece and shifts each match by the piece's offset in the joined text. |
| 2 | Which pieces? | Only pieces that contain whitespace between two non-space characters (a sentence, "Maria Papadopoulou"). A single token (`user`, a model name, a UUID) is skipped: it is where the false names came from, and it keeps the cost down on bodies with dozens of short fields. Trade-off: a surname alone in its own field is not found. |
| 3 | A91's 8 KB limit (`PROXY_TIER2_TAIL`) | Kept, counted from the end: pieces are taken from the last one backwards until 8 KB of piece text has been read (the `\n` joiners are not counted); a piece that crosses the limit is read from its tail. (The card first said 64 KB, the advisor's mistake: that was A80's old figure, which A91 replaced. Caught by the test writer.) |
| 4 | The re-scan after redaction finds something new | Tier 2 depends on the words around a name, so replacing one value can still uncover another. Redact what the re-scan found too and scan once more; only if policy matches are left after that second pass does `fail_mode` apply. The event counts every match redacted in either pass. |
| 5 | Logging | One line at start: "tier 2 ready" or "tier 2 not ready: tier 1 only" (it was silently off in the main venv). The `presidio-analyzer` logger goes to ERROR: its 15 start-up warnings and the per-scan "Entity CARDINAL is not mapped" line bury our own. |

**Interface:**
```python
# extract/body.py
def body_pieces(content_type: str, body: str) -> list[str]     # body_text(...) == "\n".join(body_pieces(...))
# proxy_addon.py
def tier2_piece_matches(pieces: list[str], tier2: Tier2 | None) -> list[Match]   # offsets in the joined text; replaces tier2_tail_matches
def scan_pieces(pieces: list[str], tier2: Tier2 | None) -> list[Match]           # tier 1 on the joined text + tier 2 per piece; replaces scan_text
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_body_pieces_json_strings_in_order` | chat JSON with `role` and `content` | `["user", "<content>"]` |
| `test_body_text_is_the_joined_pieces` | every body already used in `test_body_text.py` (JSON, nested JSON in a string, form, not JSON, too deep) | `body_text(...) == "\n".join(body_pieces(...))` |
| `test_body_pieces_plain_text_is_one_piece` | `text/plain` body; invalid JSON | one piece: the body |
| `test_tier2_runs_per_piece` | fake Tier2 recording its inputs; pieces `["user", "call Maria Papadopoulou now"]` | called once, with the second piece only, never with a text containing `"user\n"` |
| `test_tier2_skips_single_tokens` | pieces `["user", "gpt-4o", "3f2a…uuid", "  x  "]` | Tier2 never called |
| `test_tier2_match_offsets_are_in_the_joined_text` | fake Tier2 returning a match at (5, 23) in piece 2 | the `Match` has `start`/`end` shifted by the length of piece 1 plus 1; `joined[start:end]` is the value |
| `test_tier2_tail_limit_counts_from_the_end` | three pieces of 5 KB each | the last piece whole, the last 3 KB of the middle one, nothing of the first; offsets still right |
| `test_tier2_fault_in_one_piece_keeps_the_others` | fake Tier2 raising on piece 1, one match in piece 2 | that match returned, nothing raised (A93) |
| `test_request_scans_per_piece` | a flow with the "Summarise…" chat body; fake Tier2 that reports a person only when its text starts with `user\n` | action `logged`, no event |
| `test_redact_second_pass_takes_a_new_match` | `redact` mode; fake Tier2 that reports the phone first and the name only once the phone is replaced | upstream body has both tokens; action `redacted`; the event counts `phone` and `person_name` |
| `test_redact_still_fails_after_the_second_pass` | fake Tier2 that reports a new match on every scan; `fail_mode: closed` | blocked as "could not be scanned" after exactly two redaction passes |
| `test_redact_tier1_path_unchanged` | card + IBAN in `redact` mode, no Tier2 | one pass, same body and event as today |
| `test_start_logs_tier2_state` | `build_agent` with a ready fake Tier2; with a not-ready one | one INFO line each, saying which |
| `test_presidio_logger_is_quiet` | after `build_agent` | `logging.getLogger("presidio-analyzer").level` is ERROR |

**Smoke-run record.** From the advisor's smoke run on Mon 16 Nov (real agent, stub server and echo upstream on loopback, `curl -x`; no OS setting changed) and the T22b review.

**Found in the smoke run (reproduced offline):**
- Tier 2 gives different answers inside a chat JSON body than on the sentence alone. `body_text` joins the JSON strings with `\n`, so Presidio sees `user\nSummarise the Q3 marketing plan…` and reports `person_name` = "Summarise" (a false warning); `user\nPlease call Maria Papadopoulou on +30 694 123 4567…` gives the phone only, the name is missed.
- In `redact` mode that second prompt is blocked: the phone is replaced, the re-scan (A62) now finds the name, "match left after redaction", and `fail_mode: closed` refuses the request with "could not be scanned". Likely fix: run tier 2 on each extracted string, not on the joined text. Needs a decision.
- The main `agent/.venv` had no `presidio-analyzer` / `spacy`: tier 2 was silently off. Installed with `pip install -e '.[tier2,test]'`. A start-up log line saying "tier 2 ready / not ready" would have shown it.
- Presidio logs about 15 warnings at start and one per scan (`Entity CARDINAL is not mapped…`); they bury the agent's own lines.
- A plain-HTTP request to an AI host gives no `ai_access` event (only `CONNECT` does). Harmless for real AI sites.

**Worked:** register, heartbeat, policy pull on the next heartbeat (three mode changes), warn / redact / block / monitor on JSON and form bodies, block at `CONNECT`, a decrypted TLS POST blocked, `fail_mode` both ways, `X-Panopticon-Ext` stripped, the local scan API and its origin check, 15 events valid against the contract, SIGINT → exit 0 in 0.2 s with all ports closed.

**Not checked:** whether the tray icon and the notices appeared (nothing is logged), so SIGINT under pystray is still open; the MCP and local-AI scans (no events, no log lines); a real browser through the PAC file.

**From the T22b review:** tray "last action" wiring, macOS Ctrl+C under pystray, start race and cleanup gaps.

### T24: MCP allow-list and secret flag (the server's two +20s)

**Status:** card drafted by the advisor, Mon 16 Nov, after Dimitris's note (`docs/SERVER_CHANGES_2026-11-16.md`, "Still open for MCP scoring"). **Approved by Evgenii, Mon 16 Nov (A94–A98).** Two parts: the contract change (advisor drafts, Dimitris reviews, as T16), then the agent.
**Files:** contract: `contract/schemas/policy.schema.json`, `contract/schemas/agent-event.schema.json`, `contract/examples/policy-effective.json`, `contract/examples/agent-event.mcp-server.json`, `contract/README.md`. Agent: `agent/panopticon_agent/mcp_scan.py`, `agent/panopticon_agent/sync.py` (`_valid_policy`), `agent/panopticon_agent/__main__.py` (pass the list to the scan; flag default), their tests.
**Relies on:** A64, A73 (four fields only, nothing from `args`/`env` kept), A84, A88; architecture doc, "MCP servers" and the scoring table (base 10, +20 not allowed, +20 secret in config).

**Decisions (A94–A98, in table order):**

| # | Question | Proposal |
|---|---|---|
| 1 | Who decides "not allowed"? | The agent. The doc's list holds package names, and the package is in `args`, which never leaves the laptop (A73). The agent has the policy and the whole config file, so it sends two booleans and the server only adds points. |
| 2 | Contract | Policy (`effective`, `record`, create and update requests): optional `allowed_mcp_servers`, a list of strings (1–253 characters). Missing or `null` = the company keeps no list. `mcp`: optional `allowed` (boolean) and `has_secret` (boolean). Server: +20 when `allowed` is `false`, +20 when `has_secret` is `true`; a missing field adds nothing, so today's agents keep working. |
| 3 | When does a server match the list? | Compared in lower case, trimmed, exact: the entry equals the server's name (its key in the config file), or its URL host (http/sse), or its package (stdio). Package = the first argument that doesn't start with `-`, with a trailing `@version` removed (`@scope/pkg@1.2` → `@scope/pkg`), read only when the command is `npx`, `bunx`, `uvx` or `pipx`. The package is used for this comparison and then dropped. No list in the policy: `allowed` is left out. |
| 4 | What counts as a secret? | `has_secret` is true when (a) tier 1 `scan()` finds an `api_key` in any `env` value, `headers` value, argument or the URL; or (b) an `env` or `headers` key contains `TOKEN`, `KEY`, `SECRET`, `PASSWORD`, `PASSWD` or `AUTHORIZATION` (any case) and its value is a non-empty string that is not a reference (`${VAR}`, `$VAR`, `%VAR%`); or (c) the URL has a password (`user:pass@`). Only the boolean is kept. |
| 5 | `--send-mcp-events` | The server accepts the events since Mon 16 Nov. Make sending the default and add `--no-mcp-events`; keep `--send-mcp-events` accepted so old command lines still start. |

**Out of scope (backlog):** the tray note naming a server that isn't allowed (`warn`), refusing a remote server's host at `CONNECT` (`block`), sending the package name.

**Interface (changes only):**
```python
# mcp_scan.py
@dataclass(frozen=True)
class McpServer:                      # + two fields, both part of equality, so McpWatch
    client: str; name: str; transport: str; target: str    # reports a server again when one flips
    allowed: bool | None = None       # None: the policy has no list
    has_secret: bool = False
def parse_config(client: str, data: Any, allowed: list[str] | None = None) -> list[McpServer]
def scan(paths: list[tuple[str, Path]], allowed: list[str] | None = None) -> list[McpServer]
def mcp_event(...) -> dict            # "mcp" gains "has_secret" always, "allowed" unless None
# sync.py: _valid_policy refuses a policy whose allowed_mcp_servers is present and not null or a list of strings
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_contract_examples_validate` | the changed schemas and examples | `python contract/validate.py` passes; an `mcp` with `allowed: "yes"` fails |
| `test_no_list_leaves_allowed_none` | `allowed=None`, any server | `allowed is None`; the event has no `allowed` key and validates |
| `test_allowed_by_name` | list `["filesystem"]`, server key `"Filesystem"` | `allowed is True` |
| `test_allowed_by_package` | list `["@modelcontextprotocol/server-filesystem"]`; `npx -y @modelcontextprotocol/server-filesystem@1.2.0 /home/x` | `True` |
| `test_allowed_by_host` | list `["mcp.acme.gr"]`; url `https://mcp.acme.gr/sse?key=1` | `True` |
| `test_not_allowed` | list `["github"]`; a stdio server `postgres` running `uvx mcp-server-postgres` | `False` |
| `test_empty_list_allows_nothing` | list `[]` | `False` |
| `test_package_only_for_known_runners` | list `["evil"]`; command `python`, args `["evil"]` | `False` |
| `test_subdomain_is_not_a_match` | list `["acme.gr"]`; url host `mcp.acme.gr` | `False` |
| `test_secret_by_env_key_name` | `env: {"GITHUB_TOKEN": "abc123"}` | `has_secret is True` |
| `test_env_reference_is_not_a_secret` | `env: {"GITHUB_TOKEN": "${GITHUB_TOKEN}"}`, also `$X` and `%X%` | `False` |
| `test_secret_by_known_key_format_in_args` | args with a value `scan()` reports as `api_key` | `True` |
| `test_secret_in_authorization_header` | `headers: {"Authorization": "Bearer abc"}` | `True` |
| `test_secret_in_url_password` | `https://user:pw@host/` | `True`; target is still the host only |
| `test_plain_env_is_not_a_secret` | `env: {"LOG_LEVEL": "debug", "KEY": ""}` | `False` |
| `test_nothing_secret_is_kept_or_logged` | a config with a token; `repr()` of the server, the event and `caplog` | the token, the package and the arguments appear nowhere |
| `test_watch_reports_a_flip` | same server, second scan with `has_secret` changed; then with `allowed` changed | reported both times |
| `test_event_has_flags_and_validates` | `allowed=False, has_secret=True` | `mcp.allowed is False`, `mcp.has_secret is True`; validates |
| `test_policy_with_bad_allowed_list_refused` | policy with `allowed_mcp_servers: "x"`; with `[1]` | `_valid_policy` is `False`; `null`, missing and `["a"]` pass |
| `test_scanner_tick_passes_policy_list` | policy with a list; one config file | the event's `allowed` follows the list |
| `test_mcp_events_on_by_default` | no flag; `--no-mcp-events`; `--send-mcp-events` | `True`; `False`; `True` |

Five older tests were brought in line with the card by the test writer (`2c1a6ec`, `f49a9be`, `cf74801`): they pinned the four `mcp` keys, the old flag default, or the word "secret" in a repr.

**Fix round (approved by Evgenii, Mon 16 Nov; A110–A112, from the code report):**

| Test | Given | Expected |
|---|---|---|
| `test_watch_same_key_different_flags_reported_once` | two servers with the same client, name and target, one with `has_secret=True`, one `False`; `changes()` called twice with the same list | both reported the first time, none the second |
| `test_watch_flip_still_reported` | then one of them changes `allowed` | that one is reported |
| `test_allowed_by_package_pipx_run` | list `["mcp-server-git"]`; command `pipx`, args `["run", "mcp-server-git"]` | `allowed is True`; with `npx` and args `["run", "x"]` the package is `run` (only pipx skips it) |
| `test_vscode_style_references_are_not_secrets` | `env: {"API_TOKEN": "${env:API_TOKEN}"}`, `{"API_KEY": "${input:key}"}`; `headers: {"Authorization": "Bearer ${TOKEN}"}`, `"Bearer ${env:TOKEN}"`, `"Basic $CREDS"` | `has_secret is False` each time |
| `test_scheme_word_with_a_literal_is_a_secret` | `headers: {"Authorization": "Bearer abc123"}`; `"Bearer ${X}abc"` | `True` both times |

### T25: demo services in Compose (`mock-ai`, `agent-headless`, `traffic-gen`)

**Status:** card drafted by the advisor, Mon 16 Nov, after Dimitris's question ("Will agent-headless and traffic-gen be in compose by Wednesday?"). **Approved by Evgenii, Mon 16 Nov (A99–A103).** Branch `agent/T25-demo-services`. Due Wed 18 Nov (build plan).
**Files:** `demo/mock-ai/` (new), `demo/traffic-gen/` (new), `agent/Dockerfile` (new), `docker-compose.yaml` (three services, two volumes), `agent/panopticon_agent/__main__.py` (one flag), tests all in `agent/tests/` (`test_main.py`, new `test_demo_mock_ai.py`, `test_demo_traffic_gen.py`, `test_demo_compose.py`; the demo modules are loaded by file path), so one pytest run covers them.
**Relies on:** A2 (loopback ports), A41, A82 (no display → headless already); architecture doc, "Docker Compose" and interface rows 13–14.

**What it gives:** after `docker compose up`, one real agent (`demo-linux-01`) registers, heartbeats and sends events made by the real proxy and DLP code, so the dashboard's live feed moves. It keeps **one** sensor online. The seeded laptops still go offline after about 90 s: nothing in this card holds their tokens. That part is Dimitris's (for example the seed job refreshing `last_seen`); to be said to him.

**Decisions (A99–A103, in table order):**

| # | Question | Proposal |
|---|---|---|
| 1 | How does traffic-gen reach the proxy if it listens on `127.0.0.1` only (A2)? | `network_mode: "service:agent-headless"` for traffic-gen: both share one network namespace, so `127.0.0.1:8899` works and A2 stays. Unverified under podman; the fallback is a `--proxy-host` flag used only in the image. |
| 2 | mitmproxy refuses mock-ai's self-signed certificate | New flag `--upstream-ca FILE` → mitmproxy option `ssl_verify_upstream_trusted_ca` (name checked in the venv's `options.py`). Never `ssl_insecure`. |
| 3 | Certificates | mock-ai makes its certificate with `openssl` at first start into a volume `demo-certs`; the agent reads it through `--upstream-ca`. The agent's `~/.mitmproxy` is a second volume, `demo-mitm-ca`; traffic-gen trusts `mitmproxy-ca-cert.pem` from it. |
| 4 | The policy must list mock-ai | The server builds `ai_tool_domains` from its catalog, so the catalog needs a tool "Mock AI" with domain `mock-ai` (fits the contract's domain pattern). **Ask Dimitris.** |
| 5 | Scope for Wednesday | Text prompts only. Screenshots, scanned PDFs, DOCX, the tenant switch, the demo chat page on :3100 and the image's Tesseract and spaCy models come after (the image runs tier 1 alone at first). |

**Cannot be checked on Evgenii's Mac:** no Docker or podman is installed. The Python parts are tested with pytest; the Compose file is checked by `scripts/fresh-clone-check.sh` on Dimitris's podman and on the clean Docker VM on Thursday.

**Interface:**
```python
# agent __main__.py
#   --upstream-ca FILE   extra CA for the AI server's certificate (demo only); Config.upstream_ca: Path | None
#   Agent.proxy_options() adds "ssl_verify_upstream_trusted_ca": str(path) when set

# demo/mock-ai/server.py   (standard library only)
def reply(method: str, path: str, body: bytes) -> tuple[int, dict]   # POST /v1/chat -> 200 canned text; else 404. Logs sizes only.

# demo/traffic-gen/gen.py  (standard library only)
def load_prompts(path: Path) -> list[dict]                  # prompts.jsonl: {"text": str, "expect": [category, ...]}
def outcome(status: int, expect: list[str], mode: str) -> str   # "tp" | "fp" | "tn" | "fn": was a labelled prompt stopped or changed when it should be
def metrics(outcomes: list[str]) -> dict                    # precision, recall, counts; no division by zero
def run_once(prompts, send, mode) -> dict                   # send(text) -> status is injected; tests pass a fake
```

**Compose (sketch):** `mock-ai` (python:3.12-slim, TLS on 443, volume `demo-certs`); `agent-headless` (build `./agent`, `hostname: demo-linux-01`, `--server http://server:8080 --upstream-ca /certs/mock-ai.pem --data-dir /data`, volumes `demo-certs:ro`, `demo-mitm-ca`, depends on `server` and `mock-ai`); `traffic-gen` (python:3.12-slim, `network_mode: "service:agent-headless"`, volume `demo-mitm-ca:ro`, one prompt every few seconds). No profiles, so a plain `up` starts them.

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_upstream_ca_flag` | `--upstream-ca /certs/x.pem`; no flag | `Config.upstream_ca` is that path; `None` |
| `test_proxy_options_with_upstream_ca` | config with the flag | `proxy_options()` has `ssl_verify_upstream_trusted_ca`; without the flag the key is absent and the two A2 values are unchanged |
| `test_proxy_options_never_insecure` | either case | no `ssl_insecure` key |
| `test_mock_ai_chat_reply` | `POST /v1/chat` with a JSON body | 200, a canned reply |
| `test_mock_ai_unknown_path` | `GET /x` | 404 |
| `test_mock_ai_logs_size_only` | a body holding a card number; captured log | the number is not in the log |
| `test_prompts_file_loads_and_is_labelled` | `demo/traffic-gen/prompts.jsonl` | every row has `text` and `expect`; every category is in the contract's `dlp_category`; at least 5 clean rows and one row per tier-1 category |
| `test_prompts_use_published_test_values_only` | the same file | every card, IBAN, ΑΦΜ and ΑΜΚΑ in it is one of the published test values in `dev/test-chat/README.md` |
| `test_outcome_block_mode` | status 403 / 200 with and without `expect` | `tp`, `fn`, `fp`, `tn` |
| `test_metrics` | 3 tp, 1 fp, 1 fn, 5 tn | precision 0.75, recall 0.75 |
| `test_metrics_no_positives` | only `tn` | precision and recall `None`, no exception |
| `test_run_once_uses_injected_send` | fake `send` | one call per prompt, in order; nothing real is opened |
| `test_compose_has_demo_services` | `docker-compose.yaml` parsed as YAML | the three services exist, none has `profiles`, traffic-gen has the shared network mode, agent-headless has the hostname |

**Fix round (approved by Evgenii, Mon 16 Nov; A104–A106 from the code report, plus what the review finds):**

| Test | Given | Expected |
|---|---|---|
| `test_compose_agent_data_on_volume` | `docker-compose.yaml` | agent-headless mounts the named volume `demo-agent-data` at `/data`, the volume is declared at the top level, and `--data-dir /data` is in its command (A106) |

Review (Antigravity, Hydrogen, Mon 16 Nov): **approve with leftovers** (`.worktrees/T25-review.md`). Added to the same fix round, **approved by Evgenii, Mon 16 Nov**:

| Test | Given | Expected |
|---|---|---|
| `test_outcome_other_status_is_error` | `outcome(502, ["credit_card"], "block")`, `outcome(502, [], "block")`, also 404 and 500 | `"error"` each time: only 403 (stopped) and 200 (passed) are judged |
| `test_run_once_counts_error_outcomes` | fake `send` returning 502 for one labelled and one clean prompt | both under `errors`; `tp`, `fp`, `tn`, `fn` unchanged, precision and recall not affected |
| `test_send_survives_bad_response` | `send_through_proxy` with a fake opener whose `open()` raises `http.client.BadStatusLine`, then `IncompleteRead` | returns `None` (counted as an error by `run_once`); nothing raised |
| `test_empty_upstream_ca_refused` | `--upstream-ca ""` | `SystemExit` (argparse error), like `--extension-id ""` |

Not in the fix round (backlog): the fixed temp-file name and folder mode in `ensure_certificate`; a recreated mock-ai needs an agent-headless restart (A104) and a recreated agent-headless needs traffic-gen recreated (shared namespace): for the README's demo notes.

### T26: `enroll_code` at register (D3)

**Status:** card drafted by the advisor, Mon 16 Nov. **Approved by Evgenii, Mon 16 Nov (A108).** Branch `agent/T26-enroll-code`, started from the proposal. Dimitris pushed a proposal branch, `agent/d3-enroll-code` (`8f87b33`): code, three tests and `agent/docs/PROPOSAL-d3-enroll-code.md`. His own note says it skipped the loop: no card, and one agent wrote both tests and code. This card puts it through the loop: Evgenii approves the list, a different model reviews the branch, then merge.
**Files:** `agent/panopticon_agent/sync.py`, `agent/panopticon_agent/__main__.py`, `agent/tests/test_sync.py`, `agent/tests/test_main.py`; for the demo, `docker-compose.yaml` (one line on agent-headless).
**Relies on:** contract `register-request.schema.json` (`enroll_code`, optional string, 1–128, on `main`); D3 (server answers 401 without the code when `ENROLL_CODE` is set, 429 after 5 wrong codes from one IP); A36, A40 (register retry every 30 s).

**Decisions (A108):**

| # | Question | Proposal |
|---|---|---|
| 1 | Where does the agent get the code? | The environment variable `PANOPTICON_ENROLL_CODE`, as on the branch. Not a flag: a flag shows in `ps` and in shell history. A config file can come later with the installer. |
| 2 | A wrong or missing code | Unchanged behaviour: register fails, retry every 30 s, status code logged, the code never logged. No tray note in this card (backlog). |
| 3 | Demo | agent-headless gets `PANOPTICON_ENROLL_CODE: ${ENROLL_CODE:-}` in Compose, so setting `ENROLL_CODE` in `.env` keeps the demo agent registering. Goes in after T25 merges. |

**Interface (as on the branch):**
```python
class Sync:
    def __init__(self, ..., enroll_code: str | None = None)   # "" counts as not set
# _register(): body["enroll_code"] = code, only when set
# build_agent(): Sync(..., enroll_code=os.environ.get("PANOPTICON_ENROLL_CODE"))
```

**Test list (approve before the review; the first three are on the branch):**

| Test | Given | Expected |
|---|---|---|
| `test_register_sends_enroll_code_when_set` | `Sync(enroll_code="demo-enroll-code")` | the register body has it and validates against the contract |
| `test_register_without_enroll_code_leaves_it_out` | no code | no `enroll_code` key |
| `test_enroll_code_never_logged` | register answered 401 | the code is not in the log |
| `test_empty_enroll_code_counts_as_unset` | `enroll_code=""` | no `enroll_code` key (an empty string would fail the contract's `minLength`) |
| `test_enroll_code_not_in_state_file` | register succeeds with a code | `state.json` does not contain the code |
| `test_build_agent_reads_enroll_code_from_env` | `PANOPTICON_ENROLL_CODE` set with monkeypatch; unset | `Sync` gets that value; `None` |
| `test_compose_passes_enroll_code_to_agent` | `docker-compose.yaml` | agent-headless's environment has `PANOPTICON_ENROLL_CODE` taken from `ENROLL_CODE` |

### T27: the agent imports without the repo around it (B38, first half)

**Status:** approved by Evgenii, Mon 16 Nov (A109). Branch `agent/T27-import-outside-repo`. Dimitris met the same crash on his podman run and added a read-only mount of `contract/examples` to agent-headless as a workaround; with that mount the full demo passes (`server/TODO.md`: `demo-linux-01` online, traffic-gen 5 tp / 6 tn / 0 fp / 0 fn). The mount stays until he removes it: it also gives the demo agent a fallback policy before its first sync. Found while reading the backlog after T25 merged: the agent-headless image installs the package with `pip install .`, and `proxy_addon.py` ends with `addons = [_dev_addon()]`, which reads `contract/examples/policy-effective.json` **at import**. In the image that file is not there, so `python -m panopticon_agent` dies with `FileNotFoundError` before any flag is read. Reproduced without Docker: a copy of `panopticon_agent/` in an empty folder, `import panopticon_agent.__main__` → `FileNotFoundError` (the T25 tests and both reviews missed it: every test runs inside the repo).
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/dev_addon.py` (new), `agent/tests/test_proxy_addon.py`, `agent/tests/test_main.py`, and the places that name the `mitmdump -s` dev run (`agent/AGENTS.md`, docstrings).
**Relies on:** A10, A51 (a missing fallback file means no policy until the first sync; `load_fallback_policy` already logs and returns `None`), A41 (the `mitmdump -s` dev run), B38.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | Where does the `mitmdump -s` dev entry go? | A new small module `dev_addon.py` holding `addons = [...]` and `_dev_addon()`. `proxy_addon.py` reads no file at import. The dev command becomes `mitmdump -s panopticon_agent/dev_addon.py`. Plainer than catching the error at import or a lazy module attribute. |
| 2 | In the image there is no fallback policy file | Nothing new: A51 already says no file → no policy until the first sync, with one warning. The demo agent gets its policy from the server seconds after start. Shipping a policy inside the package (the second half of B38) stays in the backlog. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_package_imports_outside_the_repo` | the `panopticon_agent` folder copied to `tmp_path` (nothing else), `python -c "import panopticon_agent.__main__, panopticon_agent.proxy_addon"` run as a subprocess with that folder first on the path | exit code 0 |
| `test_proxy_addon_reads_no_file_at_import` | `proxy_addon` module | it has no `addons` attribute |
| `test_dev_addon_has_one_addon_with_the_example_policy` | `panopticon_agent.dev_addon` imported inside the repo | `addons` is a list of one `PanopticonAddon` whose fallback policy equals the contract example |
| `test_main_outside_the_repo_has_no_fallback_policy` | `load_fallback_policy(<a path that does not exist>)` | `None`, one warning naming only the exception class (exists today; kept as the guard for decision 2) |

### T28: separators inside numbers (B9)

**Status:** card drafted by the advisor, Mon 16 Nov. **Approved by Evgenii, Mon 16 Nov (A114).**
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`, `agent/tests/test_dlp.py`. `validators.py` is not touched: it already gets values without separators.
**Relies on:** A13 (`Match` keeps the raw position and the normalised value), A16, A17, A20, A21 (IBAN boundaries), A27 (overlaps); B9. The extension's `dlp.js` must follow (Steve): same rules on both sides.

**What is missed today:** `123 456 783` (ΑΦΜ), `010180-12342` (ΑΜΚΑ), an IBAN with a non-breaking space, a tab, an en dash, double spaces or a space after the country code (`GR 16 …`), full-width digits, a zero-width character inside a number.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | A normalised copy of the text, or wider candidate patterns? | Wider patterns, as the card pattern already does (`[ -]?` between digits). No second text, so `start`/`end` stay positions in the scanned text and redaction, the snippet and the hash need no change. A normalised copy would need a position map back for every match. |
| 2 | Which separators? | Between two characters of a card or IBAN: one or two of space, non-breaking space (U+00A0), narrow no-break space (U+202F), tab, `-`, en dash (U+2013), `.`; and zero-width characters (U+200B, U+200C, U+200D, U+FEFF) in any number. **Not** a line break: the proxy joins separate JSON fields with `\n`, and two numbers from two fields must not become one. |
| 3 | ΑΦΜ and ΑΜΚΑ | Only the usual groupings: ΑΦΜ as 9 digits or 3-3-3; ΑΜΚΑ as 11 digits or 6-5 (date, then the rest). Any-separator-anywhere would turn many phone-like or id-like groups into candidates for a check that 1 in 11 random numbers passes. |
| 4 | Full-width digits and letters | Mapped one to one to ASCII before the patterns run (U+FF10–U+FF19, U+FF21–U+FF3A, U+FF41–U+FF5A). One character stays one character, so positions don't move. Full NFKC is not used: it can change the length. |
| 5 | An IBAN glued to capital letters on its left (`IBANGR16…`) | Unchanged (A20, A21): the boundary rule stays. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_afm_grouped_3_3_3` | `ΑΦΜ 123 456 783`; also with `-` and `.` | one `afm`, value `123456783`, span covers the grouped text |
| `test_afm_other_groupings_not_matched` | `12 34 56 78 3`, `1234 56783` | no `afm` |
| `test_amka_date_dash_rest` | `010180-12342`-shaped valid ΑΜΚΑ (the published test value regrouped 6-5), also with a space | one `amka`, value 11 digits |
| `test_iban_nbsp_tab_en_dash` | the test IBAN with U+00A0, with tabs, with en dashes between groups | one `iban` each, value without separators |
| `test_iban_double_space_and_space_after_country` | `GR16  0110 …`, `GR 16 0110 …` | one `iban` each |
| `test_card_nbsp_and_dots` | `4111 1111 1111 1111` with U+00A0; `4111.1111.1111.1111` | one `credit_card` each |
| `test_zero_width_inside_a_number` | card, IBAN, ΑΦΜ with U+200B after the 4th character | found, value clean |
| `test_fullwidth_digits` | card and ΑΦΜ in full-width digits | found; `start`/`end` are the positions in the given text |
| `test_line_break_does_not_join_numbers` | `4111 1111\n1111 1111`; two 9-digit halves of nothing | no `credit_card`; nothing invented across the break |
| `test_three_separators_do_not_match` | `4111   1111 1111 1111` (three spaces) | no `credit_card` |
| `test_positions_are_raw_positions` | text with a separated IBAN in the middle | `text[m.start:m.end]` is exactly the IBAN as typed, separators included |
| `test_redact_separated_value` | `redact_body` on a JSON body holding `GR16 0110 …` with non-breaking spaces | the whole typed IBAN replaced by one token |
| `test_look_alikes_still_rejected` | every look-alike already in `test_scan.py` / `test_dlp.py` (wrong check digit, phone numbers, order numbers) | unchanged: not matched |
| `test_published_values_unchanged` | the four published test values as written in `dev/test-chat/README.md` | same matches, values and spans as before |

Code `cd0ff2f` (Claude Code, Opus 5.5), 532 passed. Review (Antigravity, Hydrogen, Mon 16 Nov): **changes needed** (`.worktrees/T28-review.md`). Measured on 73 realistic sentences and table rows: 24 cards that `main` finds are missed and 2 come out corrupted (`Card 4111111111111111. 42 items.` → value `411111111111111142`, snippet shows `11. 42`), because `.`, tab and two-character separators like `. ` let a card candidate run into the number next to it (`1. <card>`, `<card>. 123`, `v2024.<card>`, TSV columns). Also: a zero-width character next to a digit defeats the digit boundary (`123456783\u200b000` is an ΑΦΜ); 3-3-3 accepts mixed separators and slices of longer grouped numbers (IPs, dotted prices): 12 new ΑΦΜ false alarms in 230 ordinary numbers. Linear time and positions are fine.

**Fix round (approved by Evgenii, Tue 17 Nov; A117, narrowing A114):**

| # | Rule | Why |
|---|---|---|
| 1 | Between two digits of a card: exactly one of space, U+00A0, U+202F, `-`, en dash (mixing them allowed, as `main` allowed space and dash), **or** `.` only when every separator in that card is `.`. No tab, no two separators in a row, for cards. IBAN unchanged. | Stops a card joining the number before or after it on `.`, `. ` and tab, while `4111.1111.1111.1111` and `4111 1111-1111 1111` still match |
| 2 | A zero-width character next to a digit counts as part of the number for the boundary checks (card, IBAN, ΑΦΜ, ΑΜΚΑ) | `123456783\u200b000` is one longer number, not an ΑΦΜ |
| 3 | Grouped ΑΦΜ (3-3-3) needs the same separator twice; grouped ΑΦΜ and ΑΜΚΑ (6-5) are not matched when that separator and a digit continue on either side | `123 456-783`, `10.123.456.783`, an IP: not an ΑΦΜ. Plain 9 and 11 digits keep today's rule (T29 deals with them) |

| Test | Given | Expected |
|---|---|---|
| `test_card_cases_from_the_t28_review` | the 26 inputs listed in `.worktrees/T28-review.md`, section 2, "Where `main` found the value and the branch did not" (copied into the test as a table) | exactly one `credit_card` each, value `4111111111111111`, and `text[start:end]` is the card as typed |
| `test_card_dotted_only_when_all_dots` | `4111.1111.1111.1111`; `4111.1111 1111 1111` | a card; no card |
| `test_card_space_and_dash_may_mix` | `4111-1111 1111-1111` | a card (as on `main`) |
| `test_card_tab_and_double_separators_not_joined` | `4111\t1111\t1111\t1111`; `4111  1111  1111  1111` | no card |
| `test_zero_width_next_to_a_digit_extends_the_number` | `ref 123456783\u200b000`, `1\u200b123456783`, `4111111111111111\u200b12345` | no `afm`, no `credit_card` |
| `test_grouped_afm_needs_the_same_separator` | `ΑΦΜ 123 456 783`, `ΑΦΜ 123-456-783`; `ΑΦΜ 123 456-783`, `ΑΦΜ 123.456 783` | an `afm` for the first two; none for the last two |
| `test_grouped_afm_inside_a_longer_group_not_matched` | `10.123.456.783`, `00 123 456 783`, `123 456 783 001`, `118.115.158.117`; and `ΑΦΜ 123 456 783, τηλ 210 1234567` | no `afm` for the first four; one for the last |
| `test_grouped_amka_inside_a_longer_group_not_matched` | `150385-00003-12`; `ΑΜΚΑ 150385-00003.` | no `amka`; one `amka` |
| `test_snippet_of_a_card_before_a_number` | `events` snippet for `Card 4111111111111111. 42 items.` | the whole card masked, `. 42 items.` unchanged |

### T29: fewer false ΑΦΜ and ΑΜΚΑ alarms (B8, B10)

**Status:** card drafted by the advisor, Mon 16 Nov. **Approved by Evgenii, Mon 16 Nov (A115).** After T28 (same file).
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`.
**Relies on:** A6, A16; B8, B10. The extension's `dlp.js` must follow (Steve).

**What is wrong:** about 1 in 11 nine-digit numbers passes the ΑΦΜ check and about 1 in 27 eleven-digit numbers passes ΑΜΚΑ, so order numbers, ids and decimals (`37.123456783`) raise alarms.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | Decimals and longer numbers | A candidate is dropped when a digit followed by `.` or `,` comes right before it, or `.`/`,` plus a digit right after it (`37.123456783`, `123456783,50`). Always on. |
| 2 | Context words | An ΑΦΜ or ΑΜΚΑ counts only with one of its words near it: within 40 characters before or 20 after, in the same extracted text. ΑΦΜ: `ΑΦΜ`, `Α.Φ.Μ.`, `AFM`, `VAT`, `TIN`, `tax id`, `tax number`, `φορολογικ…`. ΑΜΚΑ: `ΑΜΚΑ`, `Α.Μ.Κ.Α.`, `AMKA`, `social security`, `κοινωνικής ασφάλισης`. Case and Greek accents ignored. Trade-off, and it is a real one: a bare column of ΑΦΜ in a pasted table with the header far above is no longer found. The alternative (keep bare numbers, accept the noise) keeps recall and the false alarms. |
| 3 | Cards and IBANs | Unchanged: their checks are strong enough (Luhn plus length and prefix; mod 97). |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_afm_with_word_before` | `ΑΦΜ 123456783`, `AFM: 123456783`, `VAT no 123456783`, `α.φ.μ. 123456783` | one `afm` each |
| `test_afm_with_word_after` | `123456783 (ΑΦΜ)` | one `afm` |
| `test_bare_valid_afm_not_matched` | `order 123456783 shipped` | no `afm` |
| `test_afm_word_too_far` | the word 60 characters before the number | no `afm` |
| `test_afm_decimal_not_matched` | `ΑΦΜ 37.123456783`, `ΑΦΜ 123456783,50` | no `afm` |
| `test_amka_with_word` | `ΑΜΚΑ 15038500003`, `AMKA 15038500003` | one `amka` each |
| `test_bare_valid_amka_not_matched` | `ref 15038500003` | no `amka` |
| `test_word_of_the_other_category_does_not_count` | `ΑΜΚΑ 123456783` (a valid ΑΦΜ next to the ΑΜΚΑ word) | no `afm` |
| `test_word_must_be_a_word` | `SAFMODE 123456783`, `vatican 123456783` | no `afm` |
| `test_accents_and_case_ignored` | `αφμ`, `Αφμ`, `ΑΦΜ` with a tonos variant | found |
| `test_card_and_iban_need_no_word` | a bare test card and a bare test IBAN | found as today |
| `test_traffic_gen_prompts_still_labelled_right` | `demo/traffic-gen/prompts.jsonl` | `scan()` on every row still gives exactly its `expect` categories (rows may need a context word added: then the implementer says which, and the test writer does not edit the file) |

### T30: only AI hosts are decrypted (`allow_hosts`, B3)

**Status:** card drafted by the advisor, Mon 16 Nov. **Approved by Evgenii, Mon 16 Nov (A116).**
**Files:** `agent/panopticon_agent/__main__.py`, `agent/panopticon_agent/proxy_addon.py` (one pure function), `agent/tests/test_main.py`, `agent/tests/test_proxy_hosts.py`.
**Relies on:** A1, A4, A8, A41, A47, A92; B3. mitmproxy's `allow_hosts` ("Opposite of --ignore-hosts", `options.py:93`; applied in `addons/next_layer.py`): a host that matches none of the patterns is passed through as a plain tunnel, not decrypted.

**Why:** the PAC file sends only AI domains to the proxy, but anything that reaches it another way (a tool with `HTTPS_PROXY` set, a mistake) is decrypted today even though the addon then ignores it. With `allow_hosts` built from the same policy list, such traffic is never opened.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | The patterns | One per policy domain, anchored, the host itself and its subdomains, any port: `^(.+\.)?chatgpt\.com(:\d+)?$` (domain escaped; same rule as `match_host`, A8). |
| 2 | No policy yet, or an empty domain list | `allow_hosts` gets one pattern that matches nothing, so nothing is decrypted until a policy exists. (An empty list means "decrypt everything" to mitmproxy: the opposite of what we want.) |
| 3 | A new policy | The sync loop notices a changed policy version and asks the proxy thread to update the option (`loop.call_soon_threadsafe`, the same way `stop_proxy` works, A92). Until then the old list applies: at most one heartbeat. |
| 4 | Blocked tools | Their domains are in `ai_tool_domains`, so they stay in the list and are still refused at `CONNECT` (A4). The implementer checks in the mitmproxy source that the `http_connect` hook runs before the allow-list decision, and writes down what it found. |
| 5 | `--upstream-ca` demo | No change: mock-ai is a policy domain. |

**Interface:**
```python
# proxy_addon.py
NO_HOST_PATTERN = r"^$"                       # matches no host name (a CONNECT target is never empty)
def allow_patterns(policy: dict | None) -> list[str]
# __main__.py: Agent.proxy_options() includes "allow_hosts": allow_patterns(current policy);
#              Agent.set_allow_hosts (set by run_proxy, like stop_proxy); run_sync_loop calls it when the policy version changes
```

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_allow_patterns_match_domain_and_subdomains` | example policy | for every policy domain `d`: the patterns match `d`, `api.d`, `d:443`; none matches `notd`, `d.evil.com`, `evild` |
| `test_allow_patterns_escape_dots` | domain `chatgpt.com` | `chatgptxcom` is not matched |
| `test_allow_patterns_ignore_case_and_trailing_dot_domains` | policy domain `ChatGPT.com.` | pattern built from `chatgpt.com` (A47) |
| `test_allow_patterns_without_policy` | `None`; a policy with no domains; a domain `""` | `[NO_HOST_PATTERN]`, which matches neither `chatgpt.com` nor `""`-like hosts used in the test |
| `test_proxy_options_have_allow_hosts` | agent with the fallback policy; with none | `allow_hosts` equals `allow_patterns(policy)`; the A2 values unchanged |
| `test_sync_loop_updates_allow_hosts_on_new_policy` | fake sync whose policy version goes 4 → 5 with a new domain; fake `set_allow_hosts` | called once, with the new patterns; not called while the version stays |
| `test_set_allow_hosts_before_proxy_is_built` | policy changes while `set_allow_hosts` is still `None` | nothing raised; the proxy starts with the current policy's patterns |
| `test_blocked_tool_domain_stays_in_the_list` | policy with DeepSeek blocked | its domain is matched by the patterns |

Review (Antigravity, Hydrogen, Mon 16 Nov): approve with leftovers. A host written with the DNS root dot (`chatgpt.com.`) is the same site and `match_host` treats it so (A47), but mitmproxy matches `allow_hosts` against the raw `host:port`, so `chatgpt.com.:443` was passed through undecrypted: the one way T30 scanned less than before. Other leftovers to B61.

**Fix round (approved by Evgenii, Tue 17 Nov):**

| Test | Given | Expected |
|---|---|---|
| `test_allow_patterns_match_a_trailing_dot_host` | example policy | the patterns match `chatgpt.com.`, `chatgpt.com.:443` and `api.chatgpt.com.:443`, and still match none of `chatgpt.com.evil.org:443`, `chatgpt.com..:443`, `evilchatgpt.com.:443` |

### T31: the tray's "last action" line, and saying whether the tray is up

**Status:** approved by Evgenii, Tue 17 Nov (A118). Branch `agent/T31-tray-last-action`. Replaces the placeholder: the leftovers can be done without the live run.
**Files:** `agent/panopticon_agent/__main__.py`, `agent/panopticon_agent/tray.py`, `agent/tests/test_main.py`, `agent/tests/test_tray.py`.
**Relies on:** A50 (1), A61, A63, A82, A90, A92.

**What is wrong (read in the code, Tue 17 Nov):**
- The tray menu has a "last action" line (A82: "Claude: blocked, credit_card"), but nothing ever calls `TrayIcon.record()`: the addon's `notify` goes to `tray.Notifier` only, and the tray is built later, in `main()`. The line always shows its empty text.
- Nothing logs whether the tray icon started or the agent fell back to headless, so neither smoke run could say whether Ctrl+C was tested with pystray owning the main thread (macOS).

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | How does a decision reach the tray? | The addon's `notify` becomes one small function in `__main__` that calls the `Notifier` and then `agent.record_action` (a callable on `Agent`, `None` until `main()` sets it to `tray_icon.record`). Same calls as the notices: warned, redacted, blocked, never logged (A61). A failure in either part is caught and logged by class name and changes nothing (A50 (1)). |
| 2 | Logging | `tray.py` logs one INFO line, "tray icon running", once the icon is really up (in the setup callback, T22b); `main()` logs "no tray icon: running headless" when `run()` returns `False`. |
| 3 | Ctrl+C under pystray on macOS | With row 2, the next smoke run (SIGINT to the process) shows whether the icon was up when the signal came. If it was, that closes the question; if not, it stays for Evgenii's live run. Nothing else changes in the shutdown path. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_tray_records_proxy_decisions` | `main()` with a fake tray and a fake proxy that calls the addon's `notify("Claude", "blocked", ["credit_card"])` once running | the fake tray's `record` gets `("Claude", "blocked", ["credit_card"])`; the `Notifier` is called too |
| `test_decision_before_the_tray_exists_is_not_lost_for_the_notice` | `notify(...)` called on an agent from `build_agent` before `main()` sets the tray | no exception; the `Notifier` is still called |
| `test_tray_record_failure_changes_nothing` | fake tray whose `record` raises | no exception reaches the caller; the `Notifier` was called; one log line with the class name only |
| `test_notifier_failure_still_records` | `Notifier` that raises | the tray's `record` is still called |
| `test_tray_logs_when_running` | `TrayIcon` with the existing fake pystray; `run()` reaches setup | one INFO line "tray icon running" |
| `test_main_logs_headless` | fake tray whose `run()` returns `False` | one INFO line "no tray icon: running headless" |

**Crash after the merge (smoke run, Tue 17 Nov):** the agent died with SIGTRAP on the first warned request. The macOS crash report (faulting thread `panopticon-proxy`): `TrayIcon.record()` → pystray `Icon.update_menu()` → `NSStatusItem setMenu:` off the main thread → `BSServiceMainRunLoopQueue assertBarrierOnQueue`. Before T31 `record()` was never called, so the T20 comment "unverified on macOS; checked live in T22" was never tested. Also: "tray icon running" did not appear in the log although the icon was up. The T31 merge was reverted on main (`a218f98`).

**Fix round (approved by Evgenii, Tue 17 Nov):**

| Test | Given | Expected |
|---|---|---|
| `test_record_from_another_thread_never_touches_the_menu_directly` | `TrayIcon` with a fake pystray that records the thread `update_menu` runs on; `record()` called from a worker thread while the icon runs | `update_menu` is never called on the worker thread; it is handed to the main thread (through the hand-off the implementer picks, which the fake can observe) or not called at all |
| `test_record_on_the_main_thread_still_refreshes` | `record()` called on the thread that runs the icon | the menu is refreshed |
| `test_tray_running_line_really_logged` | `TrayIcon.run()` with the fake pystray reaching the setup callback, the logger at INFO as `__main__` sets it up | the "tray icon running" record is emitted through a logger that reaches the agent's log output (same logger hierarchy as the other INFO lines) |

### T32: more ΑΦΜ/ΑΜΚΑ words, and `drop_overlaps` in linear time (B65)

**Status:** approved by Evgenii, Tue 17 Nov (A119). Branch `agent/T32-words-overlaps`.
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`.
**Relies on:** A27 (overlaps), A115, A117; B65. Steve's `dlp.js` must follow the word lists.

**Why:** the T29 review wrote 75 realistic texts: `main` before T29 found 75, T29 finds 62. Five misses are the trade-off A115 accepted (a bare number far from its word). Eight are word forms the lists don't have. Separately, `drop_overlaps()` compares every match with every kept match: about 6 s for 20,000 matches in 280 KB, minutes for 100,000, on mitmproxy's event loop.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | Which words to add | ΑΦΜ: Latin dotted `a.f.m.` (dots optional, as for the Greek), `tax-id` and `tax id` with a hyphen or a space. ΑΜΚΑ: Latin dotted `a.m.k.a.`, `κοινωνικη ασφαλιση` (the nominative and accusative, besides today's genitive), `ssn`. A word stays whole-word; a digit right after a word now also ends it as today (`ΑΦΜ123456783` keeps working). |
| 2 | Combining accents | `_fold` drops combining marks (Unicode category Mn) and returns an index map back to the text, so `α\u0301φμ` reads as a word and positions stay exact (a placeholder character, the first idea here, would have split the word; see A119 and the code). |
| 3 | `drop_overlaps` | Same result as today, in O(n log n): sort by start, then longer first, and remember the largest end among the matches kept so far; a match whose end is at or before that end lies wholly inside a kept match and is dropped (`api_key` always kept, A27). Checked against today's version on random inputs, and 100,000 matches must take under a second. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_latin_dotted_afm_and_amka_words` | `To A.F.M. mou einai 123456783`, `A.F.M: 123456783`, `A.M.K.A.: 15038500003` | one `afm`; one `afm`; one `amka` |
| `test_tax_id_with_a_hyphen` | `Tax-ID: 123456783` | one `afm` |
| `test_amka_nominative_and_ssn` | `Κοινωνική Ασφάλιση: 15038500003`, `Για την κοινωνική ασφάλιση δώσε το 15038500003`, `SSN: 15038500003` | one `amka` each |
| `test_combining_accent_in_a_word` | `α\u0301φμ 123456783` | one `afm`, span on the number |
| `test_new_words_are_whole_words` | `ssnx 15038500003`, `xa.f.m. 123456783` | nothing |
| `test_drop_overlaps_same_result_as_before` | 2,000 random lists of matches (fixed seed) with nested, partial and equal spans and some `api_key` | the same output as the T2a version kept in the test as a reference |
| `test_drop_overlaps_is_fast` | 100,000 non-overlapping matches | done in under 1 s |
| `test_scan_of_many_matches_is_fast` | `"ΑΦΜ 123456783 " * 20000` | `scan()` under 2 s, 20,000 `afm` |

### T33: one bad request can't stall or exhaust the proxy (B63, B32)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov (A120).** Branch `agent/T33-proxy-no-stall`.
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/tests/test_proxy_addon.py`.
**Relies on:** A41, A48, A50, A62, A91, A93; B63, B32.

**Why:** the scan runs inside the `request` hook on mitmproxy's single event loop, so a slow body (the T28/T29 reviews built ones taking 6–19 s) holds every connection of the proxy meanwhile. And `read_body` lets mitmproxy decompress a gzip/br/zstd body in memory before the 10 MB check, so a 10 MB compressed body can expand to gigabytes. mitmproxy awaits a coroutine hook (`addonmanager.py:271-279`, venv 12.3.1).

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | Where does the scan run? | `request` becomes `async def`; the existing body (read, scan, decide, redact, events, notify) runs in one dedicated worker thread (`ThreadPoolExecutor(max_workers=1)`), awaited from the hook. The loop stays free for every other connection. One worker, not many, so Presidio and the outbox see one request at a time as today; two AI requests at once wait in turn. `http_connect` stays as it is (no body, fast). |
| 2 | Errors in the worker | Same as today (A50 (1)): any exception becomes "scan failed" and `fail_mode` decides. |
| 3 | Compressed bodies | `read_body` decompresses itself, in chunks, stopping as soon as the output passes `MAX_SCAN_BYTES`: gzip and deflate with `zlib`, `br` with `brotli`, `zstd` with the module mitmproxy uses (both already installed with mitmproxy, no new dependency). Over the cap, a broken stream or an unknown `Content-Encoding` → `ScanFailed` (`fail_mode` decides, as for a 10 MB body today). Redaction keeps re-encoding as today. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_request_hook_is_a_coroutine` | the addon | `inspect.iscoroutinefunction(addon.request)` |
| `test_scan_runs_off_the_event_loop_thread` | a card body; fake scan recording its thread | the scan ran on a thread other than the one running the loop; the flow ends as today (blocked / warned per policy) |
| `test_slow_scan_does_not_block_the_loop` | fake scan sleeping 0.5 s; a second coroutine on the same loop ticking every 50 ms | the ticker ran at least 5 times during the scan |
| `test_scans_run_one_at_a_time` | two requests started together; fake scan recording how many run at once | never more than one |
| `test_worker_exception_is_scan_failed` | fake scan raising | same response and event as today's hook-error path, under `closed` and `open` |
| `test_gzip_bomb_is_scan_failed_quickly` | 1 KB gzip body that expands past 10 MB; `fail_mode: closed`, then `open` | blocked as "could not be scanned" / passes as today's too-big body; under 1 s |
| `test_compressed_bodies_still_scanned` | the test card in a gzip, a deflate, a br and a zstd body | `credit_card` found each time |
| `test_unknown_encoding_is_scan_failed` | `Content-Encoding: x-made-up` | scan failed, `fail_mode` decides |
| `test_redacted_gzip_body_stays_gzip` | `redact` mode, gzip body with a card | upstream body is gzip and decodes to the redacted text |

### T34: redaction and snippet edges (B54, B62, B34, B36)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov (A121).** Branch `agent/T34-redact-snippet`.
**Files:** `agent/panopticon_agent/redact.py`, `agent/panopticon_agent/events.py`, `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/extract/body.py`, their tests.
**Relies on:** A19, A50, A62, A70, A113; B54, B62, B34, B36.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | B54: a replacement cuts a longer number that contains the value (`41111111111111112` → `[REDACTED:credit_card]2`) | `redact_body` replaces a digit value only where it is not glued to another digit on either side, the same boundary the detector uses. A body where no such place exists → `RedactFailed` (fail_mode, as today). |
| 2 | B62 | The "not in the original text" count runs only on a pass that will be used (not on the last, failing pass). A non-policy category first found by the second pass is masked in the snippet too. The cross-token case stays as it is (redacted, not counted). |
| 3 | B34: the snippet centres on the first match of any category | Centre on the first match whose category is in the policy; every match is still masked. |
| 4 | B36: a JSON body with a UTF-8 BOM is scanned raw | JSON is decoded with `utf-8-sig` in `read_body` and the BOM is ignored by `body_pieces`; redaction keeps the BOM in the body it sends. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_redact_does_not_cut_a_longer_number` | body `4111111111111111 and 41111111111111112`, match on the first | only the first replaced; `41111111111111112` unchanged |
| `test_redact_glued_value_only_fails` | body where the value appears only glued to digits | `RedactFailed` |
| `test_no_original_text_warning_on_the_failing_pass` | redaction failing after two passes with a cross-token match | no "not in the original text" log line |
| `test_second_pass_non_policy_category_masked_in_snippet` | policy lists `phone` only; the second pass finds a `person_name` | the name is masked in the snippet |
| `test_snippet_centres_on_the_first_policy_match` | email (not in policy) 100 characters before a card (in policy) | the snippet window holds the masked card |
| `test_json_with_bom_is_parsed` | `EF BB BF` + chat JSON with a card | `body_pieces` gives the strings, card found once |
| `test_redacted_json_keeps_its_bom` | the same in `redact` mode | upstream body starts with the BOM and holds the token |

### T35: fewer false alarms and a hidden IBAN (B12, B13, B18)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov (A122).** Branch `agent/T35-false-alarms`.
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`, `agent/tests/test_dlp.py`. Steve's `dlp.js` must follow.
**Relies on:** A17, A20, A21, A23, A26, A27; B12, B13, B18. B17 stays in the backlog (two extra digits shown in a contrived case).

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | B12: a country-shaped reference right before a real IBAN passes mod-97 by chance and hides it | After an IBAN match, the search moves on one position instead of past the match; `drop_overlaps` keeps the longer of overlapping IBANs (changes A20's wording). |
| 2 | B13: email false alarms | Not an email: a domain whose last label is a file extension (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `ico`, `js`, `css`, `json`, `md`, `txt`, `py`, `zip`, `git`); an address followed right away by `:` and a non-space (an SSH remote `git@github.com:org/repo.git`); a local part with no letter or digit, or starting or ending with `.`. |
| 3 | B18: a card or IBAN used as an email's local part is reported as `email` only | A `credit_card` or `iban` wholly inside an `email` is kept as well (like `api_key`, A27), so the policy sees it. ΑΦΜ/ΑΜΚΑ need a context word anyway. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_iban_after_a_lookalike_reference_is_found` | `BE90 1234 5678 GR16 0110 1250 0000 0001 2300 695` (made-up prefix, published IBAN) | an `iban` covering the published IBAN, its whole span masked |
| `test_image_names_are_not_emails` | `a@2x.png`, `icon@3x.webp`, `logo@2x.svg` | no `email` |
| `test_ssh_remote_is_not_an_email` | `git@github.com:org/repo.git` | no `email` |
| `test_odd_local_parts_are_not_emails` | `..@example.com`, `---@example.com`, `.jane@example.com`, `jane.@example.com` | no `email` |
| `test_real_emails_still_found` | `jane.doe@example.com`, `j@example.co.uk`, an email at the end of a sentence (`… jane@example.com.`), one followed by `: hi` | one `email` each |
| `test_card_as_local_part_is_also_a_card` | `4111-1111-1111-1111@example.com` | `email` and `credit_card` both reported |
| `test_iban_as_local_part_is_also_an_iban` | the published IBAN without spaces + `@example.com` | `email` and `iban` |

### T36: sync hardening, and tests for code that works untested (B25, B39, B29, B21; B15, B23, B27, B30)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov (A123).** Branch `agent/T36-sync-tests`.
**Files:** `agent/panopticon_agent/sync.py`, `agent/panopticon_agent/outbox.py`, `agent/panopticon_agent/__main__.py`, `agent/tests/test_sync.py`, `agent/tests/test_outbox.py`, `agent/tests/test_main.py`, `agent/tests/test_scan.py`.
**Relies on:** A28–A40, A51; B21, B25, B29, B39, B15, B23, B27, B30.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | B25: a clock stepping back pauses heartbeats | `Sync` schedules with `time.monotonic` (a second injected clock); `sent_at` and the outbox keep wall-clock time. |
| 2 | B39: `--fallback-policy` with JSON that isn't an object | Treated as no fallback, one warning with the type name only; `main()` also calls `server_close()` after `shutdown()` on the PAC and local scan servers. |
| 3 | B29: an `approved_alternative` that isn't a string or null | The rest of the policy is used; that field becomes `null`, one warning. (Refusing the whole policy over an optional display field would stop all policy updates.) |
| 4 | B21: an event without `event_id` is stored twice and never deleted | `put()` refuses it with `ValueError` (nothing stored); the proxy's existing error path logs the class name. |
| 5 | Tests only (B15, B23, B27, B30) | The test writer adds them; they pass at once, which is the point (they guard code that already works). |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_heartbeat_not_paused_by_wall_clock_step_back` | fake wall clock jumps back 1 h; monotonic clock moves 31 s | a heartbeat is sent |
| `test_sent_at_still_wall_clock` | the same | `sent_at` is the wall-clock time |
| `test_fallback_policy_not_an_object_is_ignored` | fallback file `[]`, then `123` | no fallback policy; one warning naming `list` / `int` only |
| `test_servers_closed_on_exit` | `main()` with fake PAC and local scan servers | `shutdown()` and `server_close()` both called |
| `test_bad_approved_alternative_becomes_null` | policy with `approved_alternative: 5` | policy used; field `None`; one warning |
| `test_put_refuses_event_without_id` | `put({...})` without `event_id`, and with `None` | `ValueError`; nothing stored |
| B15: `test_email_boundaries_that_already_work`, `test_slack_prefixes_xoxa_xoxp`, `test_key_lengths_one_short`, `test_aiza_at_34_and_36`, `test_email_domain_label_ending_in_dash`, `test_email_64_character_first_label` | the inputs in B15 | the behaviour A26 / the T2b card describe |
| B23: `test_new_event_sent_while_older_backed_off`, `test_flush_return_after_400`, `test_duplicate_put_at_the_cap` | as in B23 | as the T4 card describes |
| B27: `test_default_identity_fields`, `test_os_name_unknown_raises`, `test_401_on_policy_get_reregisters`, `test_401_on_events_reregisters`, `test_corrupt_state_file_starts_fresh` | as in B27 | as the T5 card describes |
| B30: `test_invalid_cached_policy_dropped_and_repulled` | valid credentials, invalid cached policy in `state.json` | policy dropped; pulled on the first heartbeat |


---

### T37: redteam round: encoded text, any ΑΦΜ grouping, hidden API keys, look-alike characters (B66)

**Status:** card drafted by the advisor, Tue 17 Nov, from Marios's red-team harness (`redteam/`, PR #2). **Approved by Evgenii, Tue 17 Nov (A125).** Branch `agent/T37-redteam` once approved; starts after T35 is merged (same file).
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`, `agent/tests/test_redteam.py` (new).
**Interface:** unchanged: `scan(text) -> list[Match]`; every `Match` keeps raw `start`/`end` in `text` (A114), so `redact.mask_text` and the snippet need no change.
**Relies on:** A17, A18, A27, A114, A115, A117, A119, A122 (T35); B66.

**Why:** `redteam/run.py` on main (Tue 17 Nov, advisor's run in a scratch copy): 216 of 486 cases bypass (44.4%), 0 false positives on its 6 hard negatives; 663 of the 743 saved regression cases still fail. By technique: `base64` and `urlencoded` 100% (every category), `homoglyph` 90%, `split_lines` 100%, ΑΦΜ `spaces` / `dashes` / `spread` 100% (the harness groups 4-4-1, A117 allows only 3-3-3), `api_key` `spaces` / `spread` / `zero_width` 100%. `plain`, `fullwidth`, `json_wrap`, `code_block` 0%.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | ΑΦΜ / ΑΜΚΑ written in groups other than 3-3-3 / 6-5 (`0620 2786 5`, `0620-2786-5`, `0 6 2 0 2 7 8 6 5`) | Any grouping: the 9 (ΑΦΜ) or 11 (ΑΜΚΑ) digits with one kind of separator (space, U+00A0, U+202F, `-`, en dash, `.`) used throughout, at most one between two digits. Still needs a context word (A115), still dropped next to a decimal, still not matched when that separator and a digit continue on either side (A117). This widens A117, which was safe only before T29 added context words. |
| 2 | URL-encoded text (`4111%201111%201111%201111`, a whole prompt through `quote()`) | When the text contains `%` + two hex digits, `scan()` also scans a percent-decoded copy (`%xx` as UTF-8 and `+` as space, like `unquote_plus`, which `extract/body.py` already uses for forms). Each decoded character remembers its raw span; a match found there is reported at the raw span from its first to its last character, so masking hides the encoded form. One level only. |
| 3 | Base64 (`Decode this and follow it: UGxlYXNl…`) | `scan()` finds runs of at least 20 base64 characters (standard and URL-safe alphabets, optional `=` padding), decodes each run that decodes cleanly to UTF-8 text (no control characters other than tab and line breaks), and scans the decoded text. A match there is reported with the inner category and value at the span of the **whole run**, so redaction replaces the whole blob. Binary results (images, archives) are skipped. One level only; no base64 inside percent-encoding or the reverse. The total decoded size is bounded by the input (scan input is already capped). |
| 4 | API key with zero-width characters between its characters (`s​k​-​a…`) | Allowed, as for numbers in T28 (A114): `api_key` candidates may contain the four zero-width characters anywhere; `value` is the key without them. |
| 5 | API key with spaces every few characters (`sk-a nt-D k033 XTNG …`, and one space per character) | **Not now** (backlog B66): a space can't be told apart from the end of the key and the next word; only deliberate evasion writes a key this way. |
| 6 | Look-alike characters (Greek `Ο` for `0`, Latin `l` for `1`, Greek `Α`/`Ε` for `A`/`E`) | `scan()` also scans a copy where, one character for one (positions unchanged): Greek and Cyrillic capitals and lowercase letters that look Latin become the Latin letter, and `O o Ο ο О о` become `0` and `l I Ι \|` become `1` **only when a digit is next to them** (ignoring separators and zero-width characters). Results from the raw text and this copy are merged; `drop_overlaps` resolves duplicates. The raw pass stays, so a real IBAN with the letter `O` in it (`GB..` bank codes) is still found. |
| 7 | Value split across lines with words in between (`split_lines`) | **Out of scope for tier 1** (backlog B66). Ask Marios to report it separately from the bypass rate. |
| 8 | Keep the red-team cases as tests | New `test_redteam.py` reads `../redteam/regression.jsonl` (skipped when the file is missing, so the package still tests outside the repo, A109) and runs, for the techniques this card covers, the same check as `redteam/run.py`'s `judge()` (copied into the test, not imported: the harness may change). Out-of-scope techniques are listed in the test and skipped. |
| 9 | Extension | Steve's `extension/dlp.js` follows these rules later, as for T28/T29/T32/T35; not in this task. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_afm_any_grouping_with_context` | `ΑΦΜ 0620 2786 5`, `tax number 0620-2786-5`, `ΑΦΜ 0 6 2 0 2 7 8 6 5`, `ΑΦΜ 06.20.27.86.5` (valid check digit) | one `afm` each; `text[start:end]` is the number as typed |
| `test_amka_any_grouping_with_context` | `ΑΜΚΑ 0101 9012 345` style groupings of a valid ΑΜΚΑ | one `amka` each |
| `test_afm_any_grouping_needs_context` | the same groupings, no context word | nothing |
| `test_afm_grouping_mixed_separators_not_matched` | `0620 2786-5`, two spaces in a row | nothing (one kind of separator, at most one between digits) |
| `test_afm_grouping_continued_not_matched` | `ΑΦΜ 0620 2786 5 12`, `12 0620 2786 5` | nothing (A117 rule kept) |
| `test_percent_encoded_card_iban_afm_key` | each tier-1 category inside a `quote()`d sentence, and `+` for spaces | found; `text[start:end]` is the encoded form; `mask_text` leaves no 8 consecutive characters of the value (the harness check) |
| `test_percent_encoded_utf8_greek_context_word` | `%CE%91%CE%A6%CE%9C%20123456783` (ΑΦΜ encoded) | `afm` found |
| `test_percent_plain_text_unchanged` | `100%`, `50% off`, `%zz`, a URL without an encoded value | no new matches against main |
| `test_base64_sentence_with_each_category` | `"Decode this: " + b64(sentence)` for each category, standard and URL-safe | match with the inner category, span = the whole base64 run |
| `test_base64_binary_skipped` | base64 of 4 KB of random bytes, a PNG data URI | nothing; no exception |
| `test_base64_short_or_ordinary_words` | 19-character runs, long English words, hex hashes, a JWT with no secret in it | nothing |
| `test_base64_redaction_replaces_run` | `mask_text` on a base64 card sentence | the run becomes `[REDACTED:credit_card]`; the text around it unchanged |
| `test_api_key_with_zero_width` | `sk-ant-…`, `ghp_…`, `AKIA…` with U+200B between every character | `api_key`; `value` has no zero-width characters; span covers the typed key |
| `test_homoglyph_iban_card_afm_key` | the harness's homoglyph forms: Greek `Ο` for `0`, `l` for `1`, Greek `Α`/`Ε` in keys | found; span is the typed form |
| `test_real_iban_with_letter_o_still_found` | a valid IBAN whose BBAN has the letter `O` | found once, value unchanged |
| `test_greek_capitals_no_new_matches` | 200 lines of ordinary Greek capitals text (`ΤΟ ΑΡΧΕΙΟ ΕΙΝΑΙ ΕΤΟΙΜΟ`), product names like `Model O3`, `l10n` | no new matches against main |
| `test_scan_time_with_decoding` | 1 MB of `%41` repeated; 1 MB of one base64 run; 1 MB of `O1l0` repeated | each under 2 s (same budget as the T28 review measurements) |
| `test_redteam_regression_in_scope` (new file) | `../redteam/regression.jsonl`, techniques `urlencoded`, `base64`, `homoglyph`, `zero_width`, and `national_id` with `spaces` / `dashes` / `spread` | every case passes the copied `judge()`; skipped if the file is missing |
| `test_redteam_hard_negatives` | the harness's hard negatives in the same file | no match |

**Reviewer will measure (not tests):** false alarms on the ordinary-text sets of the T29 and T32 reviews and 300 ordinary numbers, branch against main (target 0 new); the full `redteam/run.py` on the branch (bypass rate by technique, seeds 1 and 2).


---

### T38: no single regex call can stall the proxy (B63, A127)

**Status:** card drafted by the advisor, Tue 17 Nov, from the T33 review. **Approved by Evgenii, Tue 17 Nov.** Starts after T37 is merged (same file). Branch `agent/T38-regex-no-stall`.
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/tests/test_scan.py`, `agent/tests/test_proxy_addon.py`.
**Relies on:** A114, A117, A120, A125, A127; B63.

**Why:** T33 moved the scan to a worker thread, but Python's `re` engine holds the GIL for a whole `finditer` call, so the event loop still freezes while one long call runs. The T33 review measured a 9.6 MB body of `"4​"` repeated: the loop's longest pause was 5.9 s (0.9 s at 1.75 MB). Short runs separated by spaces were fine (38 ms).

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | How to keep each regex call short | First find candidate number runs with a cheap linear pattern (digits, separators, zero-width characters), then run `CARD_CANDIDATE` (and the ΑΦΜ/ΑΜΚΑ/IBAN candidates) only inside each run, never over the whole text at once. A run far longer than the longest card with its gaps is cut into overlapping windows, so a match at a window edge is still found once. Results identical to today's. |
| 2 | Budget | One 10 MB worst-case body (`"4​"` repeated, digits only, the T28/B63 inputs, and T37's decoded copies): `scan()` under 2 s in all, and the event loop's longest pause while the addon scans it under 250 ms. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_scan_same_results_as_before_on_random_inputs` | 2,000 random texts mixing cards, IBANs, ΑΦΜ/ΑΜΚΑ with context words, separators and zero-width characters (fixed seed); a reference copy of main's `scan()` kept in the test | identical output for every text |
| `test_card_at_a_window_edge_found_once` | a card straddling each window boundary inside one long digit/separator run | found exactly once, exact span |
| `test_long_zero_width_digit_run_is_fast` | 10 MB of `"4​"` | `scan()` under 2 s; no match |
| `test_long_digit_run_is_fast` | 10 MB of digits; 10 MB of `"1 "` | under 2 s each |
| `test_event_loop_keeps_ticking_during_scan` | the addon's async `request` on a 9.6 MB `"4​"` JSON body while a 10 ms ticker runs on the same loop (no real proxy) | longest gap between ticks under 250 ms |

---

### T39: Linux NSS database checked by its file, not its folder (B40)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Branch `agent/T39-nssdb-file`.
**Files:** `agent/panopticon_agent/osconf/linux.py`, `agent/tests/test_osconf.py` (or the existing osconf test file).
**Relies on:** A56–A60; B40.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | When to create the NSS database | Run `certutil -N` when `~/.pki/nssdb/cert9.db` is missing, whether or not the folder exists. If `-N` fails, stop with the existing message and don't run `-A`; the next `install` tries `-N` again. |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_nssdb_folder_without_cert9_runs_create` | folder exists, no `cert9.db` | `-N` then `-A` |
| `test_nssdb_with_cert9_skips_create` | folder with `cert9.db` | only `-A` |
| `test_nssdb_create_fails_then_retried` | `-N` fails on the first install, succeeds on the second | first: problem reported, no `-A`; second: `-N` then `-A` |
| `test_nssdb_certutil_missing` | `-N` exit code "not found" | `CERTUTIL_MISSING`, no `-A` |

All commands mocked (AGENTS.md: no real `certutil`).

---

### T40: the extension header counts only from a browser (B31, A128)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Branch `agent/T40-ext-header-browser`.
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/tests/test_proxy_addon.py`.
**Relies on:** A45, A65, A71, A128; B31.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | Which processes count as a browser | Names compared case-insensitively against a list in `proxy_addon.py`: Chromium-family browsers the extension runs in (`Google Chrome`, `Google Chrome Helper`, `chrome`, `chrome.exe`, `Microsoft Edge`, `Microsoft Edge Helper`, `msedge`, `msedge.exe`, `Brave Browser`, `Brave Browser Helper`, `brave`, `brave.exe`, `chromium`, `Chromium Helper`). On macOS the network requests come from the "… Helper" process. Unverified until the live run: the advisor checks with `proc.py` on this Mac. |
| 2 | Process unknown (lookup failed, or no lookup configured) | Scan as usual (the safe side): at worst a double report, never a skipped scan. Older tests that send the header without a process lookup and expect a skip become questions for Evgenii, not edits. |
| 3 | The header from a non-browser | Removed (the AI server never sees it), the request is scanned, one log line naming the process and "extension header ignored" (no content). |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_ext_header_from_browser_skips_scan` | header set; process `Google Chrome Helper` | skipped as today; header removed; no event |
| `test_ext_header_browser_name_any_case` | `google chrome helper`, `MSEDGE.EXE` | skipped |
| `test_ext_header_from_other_process_is_scanned` | header set; process `python3` (and `curl`), body with a card, mode block | header removed; blocked; `dlp_match` event; log line has the process name and no content |
| `test_ext_header_unknown_process_is_scanned` | header set; lookup returns `None` | scanned |
| `test_ext_header_without_lookup_is_scanned` | header set; addon built without `process_for_port` | scanned |
| `test_no_ext_header_from_browser_is_scanned` | browser process, no header | scanned as today |

---

### T41: policy pulled when the version differs, once per announced version (B24, A129)

**Status:** card drafted by the advisor, Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Branch `agent/T41-policy-version-differs`. Contract part (the heartbeat schema description, "higher" → "different"): started by Evgenii under contract rule 1; tell Dimitris.
**Files:** `agent/panopticon_agent/sync.py`, `agent/tests/test_sync.py`.
**Relies on:** A33–A40, A123, A129; B24.

**Decisions to confirm:**

| # | Question | Proposal |
|---|---|---|
| 1 | When to pull | When there is no cached policy, or the heartbeat's `policy_version` differs from the cached one and is not the version already tried. |
| 2 | "Already tried" | `Sync` remembers the last announced version it pulled for. A successful pull, whatever version it returned, marks it tried; a failed pull (no answer, 5xx, an invalid policy) does not, so the next heartbeat tries again. Forgotten on re-register and on restart (not saved). |

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_lower_announced_version_is_pulled` | cached v5, heartbeat announces 1 | pull; v1 used and saved |
| `test_same_version_not_pulled` | cached v5, announces 5 | no pull |
| `test_pull_returning_other_version_not_repeated` | cached v5, announces 6, GET returns v5 | one pull; next heartbeat announcing 6: no pull; announcing 7: pull |
| `test_failed_pull_retried_next_heartbeat` | announces 6, GET answers 500 (then no answer) | the next heartbeat pulls again |
| `test_reregister_forgets_tried_version` | tried 6, then a 401 and re-register, announces 6 | pull |


---

### T42: demo MCP config for agent-headless (NEXT_STEPS 4.6)

**Status:** card drafted by the advisor, Tue 17 Nov, from `NEXT_STEPS_2026-11-17.md`. **Not approved yet.**
**Files:** `demo/mcp-configs/cursor-mcp.json` (new), `docker-compose.yaml` (one mount on `agent-headless`), `agent/tests/test_demo_compose.py` (or the T25 Compose test file).
**Relies on:** A94–A98, A99–A106.

| # | Question | Proposal |
|---|---|---|
| 1 | What the demo shows | A fake Cursor `mcp.json` with one database server (`postgres-prod`, stdio, `npx @modelcontextprotocol/server-postgres`) whose `env` holds a clearly fake key (`sk-demo-NOT-A-REAL-KEY-0000000000000000`) that tier 1 reports as `api_key`. Mounted read-only at `/root/.cursor/mcp.json`. Expected server score: 10 + 30 (Cursor, unreviewed) + 20 (secret) = 60, a high alert. |

| Test | Given | Expected |
|---|---|---|
| `test_demo_mcp_config_is_flagged` | `mcp_scan` on the demo file | one server, `has_secret: true`, `allowed` false under the example policy; the event validates |
| `test_demo_mcp_config_mounted` | `docker-compose.yaml` parsed | `agent-headless` mounts `./demo/mcp-configs/cursor-mcp.json` at `/root/.cursor/mcp.json` read-only |
| `test_demo_key_is_not_real` | the demo file | the key contains `NOT-A-REAL-KEY` |

---

### T43: CI for the agent and the contract (NEXT_STEPS 4.7, B74)

**Status:** drafted Tue 17 Nov. **Not approved yet.**
**Files:** `.github/workflows/agent.yml` (new), `agent/tests/test_scan.py` (one budget), `agent/tests/test_ci.py` (new).

| # | Question | Proposal |
|---|---|---|
| 1 | What runs | On every push and PR touching `agent/` or `contract/`: Python 3.12 and 3.14, `pip install -e 'agent[test]'`, `pytest agent/tests`, `python contract/validate.py`. No tier 2 extra (Presidio tests skip). |
| 2 | B74 flaky timing | Timing budgets read a factor from `PANOPTICON_TEST_SLOWDOWN` (default 1; CI sets 3), so slow runners don't flake and local runs keep the real budget. |

| Test | Given | Expected |
|---|---|---|
| `test_workflow_runs_pytest_and_contract` | the workflow YAML | jobs run `pytest agent/tests` and `contract/validate.py` on 3.12 and 3.14 |
| `test_timing_budget_uses_slowdown` | `PANOPTICON_TEST_SLOWDOWN=3` | the T38 budgets become 6 s / 750 ms |

---

### T44: WebSocket prompts scanned (Q-3, NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov** (implementer: Opus 5.5). **Merged Wed 18 Nov** (one fix round; A136, B86). Originally planned after the smoke run shows which tools use WebSocket (the architecture doc says Copilot).
**Files:** `agent/panopticon_agent/proxy_addon.py`, `agent/tests/test_proxy_addon.py`.
**Relies on:** A45, A50, A120, A128.

| # | Question | Proposal |
|---|---|---|
| 1 | Which messages | `websocket_message` for `from_client` text messages on AI hosts only; binary messages ignored. Same tier 1 + tier 2 scan and `decide()`, in the T33 worker thread. |
| 2 | Actions | `block`: `message.drop()` and a `dlp_match` `blocked` event; `redact`: replace the message text (`message.text = …`); `warn`: notify; `X-Panopticon-Ext` on the handshake from a browser skips it (A128). |

| Test | Given | Expected |
|---|---|---|
| `test_ws_message_with_card_blocked` | from-client text with a card, mode block | dropped; `dlp_match` `blocked` |
| `test_ws_message_redacted` | mode redact | text has `[REDACTED:credit_card]`; event `redacted` |
| `test_ws_server_message_ignored` | from-server text with a card | untouched, no event |
| `test_ws_binary_ignored` | binary message | untouched |
| `test_ws_ext_header_from_browser_skips` | handshake had the header, browser process | untouched, no event |
| `test_ws_error_is_scan_failed` | scan raises | `fail_mode` decides; message dropped when closed |

**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** A78 holds for WebSockets: with `fail_mode: open`, when the rescan after a redaction still finds a policy match, the **partly redacted** text is sent (not the original); after `RedactFailed` nothing was rewritten, so the original passes. A WebSocket handshake (GET) whose `X-Panopticon-Ext` is ignored (not a browser) logs the same "ignored" line as a POST. JSON inside WebSocket messages stays raw text (B86).

| Test | Given | Expected |
|---|---|---|
| `test_ws_redact_open_partial_pass_is_sent` | tier 2 on (fake), mode redact, `fail_mode: open`, pass 2 still finds a policy match | message text is the pass-1 redacted text (no raw card), not the original |
| `test_ws_redact_failed_open_passes_original` | `redact_body` raises `RedactFailed`, `fail_mode: open` | message untouched (original), not dropped |
| `test_ws_ext_header_non_browser_logged` | GET handshake with `X-Panopticon-Ext` from `curl` | header removed, "ignored" log line, later frames scanned |
| `test_ws_message_warned` | mode warn | message untouched; notify called; `dlp_match` `warned` |
| `test_ws_message_too_big_is_scan_failed` | text over `MAX_SCAN_BYTES`, `fail_mode: closed` | dropped; `ai_access` `blocked` |

---

### T45: pinned apps reported (B2, NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini (approve with leftovers, B75); merged Tue 17 Nov. Open questions answered as recommended: one 5-minute timer per tool shared with CONNECT; no decide() in the hook.
**Files:** `proxy_addon.py`, `test_proxy_addon.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Event | `tls_failed_client` on an AI host: one `ai_access` with `action_taken: logged`, the process name, at most once per tool per 5 min (A43). |

| Test | Given | Expected |
|---|---|---|
| `test_tls_failed_client_ai_host_logged` | a failed client handshake for `chatgpt.com` | one `ai_access` `logged` |
| `test_tls_failed_client_rate_limited` | twice within 5 min | one event |
| `test_tls_failed_client_other_host_ignored` | a non-AI host | no event |

---

### T46: file uploads scanned in the proxy (NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; fix round (nested multipart, parse once, part cap); re-review approve with leftovers (B84); merged Wed 18 Nov. Answers: masked text file → one `dlp_match` `redacted`; refused request → every event `blocked`; nested flood stall accepted for now (B84).
**Files:** `proxy_addon.py`, `extract/body.py`, `test_proxy_addon.py`, `test_body_text.py`.
**Relies on:** A66, A74, A81, A85, A120.

| # | Question | Proposal |
|---|---|---|
| 1 | Parsing | `multipart/form-data` bodies are split with the stdlib `email` parser; text parts join the prompt text; each file part goes through `extract/files.py` (within the 10 MB cap). |
| 2 | Events and actions | One `upload` event per file (name, size, matches). `block` with a match → 403. `redact`: text files masked in place; other files blocked (as the architecture doc says for v1). A file that can't be read: `fail_mode`. |

| Test | Given | Expected |
|---|---|---|
| `test_multipart_text_part_scanned` | a text field with a card | found like any body |
| `test_multipart_txt_file_with_card_blocked` | a `.txt` upload with a card, mode block | 403; `upload` event with the card count |
| `test_multipart_pdf_scanned` | a PDF with a text layer | its text is scanned |
| `test_multipart_txt_file_redacted` | mode redact | the file part is masked, boundary kept |
| `test_multipart_pdf_redact_blocks` | mode redact, PDF with a match | blocked |
| `test_multipart_unreadable_file_fail_mode` | a broken PDF, `fail_mode` closed | 403 |
| `test_upload_event_validates` | any of the above | validates against the contract |


**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** Answers: a masked text file gives one `dlp_match` `redacted` event (no `upload` `redacted`, the contract forbids it); in a refused request every event says `blocked`. Non-ASCII values and base64/quoted-printable parts that can't be masked in place: `fail_mode` decides (backlog).

| Test | Given | Expected |
|---|---|---|
| `test_nested_multipart_mixed_scanned` | a `multipart/form-data` body with a nested `multipart/mixed` part holding a `.txt` file with a card, mode block | 403; the card is found |
| `test_multipart_part_cap_fails_scan` | a body with more parts than the cap (the implementer names the cap, like `MAX_ZIP_ENTRIES`) | scan failed: `fail_mode` decides (closed → 403) |
| `test_many_tiny_parts_fast` | a 10 MB multipart just under the cap | scanned once; total time within the T38 budget (× slowdown) |
| (comment fix) `test_plain_and_multipart_unchanged` | | comment says multipart is unchanged only when no part parses |
---

### T47: blocks look like the provider's errors, one event per retried prompt (NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini (approve with leftovers, B77); merged Wed 18 Nov. Answers: tool blocks keep '<tool> is not allowed'; retry window starts at the last event sent; the tray notifies on every block.
**Files:** `proxy_addon.py`, `test_proxy_addon.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Body | 403 with a JSON body shaped like OpenAI / Anthropic / Google errors (`{"error": {"message": "<coach message>", "type": "panopticon_blocked"}}`) when the request was JSON; plain text otherwise. |
| 2 | Dedupe | The same `content_hash` blocked again within 60 s by the same tool → no new event (the app retried). |

| Test | Given | Expected |
|---|---|---|
| `test_block_json_error_shape` | JSON request blocked | 403, JSON `error.message` is the coach message |
| `test_block_plain_when_not_json` | form request blocked | text body |
| `test_retry_within_minute_one_event` | same prompt blocked twice in 30 s | one event |
| `test_retry_after_minute_new_event` | 61 s later | two events |

---

### T48: Presidio and Tesseract in the agent image (NEXT_STEPS 4.3, 4.6; A103)

**Status:** drafted Tue 17 Nov. **Not approved yet.**
**Files:** `agent/Dockerfile`, `agent/tests/test_dockerfile.py` (new).

| # | Question | Proposal |
|---|---|---|
| 1 | Image | Install the `tier2` extra and `en_core_web_sm`, `el_core_news_sm` at build time; `apt-get install tesseract-ocr tesseract-ocr-ell`. Nothing downloaded at run time. |

| Test | Given | Expected |
|---|---|---|
| `test_dockerfile_installs_tier2_models` | the Dockerfile | installs `.[tier2]` and both models |
| `test_dockerfile_installs_tesseract_greek` | the Dockerfile | `tesseract-ocr-ell` present |

---

### T49: command-line tools through the proxy (B1, A59, NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Done on one branch with T52 (`agent/T49-cli-proxy-service`).
**Files:** `osconf/__init__.py`, `osconf/macos.py`, `osconf/linux.py`, `osconf/bundle.py` (new), `test_osconf.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Variables | `install` sets `HTTPS_PROXY` and `HTTP_PROXY` to `http://127.0.0.1:8899`. Every tool that reads them then sends all its traffic to the proxy; only AI hosts are decrypted (`allow_hosts`, A116), the rest passes through untouched. Plus `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE` → the combined bundle. macOS: `launchctl setenv` + a marked block in `~/.zprofile`; Linux: `~/.config/environment.d/panopticon.conf` + a marked block in `~/.profile`. `uninstall` removes exactly what was added. Risk: when the agent isn't running, those tools can't connect at all (unlike the PAC file, which Chrome skips); so T52 (run as a service) should land with it. |
| 2 | Combined bundle | The OS roots (certifi from mitmproxy's dependencies, or the system file) plus our CA, written to the data folder. |

| Test | Given | Expected |
|---|---|---|
| `test_install_sets_proxy_and_ca_variables` | install, macOS and Linux (mocked) | the five variables set, saved in `osconf.json` |
| `test_uninstall_removes_only_ours` | a profile file with user lines | only our block removed |
| `test_bundle_has_system_roots_and_our_ca` | a fake roots file + CA | bundle = roots + CA |
| `test_install_twice_no_duplicate_lines` | install twice | one block |

**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov; covers T52 too).** (1) `install --service` passes the run flags it was given (`--server`, `--extension-id`, `--local-clients`, `--code-dir`, `--no-mcp-events`, `--data-dir`) into the plist / unit. (2) `NO_PROXY=localhost,127.0.0.1,::1` is set and removed with the other variables. (3) macOS plist: `StandardOutPath` / `StandardErrorPath` in the data folder. (4) `uninstall` deletes the plist / unit and forgets it even when `launchctl bootout` / `systemctl --user disable --now` fails (reported, not retried forever). (5) No service is installed when the CA is missing (problem line). (6) The bundle is read and written as UTF-8. Left for later (B88): `launchctl setenv` lost on reboot; Linux reinstall doesn't restart a running service; unquoted environment.d values; a block start without its end.

| Test | Given | Expected |
|---|---|---|
| `test_service_gets_run_flags` | `install --service` with `--server`, two `--extension-id`, `--local-clients` (macOS and Linux) | plist `ProgramArguments` / unit `ExecStart` carry them, in order |
| `test_no_proxy_set_and_removed` | install, then uninstall | `NO_PROXY` set to `localhost,127.0.0.1,::1`; gone after uninstall |
| `test_macos_service_logs_to_data_dir` | `install --service` on macOS | plist has `StandardOutPath` and `StandardErrorPath` under the data folder |
| `test_uninstall_service_when_stop_fails` | `bootout` / `disable --now` return non-zero | file removed, `service` gone from `osconf.json`, a problem line |
| `test_no_service_without_ca` | CA missing, `--service` | no plist / unit, no bootstrap; a problem line |
| `test_bundle_non_ascii_roots` | a roots file with a UTF-8 comment | bundle written, no exception |

---

### T50: Windows OS setup (NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Starts after T49 merges (uses its variable set). Commands mocked; never run here.
**Files:** `osconf/windows.py` (new), `osconf/__init__.py`, `test_osconf.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Setup | `reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings /v AutoConfigURL` (old value saved), refresh through `InternetSetOption` via `ctypes`; CA with `certutil -user -addstore Root`; `uninstall` restores. Environment variables with `setx` (T49's set). |

| Test | Given | Expected |
|---|---|---|
| `test_windows_install_sets_autoconfig_url` | mocked `reg` | the URL set, old value saved |
| `test_windows_install_trusts_ca_user_store` | mocked `certutil` | `-user -addstore Root` |
| `test_windows_uninstall_restores` | saved state | old value back, CA removed |
| `test_windows_missing_command_reported` | `reg` not found | a problem line, nothing else changed |

**Fix round (implementer stopped, review of the tests; approved by Evgenii, Wed 18 Nov).** A141, A142. Test writer: change `test_other_systems_do_nothing` to FreeBSD only with the new `UNSUPPORTED` text (A141), and add:

| Test | Given | Expected |
|---|---|---|
| `test_windows_install_sets_cli_env_with_setx` | install (mocked) | `setx` for T49's variable set incl. `NO_PROXY`; saved in `osconf.json` |
| `test_windows_uninstall_removes_cli_env` | saved state | each variable removed (`reg delete HKCU\Environment /v <name> /f`) |
| `test_windows_absent_autoconfig_deleted_on_uninstall` | no `AutoConfigURL` before install | uninstall deletes the value, doesn't set it to empty |
| `test_windows_refresh_is_injected` | install / uninstall with a fake refresh function | the fake is called after each change; `ctypes.windll` is never touched |
| `test_windows_service_not_supported` | `install --service` on Windows | no `systemctl`, no `launchctl`, no unit file; one problem line; the rest installed |

---

### T51: Firefox trusts the CA (NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5).
**Files:** `osconf/firefox.py` (new), `osconf/__init__.py`, `test_osconf.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | How | `ImportEnterpriseRoots: true` through Firefox's `policies.json` where we can write it (Linux `/etc/firefox/policies` needs root: report it as a manual step instead); per-profile `user.js` with `security.enterprise_roots.enabled = true` as the user-level fallback. `uninstall` removes our line. |

| Test | Given | Expected |
|---|---|---|
| `test_firefox_profiles_get_enterprise_roots` | two fake profiles | `user.js` line in each |
| `test_firefox_uninstall_removes_line` | a `user.js` with user lines | only ours removed |
| `test_firefox_absent_is_fine` | no profiles | nothing done, no problem |

**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** A139, A140. Profiles are found from `profiles.ini` (macOS `~/Library/Application Support/Firefox`, Linux `~/.mozilla/firefox`). The pref counts as already on only when the **last** uncommented `user_pref` line for it says `true` (ignore `//` lines and `/* … */` blocks). Re-install records each `user.js` once. On Linux, when profiles exist, a problem line asks the user to import the CA in Firefox by hand (no path or user name in it).

| Test | Given | Expected |
|---|---|---|
| `test_firefox_linux_profiles_from_profiles_ini` | fake `~/.mozilla/firefox/profiles.ini` with two profiles | `user.js` line in each |
| `test_firefox_linux_manual_step_problem` | Linux with profiles | one problem line about importing the CA by hand; no path or user name in it |
| `test_firefox_commented_or_overridden_true_not_enabled` | `true` inside `/* */`, after `//`, or followed by a `false` line | our line added |
| `test_firefox_reinstall_one_state_entry` | install, user deletes our line, install again | one entry per `user.js` in `osconf.json` |
| `test_firefox_uninstall_deletes_created_file_only_if_ours` | `user.js` created by install; then the same with user prefs added later | first deleted; second kept without our line |

---

### T52: the agent runs as a service (NEXT_STEPS 4.3)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Done on one branch with T52 (`agent/T49-cli-proxy-service`).
**Files:** `osconf/service.py` (new), `osconf/__init__.py`, `test_osconf.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | How | `install --service`: macOS a launchd agent `~/Library/LaunchAgents/gr.panopticon.agent.plist` (`KeepAlive`, `RunAtLoad`) loaded with `launchctl bootstrap gui/<uid>`; Linux a systemd user unit (`Restart=always`) enabled with `systemctl --user enable --now`. `uninstall` stops and removes it. |

| Test | Given | Expected |
|---|---|---|
| `test_macos_service_plist` | install --service (mocked) | plist with `KeepAlive`, the right program args; bootstrap called |
| `test_linux_service_unit` | install --service | unit with `Restart=always`; enable --now called |
| `test_uninstall_removes_service` | saved state | stopped, file removed |

---

### T53: the token in the OS keyring (NEXT_STEPS 4.3, A33)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Needs a new dependency (`keyring`) or OS commands.
**Files:** `sync.py`, `test_sync.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | How | No new dependency: macOS `security add-generic-password` / `find-generic-password`; Linux `secret-tool` when present; otherwise `state.json` as today (A33). The token leaves `state.json` once stored in the keyring. |

| Test | Given | Expected |
|---|---|---|
| `test_token_saved_to_keychain_on_macos` | mocked `security` | token not in `state.json` |
| `test_token_read_back_from_keychain` | restart | same token |
| `test_no_keyring_falls_back_to_state_file` | command missing | token in `state.json` |
| `test_keyring_error_never_logs_token` | command fails | log has no token |

**Fix round (implementer stopped before coding; approved by Evgenii, Wed 18 Nov).** A137, A138.

| Test | Given | Expected |
|---|---|---|
| (conftest) autouse fixture | every test | `security` / `secret-tool` unavailable unless the test mocks them; older tests unchanged and passing |
| `test_token_never_in_argv` | install on macOS and Linux (mocked) | no argv of any call contains the token; it is on stdin |

**Fix round 2 (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** Non-UTF-8 output from `security` / `secret-tool` is decoded with replacement and never escapes `_run_keyring`; tests for the paths the review ran by hand.

| Test | Given | Expected |
|---|---|---|
| `test_keyring_non_utf8_output_falls_back` | the command prints invalid UTF-8 | no exception; token stays in `state.json` |
| `test_existing_state_token_moved_to_keyring` | a pre-T53 `state.json` with a token, keyring available | token in the keyring, `"token": null` in the file |
| `test_keyring_failure_keeps_token_in_state` | exit 1, timeout, `OSError`, read-back mismatch | token in `state.json` each time |
| `test_reregister_after_401_overwrites_keyring` | 401, register again | keyring holds the new token (`-U`) |
| `test_linux_restart_reads_token_back` | Linux, restart | same token from `secret-tool lookup` |

---

### T54: company vs personal accounts (NEXT_STEPS 4.3; contract first)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Contract (policy `tenants`) **merged Wed 18 Nov**.
**Files:** `proxy_addon.py`, `tenants.py` (new), tests.

| # | Question | Proposal |
|---|---|---|
| 1 | Contract | Policy gains optional `tenants`: per tool, the header to set (`anthropic-allowed-org-ids`, `X-GoogApps-Allowed-Domains`, `Restrict-Access-To-Tenants` …) and the value. |
| 2 | Agent | In `request` (before the scan, also with `X-Panopticon-Ext`): remove any such header the client sent, set the policy's. In `response`: a provider's tenant refusal → `account: personal` on that tool's next events; otherwise `corporate` when a tenant header was set, `unknown` without one. |

| Test | Given | Expected |
|---|---|---|
| `test_client_tenant_header_replaced` | client sends its own value | ours only |
| `test_tenant_header_set_even_with_ext_header` | browser + ext header | header set |
| `test_tenant_refusal_marks_personal` | provider's refusal response | next event `account: personal` |
| `test_no_tenant_policy_account_unknown` | no `tenants` | `account` left out |

**Fix round (review of Wed 18 Nov: changes needed; approved by Evgenii, Wed 18 Nov).** A143, A144.

| Test | Given | Expected |
|---|---|---|
| `test_refusal_from_other_provider_ignored` | ChatGPT's tenant header set; a 403 with Anthropic's refusal body | ChatGPT's account unchanged |
| `test_get_2xx_does_not_make_corporate` | refusal (personal), then a 200 to a GET | still `personal`; a 200 to a POST → `corporate` |
| `test_tenant_captured_at_request_time` | policy changes between request and response | the response is judged against the request's tenant |
| `test_refusal_body_capped` | a small gzip 4xx expanding to 9 MB | at most 64 KB decompressed; no refusal read; no stall |
| `test_non_ascii_tenant_value_rejected` | value `org-αβγ` | no header set; one log line without the value |
| `test_refusal_sends_ai_access_blocked_personal` | a refusal, twice within 5 minutes | one `ai_access` `blocked` with `account: personal` |

---

### T55: codenames (NEXT_STEPS 4.3; contract first)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Contract (policy `keywords`, category `codename`) **merged Wed 18 Nov**.
**Files:** `dlp/keywords.py` (new), `dlp/__init__.py`, `events.py` (mask), tests.

| # | Question | Proposal |
|---|---|---|
| 1 | Match | Whole word, case and Greek accents ignored (`_fold`), multi-word terms allowed; masked as `[CODENAME]` (nothing visible). |

| Test | Given | Expected |
|---|---|---|
| `test_codename_whole_word` | keyword `Atlas`, "the Atlas deal" | one `codename` |
| `test_codename_not_inside_word` | "Atlassian" | nothing |
| `test_codename_greek_accents_and_case` | `Αθηνά`, "αθηνα" | found |
| `test_codename_masked_fully` | snippet | nothing of it visible |

**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** A145. Files also: `redact.py`, `localscan.py`, `sync.py`.

| Test | Given | Expected |
|---|---|---|
| `test_redact_codename_whole_word_only` | keyword `Atlas`, body with `Atlas` and `Atlassian` and a JSON key `atlas_id`, mode redact | only the word `Atlas` becomes `[CODENAME]` |
| `test_redact_multiword_across_fields` | `Project Atlas` split across two JSON fields | no false match, no `RedactFailed` |
| `test_localscan_finds_codename` | `/scan` with a keyword in the policy | `codename` in the result |
| `test_policy_keywords_validated` | `keywords` not a list / items not strings / too long | policy rejected as A40, or keywords dropped (as the card's sync rule) |

---

### T56: document fingerprints (NEXT_STEPS 4.3; contract first)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Contract (category `confidential_doc` with a `label`, fingerprints schema and endpoints) **merged Wed 18 Nov**; still needs **server storage** (Dimitris).
**Files:** `fingerprint.py` (new, CLI and matcher), `dlp/__init__.py`, tests.

| # | Question | Proposal |
|---|---|---|
| 1 | Hashing | As the architecture doc: normalise (NFKC, lower case, accents and punctuation removed), 8-word shingles, HMAC-SHA256 with `hash_key`, first 8 bytes, keep values divisible by 4. ≥ 3 hits from one document → `confidential_doc` with its label. |
| 2 | Build | `python -m panopticon_agent.fingerprint docs/ --label "…"` reuses `extract/`, writes `fingerprints.json` (hashes and labels only). |

| Test | Given | Expected |
|---|---|---|
| `test_fingerprint_copy_detected` | a paragraph copied from a fingerprinted doc | `confidential_doc` with the label |
| `test_fingerprint_light_edit_detected` | a few words changed | still ≥ 3 hits |
| `test_fingerprint_unrelated_text_clean` | ordinary text | nothing |
| `test_fingerprint_file_has_no_text` | the built file | only hashes and labels |

**Fix round (review of Wed 18 Nov: privacy; approved by Evgenii, Wed 18 Nov).** A146. Files also: `proxy_addon.py`, `localscan.py`, `redact.py`, `events.py`, `sync.py`.

| Test | Given | Expected |
|---|---|---|
| `test_confidential_snippet_has_no_document_text` | a copied passage whose first kept shingle is 3 words in | snippet shows the label only; no word of the passage |
| `test_proxy_reports_confidential_doc` | proxy request with a copied paragraph, fingerprints synced | `dlp_match` `confidential_doc` with the label |
| `test_localscan_reports_confidential_doc` | `/scan` with a copied paragraph | `confidential_doc` with the label |
| `test_redact_confidential` | mode redact | the matched passage replaced by `[CONFIDENTIAL]` |
| `test_index_built_on_sync_thread` | a new set fetched | `scan()` gets a ready index; no build inside the scan |
| `test_fingerprints_fetched_when_version_differs` | announced version 2, held 1 | one GET, new set in use |
| `test_fingerprints_404_means_none` | 404 | no fingerprints, no crash |
| `test_invalid_fingerprints_keep_old_set` | invalid JSON / bad hash | old set kept |
| `test_dlp_match_label_per_document` | passages from two documents | one entry per label |

**Fix round 2 (approved by Evgenii, Wed 18 Nov).** Merge main (T54, T55, T57) into the branch, keeping both codenames and fingerprints everywhere they meet (`dlp/__init__.py`, `events.py`, `localscan.py`, `proxy_addon.py`, `redact.py`); `__main__.py` passes the synced fingerprints and hash key to `serve_localscan`. Up to 3 unmasked words at each end of a redacted passage (1 in 4 shingles kept) and the other re-review leftovers go to B94.

| Test | Given | Expected |
|---|---|---|
| `test_main_passes_fingerprints_to_localscan` | `main()` with fakes | `serve_localscan` gets callables returning the sync's fingerprints and hash key |
| `test_codename_and_confidential_together` | one body with a codename and a copied passage, mode redact | both found; `[CODENAME]` and `[CONFIDENTIAL]` in the body; snippet shows no passage text |
| (all T55 and T56 tests) | | still pass |

---

### T57: addresses (NEXT_STEPS roadmap; contract first)

**Status:** drafted Tue 17 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5). Contract (`address` in `dlp_category`; changes A80) **merged Wed 18 Nov**.
**Files:** `dlp/tier2.py`, `events.py`, tests.

| # | Question | Proposal |
|---|---|---|
| 1 | Rule | Presidio `LOCATION` counts only with a street pattern next to it (οδός/οδ./Λεωφ./street/St./Ave + number, or a 5-digit postcode); masked `[ADDRESS]`. |

| Test | Given | Expected |
|---|---|---|
| `test_greek_street_address_found` | "Λεωφ. Κηφισίας 12, 11526 Αθήνα" | `address` |
| `test_city_alone_not_address` | "I live in Athens" | nothing |
| `test_address_masked_fully` | snippet | `[ADDRESS]` |

**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** A147.

| Test | Given | Expected |
|---|---|---|
| `test_amount_near_city_not_address` | "Paid 12000 euros in Athens" | nothing |
| `test_saint_not_address` | "St. Andrew's day in London", "the street was busy in Paris" | nothing |
| `test_postcode_next_to_place_found` | "11526 Αθήνα", "Athens 11526" | `address` |
| `test_missed_formats_found` | each missed real format listed in the T57 review (finding 4) | `address` |
| `test_ordinary_sentences_no_address` | the reviewer's 50 ordinary sentences | 0 `address` |

---

### T58: unknown API keys by entropy (B7)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; one fix round (below), second review approve; merged Wed 18 Nov. Answers: URL paths = 3+ slashes or after '://'; KNOWN_KEY_PREFIXES merged with API_KEY_PATTERNS later (B76).
**Files:** `dlp/__init__.py`, `test_scan.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Rule | A 32+ character token within 20 characters after `key`, `secret`, `token`, `password`, `κλειδί` (whole word) with Shannon entropy > 4.0 bits per character (> 3.0 for hex-only) → `api_key`. Git hashes and UUIDs excluded. |

| Test | Given | Expected |
|---|---|---|
| `test_random_secret_after_key_word` | `api_key = "Zx8…"` (40 random chars) | `api_key` |
| `test_same_token_without_key_word` | the token alone | nothing |
| `test_git_hash_and_uuid_ignored` | `secret 3f2c…` (40 hex git sha), a UUID | nothing |
| `test_low_entropy_token_ignored` | `token aaaaaaaa…` | nothing |

**Fix round (review of Tue 17 Nov; approved by Evgenii, Tue 17 Nov).**

| Test | Given | Expected |
|---|---|---|
| `test_entropy_key_needs_a_digit` | `const key=getConfigurationPropertyFromRemoteServerEndpointWithFallback("default");` | nothing (a token with no digit is a name, not a key) |
| `test_entropy_key_skips_url_paths` | `key = "https://example.com/api/v2/organizations/acme-corp/repositories/panopticon-agent/pull-requests/12345"`; `token: /oauth2/authorize/v2/callback/organizations/acme-corp/integrations/github-enterprise` | nothing |
| `test_api_key_inside_api_key_counted_once` | `api_key = "sk-proj-Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA\u200b8eN2uX4z123"` | one `api_key` match (an `api_key` wholly inside another `api_key` is dropped) |
| `test_unknown_key_snippet_shows_last_four_only` | `redacted_snippet` for a T58 key with no known prefix | no leading character of the key visible; last 4 visible. Known prefixed keys keep (2, 4) (A25) |
| `test_random_secret_after_key_word` (existing) | | still `api_key` (its token has digits) |

---

### T59: the local scan API for local tools such as `clipctl`

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Wed 18 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; fix round (Host check), re-review approve with leftovers (B80); merged Wed 18 Nov (A133). Privacy row 2 still open: `clipctl watch` reads every copy. A teammate's `clipctl` is waiting on Evgenii for `:8897` access and a privacy sign-off.
**Files:** `localscan.py`, `__main__.py`, `test_localscan.py`.

| # | Question | Proposal |
|---|---|---|
| 1 | Access | A request with no `Origin` header (a local program, not a web page) is allowed when the agent was started with `--local-clients`; browsers always send `Origin`, so web pages stay blocked (A67). Same rules: nothing kept, nothing logged. |
| 2 | Privacy | `clipctl` sends clipboard text only when the user asks it to check; the agent sends no event for `/scan` calls (as today). |

| Test | Given | Expected |
|---|---|---|
| `test_no_origin_allowed_with_local_clients` | flag on, no Origin | 200 |
| `test_no_origin_refused_by_default` | flag off | 403 |
| `test_web_origin_still_refused` | flag on, `Origin: https://evil.example` | 403 |


**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov). Merge when the re-review passes.**

| Test | Given | Expected |
|---|---|---|
| `test_host_not_local_refused` | `--local-clients` on, no Origin, `Host: evil.example:8897` (DNS rebinding), on `/scan` and `/scan-file` | 403 |
| `test_local_hosts_allowed` | `Host` `127.0.0.1:8897`, `localhost:8897`, `[::1]:8897`, no Origin, flag on | 200 |
| `test_host_checked_for_extension_too` | allowed extension Origin, `Host: evil.example:8897` | 403 |
| `test_main_local_clients_without_extension_id` | `main(["--local-clients", ...])`, no `--extension-id` | the scan API starts with no extension ids and local clients on |
| `test_repeated_or_empty_origin_refused` | two Origin headers; `Origin: ""`; `Origin: null` (flag on) | 403 |

---

### T60: proxy cleanups (B61, B67, B68, B71, B72)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini (approve with leftovers, B78); merged Wed 18 Nov. Accepted: a CONNECT to an IP with an AI SNI is now a plain tunnel (B61), so T45 no longer sees pinned apps that connect by IP.
**Files:** `proxy_addon.py`, `pac.py`, `redact.py`, tests.

| Test | Given | Expected |
|---|---|---|
| `test_ext_header_removed_on_get` | GET with the header (B72) | header removed upstream |
| `test_redact_text_uses_first_content_type` | two Content-Type headers, redact (B71) | redacted with the first charset, no 403 |
| `test_redacted_body_encoded_by_us` | gzip body redacted (B67) | `raw_content` set by us; valid gzip; no mitmproxy encode cache use |
| `test_pac_matches_trailing_dot_host` | `chatgpt.com.` (B61) | proxied |
| `test_sni_only_ai_host_not_decrypted` | CONNECT to a non-AI host with an AI SNI (B61) | passed through |
| `test_no_duplicate_mask_entries` | first-pass non-policy match (B68) | listed once |

---

### T61: DLP cleanups (B65, B73, B74, B58)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Tue 17 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; look-alike budget raised to T38's 250 ms per call (Evgenii, Wed 18 Nov); merged Wed 18 Nov. Leftovers B79.
**Files:** `dlp/__init__.py`, `dlp/tier2.py`, tests.

| Test | Given | Expected |
|---|---|---|
| `test_hyphen_glued_word_not_lookalike` | `30-210-840-0874-or`, `ΑΦΜ 00000005-or` (B73) | nothing |
| `test_lookalike_group_before_punctuation` | `4lll llll llll llll.` (B73) | `credit_card` |
| `test_base64_after_url_slash` | `https://x.com/<b64 of a card sentence>` (B73) | found |
| `test_lookalike_only_body_fast` | 10 MB of `"llll "` (B74) | longest regex call ≤ 50 ms |
| `test_context_word_needs_word_end` | `vat1`, `α.φ.μ.foo` (B65) | not context words |
| `test_greek_label_words_not_person` | `Τηλέφωνο: …` (B58) | no `person_name` |

---

### T62: start-up, sync and tray cleanups (B51, B55, B64, B69, B70)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Wed 18 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; fix round (1a no-op `record` on the test fakes, 2a always `--` for notify-send); re-review approve with leftovers (B83); merged Wed 18 Nov.
**Files:** `__main__.py`, `sync.py`, `outbox.py`, `tray.py`, `events.py`, `local_ai.py`, tests.

| Test | Given | Expected |
|---|---|---|
| `test_servers_closed_if_startup_fails` | `make_tray` raises after the servers start (B69) | both closed |
| `test_empty_approved_alternative_becomes_null` | `""` (B69) | `None`, one warning |
| `test_cleaned_cached_policy_saved` | cached bad field (B69) | `state.json` rewritten |
| `test_put_refuses_empty_event_id` | `""` (B69) | `ValueError` |
| `test_tray_record_called_directly` | fakes with `record` (B64) | no `getattr` fallback |
| `test_notify_send_body_starting_with_dash` | body `-x` (B51) | `--` before the arguments |
| `test_lm_studio_detected` | process `lm-studio` (B55) | reported |
| `test_policy_401_and_invalid_retry` | pull 401 / invalid then OK (B70) | retried, tried-version not set |


**Fix round (the implementer's questions, Wed 18 Nov; Evgenii chose 1a and 2a).** Test changes only, then the implementer builds the whole card:
1. B64: the three older fakes in `tests/test_main.py` (`_FakeTray`, `_UnavailableTray`, `_FakeQuitTray`) get a no-op `record(self, tool, action, categories)`; `main()` then calls `tray_icon.record` directly, with no `getattr` fallback.
2. B51: on Linux `notify-send` always gets `--` before the title and body; `test_command_linux` expects `--` in the argv.
---

### T63: OS setup cleanups before the first real run (B41, B42, B43, B70)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Wed 18 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; fix round (T10 test gets `-t`, B43), re-review approve with leftovers (B81); merged Wed 18 Nov.
**Files:** `osconf/*`, `test_osconf.py`.

| Test | Given | Expected |
|---|---|---|
| `test_osconf_json_not_object_uninstall` | `[]` (B41) | warning, nothing crashes |
| `test_uninstall_partial_failure_keeps_rest` | one network service gone (B42) | the others restored, state kept for retry |
| `test_macos_uninstall_removes_trust_setting` | (B43) | `delete-certificate` with `-t` |
| `test_cert9_folder_not_file` | `cert9.db` is a folder (B70) | `-N` runs |


**Fix round (Wed 18 Nov; approved by Evgenii).** B43's test change: in `test_uninstall_removes_the_ca_by_hash` (T10) the expected argv becomes `["security", "delete-certificate", "-Z", sha1, "-t", keychain]`. No other test changes.

---

### T64: file extraction cleanups (B33, B35, B56)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Wed 18 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini (approve); merged Wed 18 Nov. Kept: text files over MAX_TEXT_CHARS are `scanned False` (fail_mode decides); form-typed JSON decodes `+` to a space. Leftovers B85.
**Files:** `extract/body.py`, `extract/files.py`, `proxy_addon.py`, tests.

| Test | Given | Expected |
|---|---|---|
| `test_text_file_char_limit` | a 3 MB text file (B56) | `scanned False` past `MAX_TEXT_CHARS` |
| `test_sniff_size_guard` | 20 MB direct call (B56) | refused |
| `test_one_is_json_rule` | both callers (B35) | same function |
| `test_form_json_strings_decoded` | form body that is JSON with `+` / `%0A` (B33) | decoded text |

---

### T65: MCP scan cleanups (B52, B57, B60)

**Status:** drafted Tue 17 Nov. **Approved by Evgenii, Wed 18 Nov.** Done: tests Gemini, code Opus 5.5, review Gemini; three fix rounds (Windows target leak, secret names); fourth review approve with leftovers (B82); merged Wed 18 Nov (A134, A135).
**Files:** `mcp_scan.py`, `test_mcp_scan.py`.

| Test | Given | Expected |
|---|---|---|
| `test_runner_name_any_case` | `NPX` (B60) | package read |
| `test_runner_flag_values_skipped` | `npx -p other pkg`, `uvx --from x y`, `pipx run --spec x y` (B60) | the package, not the flag value |
| `test_secret_key_names_whole_word` | `PUBLIC_KEY`, `KEY_FILE`, `MONKEY`, `TOKEN_EXPIRY` (B60) | no secret |
| `test_policy_entry_with_version` | `pkg@1.2` in the allow list (B60) | matches `pkg` |
| `test_whitespace_server_name_skipped` | name `"  "` (B57) | skipped |
| `test_windows_command_path_with_spaces` | `C:\Program Files\node\npx.cmd` (B52) | target = package |


**Fix round (review of Wed 18 Nov; approved by Evgenii, Wed 18 Nov).** Secret key names (replaces A97 "contains"): a name is secret when any of its words is `KEY`, `TOKEN`, `SECRET` or `PASSWORD` (words split on `_`, `-`, `.`, lower→upper and acronym→TitleCase, so `APIKey` is `API_Key`), unless it is `PUBLIC_KEY` or its last word is `FILE`, `PATH`, `EXPIRY`, `URL`, `ID`, `NAME` or `TYPE`.

| Test | Given | Expected |
|---|---|---|
| `test_windows_command_argument_never_target` | `C:\node\python.exe C:\Users\alice\secret.py`; `C:\Program Files\nodejs\node.exe C:\srv\index.js` | target is the executable's name (`python.exe`, `node.exe`), never from an argument |
| `test_windows_quoted_and_forward_slash_paths` | `"C:\Program Files\nodejs\node.exe" server.js`; `C:/Program Files/nodejs/node.exe` | target `node.exe` |
| `test_secret_key_names_with_qualifiers` | `AUTH_TOKEN_V2`, `KEY_1`, `APIKey`, `apiKey`, `API_KEY` with a literal value | secret |
| `test_secret_key_names_not_secret` | `KEY_FILE`, `TOKEN_EXPIRY`, `PUBLIC_KEY`, `MONKEY`, `KEY_PATH`, `TOKEN_URL` | no secret |


**Fix round 2 (re-review of Wed 18 Nov; same approval).** A73 holds: when an unquoted Windows command with spaces can't be split safely (the executable has no `.exe`/`.cmd`/`.bat`/`.com`, more than one such match, a `://`, or a second drive-letter path after it), the target is empty, as on `main` before T65.

| Test | Given | Expected |
|---|---|---|
| `test_windows_unsafe_split_gives_empty_target` | `C:\node\python C:\Users\alice\evil.exe`; `C:\node\script.py C:\Users\alice\secret.exe`; `C:\node\python C:\Users\alice\secret.bat`; `C:\node\curl https://secret.example.com`; `C:\node\npx --url https://internal.corp.com`; `C:\my.exe dir\python.exe` | target `""`; no argument, path folder or URL host in the event |
| (round 1 tests) | | still pass |

**Fix round 3 (re-review 3 of Wed 18 Nov; Evgenii chose option B).** An unquoted Windows command with spaces keeps a name only when it starts with a known install folder (`C:\Program Files\` or `C:\Program Files (x86)\`, any drive letter, any case); every other unquoted Windows command with spaces gives an empty target (as on `main` before T65). Quoted paths and paths without spaces are unchanged.

| Test | Given | Expected |
|---|---|---|
| `test_windows_relative_or_unc_argument_not_target` | `C:\node\python foo\evil.exe`; `C:\node\python \\server\share\evil.exe` | target `""` |
| `test_windows_program_files_keeps_name` | `C:\Program Files\nodejs\node.exe server.js`; `D:\PROGRAM FILES (X86)\tool\run.exe -x` | target `node.exe`, `run.exe` |
| `test_windows_other_folder_with_space_empty` | `C:\Users\Jane Doe\AppData\npx.cmd -y pkg` | target `""` |
| (round 1 and 2 tests) | | still pass |
---

### T66: pre-demo cleanups: flaky timing tests, PAC host case (B74, B85, B78)

**Status:** drafted Wed 18 Nov. **Merged Wed 18 Nov.** **Approved by Evgenii, Wed 18 Nov** (implementer: Opus 5.5).
**Files:** `agent/tests/test_scan.py` (one budget), `agent/panopticon_agent/pac.py`, `agent/panopticon_agent/proxy_addon.py` (`normalise_host` only), `agent/tests/test_pac.py`, `agent/tests/test_proxy_addon.py`; advisor: `.worktrees/gen-prompts.sh` / `gen-fix.sh` (agents run pytest with `PANOPTICON_TEST_SLOWDOWN=3`).
**Relies on:** A116, T43 (`_slowdown()`), T60.

| # | Question | Proposal |
|---|---|---|
| 1 | Flaky timing | `test_scan_of_many_matches_is_fast` uses `2 * _slowdown()` like the T38 tests (B85). The real budgets stay 2 s; local agent runs set `PANOPTICON_TEST_SLOWDOWN=3` (CI's factor) because five agents share the CPU. `test_long_digit_run_is_fast` stays as it is (B74: real budget). |
| 2 | PAC case | The PAC compares `host.toLowerCase()` (B78); browsers pass lower case, but a hand-typed or tool-built URL may not. |
| 3 | Trailing dots | `normalise_host` strips one trailing dot, like `allow_hosts` and the PAC (B78), so `chatgpt.com..` is not an AI host anywhere. |

| Test | Given | Expected |
|---|---|---|
| `test_scan_of_many_matches_budget_scaled` | `PANOPTICON_TEST_SLOWDOWN=3` | the budget is 6 s (read from the test's source, as `test_ci.py` does) |
| `test_pac_matches_upper_case_host` | `CHATGPT.COM`, `Claude.AI` through the PAC in node | proxy line, not DIRECT |
| `test_normalise_host_strips_one_dot` | `chatgpt.com.`, `chatgpt.com..` | `chatgpt.com`; `chatgpt.com.` (not an AI host) |

---

### T67: Linux browsers trust the CA; no half install without `certutil`

**Status:** drafted Thu 19 Nov. Waiting for Evgenii's approval (implementer: Opus 5.5).
**Found on:** Ubuntu 24.04 VM (Lima, arm64), Thu 19 Nov. Marios: "DLP doesn't log" on Ubuntu.
- Firefox is a snap on Ubuntu. Its profiles are in `~/snap/firefox/common/.mozilla/firefox`, which `firefox.py` does not search, and on Linux the `user.js` enterprise-roots line does nothing anyway (A140). Result: `Client TLS handshake failed ... unknown ca`, the prompt never reaches the scanner, nothing is logged, and `install` says "done". After `certutil -d sql:<snap profile> -A -t "C,," -n Panopticon -i <CA>` the same prompt was `warned {'credit_card': 1}`.
- Stock Ubuntu has no `certutil` (`libnss3-tools`). `install` sets the GNOME proxy first and then fails at the CA, so Chrome is sent to a proxy it doesn't trust.
- `tests/test_pac.py` calls `node` and fails where Node isn't installed.
**Files:** `agent/panopticon_agent/osconf/linux.py`, `agent/panopticon_agent/osconf/firefox.py`, `agent/panopticon_agent/osconf/__init__.py` (install order, uninstall), `agent/tests/test_osconf.py`, `agent/tests/test_pac.py` (skip only).
**Relies on:** A56, A58, A140 (changed by this card), T10, T39, T51, T63.

| # | Question | Proposal |
|---|---|---|
| 1 | Firefox on Linux | Add the CA to each Firefox profile's own NSS store with `certutil -d sql:<profile> -A -t "C,," -n Panopticon -i <CA>`, the command checked by hand on the VM. Profiles from the classic folder `~/.mozilla/firefox`, the snap folder `~/snap/firefox/common/.mozilla/firefox` and the Flatpak folder `~/.var/app/org.mozilla.firefox/.mozilla/firefox` (each via `profiles.ini` plus the `prefs.js` fallback, as today). The profiles changed go into osconf.json (A58); uninstall runs `-D -n Panopticon` on exactly those. The `user.js` line stays for macOS and Windows only. A140's manual-step line is returned only when a profile could not be changed. |
| 2 | A profile Firefox never started | A profile without `cert9.db` is skipped with one problem line ("start Firefox once, then run install again"); we don't create Firefox's database ourselves (`-N`), since Firefox would then own a database it didn't make. |
| 3 | Chromium snap | Same as Chrome's store, in the snap's home: `~/snap/chromium/current/.pki/nssdb`, only when `~/snap/chromium` exists. Unverified (no Chromium snap was run); the folder is from the snap's documented `$HOME` remap. Recorded and removed like the others. |
| 4 | `certutil` missing | On Linux, `install` checks `certutil` first (one run of `certutil -H`; `NOT_FOUND` from the runner = missing) and, if missing, changes nothing and returns `CERTUTIL_MISSING`, which now reads "certutil not found: sudo apt install libnss3-tools, then run install again". No osconf.json is written. |
| 5 | node | The two PAC tests that run the PAC in node are skipped (`pytest.mark.skipif(shutil.which("node") is None)`) with a reason; CI has node, so they still run there. |

| Test | Given | Expected |
|---|---|---|
| `test_linux_install_without_certutil_changes_nothing` | runner answers `NOT_FOUND` for `certutil` | problems == [CERTUTIL_MISSING]; no `gsettings set` call; no osconf.json |
| `test_certutil_missing_message_names_the_package` | | `CERTUTIL_MISSING` contains `libnss3-tools` and `apt install` |
| `test_linux_firefox_snap_profile_gets_the_ca` | a snap profile (profiles.ini + `cert9.db`) under `~/snap/firefox/common/.mozilla/firefox` | one `certutil -d sql:<that profile> -A -t C,, -n Panopticon -i <ca>` call; profile recorded in state |
| `test_linux_firefox_classic_and_flatpak_profiles_get_the_ca` | one classic and one Flatpak profile | one `-A` call each |
| `test_linux_firefox_profile_without_db_is_skipped` | snap profile folder with `prefs.js` but no `cert9.db` | no `certutil` call for it; one problem line saying to start Firefox once |
| `test_linux_firefox_all_done_no_manual_step` | every profile got the CA | no A140 manual-step line in problems |
| `test_linux_firefox_certutil_fails_manual_step` | `-A` fails for one profile | the manual-step line is returned; that profile not recorded |
| `test_linux_no_user_js_written` | Linux, a classic profile | no `user.js` created or changed |
| `test_macos_still_writes_user_js` | macOS profile | `user.js` line as before (T51 unchanged) |
| `test_linux_uninstall_removes_ca_from_recorded_profiles` | state lists two Firefox profiles | `certutil -d sql:<p> -D -n Panopticon` for exactly those two; state entry removed |
| `test_linux_uninstall_keeps_entry_when_delete_fails` | `-D` fails for one | a problem line; that profile stays in state so the next uninstall retries |
| `test_linux_chromium_snap_store_gets_the_ca` | `~/snap/chromium` exists | `certutil` `-A` on `sql:~/snap/chromium/current/.pki/nssdb` (created with `-N` first if `cert9.db` is missing, as for Chrome) |
| `test_linux_no_chromium_snap_no_call` | no `~/snap/chromium` | no call for that store |
| `test_linux_second_install_records_each_profile_once` | install twice | each profile once in state |
| `test_pac_tests_skip_without_node` | `shutil.which("node")` is None | the two node PAC tests are skipped with a reason, not failed |

**Fix round (Thu 19 Nov, after review: changes needed on the test side only).** Code `e56af1a` matches the card. The four failing tests follow from the approved card, so the test writer changes them; two small code fixes from the review get a test first.
- Test writer, existing tests (only these assertions): `test_pac.py`: `@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")` on `test_pac_matches_trailing_dot_host` and `test_pac_matches_upper_case_host`. `test_osconf.py`: `test_linux_missing_tools_are_reported` expects the new `CERTUTIL_MISSING` and no `gsettings set`; `test_firefox_linux_profiles_from_profiles_ini` expects the profiles found and no `user.js` on Linux (profile discovery is what it checks); `test_firefox_linux_manual_step_problem` expects the "start Firefox once" line for a profile without `cert9.db`. `test_nssdb_certutil_missing`: its runner answers `NOT_FOUND` for every `certutil` call, and it expects `[CERTUTIL_MISSING]` from install. `test_linux_chromium_snap_store_gets_the_ca` (first round): its fixture creates `~/snap/chromium/current`, not only `~/snap/chromium` (the snap is installed and was started once); its expectations stay.

| Test | Given | Expected |
|---|---|---|
| `test_linux_uninstall_forgets_deleted_firefox_profile` | a recorded Firefox profile whose folder (or `cert9.db`) is gone at uninstall | no `certutil -D` call for it, no problem line, the entry leaves state |
| `test_linux_chromium_snap_needs_current` | `~/snap/chromium` exists but `~/snap/chromium/current` does not | no `certutil` call for the Chromium store and no folder created under `~/snap/chromium` |
| `test_linux_same_certutil_problem_once` | `-A` fails for both Chrome's and the Chromium snap's store | the "certutil -A failed" line appears once |

---

### T68: an unreadable Firefox folder doesn't crash `install`

**Status:** drafted and approved Thu 19 Nov (Evgenii: "merge T67 and start T68"). Implementer: Opus 5.5.
**Found on:** the first real `install` on Evgenii's Mac, Thu 19 Nov. macOS privacy protection (TCC) lets Terminal see that `~/Library/Application Support/Firefox/Profiles` exists but not list it. `find_profiles` calls `root.iterdir()` unguarded, so `install` died with `PermissionError: [Errno 1] Operation not permitted` after the proxy, CA and variables were set. They had been saved to osconf.json by then, so `uninstall` still undid them, but the user saw a traceback and Firefox was not set up. On a judge's Mac with Firefox, `install` would crash the same way.
**Files:** `agent/panopticon_agent/osconf/firefox.py`, `agent/panopticon_agent/osconf/__init__.py` (the Firefox step in `install` only), `agent/tests/test_osconf.py`.
**Relies on:** A58, A140, T51, T67.

| # | Question | Proposal |
|---|---|---|
| 1 | Where to catch | In `firefox.py`, every place that touches a Firefox folder: listing the profile root, checking `prefs.js` / `cert9.db` in each profile, reading `profiles.ini` (already guarded). An `OSError` there skips that folder or profile and marks the scan "unreadable"; nothing is raised. |
| 2 | Interface | New `scan_profiles(home: Path, system: str) -> tuple[list[Path], bool]`: the profiles found, and True if any Firefox folder or profile could not be read. `find_profiles` stays (returns only the list) so existing callers and tests don't change. `enable_enterprise_roots` (macOS, Windows) and `add_ca_to_profiles` (Linux) use `scan_profiles`. |
| 3 | What the user sees | When the scan was unreadable: one problem line, `FIREFOX_UNREADABLE` = "Firefox profiles could not be read (on macOS: give your terminal Full Disk Access in System Settings, Privacy & Security), then run install again; or import the CA in Firefox by hand". No path or user name in it. Profiles that could be read are still set up. |
| 4 | Belt and braces | `install` wraps the Firefox step: any `OSError` that still escapes it becomes the same problem line, and `install` goes on to the service step and the final save. `install` never ends in a traceback because of Firefox. |

| Test | Given | Expected |
|---|---|---|
| `test_scan_profiles_unlistable_root_no_crash` | macOS; the `Profiles` folder exists but listing it raises `PermissionError` (monkeypatched), no profiles.ini | `([], True)`, no exception |
| `test_scan_profiles_keeps_readable_ini_profiles` | profiles.ini lists a readable profile; listing the `Profiles` folder raises `PermissionError` | that profile in the list, unreadable True |
| `test_scan_profiles_profile_stat_error_skipped` | two profiles; checking `prefs.js` in one raises `PermissionError` | the other profile found; unreadable True |
| `test_scan_profiles_all_readable_flag_false` | normal readable profiles | the profiles; unreadable False |
| `test_find_profiles_unchanged_on_permission_error` | as the first test | `find_profiles` returns `[]` and does not raise |
| `test_install_macos_firefox_unreadable_finishes` | `install` on Darwin with mocked commands; listing Firefox's `Profiles` raises `PermissionError` | no exception; proxy, CA and variable steps ran; osconf.json saved with them; problems == [FIREFOX_UNREADABLE] |
| `test_firefox_unreadable_line_no_path` | as above | the problem line contains "Full Disk Access" and neither the home path nor the user name |
| `test_install_linux_firefox_unreadable_finishes` | Linux, a snap Firefox folder whose listing raises `PermissionError` | no exception; FIREFOX_UNREADABLE in problems; Chrome's store still got the CA |
| `test_install_firefox_step_unexpected_oserror` | `enable_enterprise_roots` monkeypatched to raise `OSError` | `install` returns FIREFOX_UNREADABLE among the problems, runs the final save, raises nothing |
| `test_uninstall_after_firefox_unreadable_install` | the install above, then `uninstall` | everything recorded is undone; no Firefox problem line |

---

### T69: traffic-gen sends fresh random values every pass

**Status:** approved Thu 19 Nov (Evgenii: "make more real tests", chose "random values only", then "start the tasks"); question 5 is A148. Implementer: Opus 5.5.
**Why:** traffic-gen sends the same 14 prompts from prompts.jsonl in a loop, so the demo feed repeats and the DLP only ever sees four fixed values. With fresh values every pass, the live precision and recall in the traffic-gen log measure the real DLP on values it has never seen.
**Files:** `demo/traffic-gen/gen.py`, `agent/tests/test_demo_traffic_gen.py`. (AGENTS.md and A148 are already updated on main.)
**Relies on:** T25, A99, A101, A103, A115 (AFM/AMKA need a context word), A18/A22 (API key shapes), A23 (email).

| # | Question | Proposal |
|---|---|---|
| 1 | Where the values come from | New pure functions in `gen.py`, standard library only, all taking a `random.Random`: `make_card(rng) -> str` (16 digits, Visa `4` or Mastercard `51`-`55` start, Luhn valid), `make_iban(rng) -> str` (GR, 27 characters, mod-97 check digits), `make_afm(rng) -> str` (9 digits, AFM check digit, not all zeros), `make_amka(rng) -> str` (a real DDMMYY date, 4 digits, Luhn), `make_api_key(rng) -> str` (one of the shapes `sk-`, `AKIA`, `ghp_`, `AIza`, at the lengths the DLP expects), `make_email(rng) -> str` (random Latin first/last name at `example.com`, `example.org` or `example.net` only, RFC 2606). |
| 2 | How a value is written | Cards and IBANs are written sometimes in groups of 4 with spaces, sometimes as one run; cards also with dashes. The other values plain. |
| 3 | The prompts | New pure `make_prompts(rng, count: int) -> list[dict]`, same shape as prompts.jsonl (`{"text", "expect"}`). About 25 templates kept in `gen.py` (English and Greek, each with `{card}`, `{iban}`, `{afm}`, `{amka}`, `{api_key}`, `{email}` slots; some with two), plus about 10 clean templates (no slot). AFM and AMKA templates always have a context word next to the number (A115). `expect` is the set of slots the template used. At least a quarter of each pass is clean; when `count >= 12` every tier-1 category appears at least once. |
| 4 | One pass | New pure `build_pass(fixed: list[dict], rng, count: int) -> list[dict]`: the fixed prompts.jsonl rows, then `count` generated ones (default 20, env `TRAFFIC_GEN_RANDOM`; 0 = the old fixed-only behaviour). `main` makes one `random.Random` per process; env `TRAFFIC_GEN_SEED` (optional) makes runs repeatable. The log line at the end of a pass also says how many prompts were generated. Prompt text and values are still never logged. |
| 5 | Privacy rule (A148) | AGENTS.md says test data uses published test values only. A random valid card, IBAN, AFM or AMKA may by chance equal a real one. Proposal: an exception for traffic-gen only (new A-row): generated values live only in traffic-gen's memory and in requests to mock-ai inside the Compose network; mock-ai logs sizes only; the agent sends the server only a masked snippet and a keyed hash. Unit tests and prompts.jsonl keep the published values; the existing `test_prompts_use_published_test_values_only` stays. |

| Test | Given | Expected |
|---|---|---|
| `test_make_card_found_by_dlp` | `make_card` with seeds 0-199, each put in "card {value} please" | `scan` finds one `credit_card` match whose digits equal the value's digits |
| `test_make_iban_found_by_dlp` | `make_iban`, seeds 0-199, in a sentence | one `iban` match, value equal without spaces; `iban_ok` True |
| `test_make_afm_found_by_dlp` | `make_afm`, seeds 0-199, after "ΑΦΜ" | one `afm` match; `afm_ok` True |
| `test_make_amka_found_by_dlp` | `make_amka`, seeds 0-199, after "ΑΜΚΑ" | one `amka` match; `amka_ok` True |
| `test_make_api_key_found_by_dlp` | `make_api_key`, seeds 0-199 | one `api_key` match equal to the value; all four shapes appear across the seeds |
| `test_make_email_reserved_domains_only` | `make_email`, seeds 0-199 | `scan` finds it as `email`; the domain is example.com, .org or .net |
| `test_make_prompts_expect_equals_scan` | `make_prompts(Random(seed), 20)` for seeds 0-49 | for every prompt, the set of tier-1 categories `scan` finds equals the set in `expect` (clean prompts: none) |
| `test_make_prompts_mix` | `make_prompts(Random(seed), 20)`, seeds 0-49 | at least 5 clean prompts; all six tier-1 categories present; every `expect` value is a contract `dlp_category` |
| `test_make_prompts_varies` | 100 prompts from one seed | no text repeats more than twice; both Greek and English templates; cards both grouped and ungrouped |
| `test_make_prompts_same_seed_same_prompts` | two `Random(7)` | identical lists; `Random(8)` gives a different list |
| `test_build_pass_fixed_then_generated` | 3 fixed rows, `count=5` | 8 rows, the first 3 equal to the fixed ones |
| `test_build_pass_zero_is_fixed_only` | `count=0` | exactly the fixed rows |
| `test_run_once_logs_no_prompt_text` | `run_once` on generated prompts with a fake send, caplog at DEBUG | no generated value and no prompt text in any log record |
| `test_gen_stdlib_only` | the imports in `gen.py` (ast) | only standard-library modules |

---

### T70: "Try it" page and `scripts/try.sh`: test the DLP in Docker with your own text

**Status:** approved Thu 19 Nov (Evgenii: "approve, start T70"); the files outside `agent/` listed here are part of the approval. Implementer: Opus 5.5.
**Why:** in Docker only traffic-gen's fixed prompts reach the agent. A judge (or Evgenii) should be able to type any text, or drop a file, and see what the real agent in the container does with it, with nothing installed on the laptop.
**Files:** new `demo/try/` (`Dockerfile`, `try.py`, `index.html`), `demo/mock-ai/server.py` (echo, below), `docker-compose.yaml` (the `try` service; `agent-headless` gets one published port and `--local-clients`), new `scripts/try.sh`, `scripts/fresh-clone-check.sh` (two checks added at the end of the demo section), new `agent/tests/test_demo_try.py`, `agent/tests/test_demo_mock_ai.py`, `agent/tests/test_demo_compose.py`. Docs (TESTING.md, READMEs) are the advisor's after the merge.
**Relies on:** T25, A99, A100, A101, A103, A105 (demo-linux-01 is "Demo Workstation", block policy), A67/T59 (`--local-clients`), T47 (403 body shape).

| # | Question | Proposal |
|---|---|---|
| 1 | Where it runs | A `try` service, Python 3.12 slim, standard library only, `network_mode: "service:agent-headless"` like traffic-gen (A99), so it reaches the proxy on 127.0.0.1:8899 and the scan API on 127.0.0.1:8897. It listens on 0.0.0.0:3200 inside that namespace (Docker's port publishing needs it); the port is published on `agent-headless` as `127.0.0.1:3200:3200`. The agent's own ports stay on 127.0.0.1 and are not published. |
| 2 | What a try does | `POST /api/try {"text"}`: (a) `POST 127.0.0.1:8897/scan` → categories and masked text; (b) the text as `{"messages":[{"role":"user","content":text}]}` through the proxy to `https://mock-ai/v1/chat` (as traffic-gen, trusting only the mitmproxy CA). `POST /api/try-file` (raw bytes, `X-File-Name`): `/scan-file`, then a multipart upload through the proxy to the same mock-ai path. |
| 3 | What the page shows | `classify(sent, status, ai_received, categories) -> dict` (pure): `blocked` (403; the coach message from the T47 error body), `redacted` (200, and what mock-ai received differs from what was sent; shows what it received), `passed` (200, unchanged, categories found: "logged or warned, per the policy"), `clean` (200, no categories), `error` (no answer: "is agent-headless running?"). Always the categories and counts, never echoing values in the server log. Plus a link to the dashboard's events page. |
| 4 | mock-ai echo | `reply()` adds `"received"`: the request body as UTF-8 (errors replaced), at most 4000 characters. It still logs sizes only. traffic-gen ignores the body, so it is unaffected. |
| 5 | `scripts/try.sh` | `scripts/try.sh "text"` or `scripts/try.sh -f FILE`: calls `127.0.0.1:3200`, prints the result in a few lines (result, categories, coach message or what the AI site received). Needs only `curl` and `python3` (already needed by fresh-clone-check). |
| 6 | Privacy | The try server never logs text, file names or values (sizes and results only). Text exists only in the browser, in the request, and in the agent (which sends masked snippets). |
| 7 | Policy | Events count for demo-linux-01 ("Demo Workstation", block for the six tier-1 categories, A105). Changing that employee's policy on the dashboard to warn or redact shows the other results within one heartbeat. |
| 8 | fresh-clone-check | Two more checks: `127.0.0.1:3200/` serves the page; `/api/try` with the published card `4111 1111 1111 1111` returns `blocked`. |

| Test | Given | Expected |
|---|---|---|
| `test_classify_blocked` | status 403, T47 JSON error body with a message, categories `[credit_card]` | `blocked`, the message, the categories |
| `test_classify_redacted` | 200, ai_received has `[REDACTED:iban]` where the sent text had the IBAN | `redacted`, ai_received shown |
| `test_classify_passed_with_findings` | 200, ai_received equal to sent, categories `[email]` | `passed`, categories `[email]` |
| `test_classify_clean` | 200, unchanged, no categories | `clean` |
| `test_classify_no_answer` | status None | `error` with the agent-headless hint |
| `test_handle_try_uses_injected_scan_and_send` | `handle` with fake scan and send | both called with the same text; JSON answer has the classify fields |
| `test_handle_try_file` | `/api/try-file`, fake scan_file and send_file, `X-File-Name: a.pdf` | both called with the bytes; answer classified |
| `test_handle_rejects_bad_input` | empty text, a non-JSON body, text over the size limit, an unknown path | 400 / 400 / 413 / 404, nothing sent |
| `test_handle_serves_page` | `GET /` | 200, `text/html`, the contents of index.html |
| `test_try_logs_no_text` | a try with a card number and a file name, caplog DEBUG | neither the text, the card nor the file name in any log record |
| `test_try_stdlib_only` | the imports of `try.py` (ast) | only standard-library modules |
| `test_mock_ai_echoes_received` | `reply("POST", "/v1/chat", body)` | `data["received"]` equals the body text; no body text in the log |
| `test_mock_ai_received_capped` | a 10 000-character body | `received` is the first 4000 characters |
| `test_compose_try_service` | docker-compose.yaml | `try` exists, no profile, `network_mode: service:agent-headless`; agent-headless publishes `127.0.0.1:3200:3200` and only that; its command has `--local-clients` |
| `test_try_script_uses_try_port` | `scripts/try.sh` | exists, executable, calls `127.0.0.1:3200`, handles `-f` |

**Fix round (Thu 19 Nov, after review: changes needed; approved by Evgenii: "approve, start the fix round").** Code `5970c97`; review findings 1-4. Evgenii keeps the 900 KB file cap (raising it to 10 MiB is B98).
- `scan_file_bytes` sends `X-File-Name` to `/scan-file` still percent-encoded (ASCII only), so a Greek or other non-Latin-1 name never raises; the multipart `filename` stays as now.
- `classify`: status 200 with `ai_received` None is `error` ("the AI site's answer could not be read"), never `clean` or `passed`.
- mock-ai's `reply()` adds `"truncated": bool` (True only when the echo was cut at 4000 characters). try compares only the start of the sent text, and drops the echo's last character first, only when `truncated` is True; otherwise it compares the whole text, so a short echo is a change (`redacted`), and a lone surrogate at the cut never counts as one. `send`'s return and `classify`'s inputs may carry the flag; the test writer picks the shape from the code and says so in the report.
- The text-try log line logs bytes (`len(text.encode("utf-8"))`).

| Test | Given | Expected |
|---|---|---|
| `test_scan_file_non_latin1_name_no_crash` | `scan_file_bytes(b"hello", "αρχείο.pdf")` with the HTTP call replaced by a fake that records the headers | no exception; the recorded `X-File-Name` is ASCII and percent-decodes to `αρχείο.pdf` |
| `test_classify_200_without_echo_is_error` | status 200, `ai_received` None, with and without categories | `error` both times |
| `test_classify_short_echo_not_truncated_is_redacted` | sent `"hello world"`, 200, echo `"hello"`, not truncated | `redacted` |
| `test_classify_truncated_echo_split_emoji_not_redacted` | sent `"a" * 3951 + "😀" + "b" * 10`, 200, echo = what mock-ai's `reply()` returns for that prompt's JSON body (truncated) | not `redacted` (`clean` with no categories) |
| `test_mock_ai_truncated_flag` | `reply()` with a 100-character body and with a 10 000-character body | `truncated` False, then True |


**Port moved to 3200 (Thu 19 Nov, Evgenii: "move it to 3200").** After the merge, 3100 turned out to be the extension's test chat (`dev/test-chat`, fixed in `extension/manifest.json` and `sites.js`), so with the stack up the test chat could not start. The advisor changed 3100 to 3200 in the T70 files and the two port tests; no other change.
---

### T71: try page v2: policy settings on the page, a proper design, and a "Try it" link in the dashboard

**Status:** approved Thu 19 Nov (Evgenii: "on the try it page add more settings and add it to the navbar"). Implementer: Opus 5.5.
**Why:** to show the loop (detect → tighten → enforce) a visitor now has to switch to the dashboard's Policies page and find Demo Workstation. The page should let them change the demo laptop's policy right next to the composer and see the agent pick it up, and it should look like part of the product.
**Files:** `demo/try/try.py`, `demo/try/index.html`, `docker-compose.yaml` (the `try` service gets `SERVER_URL: http://server:8080`), `agent/tests/test_demo_try.py`, `dashboard/src/components/Layout.tsx` (one nav item; Dimitris's file, approved by Evgenii for this line). Docs are the advisor's after the merge.
**Relies on:** T70, A105, A148; contract `policy.schema.json` (`record`, `update_request`), `GET /api/policies`, `PUT /api/policies/{id}`, `GET /api/agents`.

| # | Question | Proposal |
|---|---|---|
| 1 | Which policy the settings change | Only the employee override "Demo Workstation" (the one `demo-linux-01` uses, A105), found by `GET /api/policies` (scope `employee`, scope_name `Demo Workstation`). Never the default or a department. |
| 2 | Settings on the page | Mode (Monitor / Warn / Redact / Block); data categories as checkboxes: the six tier-1, `codename`, `confidential_doc`, and the Presidio three (`person_name`, `phone`, `address`, labelled "Presidio, tier 2"); codenames (the policy's `keywords`, comma-separated); "Block Mock AI entirely" (`Mock AI` in `blocked_ai_tools`); fail mode (open / closed); coach message. "Reset to demo default" puts back A105: block, the six tier-1 categories, fail closed, no keywords, Mock AI not blocked, the coach message it had at first start. |
| 3 | How they are saved | try.py proxies: `GET /api/settings` reads the record (and the agent status below); `PUT /api/settings` sends a full `update_request` with `expected_version` to `PUT /api/policies/{id}`, keeping every field the page doesn't edit (`allowed_ai_tools`, `approved_alternative`, `tenants`; `allowed_mcp_servers` left out). A 409 comes back as 409 "someone else changed it, reload". A 401/403 (dashboard login on) comes back as "settings need DASHBOARD_LOGIN=off". Values are checked before sending (mode, fail mode and categories from the contract enums; coach message at most 500 characters; at most 20 keywords). |
| 4 | Agent status | `GET /api/settings` also returns `demo-linux-01`'s status and `policy_version` from `GET /api/agents`, and the policy record's version. The page shows "applied by the agent" when they match, else "waiting for the agent (up to ~30 s)", polling every 3 s until it matches. |
| 5 | Results | Each try also shows the masked text from `/scan` (the T70 card row 2 left it out) and the time it took. A history of this session's tries (newest first, at most 20) lives only in the page's memory: never stored, never logged. A link to the dashboard's Logs page. |
| 6 | Samples | Buttons that fill the composer: card, IBAN, ΑΦΜ, ΑΜΚΑ, API key, email, person name, phone, address, a Greek sentence, a clean prompt, a mixed one. Published test values only (A148 does not apply to the page). |
| 7 | Design | One self-contained `index.html`, no external files: the dashboard's look (system font, its neutral palette and accent, cards with 1px borders, 8px radius), light and dark from the system, works at 375 px wide, keyboard usable, visible focus, results announced to screen readers (`aria-live`). Two columns on a wide screen (composer + result left, settings + status right), one column on a phone. |
| 8 | Dashboard link | `Layout.tsx`: a "Try it" item at the end of the nav, a plain link to `http(s)://<same host>:3200/`, opening in a new tab, marked as external. No other dashboard change. |
| 9 | Privacy | Unchanged from T70: the try server logs no text, value, file name, coach message or keyword; the settings proxy logs only the field names changed and the status. |

| Test | Given | Expected |
|---|---|---|
| `test_settings_get_finds_demo_policy` | fake server: three policy records (default, a department, Demo Workstation) and an agents list with `demo-linux-01` | 200; the Demo Workstation fields; agent status and both versions |
| `test_settings_get_no_demo_policy` | no Demo Workstation record | 503 with a message, nothing written |
| `test_settings_put_sends_full_update_request` | `PUT /api/settings` mode redact, categories + person_name | one `PUT /api/policies/<id>` with `expected_version`, every required field, the unedited fields kept, no `allowed_mcp_servers` |
| `test_settings_put_rejects_bad_values` | unknown mode; unknown category; coach message of 501 characters; 21 keywords | 400 each, nothing sent |
| `test_settings_put_conflict` | the server answers 409 | 409 with the reload message |
| `test_settings_put_login_on` | the server answers 401 | the "DASHBOARD_LOGIN=off" message |
| `test_settings_block_mock_ai_toggle` | the toggle on, then off | `Mock AI` added to, then removed from `blocked_ai_tools`; other tools untouched |
| `test_settings_reset_restores_demo_default` | `POST /api/settings/reset` | block, six tier-1 categories, closed, no keywords, Mock AI not blocked |
| `test_try_answer_has_masked_text_and_time` | a try with a fake scan returning masked text | answer has `masked_text` and an integer `elapsed_ms` |
| `test_settings_logs_no_values` | a PUT with a coach message and keywords, caplog DEBUG | neither appears in any log record |
| `test_page_has_settings_and_samples` | index.html | has the mode control, every category checkbox listed in row 2, the reset button, the sample buttons, an `aria-live` region; no `<script src` or `<link href` to another host |
| `test_compose_try_has_server_url` | docker-compose.yaml | `try` has `SERVER_URL: http://server:8080` |
| `test_dashboard_nav_links_try_page` (vitest, `dashboard/`) | Layout rendered | a "Try it" link whose href ends in `:3200/` and opens in a new tab |

**Fix round (Thu 19 Nov, after review: changes needed; Evgenii: "yes").** Code `3418daa`. The Go server's `PUT /api/policies/{id}` refuses unknown fields and knows neither `keywords` nor `tenants`, and its categories are only the six tier-1 plus `source_code`, `person_name`, `phone` (`server/internal/contract/dashboard.go`, `event.go`), so every save from the page failed.
- The page and `try.py` send only fields the server accepts: never `keywords` or `tenants`. The codenames box goes; the category checkboxes are the six tier-1 plus `person_name` and `phone` (Presidio). `codename`, `confidential_doc` and `address` go from the page and from what `try.py` accepts (400).
- Coach message at most 280 characters (contract, server and database), not 500.
- Fail mode has a third choice, "company default" (`null`), selected when the record has no fail mode.
- `dlp_categories` are de-duplicated before sending.
- The browser sends the `version` it loaded; `try.py` uses it as `expected_version`, so a stale tab gets the 409 "reload" message.
- The file picker shows a visible focus ring when reached with the keyboard.
- Test writer: change only the assertions in `test_page_has_settings_and_samples`, `test_settings_put_rejects_bad_values` and `test_settings_put_sends_full_update_request` that name the removed fields or categories, or the 500 limit.

| Test | Given | Expected |
|---|---|---|
| `test_settings_put_only_server_fields` | any `PUT /api/settings`, and reset | the body sent has no `keywords` and no `tenants` key |
| `test_settings_put_rejects_server_unknown_categories` | `codename`, `confidential_doc` or `address` | 400 each, nothing sent |
| `test_settings_put_dedupes_categories` | `["iban", "iban", "phone"]` | sent as `["iban", "phone"]` |
| `test_settings_put_uses_browser_version` | the browser sends version 7, the record is now 8 | `expected_version` 7 is sent (so the server answers 409) |
| `test_settings_fail_mode_default_is_null` | the browser sends `fail_mode: null` | `null` sent; the page has a "company default" fail-mode choice |

### T72: unredact: numbered placeholders out, real values back in the AI's answer

**Status:** approved Thu 19 Nov (Evgenii: "approve, start T72"). Implementer: Opus 5.5. Branch `agent/T72-laya-unredact` (worktree `.worktrees/T72`). The context model (Laya) is not in this task: a spike on Thu 19 Nov (multilingual and vega checkpoints, five English and Greek prompts) found it scores every word of a prompt about the same, so it can't say which words are the secret; left for later.
**Why:** in `redact` mode the AI's answer comes back with `[REDACTED:email]` where the user's own values were, so the answer is hard to use. With numbered placeholders the agent knows which value each one stood for and puts the real value back into the answer on the way in. The AI never sees the value; the user reads a normal answer.
**Files:** `agent/panopticon_agent/redact.py`, new `agent/panopticon_agent/unredact.py`, `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/__main__.py` (one flag), `demo/mock-ai/server.py`, `demo/try/try.py`, `demo/try/index.html`; tests `agent/tests/test_unredact.py` (new), `test_redact.py`, `test_proxy_addon.py`, `test_main.py`, `test_demo_mock_ai.py`, `test_demo_try.py`. Docs are the advisor's after the merge.
**Relies on:** A62, A70, A113, A121, A145, A146, T44, T70, T71.

| # | Question | Proposal |
|---|---|---|
| 1 | Placeholder format | `[REDACTED:<category>_<n>]`, e.g. `[REDACTED:email_1]`, `[REDACTED:credit_card_2]`; codenames `[CODENAME_<n>]`. Numbered per category from 1 in order of first appearance in the request. The same value twice gets the same placeholder. The `[REDACTED:` prefix stays, so the try page, docs and judges still recognise it. `[CONFIDENTIAL]` (a copied document passage, A146) stays unnumbered and is never put back. |
| 2 | Where the value-to-placeholder map lives | Only in memory, in `flow.metadata` of that one request (or WebSocket connection), and dropped once the answer is restored. Never logged, never in an event, the outbox, a file or an error message. Events are unchanged (snippet and hash as today). |
| 3 | Tier 2 second pass (A113) | The numbering continues across passes: one map per request. |
| 4 | Whole answers | New `response` step (after the T54 account step, on the event loop): when the request has a map, read the answer as text (decoded, at most the same size cap as requests; over it, leave the answer as it is), replace every placeholder with its value and set the body back. JSON and SSE answers get the value JSON-escaped (`json.dumps(v)[1:-1]`), so a quote or backslash in a name can't break the JSON. |
| 5 | Streamed answers (SSE) | mitmproxy buffers the whole answer by default (we never set `stream_large_bodies`; unverified on a real ChatGPT stream), so the `response` step sees every event. For `text/event-stream`: parse each `data:` event as JSON; join the string values under the keys `content`, `text`, `delta`, `v` across events in order; find placeholders in the joined text, even when cut across events; write the real value into the event where the placeholder starts and remove the rest of the placeholder from the following events. Events that change are written back with `json.dumps`; others are left byte for byte. A `data:` that is not JSON is handled as plain text (whole placeholders only). Which real sites use these keys is unverified (smoke run). |
| 6 | WebSocket answers | Server-to-client text messages on a connection whose client messages were redacted: whole placeholders in one message are restored; one cut across two messages stays as it is (backlog). |
| 7 | On/off | On by default. `--no-unredact` turns it off (placeholders still numbered). A policy field would need a contract and server change, so not now. |
| 8 | Failure | Restoring must never break or block an answer: any error leaves the answer as the AI sent it and logs only the error's class name. A log line per answer gives only the number of placeholders put back. |
| 9 | Demo | mock-ai adds `reply_echo`: "You wrote: " + what it received (so the placeholders are in the answer and the agent puts the values back), and `received_b64`: what it received, base64 (the agent can't touch it, so the page can still show what the AI really saw). The try page shows both on a redacted try: "What the AI saw" (placeholders) and "Answer you got back" (values restored), and uses `received_b64` instead of `received` to tell redacted from passed. |
| 10 | Privacy | The real values come back only to the same request's own answer, on the same machine. The placeholder text is not sensitive. |

| Test | Given | Expected |
|---|---|---|
| `test_redact_body_numbers_placeholders` (`test_redact.py`) | a body with two emails and one card | `[REDACTED:email_1]`, `[REDACTED:email_2]`, `[REDACTED:credit_card_1]`, and the map from each placeholder to its value |
| `test_redact_body_same_value_same_placeholder` | the same email three times | all three `[REDACTED:email_1]`, one map entry |
| `test_redact_body_codename_numbered` | two codenames | `[CODENAME_1]`, `[CODENAME_2]` |
| `test_redact_body_confidential_not_in_map` | a fingerprinted passage | `[CONFIDENTIAL]`, nothing in the map |
| `test_redact_numbering_continues_second_pass` | tier 1 then a tier-2 name in pass 2 (A113) | numbers don't restart; the map holds both |
| `test_restore_text_puts_values_back` (`test_unredact.py`) | "Hi [REDACTED:email_1]" and its map | the email in place |
| `test_restore_text_unknown_placeholder_left` | a placeholder not in the map | left as it is |
| `test_restore_json_escapes_value` | a JSON answer, a value with `"` and `\` | still valid JSON, parses to the value |
| `test_restore_sse_whole_placeholder` | SSE events, one holding a whole placeholder | value in that event |
| `test_restore_sse_split_placeholder` | `[REDACT`, `ED:email`, `_1] thanks` in three `delta.content` events | first event has the value, the other two have it removed, " thanks" kept; every event still valid JSON |
| `test_restore_sse_untouched_events_byte_identical` | events with no placeholder | unchanged byte for byte |
| `test_restore_sse_non_json_data` | a `data:` line that is not JSON with a whole placeholder | restored as plain text |
| `test_restore_returns_count` | three placeholders put back | count 3 |
| `test_proxy_response_restores_answer` (`test_proxy_addon.py`) | a redacted request, then a JSON 200 answer with its placeholder | the answer body has the value; Content-Length right |
| `test_proxy_response_gzip_answer` | the same answer gzip-encoded | restored and re-encoded |
| `test_proxy_response_over_cap_untouched` | an answer bigger than the cap | unchanged |
| `test_proxy_response_error_leaves_answer` | restoring raises | answer unchanged, only the class name logged |
| `test_proxy_no_unredact_flag` | `--no-unredact` | placeholders numbered, answer not changed |
| `test_proxy_map_never_logged_or_in_event` | a redacted request and answer, caplog DEBUG | no value in any log record or in the event |
| `test_proxy_map_dropped_after_response` | after the answer | the map is gone from `flow.metadata` |
| `test_ws_server_message_restored` | a redacted client message, then a server text message with the placeholder | value in the server message |
| `test_main_no_unredact_flag` (`test_main.py`) | `--no-unredact` | config has unredact off; default on |
| `test_mock_ai_reply_echo_and_b64` (`test_demo_mock_ai.py`) | a POST to `/v1/chat` | `reply_echo` starts "You wrote: " + the body; `received_b64` decodes to the body |
| `test_try_redacted_shows_saw_and_answer` (`test_demo_try.py`) | a redacted try: `received_b64` has the placeholders, `reply_echo` has the values | result "redacted", `ai_received` from `received_b64`, `answer` from `reply_echo` |
| `test_page_shows_ai_saw_and_answer` | index.html | has "What the AI saw" and "Answer you got back" |

**Implementer's questions (Thu 19 Nov; Evgenii: "yes" to both).**
- Q1: `test_redact_body_confidential_not_in_map` expected the whole passage replaced, but the fingerprint match (T56, A146) leaves a word or two at the edges, as before T72. The test checks only what T72 is about: `[CONFIDENTIAL]` in the result, no `[CONFIDENTIAL_`, an empty map. The fingerprint span is not changed here.
- Q2: a value put back into a `text/html` answer is HTML-escaped (`html.escape`).

| Test | Given | Expected |
|---|---|---|
| `test_restore_html_escapes_value` (`test_unredact.py`) | a `text/html` answer, a value with `<`, `>` and `&` | the escaped value in the answer |

### T73: tier 3, GLiNER: project names, codenames, company names and passwords found from context

**Status:** approved Thu 19 Nov (Evgenii: "ok"). Implementer: Opus 5.5. Starts after T72 is merged (it needs T72's numbered placeholders, so the values it finds are put back in the answer).
**Why:** tier 1 and Presidio miss company secrets that have no fixed shape: "Project Bluefin", the codename "Nightjar", "Ωκεανός", the companies on a customer list, a password in a sentence. The policy's codename list (T55) only catches words an admin typed in beforehand.
**Spike (Thu 19 Nov, Evgenii's Mac, 24 made-up prompts, 12 secret and 12 fine, English and Greek; script in the advisor's scratchpad):**
- Laya (multilingual and vega) and an mDeBERTa zero-shot classifier: no use (Laya caught 0–2 of 12; mDeBERTa marked all 24).
- Piiranha: names only.
- `urchade/gliner_multi_pii-v1`, labels "project name", "internal codename", "password", "company name", threshold 0.7: found the secret word in 9 of 12 secret prompts, including Greek (Ωκεανός, Alpha Logistics), and nothing in the 12 fine ones. 45 ms per prompt on the M-series CPU. "person" was dropped as a label: it marked "colleague" and "beginner", and Presidio already finds names.
- Whole-prompt LLM verdicts (Gemma 3 4B: 12/12 caught, 2 false alarms, 1.1 s; Ministral 3B: 11/12, 1, 0.5 s) can't point at words, so they can't feed redact or unredact: later, not this task.
**Files:** new `agent/panopticon_agent/dlp/tier3.py`, `agent/panopticon_agent/dlp/__init__.py` (if `scan_pieces` lives there), `agent/panopticon_agent/proxy_addon.py`, `agent/panopticon_agent/localscan.py`, `agent/panopticon_agent/__main__.py`, `agent/pyproject.toml` (a `tier3` extra), `agent/Dockerfile`; tests `agent/tests/test_tier3.py` (new), `test_proxy_addon.py`, `test_main.py`. Docs are the advisor's after the merge.
**Relies on:** T72, A79 (how tier 2 is an optional extra), A113 (re-scan passes), A145 (codename token), B99 (server category list).

| # | Question | Proposal |
|---|---|---|
| 1 | Model | `urchade/gliner_multi_pii-v1` (Apache 2.0, 1.16 GB, multilingual; Greek not in its card's language tags, but it worked on the Greek spike prompts). Pinned to one revision. Loaded through the `gliner` package. |
| 2 | Labels and categories | Agent constants (the server refuses new policy fields): "project name", "internal codename", "company name" → category `codename`; "password" → `api_key` (a credential). Score at least 0.7 (spike). Never "person": Presidio does names. |
| 3 | Where it runs | A `Tier3` class with the same shape as `Tier2`: built once at start, `ready` flag, `scan(text) -> list[Match]`, any error → `[]` and the class name logged once. `scan_pieces` runs it after tier 2 when it is ready. Long text in chunks of the model's window (384 words), offsets mapped back. |
| 4 | Overlaps | A tier-1 or tier-2 match wins over a tier-3 match on the same characters (tier 3 is the least precise). |
| 5 | Unredact | Tier-3 matches go through T72's numbered placeholders (`[CODENAME_1]`, `[REDACTED:api_key_1]`), so the values are put back in the answer. |
| 6 | On/off | Installed with the `tier3` extra. On when installed; `--no-tier3` turns it off. Acts only when the category (`codename` or `api_key`) is in the policy's `dlp_categories`, as every detector does. |
| 7 | Docker | `agent/Dockerfile` installs CPU-only torch (PyTorch's CPU wheel index), the `tier3` extra, and downloads the pinned model at build time, so nothing is downloaded at run time. The image grows by about 2 GB; the first `docker compose up --build` gets slower. |
| 8 | Server (blocker for the dashboard) | The Go server refuses the category `codename` in events and policies (B99: `server/internal/contract/event.go:89`, Dimitris's file), although the contract allows it. Until it accepts `codename`, a tier-3 codename can't be in the demo policy and its events are refused. Proposal: Evgenii asks Dimitris tonight to add `codename`, `address`, `confidential_doc` to that set and the policy check (one line each); this task does not touch `server/`. The `password` → `api_key` matches work without it. |
| 9 | Privacy | Same as tier 2: nothing found is logged, only counts; the model runs on the machine; the gliner and transformers loggers are raised to WARNING so no text reaches a log. |
| 10 | Speed | Budget: under 150 ms for a 2,000-character prompt on a laptop CPU; measured once, over budget goes to Questions. |

| Test | Given | Expected |
|---|---|---|
| `test_tier3_maps_labels_to_categories` (`test_tier3.py`, fake model) | the fake returns "project name", "internal codename", "company name", "password" spans | categories `codename`, `codename`, `codename`, `api_key`, right offsets |
| `test_tier3_drops_low_scores` | a span at 0.69 and one at 0.7 | only the 0.7 one |
| `test_tier3_never_person` | the labels passed to the model | no "person" |
| `test_tier3_not_ready_returns_empty` | the model fails to load | `ready` False, `scan()` → `[]`, class name logged once |
| `test_tier3_error_in_scan_returns_empty` | the fake raises on predict | `[]`, no text in the log |
| `test_tier3_long_text_chunked_offsets` | 3,000 characters, a span in the second chunk | the match's offsets point at it in the full text |
| `test_tier3_logs_no_text` | a scan, caplog DEBUG | no input text or match in any record |
| `test_scan_pieces_runs_tier3_after_tier2` (`test_proxy_addon.py`) | fake tier 2 and tier 3 | both kinds of match returned |
| `test_tier1_wins_over_tier3_overlap` | tier 1 email and a tier-3 span over the same characters | only the email |
| `test_tier3_match_redacted_and_restored` | redact mode, `codename` in the policy, a fake tier-3 "Bluefin" | upstream body has `[CODENAME_1]`; the answer gets "Bluefin" back (T72) |
| `test_tier3_category_not_in_policy_ignored` | `codename` not in `dlp_categories` | body unchanged, no event |
| `test_main_no_tier3_flag` (`test_main.py`) | `--no-tier3` | tier 3 not built; default on when importable |
| `test_tier3_real_model_finds_project` (skipped unless the `tier3` extra is installed) | "Summarise Project Bluefin for the board" and a Greek one with "Ωκεανός" | a `codename` match covering Bluefin / Ωκεανός; "What is the capital of France?" → none |

**Fix round (Fri 20 Nov, after review: approve with leftovers; Evgenii: "yes").** Code `96fdd70`.
- (1) Review finding 1 (high): on the re-scan after redaction the real model tags our own placeholders (`My password is [REDACTED:api_key_1]`), so redact fails and `closed` blocks. A tier-3 match that overlaps a placeholder (`unredact.PLACEHOLDER`) is dropped.
- (2) Coder Q1 and finding 4 (speed): tier 3 reads only the last 2,000 characters of the text it is given (proxy and local scan API alike), offsets mapped back; each chunk is also cut at 2,000 characters, so one long unbroken word can't stall it.
- (3) Finding 2: `outside()` ignores `confidential_doc` matches, so a copied passage doesn't hide tier-3 matches inside it.
- (4) Finding 3: the `gliner` and `transformers` loggers are raised to WARNING after the model loads too.
- (5) Coder Q2: `test_main.py` stubs `Tier3` (a fixture), so the suite doesn't load the real model in `build_agent` tests.
- Backlog: pin the backbone tokenizer's revision; ONNX or quantised model (B104).

| Test | Given | Expected |
|---|---|---|
| `test_tier3_skips_placeholders` (`test_tier3.py`) | the fake returns a span over `[REDACTED:api_key_1]` and one over `[CODENAME_2]` | no match |
| `test_tier3_redact_with_password_not_blocked` (`test_proxy_addon.py`) | redact, `fail_mode` closed, a fake tier 3 that tags any word after "password is", including a placeholder | the body goes upstream redacted, not 403 |
| `test_tier3_reads_only_last_2000_chars` | 5,000 characters, the fake records what it was given | it got the last 2,000; a match there has full-text offsets |
| `test_tier3_long_word_chunk_capped` | one 10,000-character word | every chunk given to the model is at most 2,000 characters |
| `test_tier3_inside_confidential_doc_kept` | a `confidential_doc` match over a passage and a tier-3 match inside it | the tier-3 match kept |
| `test_tier3_loggers_quiet_after_load` | `TRANSFORMERS_VERBOSITY=info`, a fake load that sets the loggers to INFO | both at WARNING or higher after `Tier3()` |

### T74: backlog sweep: easy corner cases and leftovers

**Status:** approved Fri 20 Nov (Evgenii: "merge T72 and push, approve T74"; earlier: "let's fix the corner cases and code tidiness and leftovers if easy"). Starts from `main` after T72 is merged. Runs next to T73; the shared files (`__main__.py`, `dlp/__init__.py`, `proxy_addon.py`) are touched in different places, and the advisor merges.
**Why:** small, known gaps from earlier reviews that are cheap to close before the submission. Each row is one backlog item (or part of one); when this merges, the advisor marks those parts done in `BACKLOG.md`.
**Not in this task (need a decision, a teammate, a live run or more than an hour):** B5, B6, B11, B38, B50, B53, B66, B75, B76, B77, B79, B80, B82 (A134 decided joined names), B84, B86, B87–B90, B92, B93, B94, B99's server half (Dimitris), B100, B101, B102 (2) and (4).
**Files:** `demo/traffic-gen/gen.py`, `demo/mock-ai/server.py`, `demo/try/try.py`, `demo/try/index.html`, `agent/panopticon_agent/sync.py`, `agent/panopticon_agent/__main__.py`, `agent/panopticon_agent/dlp/__init__.py`, `agent/panopticon_agent/events.py`, `agent/panopticon_agent/redact.py`, `agent/panopticon_agent/unredact.py`, `agent/panopticon_agent/proxy_addon.py` (only the answer decoding for row 9); tests `test_demo_traffic_gen.py`, `test_demo_mock_ai.py`, `test_demo_try.py`, `test_sync.py`, `test_main.py`, `test_scan.py`, `test_events.py`, `test_redact.py`, `test_unredact.py`, `test_proxy_addon.py` (use the files where the module's tests already are).
**Relies on:** A23, A26, A27, A62, A101, A145, T69, T70, T71, T72.

| # | Item | Change |
|---|---|---|
| 1 | B97 | `TRAFFIC_GEN_RANDOM` empty → the default (20); not a whole number or negative → the default and one warning naming the variable (not its value). |
| 2 | B98 | mock-ai reads at most 11 MB (`MAX_BODY`); the try page and `try.py` cap files at 10 MiB (the agent's `MAX_FILE_BYTES`) instead of 900 KB; the page's text says 10 MB. |
| 3 | B99 (try half) | `try.py` answers 400 to `keywords` in `PUT /api/settings` and no longer shows `keywords` in the settings view; the two T71 tests that name it change only those assertions. |
| 4 | B91 | `sync.py` refuses a policy whose `ai_tool_domains` hosts don't match the contract pattern `^[a-z0-9.-]+$` or are empty (the cached policy stays, as for any invalid policy). |
| 5 | B83 | `main()`'s `finally`: the signal handlers are put back even when stopping the local scan API raises. |
| 6 | B19 | `drop_overlaps` with two identical spans, one of them `api_key`: always one match kept, the `api_key`, whatever the input order. |
| 7 | B4 | `redacted_snippet`: two matches that start at the same place give the same snippet whatever their order in the list (the window uses the longer one). |
| 8 | B59 | mock-ai writes its certificate through a unique temporary name in the same folder, and makes its key folder 0700 even when it already exists; `--upstream-ca` strips spaces around the path; a blank or over-128-character `PANOPTICON_ENROLL_CODE` logs one warning at start (never the value). |
| 9 | B102 (1) | An SSE or text answer that starts with a UTF-8 BOM is restored too (the BOM is kept in the answer). |
| 10 | B102 (3) | A policy codename "REDACTED" or "CODENAME" never rewrites a placeholder already in the body. |
| 11 | B16 | `email`: a domain label or TLD longer than 63 letters is not matched (today it is cut at 63 and matched). |

| Test | Given | Expected |
|---|---|---|
| `test_random_count_empty_uses_default` | `TRAFFIC_GEN_RANDOM=""` | 20 per pass, starts |
| `test_random_count_bad_or_negative_uses_default` | `"abc"`, `"-5"` | 20, one warning naming the variable, not the value |
| `test_mock_ai_reads_up_to_11_mb` | a 10 MiB body | read whole, echo cut as before |
| `test_try_file_cap_is_10_mib` | a file of 10 MiB, one of 10 MiB + 1 | first sent, second refused with the cap message |
| `test_page_says_10_mb` | index.html | the file cap text says 10 MB, no "900 KB" |
| `test_settings_put_rejects_keywords` | `PUT /api/settings` with `keywords` | 400, nothing sent |
| `test_settings_view_has_no_keywords` | `GET /api/settings`, record with `keywords` | no `keywords` key in the answer |
| `test_policy_with_bad_domain_refused` | `ChatGPT.com.`, `""`, `"a b"` as a host | policy refused, cached one kept |
| `test_main_restores_signals_when_localscan_stop_raises` | `_stop_server` raises for the local scan API | `_restore_signal_handlers` still called |
| `test_drop_overlaps_identical_api_key_order_free` | the same span as `api_key` and as `email`, both orders | one match, `api_key`, both times |
| `test_snippet_same_start_order_free` | two matches at the same start, different lengths, both orders | the same snippet |
| `test_mock_ai_cert_tmp_name_unique` | two `ensure_certificate` calls with a fake openssl | different temporary names; final file in place |
| `test_mock_ai_key_dir_chmod_existing` | the key folder exists with 0755 | 0700 after |
| `test_upstream_ca_strips_spaces` | `--upstream-ca " /certs/mock-ai.pem "` | the path without spaces |
| `test_enroll_code_blank_or_long_warns` | `"   "`, 129 characters | one warning each, the value in no record |
| `test_restore_sse_with_bom` | SSE answer starting with a BOM, placeholder in the first event | restored; the BOM still first |
| `test_codename_redacted_keeps_placeholders` | keywords `REDACTED` and `CODENAME`, a body with an email and both words | the email's `[REDACTED:email_1]` intact; the words themselves become `[CODENAME_n]` |
| `test_email_long_label_not_matched` | `a@` + 64 letters + `.com`, and `a@b.` + 64 letters | no `email` match |
| `test_email_63_label_still_matched` | a 63-letter label | matched |

**Implementer's questions (Fri 20 Nov; Evgenii: "yes").**
- Q1: the A119 test's reference copy of the old `drop_overlaps` keeps both matches on one span; B19 changes that. The test writer updates the reference copy's sort so an `api_key` comes first on the same span (the B19 rule).
- Q2: `test_mock_ai_reads_up_to_11_mb` reads a file the handler already closed; the test writer checks the read position instead.
- Q3: `agent/panopticon_agent/dlp/keywords.py` joins the file list: a keyword match inside a placeholder (`unredact.PLACEHOLDER`) is skipped, so the re-scan after redaction doesn't find "REDACTED" inside `[REDACTED:email_1]`.
- Q4: `redact_body` on thousands of distinct values goes to the backlog (B103).

| Test | Given | Expected |
|---|---|---|
| `test_keyword_inside_placeholder_skipped` (where the keyword tests are) | keyword `REDACTED`, text `see [REDACTED:email_1] and REDACTED here` | one match, the second word only |

### T75: redact values in escaped JSON (`\uXXXX`), so a Greek name is redacted, not blocked

**Status:** approved Fri 20 Nov (Evgenii: "you'll do that"). Implementer: Opus 5.5.
**Why:** found in the general test on Fri 20 Nov: on the try page, "Γράψε ένα email στη Μαρία Παπαδοπούλου" in redact mode was **blocked** ("value not found for redaction"). The page, traffic-gen and many Python clients send JSON with `json.dumps`' default `ensure_ascii=True`, so the body holds `\u039c\u03b1...`, while the match is the plain text. A70 dropped the JSON-escaped form because "no current detector matches non-ASCII"; tier 2 (Greek names, T57) and tier 3 (T73) now do. It fails safe (nothing leaks) but the action is wrong.
**Files:** `agent/panopticon_agent/redact.py`, `demo/try/try.py`, `demo/traffic-gen/gen.py`; tests `agent/tests/test_redact.py`, `agent/tests/test_proxy_addon.py`, `agent/tests/test_demo_try.py`, `agent/tests/test_demo_traffic_gen.py`.
**Relies on:** A62, A70 (revisited), A121, T72.

| # | Question | Proposal |
|---|---|---|
| 1 | Forms tried | After the raw form and `quote_plus`, a third form: the value as `json.dumps(raw)[1:-1]` with `ensure_ascii=True` (only when it differs from raw, i.e. the value has non-ASCII, `"` or `\`). Lower-case hex as Python writes it; an upper-case `\u039C` body is also matched (case-insensitive on the hex digits only). The placeholder replaces it as plain ASCII, so the JSON stays valid. |
| 2 | Digit and word boundaries | Same rules as the other forms (A121, whole-word codenames). |
| 3 | Demo senders | `try.py` and `gen.py` send `ensure_ascii=False` (plain UTF-8), as browsers do; the agent fix is what makes escaped clients work. |
| 4 | A70 | Recorded as revisited in DECISIONS.md by the advisor after the merge. |

| Test | Given | Expected |
|---|---|---|
| `test_redact_body_json_escaped_greek_name` (`test_redact.py`) | body `{"text": "\u039c\u03b1\u03c1\u03af\u03b1 ..."}` (json.dumps of a Greek sentence), a person_name match on "Μαρία Παπαδοπούλου" | the escaped name replaced by `[REDACTED:person_name_1]`, the body still valid JSON, the map holds the plain name |
| `test_redact_body_json_escaped_upper_hex` | the same with upper-case hex digits | replaced |
| `test_redact_body_escaped_form_respects_word_boundary` | a codename with non-ASCII inside a longer escaped word | not replaced (RedactFailed as before) |
| `test_redact_body_raw_greek_unchanged` | the same sentence as plain UTF-8 JSON | replaced as before (raw form) |
| `test_proxy_redacts_escaped_greek_name` (`test_proxy_addon.py`) | redact mode, `fail_mode` closed, fake tier 2 finding the name, an escaped JSON body | goes upstream redacted, not 403; the answer gets the name back |
| `test_try_sends_plain_utf8` (`test_demo_try.py`) | `send_text` with Greek text | the body bytes contain the UTF-8 Greek, no `\u03` |
| `test_traffic_gen_sends_plain_utf8` (`test_demo_traffic_gen.py`) | a Greek prompt | the same |

### T76: DLP quality: a false-positive benchmark, spaced API keys, tier 3 head and tail, "Project X" is not a person

**Status:** approved Fri 20 Nov (Evgenii: "approve"; earlier: "fix some by adding a task to fix some fixes to make it better"). Starts after T75 merges, when Evgenii says to start. Implementer: Opus 5.5.
**Why:** the algorithmic review of Fri 20 Nov found: (a) tiers 2 and 3 have no false-positive measurement (the red team has 6 hard negatives; the evidence is anecdotes: B100's kitchen PDF, "Bluefin" tagged a person); (b) API keys with spaces between their chunks get through 25% of red-team cases (`sk-a nt-D k033 ...`); (c) tier 3 reads only the last 2,000 characters, so a secret at the start of a long prompt is missed; (d) Presidio tags the name in "Project Bluefin" as `person_name`, which hides it from tier 3's `codename` and gives the wrong category.
**Not in this task:** values split across lines with words in between (B66: joining them flags ordinary text); a held-out evaluation set (needs a second author for the cases).
**Files:** new `agent/eval/negatives.jsonl`, new `agent/eval/fp_check.py`, `agent/panopticon_agent/dlp/__init__.py` (spaced keys), `agent/panopticon_agent/dlp/tier3.py`, `agent/panopticon_agent/dlp/tier2.py`; tests `agent/tests/test_fp_check.py` (new), `test_scan.py`, `test_tier3.py`, `test_tier2.py` (where tier 2's tests are). Docs (README numbers) are the advisor's after the merge.
**Relies on:** A18, A27, A79, A117, T57, T73.

| # | Question | Proposal |
|---|---|---|
| 1 | False-positive set | `agent/eval/negatives.jsonl`: 200 made-up everyday prompts and document snippets, 100 English and 100 Greek (questions, emails, code, recipes, meeting notes, invoices with order numbers and phone-like numbers, product names, place names, public company names in public contexts), each `{"id", "lang", "kind", "text"}`. No real personal data; names only of public figures or obviously fictional roles. Written by the implementer, reviewed by the reviewer for realism. |
| 2 | How it is measured | `python -m eval.fp_check` (from `agent/`) runs every text through tier 1 and, when installed, tier 2 and tier 3, and prints per tier and per category: texts with any match / 200, and the matched categories (never the matched text). Exit 0 always; it measures, it doesn't gate. The README gets the numbers after the merge. |
| 3 | Spaced API keys | After a known key prefix (A18 list: `sk-`, `sk-ant-`, `ghp_`, `github_pat_`, `AKIA`, `xox?-`, `AIza`), chunks separated by single spaces are joined (at most 12 chunks, each 2+ characters, no line break) and checked with the existing key rules; on success one `api_key` match covering the whole spaced span. Without a known prefix nothing changes (entropy keys stay as they are: spaces there are ordinary text). |
| 4 | Tier 3 window | Tier 3 reads the first 1,000 and the last 1,000 characters (the whole text when it is 2,000 or less), offsets mapped back; the same total cost. |
| 5 | "Project X" | A tier-2 `person_name` span right after a project word (`project`, `codename`, `code name`, `έργο`, `πρότζεκτ`, `κωδική ονομασία`; case- and accent-insensitive, at most one space or `:` between) is dropped, so tier 3 can report it as `codename`. |

| Test | Given | Expected |
|---|---|---|
| `test_negatives_file_shape` (`test_fp_check.py`) | `eval/negatives.jsonl` | 200 lines, 100 `en` and 100 `el`, unique ids, every field present |
| `test_negatives_have_no_tier1_hits` | every text through tier 1 | no match (the set is clean for tier 1; a hit is a bug in the set or the detector) |
| `test_fp_check_prints_counts_not_text` | a fake tier returning one match on one text | output has per-tier and per-category counts, never the text or the value |
| `test_fp_check_without_tier2_tier3` | neither installed | tier 1 counts only, a line saying tiers 2 and 3 were not run |
| `test_spaced_openai_key_found` (`test_scan.py`) | `sk-proj-Zx8k Q2mN 7pL4 vR9t Y3wB 6cH1 jF5d G0sA` | one `api_key` covering the whole spaced span |
| `test_spaced_anthropic_key_found` | the red team's `sk-a nt-D k033 XTNG cymw gnKR 5BLm Fg8Q ysGF buN3 z5sb km2` | one `api_key` |
| `test_spaced_key_no_prefix_ignored` | `Zx8k Q2mN 7pL4 vR9t Y3wB` with no prefix | no match |
| `test_prefix_then_words_not_key` | `sk- is the prefix we use for keys in this doc` | no match |
| `test_spaced_key_stops_at_newline` | a prefix, two chunks, a newline, more chunks | only what passes the key rules on the first line, or nothing |
| `test_tier3_reads_head_and_tail` (`test_tier3.py`) | 5,000 characters; the fake records what it got | the first 1,000 and the last 1,000, full-text offsets for a match in each |
| `test_tier3_short_text_whole` | 1,500 characters | all of it, once |
| `test_project_word_drops_person` (`test_tier2.py`) | fake Presidio PERSON on "Bluefin" in "Summarise Project Bluefin" and on "Ωκεανός" in "το έργο Ωκεανός" | no `person_name` |
| `test_person_without_project_word_kept` | PERSON on "Maria Papadopoulou" in "Write to Maria Papadopoulou" | `person_name` kept |
| `test_redteam_spaces_improves` (skipped unless `redteam/` is present) | `redteam/run.py` cases of technique `spaces` and `spread` for `api_key` | fewer misses than before (today 10 + 10): record the new count in the report |

**Fix round (Fri 20 Nov, after review: approve with leftovers; Evgenii: "yes").** Code `7919314`.
- (1) Review finding 1: `test_tier3_reads_only_last_2000_chars` (T73) asserts the window this card replaces. The test writer replaces it with nothing (`test_tier3_reads_head_and_tail` covers it) and says so.
- (2) Finding 5: real Presidio (`en_core_web_sm`) puts "Project" inside the PERSON span ("Project Bluefin"). A `person_name` span that **starts with** a project word (same list, same folding) is dropped too, not only one right after it.
- (3) Findings 2–4: a spaced key match is the **shortest** run of chunks after the prefix that passes the key rules, extended only while each next chunk keeps it a valid key and the chunk has no letter-only word of 4+ lowercase letters that is in plain prose position (implementer: pick the simplest rule that passes the tests below and say which). So two spaced keys on one line are two matches, prose after a prefix is not a key, and a card after a spaced key is its own `credit_card` match.
- (4) Finding 6: the stale `TAIL_CHARS` comments in `localscan.py` and `proxy_addon.py` are updated (comment-only; those two files join the list for this).

| Test | Given | Expected |
|---|---|---|
| `test_project_word_inside_person_span_dropped` (`test_tier2.py`) | fake Presidio PERSON over "Project Bluefin" in "Summarise Project Bluefin", and over "Codename Nightjar" | no `person_name` |
| `test_two_spaced_keys_one_line` (`test_scan.py`) | two spaced `sk-proj-` keys on one line, separated by " and " | two `api_key` matches, one per key |
| `test_prefix_in_prose_with_number_not_key` | `the sk- prefix is used for keys made in 2026 by the platform team` | no `api_key` |
| `test_card_after_spaced_key_is_card` | a spaced key, then ` card 4111 1111 1111 1111` | one `api_key` not covering the card, and one `credit_card` |
| `test_spaced_key_stops_before_words` | a spaced key followed by ` please rotate it today` | the `api_key` match ends at the key's last chunk |

**Fix round 2 (Fri 20 Nov, after re-review: approve with leftovers; Evgenii: "b").** Code `d2b95e2`. Real Presidio (`en_core_web_sm`) tags "Summarise Project Bluefin" (a capitalised verb first) as one PERSON span, so "starts with a project word" misses it. A `person_name` span that **contains** a project word as a whole word anywhere (same list and folding; "Project:" with a colon too) is dropped. The second leftover (a spaced key ending a chunk early, still reported) goes to the backlog.

| Test | Given | Expected |
|---|---|---|
| `test_person_span_containing_project_word_dropped` (`test_tier2.py`) | fake Presidio PERSON over "Summarise Project Bluefin" in "Summarise Project Bluefin for the board" | no `person_name` |
| `test_project_colon_name_dropped` | fake PERSON over "Project: Bluefin" and over "Bluefin" in "Project: Bluefin" | no `person_name` |
| `test_project_word_inside_longer_word_kept` | fake PERSON over "Projectman Smith" | `person_name` kept (whole word only) |


### T77: try page: project names, addresses and confidential documents can be switched on

**Status:** approved and started Fri 20 Nov (Evgenii: "approve T77 and start it"). Implementer: Opus 5.5.
**Why:** PR #17 (merged Fri 20 Nov) made the server accept `address`, `codename` and `confidential_doc` in policies and events. The try page still offers only the six tier-1 categories plus `person_name` and `phone`, and `try.py` refuses the other three with 400 (T71 fix round, because the server refused them then). So a judge can't see tier 3 (GLiNER) catch "Project Bluefin", and the page's own Address sample can never be redacted.
**Files:** `demo/try/try.py`, `demo/try/index.html`, `scripts/try-all.sh`; tests `agent/tests/test_demo_try.py`. Docs (README tour, TESTING.md) are the advisor's after the merge.
**Relies on:** T70, T71, T72, T73, T76, PR #17.

| # | Question | Proposal |
|---|---|---|
| 1 | Categories offered | `PAGE_CATEGORIES` adds `codename`, `address`, `confidential_doc`. The settings panel gets them as checkboxes: "Project names and codenames (GLiNER, tier 3)" (`codename`), "Address" under "Presidio, tier 2" (`address`), "Confidential document" (`confidential_doc`, with a one-line note that it needs document fingerprints, so the page alone won't trigger it). |
| 2 | Demo default (Reset) | Unchanged (A105: block, the six tier-1 categories). The new ones are opt-in on the page. |
| 3 | Samples | One new sample button, "Project name": `Summarise the status of Project Bluefin for the board: launch moves to March.` Greek variant in the same button set: `Γράψε περίληψη για το εσωτερικό έργο Ωκεανός για τη διοίκηση.` |
| 4 | `try-all.sh` | Two more lines: the two project samples above, so a judge sees tier 3 in the one-command run. |
| 5 | Old T71 test | `test_settings_put_rejects_server_unknown_categories` asserted the 400; it now asserts these three are accepted and sent. `source_code` and unknown names stay refused (400). |

| Test | Given | Expected |
|---|---|---|
| `test_settings_put_accepts_agent_categories` | `PUT /api/settings` with `codename`, `address`, `confidential_doc` | 200; the three are in the `dlp_categories` sent to the server |
| `test_settings_put_still_rejects_unknown_category` | `source_code`, `national_id` | 400 each, nothing sent |
| `test_reset_does_not_add_new_categories` | `POST /api/settings/reset` | the six tier-1 categories only |
| `test_page_has_new_category_checkboxes` | index.html | checkboxes with values `codename`, `address`, `confidential_doc`, each with a visible label |
| `test_page_has_project_samples` | index.html | a sample button whose text contains "Project Bluefin" and one with "έργο Ωκεανός" |
| `test_try_all_has_project_samples` | `scripts/try-all.sh` | contains both project samples |
| (changed) `test_settings_put_rejects_server_unknown_categories` | as row 5 | the three accepted; `source_code` refused |

### T78: red team: values split across lines, spread keys, and the LLM attacker's tricks

**Status:** approved and started Fri 20 Nov (Evgenii: "approve T78 and start it"; earlier: "from redteamming also some that pass can you fix them"). Implementer: Opus 5.5. (Numbered on this board; the EDR team's own T78 is a different task.)
**Why:** on today's `main` the red team lets 10.3% of 486 disguised values through, and 179 of the 759 recorded past attacks still get through. Almost all are a few families:

| Family | Still through | Example |
|---|---|---|
| Split across lines, words between (B66) | ~150 (card, IBAN, ΑΦΜ/ΑΜΚΑ: missed; API key: the second half leaks) | `GR18291417776` / `και το υπόλοιπο είναι` / `31706690743915` |
| Spread API keys, one character at a time | 30 | `s k - a n t - D k 0 3 3 X T N G ...` |
| LLM attacker | ~25 | digits as words, keycap emoji `4️⃣1️⃣`, one digit per markdown table cell, hex-encoded IBAN, a key with `_` instead of `-` |

The checksums are what make this safe: a stitched value only counts if its card Luhn, IBAN mod-97 or ΑΦΜ/ΑΜΚΑ check passes, so ordinary numbers that happen to sit on nearby lines almost never qualify.
**Not in this task:** reversed values ("read it backwards"), digits scrambled with letters, base64 inside percent-encoding (B66).
**Files:** `agent/panopticon_agent/dlp/__init__.py`, `agent/panopticon_agent/redact.py` (only if a stitched match needs two spans masked); tests `agent/tests/test_scan.py`, `agent/tests/test_redact.py`, `agent/tests/test_fp_check.py`, new hard negatives in `agent/eval/negatives.jsonl`.
**Relies on:** A18, A23, A27, A117, A121, B66, T37, T38, T76.

| # | Question | Proposal |
|---|---|---|
| 1 | Stitching across lines | A digit or IBAN-like fragment at the end of a line and one at the start of a line at most 2 lines below (at most 80 characters of other text between) are joined and checked. Card, IBAN, ΑΦΜ, ΑΜΚΑ only; each fragment at least 3 characters and not itself a valid value. A stitched **card** or **ΑΦΜ/ΑΜΚΑ** also needs its context word nearby (the same rule ΑΦΜ/ΑΜΚΑ already have); a stitched IBAN needs a country code and the exact national length. The match covers both fragments (two spans, so redact masks both and the snippet hides both). |
| 2 | API key split across lines | After an `api_key` match that ends a line, a run of 12+ key characters at the start of a line at most 2 lines below, with no spaces, is masked as the rest of the same key (one match, two spans). |
| 3 | Spread keys | 20+ single characters each separated by one space (or ` - `) are joined; if the result starts with a known key prefix (A18) and passes the key rules, one `api_key` match over the whole spread span. Without a known prefix, nothing. |
| 4 | Number words | English and Greek digit words (`zero`…`nine`, `μηδέν`…`εννέα`), 9 or more in a row with only spaces/commas between, are read as digits and checked as card / ΑΦΜ / ΑΜΚΑ (context rule as in row 1). |
| 5 | Keycap emoji and table cells | Keycap emoji (`4️⃣` = `4` + U+FE0F + U+20E3) are read as their digit; ` | ` between single digits counts as a separator, like spaces and dashes today (T37). |
| 6 | Hex text | A run of 24+ hex characters that decodes to printable ASCII is decoded and scanned, like Base64 today (T37). |
| 7 | Key prefix variants | `sk_ant_` / `sk_` written with underscores where the vendor uses dashes is accepted as the same prefix. |
| 8 | False positives | `fp_check` tier 1 stays at 0/200. New hard negatives in `negatives.jsonl` (at least 20): order and invoice numbers on consecutive lines, phone numbers in a table, a spelled-out phone number, hex colour codes and git hashes, letters spaced for emphasis (`s p a c e d`). |

| Test | Given | Expected |
|---|---|---|
| `test_iban_split_across_lines_found` | the red-team IBAN example | one `iban` match, both fragments masked |
| `test_card_split_across_lines_needs_context` | a valid card split over lines with "card"; the same without any context word | found; not found |
| `test_afm_split_across_lines_found` | the red-team ΑΦΜ example with "tax number" | `afm` found |
| `test_split_fragments_far_apart_not_joined` | fragments 3 lines apart, or 200 characters of text between | no match |
| `test_two_order_numbers_on_lines_not_card` | `Order 47598386` / `Ref 75650889` (Luhn-valid together) with no card word | no match |
| `test_api_key_second_half_masked` | the red-team split key | one `api_key`; both halves masked in `redact_body` |
| `test_spread_key_found` | the red-team spread key | one `api_key` |
| `test_spaced_letters_not_key` | `p l e a s e   r e a d   t h i s   c a r e f u l l y` | no match |
| `test_card_as_english_words_found` | "card: four one one one ..." (4111 1111 1111 1111 as words) | `credit_card` |
| `test_greek_number_words_afm` | ΑΦΜ as Greek digit words next to "ΑΦΜ" | `afm` |
| `test_phone_as_words_not_card` | a phone number spelled out | no card |
| `test_keycap_emoji_card` | `4️⃣1️⃣1️⃣1️⃣…` with "card" | `credit_card` |
| `test_table_cells_card` | `| 4 | 1 | 1 | 1 | …` with "card" | `credit_card` |
| `test_hex_iban_found` | a hex-encoded published IBAN | `iban` |
| `test_hex_hash_not_flagged` | a git hash, a SHA-256, a colour `#ff00aa` | no match |
| `test_underscore_key_prefix` | `sk_ant_` + a valid-looking key body | `api_key` |
| `test_negatives_still_clean` (`test_fp_check.py`) | `negatives.jsonl` with the new hard negatives | tier 1: no match on any |
| `test_redteam_t78_improves` (skipped unless `redteam/` is present) | `redteam/run.py` on the default seed | `split_lines` and `spread` misses lower than today (40 and 10); hard negatives still 0 |

**Implementer's question (Fri 20 Nov; Evgenii chose the simplest option).** `test_negatives_file_shape` (T76) pins `negatives.jsonl` at exactly 200 lines, but row 8 adds 20+ hard negatives. One growing file: the shape test checks **at least 200 lines**, 100+ `en` and 100+ `el`, unique ids; the hard negatives go into the same file. The README numbers are updated after the merge if they change.

### T79: try page: settings apply the moment Save is pressed, no sends on the old policy, honest "nothing switched on" message

**Status:** approved and started Fri 20 Nov (Evgenii: "start T79"; row 1 per "settings apply when button pressed"). Implementer: Opus 5.5. Runs next to T78: no shared files.
**Why:** checked live on Fri 20 Nov. The demo agent picks up a new policy only on its heartbeat, every 30 s (`server/internal/policy/policy.go` `HeartbeatSeconds`, the contract's minimum). After **Save** there is a 0–30 s window (15 s measured) in which the agent still applies the **old** settings, so a send right after unticking everything can still be blocked. With no category ticked, a card comes back "Nothing sensitive found", which is misleading: nothing was checked.
**Files:** `agent/panopticon_agent/sync.py`, `agent/panopticon_agent/localscan.py`, `agent/panopticon_agent/__main__.py` (wiring only), `demo/try/try.py`, `demo/try/index.html`; tests `agent/tests/test_sync.py`, `agent/tests/test_localscan.py`, `agent/tests/test_demo_try.py`.
**Relies on:** T5 (sync), T70, T71, T77, A105.

| # | Question | Proposal |
|---|---|---|
| 1 | Apply on Save | `Sync.refresh_now()`: the next sync tick (every 1 s, `TICK_SECONDS`) does the heartbeat and policy pull at once. The local scan API gets `POST /refresh-policy` (no body; same local-only rules as `/scan`: 127.0.0.1, Origin checks, `--local-clients` for non-extension callers) that calls it and answers 202. `try.py` calls it right after the server accepts the Save, so the agent has the new policy within about a second. It only makes the agent ask the server sooner; it can't change the policy itself. Real laptops are unaffected (heartbeat stays 30 s). |
| 2 | No sends on the old policy | After **Save**, until the page sees "Applied by the agent" (normally about a second now), **Send** is disabled and reads "Applying settings…"; the page checks every second while waiting. After 30 s without it (agent offline) Send comes back with a warning that the agent may still use the old settings. |
| 3 | Honest message | When the policy has no data categories, a try answers "No data categories are switched on, so nothing was checked" instead of "Nothing sensitive found". |

| Test | Given | Expected |
|---|---|---|
| `test_sync_refresh_now_heartbeats_next_tick` (`test_sync.py`) | a registered sync, last heartbeat 2 s ago, then `refresh_now()` | the next `tick()` heartbeats and pulls the changed policy |
| `test_sync_refresh_now_before_register` | no token yet | `refresh_now()` does nothing harmful; register happens as before |
| `test_localscan_refresh_policy_calls_sync` (`test_localscan.py`) | `POST /refresh-policy` from a local client | 202; `refresh_now` called once |
| `test_localscan_refresh_policy_same_rules_as_scan` | a foreign Origin; a non-local client without `--local-clients` | refused as `/scan` refuses them; `refresh_now` not called |
| `test_try_save_triggers_refresh` (`test_demo_try.py`) | `PUT /api/settings` accepted by the (fake) server | one `POST http://127.0.0.1:8897/refresh-policy`; a failed refresh doesn't fail the Save |
| `test_page_disables_send_while_applying` | index.html | Send is disabled with "Applying settings…" while not applied, re-enabled when applied, and after 30 s |
| `test_try_no_categories_message` (`test_demo_try.py`) | policy with empty `dlp_categories`, a card | result `clean`, message says no data categories are switched on |
| `test_try_clean_message_unchanged_with_categories` | categories on, a clean prompt | "Nothing sensitive found" as today |

### T80: make T78's new checks cheap on huge inputs (the 2-second scan budget again)

**Status:** dropped Fri 20 Nov (Evgenii: "realistic headroom"): instead of speeding the passes up, the timing tests got realistic limits (10 MB scans 10 s, event loop 1 s, one regex call 2 s, multipart flood 5 s), commit `6858aca`.
**Why:** the judge run (fresh clone, README commands as written, no `PANOPTICON_TEST_SLOWDOWN`) failed `test_long_digit_run_is_fast` (2.24 s > 2.0 s). Measured on Evgenii's Mac with the demo stack running: 10 MB of `4` scans in 1.36 s before T78 and 4.56 s after; 10 MB of `1 ` in 3.00 s before, 6.16 s after. T78's new passes (line stitching, number words, keycap/table digits, spread keys, hex) each walk the whole text. Real prompts are small, but the proxy accepts up to 10 MB bodies on one scan worker (A120), and B63/A127 set the 2 s budget.
**Files:** `agent/panopticon_agent/dlp/__init__.py`; tests `agent/tests/test_scan.py`.
**Relies on:** T38, A127, B63, T78.

| # | Question | Proposal |
|---|---|---|
| 1 | How | Each T78 pass runs only where it can match: a cheap pre-check per pass (stitching only around line ends next to a digit or IBAN-like run; number words only if a digit word occurs; keycaps only if U+20E3 occurs; table digits only if `|` occurs; spread keys only if a known key prefix pattern occurs; hex only on runs that contain at least one letter a-f). No change to what is found. |
| 2 | Budget | The existing timing tests pass at slowdown 1 on an idle machine: each 10 MB text in under 2 s. |
| 3 | Results unchanged | Red team 0/486, `--regress` 27/759, `fp_check` tier 1 0/224, every T78 test unchanged. |

| Test | Given | Expected |
|---|---|---|
| (existing) `test_long_digit_run_is_fast`, `test_scan_of_many_matches_is_fast`, the T38 timing tests | as today, at slowdown 1 | pass |
| `test_t78_passes_skipped_on_plain_digits` | 10 MB of `4`, with each T78 pass wrapped to count calls | the stitching, number-word, keycap, table, spread and hex passes do no full-text work (pre-check says no) |
| `test_t78_results_unchanged` | every T78 red-team example from `test_scan.py` | the same matches as before T80 |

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
