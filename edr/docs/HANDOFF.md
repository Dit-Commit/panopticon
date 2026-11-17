# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md` (up to **E141**), and only the `TASKS.md` cards you need. Older handoffs are in `HANDOFF-history.md` (session 12 up to 16:25 archived at its end).

## START HERE: end of session 14 (Tue 17 ~22:55)
**URGENT (22:45): `origin/main` does not build for anyone.** The fresh-clone acceptance of main failed at `dashboard` `npm ci`: "Missing: msw@2.15.0 from lock file" (+22 msw deps). Cause: Stavros's 19b6326 (16:50, "extrension-added file uploads chechking") shrank `dashboard/package-lock.json` by 23 entries. Not EDR. Verified fix (advisor, scratch copy): `cd dashboard && npm install --package-lock-only` restores exactly those 23 entries; `npm ci --dry-run` then passes. Dashboard is a teammate's folder: Marios decides who commits it. **Push of the EDR commits is on hold** (Marios's condition was a green acceptance); after the lock fix, rerun `BR=main TAG=main-2 .advisor/tools/accept-T39c-run.sh` (run a copy). Our EDR part was not exercised by this run.

**Git:** local `main` is ahead of `origin/main` (43ddf59) by 4a68221 (**T39b+T39c landed**), 3eb4879 (**T26 r3 landed**), 6d46d7b, 18799b8 (docs). **Marios approved the push once both checks below are green:** (a) full suite on main -> `.advisor/reviews/main-after-T26-suite.txt`; (b) judge-like fresh clone of main on `compose-test` (default + ebpf/host-PID/block/thaw) -> `.advisor/reviews/accept-main-tue17-night/run.log` (grep ACCEPTED / BLOCKED / STOPPED / THAWED). Known flaky, unrelated: 2 agy timing tests (`test_inner_timeout_keeps_partial`, `test_timeout_kill_137_maps_to_124`, each ~1/3 alone; BACKLOG). Pushed this session: T53b (661e519), tracee.sh `uname -n` (43ddf59), cards, merge of teammates' 73 commits (server/agent/compose: Postgres and server host ports removed; nothing in edr/ or contract/).

**Decided this session:** E145 (policy-only taint destination: `ai_tool` = policy tool name). Marios approved (~22:50): **T50 fix round** rows, **T49 grid** (E143) rows, **T54 = B26 policy-fetch retry tonight** (demo safety). Cards in TASKS.md. Backlog: B27 (missing event types in metas), second flaky agy test, T50 v1 taint limits.

**In flight (herdr w7; approve loops running; restart `tools/watch-agents.sh` in background):**
| What | Where | State | Next |
|---|---|---|---|
| T47b fix round (same-poll) | `t47bx-impl`, ../panopticon-T47b | test fa79e0f (fails right); fix passes targeted 82/82; full suite running, **not committed yet** | read report -> advisor check -> land after T50? (any order; rebase on main) + VM default-stack freeze check |
| T50 fix round | `t50x-tests` (Sonnet), ../panopticon-T50 | writing 3 rows | verify they fail right -> implementer (different agent) -> land |
| T49 grid (E143) | `t49g-impl` (Sonnet), ../panopticon-T49 | tests 5a9dc02 (3 fail right). **Leak found (advisor):** `in_tune_split()` used EVERY benign/ai-no-agent run as tuning negatives, incl. report-split families; implementer told to use `tools.evaluate.stratified_splits` 'tune' (E135/E143) and to stop if the fixtures can't. Tell Marios: the earlier '1/330 benign' audit number was not held out either. | read report (before/after negatives count) -> Gemini review -> grid on the final split -> slide line |
| T54 (B26) | `t54-impl` (Sonnet), ../panopticon-T54 | tests 7597c1c (2 fail right, 1 passes = today's behaviour); advisor answered: one warning per streak incl. the post-register failure; no freeze test (T39b covers it) | read report -> advisor check -> land before the evaluation of record |
| T26b (split table, FA without idle) | `t26b-impl`, ../panopticon-T26b (on T26) | impl 7894186; advisor review **approve**; full suite **692 passed, 7 skipped** (green) | land after T26 (stacked; rebase on main) |
| T51 + T38w | ../panopticon-land, branch `edr/land-T51-T38w` (cherry-picked on main, clean) | full suite -> `.advisor/reviews/land-T51-T38w-suite.txt` | squash-land each (msgs: write `msg-T51.txt`, `msg-T38w.txt`) -> **fit lineage on the final split tonight** |

**Next, in order:** push (after a+b green) -> land T51, T38w, T26b -> lineage fit + tau (E122 grid on the T26 split; save the split table with `--save-split-table eval/edr/split-table.json` at the evaluation of record, E144) -> T50 fix, T47b fix, T54 -> evaluation of record Wed (with and without idle) -> Wed 12:00 E139 check (B25 live: no) -> Wed 15:00 lineage go/cut (proposed rule: go if report-split Wilson weight > 0 and taint+lineage adds no benign `agent_detected`; Marios to confirm).

**Lineage status:** detector + fit on main (T38); wiring = T38w (landing now); only preview numbers (old split): tau 6, min_edges 2, 24/37 agent vs 0/39 non-agent trees on tune, weight 2.44 bits. Value: taint (8) + lineage (2.44) crosses the 10-bit threshold.

**B23 / Rule 1 prognosis:** Copilot 87/90 caught without vendor knowledge; scripted benign 1/330 runs; real desktops: Marios's hand sessions 1/2 fired (Firefox), **Dimitris's 30 min real desktop: 0 false alarms, 1 candidate tree (~2/host-hour)** (`--rule rule1`, tool on T49). Offline result slide-ready Wed after the grid; live B25 post-hackathon (E139).

**Dimitris (T53 field data):** `desktop-dimitris-2026-11-17-1801` extracted into `edr/recordings/` (benign, 30.0 min, 74,407 events, reader 0 bad lines). His kernel 7.3.1 CachyOS + Tracee 0.24.1: **security_file_open lost** (0 in 30 min, 2 in a 1-min test) and decoder errors ("invalid arg index", garbage exit_code) in Tracee's log; written events are structurally complete (8% of execs lack `sha256`). Usable for Rule 1 / process+network false alarms, **not** for canary/taint/model-load rates (test split anyway; B27). Told: go ahead with the agent session, no sudo, `git pull`, ignore verify's file_open warning. Pitch point: real kernels outrun Tracee -> `/proc` fallback; possible B28 (sensor self-checks event coverage, reports degraded) not yet written (Marios didn't answer).

**VMs:** sim-1, sim-2 stopped; soak-3 finished 21:28 (55/55 ok), soak-4 43/44 (`net-dev-server-s12603` failed: check for a partial .ndjson, move to `_discarded/`). `compose-test` runs the main acceptance now. Discard partial `claude-sonnet-add-feature-sonnet-s2504` in sim-1. Relabel loop until 03:00 (re-ran after the 21:28 fetch: nothing to fix).

**Gotcha found tonight:** new worktrees have **no `edr/recordings` symlink**, so the recording-replay tests silently skip (26 skips instead of 7). Always `ln -s /home/marios/Projects/panopticon/edr/recordings <wt>/edr/recordings` before a landing suite. Expect "7 skipped" (net: open scenarios).

**Waiting on Marios:** `vm.sh fetch` meta fix; desktop session Wed morning; Copilot OAuth revoke; lineage go/cut rule; B28 yes/no; JUDGE-QA entry on "eBPF on unsupported kernels".

