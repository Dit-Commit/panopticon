# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md` (up to **E141**), and only the `TASKS.md` cards you need. Older handoffs are in `HANDOFF-history.md` (session 12 up to 16:25 archived at its end).

## START HERE: session 15 (Tue 17 ~23:58)
**Pushed:** `origin/main` = 7720550 (T26b, T47b, Steve's lock fix, teammate agent commits). Fresh-clone acceptance of 22cce75 green (`.advisor/reviews/accept-main-2/run.log`: default ACCEPTED 31 s; ebpf BLOCKED/STOPPED/THAWED). Local main ahead by docs only (56ea4ed E146+T55 card, 2675b14 E147-E149, f519d60 T56 card).

**Decided tonight:** E146 (T55: tune agent-loop h on tune, grid {2,3,4}, Wilson weight, ties higher h), E147 (tuning positives = real agents: agy + Claude Haiku tune; never agent-sim), E148 (15:00 lineage go/cut includes adding `lineage` to `fusion.toml` counts; eval runs with lineage off and on), E149 (split table frozen Tue 23:10: `.advisor/reviews/eval-wed18/split-table.json`, 14 families; new families appended per E144). T55 rows approved. T56 rows (advisor, E76).

**Lineage fit (frozen split, scratch, NOT on main):** `/tmp/claude-1000/-home-marios-Projects-panopticon/5fd7d8af-b383-481c-9ccd-e1f8ed1396ab/scratchpad/{lineage_model.json,lineage.toml,fit.log,loso_cmp.log}` (copies in `../panopticon-B23b/edr/scratch/`). Chosen tau 2, min_edges 2, weight 3.00 bits, tune 56/57 vs 0/30. LOSO: 4/9 ai-no-agent scenarios alarm at (2,2), (3,2), (2,3) alike: novelty detector, not "agent". Lineage is NOT in fusion counts today (bits ignored).

**b23b brainstorm (Sonnet, done):** `../panopticon-B23b/edr/scratch/b23b-brainstorm.md`. agent_detected == agent_loop alarm (173/173); Copilot misses: burst-pause-burst decays S, 15/31 peak at S = 4.0 = h (strict >); T49 grid used look-ahead enrollment (live Rule 1: Copilot 36 -> 10/90 without a buffer); Rule 1 fires on 2/3 real desktop sessions (yay, Firefox); scripted benign has no busy 443 trees. Slide: Rule 1 enrolls 87/90 Copilot, 36/90 detected (look-ahead); no false-alarm claim.

**In flight:**
| What | Where | State | Next |
|---|---|---|---|
| T50 landing | `../panopticon-land3`, branch `land/t50-t54` = 730b7db (T50 squashed on 22cce75) | full suite running (scratchpad `land3-suite.log`) | then ff to T54 (`edr/T54-policy-retry` 212703d, rebased by its implementer on 730b7db, runner.py merge checked by advisor, test_runner 21/21) -> full suite -> Marios OK -> ff main (merge origin first) |
| T49 grid | `t49g-impl`, ../panopticon-T49 | review fixes 2546061; E147 test f30167c; impl running | advisor reruns grid on real recordings (real positives) -> land |
| T55 | `t55-impl` (Sonnet), ../panopticon-T55 | tests 2c103cf (9 rows) | advisor runs `python -m tools.tune_agent_loop edr/recordings --split-table <frozen>` -> Marios OK -> `--write-config` -> land before the evaluation of record |
| T56 | `t56-impl` (Sonnet), ../panopticon-T56 | tests 9ba782e | advisor reviews scripts, smoke 1 seed each in sim VM, then `night-wed.toml` overnight on sim-1/sim-2 (snapshot first), fetch + relabel + append families to the split table in the morning; drop if not ready by ~01:30 |

**Desktop data:** teammates don't run Linux; Marios has an Ubuntu 26.04 laptop (32 GB): use it for real sessions with the T53 kit (teammates take turns), run the kit's verify first (does Tracee 0.24.1 see security_file_open on 26.04?). Advisor can't run it (sudo/docker there).

**Wed:** ~10:00 evaluation of record (with/without idle; lineage off/on; T55's h), 12:00 E139 gate (B25 stays out), 15:00 lineage go/cut (E148).

## Previous: end of session 14 (Tue 17 ~22:55)
**URGENT (22:45): `origin/main` does not build for anyone.** The fresh-clone acceptance of main failed at `dashboard` `npm ci`: "Missing: msw@2.15.0 from lock file" (+22 msw deps). Cause: Stavros's 19b6326 (16:50, "extrension-added file uploads chechking") shrank `dashboard/package-lock.json` by 23 entries. Not EDR. Verified fix (advisor, scratch copy): `cd dashboard && npm install --package-lock-only` restores exactly those 23 entries; `npm ci --dry-run` then passes. **Steve fixes it (Marios, ~23:15)**; don't touch `dashboard/`. **Push of the EDR commits is on hold** (Marios's condition was a green acceptance); after the lock fix, rerun `BR=main TAG=main-2 .advisor/tools/accept-T39c-run.sh` (run a copy). Our EDR part was not exercised by this run.

**Git:** local `main` is ahead of `origin/main` (43ddf59) by 4a68221 (**T39b+T39c landed**), 3eb4879 (**T26 r3 landed**), 6d46d7b, 18799b8 (docs). **Marios approved the push once both checks below are green:** (a) full suite on main -> **703 passed, 7 skipped (green, 23:10)**; (b) judge-like fresh clone of main on `compose-test` (default + ebpf/host-PID/block/thaw) -> `.advisor/reviews/accept-main-tue17-night/run.log` (grep ACCEPTED / BLOCKED / STOPPED / THAWED). Known flaky, unrelated: 2 agy timing tests (`test_inner_timeout_keeps_partial`, `test_timeout_kill_137_maps_to_124`, each ~1/3 alone; BACKLOG). Pushed this session: T53b (661e519), tracee.sh `uname -n` (43ddf59), cards, merge of teammates' 73 commits (server/agent/compose: Postgres and server host ports removed; nothing in edr/ or contract/).

**Decided this session:** E145 (policy-only taint destination: `ai_tool` = policy tool name). Marios approved (~22:50): **T50 fix round** rows, **T49 grid** (E143) rows, **T54 = B26 policy-fetch retry tonight** (demo safety). Cards in TASKS.md. Backlog: B27 (missing event types in metas), second flaky agy test, T50 v1 taint limits.

**In flight (herdr w7; approve loops running; restart `tools/watch-agents.sh` in background):**
| What | Where | State | Next |
|---|---|---|---|
| T47b fix round (same-poll) | `t47bx-impl`, ../panopticon-T47b | test fa79e0f (fails right); fix passes targeted 82/82; full suite running, **not committed yet** | read report -> advisor check -> land after T50? (any order; rebase on main) + VM default-stack freeze check |
| T50 fix round | `t50x-impl` (Sonnet), ../panopticon-T50 | tests 57feaf6 (3 fail right: responder froze pid 100; no warnings); private-method assertion dropped (advisor) | read report -> advisor check -> land |
| T49 grid (E143) | `t49g-impl` (waiting) + `t49g-tests2` (fixing fixtures: 3+ benign families so one lands in tune under E135; advisor decision, E76) , ../panopticon-T49 | tests 5a9dc02 (3 fail right). **Leak found (advisor):** `in_tune_split()` used EVERY benign/ai-no-agent run as tuning negatives, incl. report-split families; implementer told to use `tools.evaluate.stratified_splits` 'tune' (E135/E143) and to stop if the fixtures can't. Tell Marios: the earlier '1/330 benign' audit number was not held out either. | read report (before/after negatives count) -> Gemini review -> grid on the final split -> slide line |
| T54 (B26) | `t54-impl` (Sonnet, muted in watcher via .stop), ../panopticon-T54; suite log `/tmp/claude-1000/-home-marios-Projects-panopticon-T54-edr/a6d55084-2aac-4394-984a-57be7789e354/scratchpad/full.log` | tests 7597c1c (2 fail right, 1 passes = today's behaviour); advisor answered: one warning per streak incl. the post-register failure; no freeze test (T39b covers it) | read report -> advisor check -> land before the evaluation of record |
| T26b (split table, FA without idle) | `t26b-impl`, ../panopticon-T26b (on T26) | impl 7894186; advisor review **approve**; full suite **692 passed, 7 skipped** (green) | land after T26 (stacked; rebase on main) |
| T51 + T38w | **landed on local main** 650e40a, 2fd46e7 (suite 707 passed, 7 skipped) | | **fit lineage on the final split next** (`tools/fit_lineage.py`, E122 grid, write `config/lineage_model.json` + `lineage.toml`) |

**Next, in order:** when Steve has pushed the lock fix: `git pull`, rerun the fresh-clone acceptance on main (copy of `accept-T39c-run.sh`, `BR=main TAG=main-2`), push if green -> -> land T26b -> lineage fit + tau (E122 grid on the T26 split; save the split table with `--save-split-table eval/edr/split-table.json` at the evaluation of record, E144) -> T50 fix, T47b fix, T54 -> evaluation of record Wed (with and without idle) -> Wed 12:00 E139 check (B25 live: no) -> Wed 15:00 lineage go/cut (proposed rule: go if report-split Wilson weight > 0 and taint+lineage adds no benign `agent_detected`; Marios to confirm).

**Lineage status:** detector + fit on main (T38); wiring = T38w (landing now); only preview numbers (old split): tau 6, min_edges 2, 24/37 agent vs 0/39 non-agent trees on tune, weight 2.44 bits. Value: taint (8) + lineage (2.44) crosses the 10-bit threshold.

**B23 / Rule 1 prognosis:** Copilot 87/90 caught without vendor knowledge; scripted benign 1/330 runs; real desktops: Marios's hand sessions 1/2 fired (Firefox), **Dimitris's 30 min real desktop: 0 false alarms, 1 candidate tree (~2/host-hour)** (`--rule rule1`, tool on T49). Offline result slide-ready Wed after the grid; live B25 post-hackathon (E139).

**Dimitris (T53 field data):** `desktop-dimitris-2026-11-17-1801` extracted into `edr/recordings/` (benign, 30.0 min, 74,407 events, reader 0 bad lines). His kernel 7.3.1 CachyOS + Tracee 0.24.1: **security_file_open lost** (0 in 30 min, 2 in a 1-min test) and decoder errors ("invalid arg index", garbage exit_code) in Tracee's log; written events are structurally complete (8% of execs lack `sha256`). Usable for Rule 1 / process+network false alarms, **not** for canary/taint/model-load rates (test split anyway; B27). Told: go ahead with the agent session, no sudo, `git pull`, ignore verify's file_open warning. Pitch point: real kernels outrun Tracee -> `/proc` fallback; possible B28 (sensor self-checks event coverage, reports degraded) not yet written (Marios didn't answer).

**VMs:** sim-1, sim-2 stopped; soak-3 finished 21:28 (55/55 ok), soak-4 43/44 (`net-dev-server-s12603` failed: check for a partial .ndjson, move to `_discarded/`). `compose-test` runs the main acceptance now. Discard partial `claude-sonnet-add-feature-sonnet-s2504` in sim-1. Relabel loop until 03:00 (re-ran after the 21:28 fetch: nothing to fix).

**Gotcha found tonight:** new worktrees have **no `edr/recordings` symlink**, so the recording-replay tests silently skip (26 skips instead of 7). Always `ln -s /home/marios/Projects/panopticon/edr/recordings <wt>/edr/recordings` before a landing suite. Expect "7 skipped" (net: open scenarios).

**Waiting on Marios:** `vm.sh fetch` meta fix; desktop session Wed morning; Copilot OAuth revoke; lineage go/cut rule; B28 yes/no; JUDGE-QA entry on "eBPF on unsupported kernels".

