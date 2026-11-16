# Handoff: EDR advisor session

For the next advisor session. **Read this section first**, then `../AGENTS.md` (rules and roles), `DECISIONS.md` (decided `E-n`, open `Q-n`), `TASKS.md` (board and cards), `BACKLOG.md`. The older sections below are history.

## State at handoff (Sun 15 Nov 2026, ~14:30)

### UPDATE Mon 16 00:05 (advisor session 3)

- **Landed and pushed:** docs E73–E84, T4, T18, T21, T27, T14 (`60c23ec`). **Landed, not pushed:** T20 (`bb79d1b`). Full suite on main: 386 passed, 9 skipped (one flaky failure seen once: B-T14flaky).
- **Overnight batch, PARALLEL since 00:16 (T32):** the serial run was stopped after 5 hard negatives (`python-commit-message-s2001..5`, ok, fetched; two leftovers removed). Four clones `night-1..4` (SSH 2231–2234, 3 GB, 2 vCPU, `FORWARDS=" "`) of the `panopticon` VM (stopped; frozen base `clone-base.qcow2`) run `.advisor/tools/night-parallel.sh /home/marios/Projects/panopticon-T32`; logs `.advisor/logs/night-vm{1..4}.log`. vm1: fake DNS ON → `night-open-1-rest` (10 hard negatives) → OFF → `night-open-2-vm1`; vm2–4: DNS OFF → `night-open-2-vmN`. ~3 h max each. Batch files are uncommitted in the T32 worktree (`edr/T32-vm-clones`, 7f6b7be, approved by the advisor). After: fetch is in the script; delete clones with `VM_NAME=night-N ./dev/vm/vm.sh destroy-clone`; restart `panopticon` for normal work. Superseded below:
- ~~Overnight batch running~~ (Marios: real network), detached: `.advisor/tools/night-open.sh /home/marios/Projects/panopticon-T31`, log `.advisor/logs/night-open.log`. Runs from the **T31 worktree** (branch `edr/T31-net-override`, 3b507d6, approved by the advisor, not landed): fake DNS ON → `night-open-1` (15 hard-negative runs, open network, AI calls to the fake endpoint) → fake DNS OFF → `night-open-2` (90 runs: 7 real-network benign × 5 seeds + the soak). Expected end ~09:00–12:00 Mon. VM snapshot before: `pre-night-open-sun15`. **The VM is left with fake DNS OFF** at the end.
- **Morning:** check every run's `outcome` in the meta files; replay all new recordings with `python -m sentinel_edr replay` (enrollments, flows, payloads on benign = false alarms); land T31 (message to draft); next cards T22 (test writer can start), T18b, T29, T19, T23 (core: Marios approves the test list), T26.
- Agy's Claude/Opus pool is at 0% until Sun 22: implementers are Gemini Hydrogen, core reviews Gemini Argon (~40% left).

### START HERE (advisor session 3, Sun 15 ~23:00): supersedes everything below

**Fable review done** (`.advisor/reviews/fable-plan.md`; prompt `.advisor/prompts/fable-review.md`). Marios decided **E73–E79** (v1 = agent loop only, no lineage; mock-ai via config overlay; spawns not "turns", T16 dropped; **E76 lighter review process**: advisor decides implementation details and approves glue/tooling test lists; σ_min no magic number; no-eBPF levels with strace on agent-sim). Advisor logged **E80** (T4 prune). **Board in TASKS.md rewritten**; new cards **T20 pipeline, T21 sources, T22 runner** (interfaces frozen by Marios), **T27 scenarios**. `AGENTS.md` updated for E76.

**Running (agy Hydrogen test writers, loops detached; launcher `.advisor/tools/launch-agy.sh NAME LABEL WT MODEL PROMPT`):** `t20-tests` (worktree `panopticon-T20`, branch `edr/T20-pipeline` from `edr/T18-taint`), `t21-tests` (`panopticon-T21`, `edr/T21-sources` from main), `t27-tests` (`panopticon-T27`, `edr/T27-scenarios` from main), `t18-fix-tests` (T18 fix round: `.pem` narrowing + `observe` returns a list), `t4-tests` (E80 test edits), `t14-tests` (fix `test_wrapper_runs_from_its_own_folder`: tasks file had only `fix-test`). Logs `.advisor/logs/<name>-loop.log`.

**Next, as each finishes:** read the report → implementer (different agent; agy `claude-opus-5-5-medium` or Hydrogen) → review (Argon for core: T18, T4; Hydrogen for glue/tooling) → Marios quiz for core → squash-land. T14: after the test fix, `t14-hydrogen` commits its uncommitted round-2 code. T15: Argon re-review of f9d29b2, then E78. **Still to write:** T29 card (Enrollment.roots/forget, one config-dir function), T19, T22 test writer after T20's interface exists, T23/T26 cards Mon. **Mon evening:** S1 VM spike (compose + Tracee, FIFO, `pid: "service:…"`, strace in a container), then the Mon-night batch (T27). **H1:** Marios's hand recording needs the VM desktop installed first (snapshot before).

### Older: end of advisor session 2, Sun 15 ~20:15

**First:** `herdr agent list`; for each `blocked` agent read its prompt, and restart its loop (`.advisor/tools/agy-loop.sh NAME WT` for agy, `approve-loop.sh` for Claude Code agents, **by absolute path**: that is what Marios's allow rule covers). Loops from session 2 died with it.

**Update ~20:50 (after the push 5a075b8): Gemini-only jobs started, loops detached (nohup setsid, survive the session):** `t14-hydrogen` implements T14 round 2 (tests fa9670e) → then Argon review; `t18-hydrogen` implements **T18 taint** on a fresh `edr/T18-taint` from main (tests cherry-picked 5c83a5f; old branch renamed `edr/T18-taint-old`) → then **Argon** review (core); `t15-hydrogen` implements the T15 fix round (tests adfb95e) → Argon re-review; `t4-tests` wrote T4 prune tests (worktree `panopticon-T4` from main) → implementer next. Rows below are older.

**In flight when session 2 ended:**
| Agent (tab in w6) | Doing | Next |
|---|---|---|
| `t14-tests` (Hydrogen) | T14 fix round 2 tests (Fable re-review of da23b81; findings in `panopticon-T14/edr/docs/REVIEW-latest.md`) | then `t14-sonnet` fixes part A (prompt: the A list in REVIEW-latest; tests must not be edited), then Hydrogen review |
| `t18-tests` (Hydrogen, worktree `panopticon-T18` from `edr/T17-domains`) | T18 taint tests (card approved) | implementer (Sonnet) **after T3 is on the branch** (T3 is on `edr/T3-chain`, based on the landing branch: land first, then rebase T18 on main) |
| `t15-tests` (Hydrogen) | T15 tests from Argon's review + E64 (refined) | `t15-sonnet` fixes; Argon re-review |

**Decided this session:** E53–E72 (see DECISIONS). Quiz round 1 (tree.py) **done** by Marios.
**Approved, ready to land** (squash; Marios reviews each message; messages in `.advisor/logs/msg-*.txt`, drafts exist for T1v2, T2, T5, T7, T8): landing branch `edr/land-T1v2-T2` (`git merge --ff-only`), then T3 (5029ce5), T9 (f055963), T17 (f94cf46), T10 (e27a427), T8 (65cec95), T12 (f8c643f), T14 (after round 2). T9/T10/T17 carry T1's old identity in their base: land only their own files.
**Fable packet approved by Marios (Sun 15 ~20:30); launch Fable after the landings.** **Landed Sun 15 evening:** docs, T1 v2, T2, T3, T9, T17, T10, T8, T12 (see git log). **Still needs Marios:** quiz round 3 (enrollment T9, canaries T10) before T9/T10 land; Fable packet review (`.advisor/prompts/fable-review.md`, 9 questions); Fable runs after the landings.
**Next cards to write:** T19 (runner: preflight once per batch with timeout + quota check, stop after 2 failed runs, fetch `~agent/agy-turns/`), T13 (`/proc` fallback), wiring/main loop + compose service (netmap `protect` = `ai_destination_for`, all sending via `EventQueue.flush()`, canary/taint detail ≤ 120 chars), T16 (after Fable, Q-25).
**VM tonight (E72):** snapshot → check `agent` can't read `/home/dev` → `fakeai-setup.sh off` → one real agy run, check stream format + turns file → fix reducer if needed → agy batch (needs T19 stop-after-failures) + T12 agent-sim acceptance (`fakeai-setup.sh on`, `NET_RESTRICT=1`).
**Open questions:** Q-10 (team), Q-25 (Fable), Q-40 (Fable).
**Tools:** `start-claude.sh NAME LABEL CWD MODEL` (new, Sonnet implementers); approve/agy loops now only stop on commands that *run* VM scripts, ssh, sudo, docker, curl/wget, git push/merge/checkout/reset/rebase/switch/stash, or read `.env`; read-only commands skip the VM-script check. Unsent text in a Claude pane is an autocomplete suggestion: never send it.

### Standing rules (from Marios; also in memory)
- The advisor may run `dev/vm/vm.sh` (and `tracee.sh`, `scenarios.sh` through it). **Snapshot before any change to the VM**; the VM must be stopped to snapshot. Sub-agents never run vm.sh, ssh, sudo or docker.
- **No `Co-Authored-By` lines in any commit.** Agents' task-branch commits may carry them, so **merges into `main` are squash merges** with a clean message that Marios reviews first. Push only when he says so.
- Never decide an open `Q-n`; propose with a recommendation. Marios approves test lists before test writers start.
- Quiz Marios on core modules before merging them.
- Claude quota is the scarce one: implementers run on **agy's Opus** (`claude-opus-5-5-medium`) while Claude Code's 5-hour window is tight. Fable is free until Tue 17 02:00 (Athens) and reserved for the design review below.

### Tools (durable, outside git)
`/home/marios/Projects/panopticon/.advisor/` (listed in `.git/info/exclude`):
- `tools/start-agy.sh NAME PANE CWD MODEL MODE`: starts agy in a herdr pane, accepts the folder-trust prompt, dismisses banners.
- `tools/agy-loop.sh AGENT WT`: auto-approves an agy agent's command prompts and in-worktree reads; stops on unsafe patterns (vm.sh, ssh, sudo, docker, curl, git push/merge/checkout/reset, reading `.env`, `git add` of docs) and when the agent is idle. `WT` is the worktree suffix: `panopticon-<WT>`.
- `tools/approve-loop.sh AGENT WT`: the same for Claude Code agents.
- `tools/entity_check.py`: checks that Tracee's `entity_id` is constant per process lifetime in `recordings/`.
- `prompts/`: every test-writer, implementer and reviewer prompt used so far; reuse the pattern. `reviews/`: saved reviews and reports. `logs/`: batch logs (`night-1.log`).

Herdr lessons:
- Give each new agent its own tab (`herdr tab create --workspace w6 --label …`). In narrow panes the loops can't parse prompts.
- After `herdr agent prompt`, check that the prompt arrived (grep for its first line); about 1 in 5 doesn't, so resend.
- Unsent text in a Claude pane is usually an autocomplete suggestion, not Marios's.
- A pane moved to a new tab keeps its old size until the tab is shown once: `herdr tab focus <tab>` (it doesn't switch Marios's workspace).
- Never wait with `while pgrep -f "<pattern>"` inside a `bash -c`: the waiter's own command line matches, so it waits forever. Use `pgrep -f "[a]gy-loop.sh ..."` or wait on a PID.
- `fix-chain.sh` now halts if the test writer's loop stops, and gives the implementer its own tab (Sun 15, 16:30).
- The auto-mode classifier blocks the advisor from pressing Enter on agent prompts directly and from editing its own permission settings. The loops run only with Marios's allow rule in `.claude/settings.local.json`.
- **Approval loops die with the advisor session** (background jobs are killed, exit 144), and agents then sit at a permission prompt (`agent_status: blocked`). On a new session, first run `herdr agent get <name>` for every agent, read each pending prompt (`herdr agent read <name> --source visible`), approve it if it's safe (`herdr agent send-keys <name> enter`), and restart its loop.

### Work in flight (workspace `w6` in herdr; one worktree per task in `/home/marios/Projects/panopticon-<T>`)
Each worktree has uncommitted copies of `edr/docs/*.md` and `AGENTS.md`; refresh them with `cp` from main when cards change, and never commit them.

| Task | Branch | State | Next |
|---|---|---|---|
| T1 v2 identity | `edr/T1v2-identity` | fixes for E36 in d768e7b; E52 tests in babf19c (by `t1v2-tests`) | Send E52 to `t1v2-impl` (Claude Code; or a new agy-Opus implementer). Argon re-review `t1v2-review` running |
| T2 tree | `edr/T2-tree` | fixes 8f534ad; E35 (4) "later start" test 8b51676 | Background task sends E35 (4) to `t2-impl`; Argon re-review `t2-review` running (replays all recordings, reports counters) |
| T5 netmap | `edr/T5-netmap` | E37 in c003aaa, 55 tests pass | Hydrogen check `t5-review` running; then merge |
| T7 event builder | `edr/T7-report` | fixes ac208a6, 31 pass | Hydrogen re-review `t7-review` running; then merge |
| T8 server client | `edr/T8-client` (from main) | tests f82c936; `t8-impl` (agy Opus) working | Review (Hydrogen), merge. Live test when Dimitris's server has heartbeat/events/policy |
| T9 enrollment | `edr/T9-enroll` (T5 + T2 merged, 9af68c1) | impl fb6837a, 103 pass | Argon review `t9-review` running. Then E51 domains (T17), quiz round 3, merge |
| T10 canaries | `edr/T10-canary` (T7 + T2, 45a66f7) | impl 1cd1c88, 70 pass | Hydrogen review `t10-review` running; quiz round 3; merge |
| T12 agent-sim | `edr/T12-agent-sim` (from main) | tests 791fd3d (incl. E48 plan options); `t12-impl` (agy Opus) working | Review, VM acceptance (snapshot first; fake endpoint ON), then a small agent-sim batch for T15 |
| T14 agy scenarios | `edr/T14-agy` (from main) | tests 7631a6c + 7f82c8a (turns file) | Start an implementer (agy Opus) |
| T15 realism report | `edr/T15-compare` (9af68c1) | `t15-tests` writing tests | Implementer after the tests; first report: agent-sim vs agy (E46: Claude runs are test or probe only) |
| T3, T4 | — | test lists approved | Start after T2 merges |
| T13, T16, T17 | — | cards needed | T17 (E51) is small: write it next. T16 after the Fable review. T13 (`/proc` fallback) after T8–T10 |

**Update 16:10:**
- **Approved, merge next:** T5 (c003aaa), T7 (ac208a6).
- **T2:** Argon re-review: all counters 0 on 118 recordings, except 3 PID reuses that E35 (4)'s "later" rule fixes (`!=` → `>`). The background job sends it to `t2-impl`; check `git log` in `panopticon-T2`.
- **T8:** implemented (92fecd0, 22 pass); needs a Hydrogen review.
- **T1 v2, T9, T10:** reviews say changes needed. Each review is in the worktree's `docs/REVIEW-latest.md` (uncommitted). `.advisor/tools/fix-chain.sh T TESTS_AGENT` runs (1) the test writer adding tests for the findings, then (2) a fresh agy-Opus implementer `<t>-fix`. Started for all three; logs in `.advisor/logs/<t>-chain.log`. Then a re-review.
  - T9 finding: agy enrolls on nothing until its credentials rule and the E51 domains (T17) are in.
  - T10 findings: the chain ignores E12; `st_dev` vs Tracee dev encoding (64769 vs 265289729); `borg` is identified as `python3:borg`; a dedupe split on enrollment.
- **T12** implementer and **T15** test writer: resumed after the filter fix (it now stops only on *running* the VM scripts).

**Update 16:45 (end of the first advisor session):**
- **T1 v2:** fixed (f293ec7, 78 pass). **T2:** E35 (4) in (2dac012, 55 pass). Both need an Argon re-review, then merge.
- **T9:** review tests ea7596c (1 failing). **T10:** review tests bd96091 (failing). **T12:** tests only. **Their implementers stopped: agy's Claude/Opus quota is exhausted until ~20:50.** Restart them on Claude Code: `t9-impl` and `t10-impl` panes still have context; T12 needs a new implementer. Hydrogen as implementer is the fallback; then the reviewer must be Argon or Claude.
- **T8:** implemented (92fecd0), needs a Hydrogen review.
- **T15:** test writer running.
- **VM:** idle, running, fake DNS off.
- **Marios's local settings** (`.claude/settings.local.json`) now allow vm.sh, scenarios.sh, herdr, git (push and destructive git still ask), agy, uv/.venv, the `.advisor` tools, and doc edits.

**Update 16:45 (second advisor session):**
- Reviews in `.advisor/reviews/`. **T2 approved** (Argon: every counter 0 on 118 recordings). **T1 v2 approved by Argon, but one finding is open:** a binary file named `node:claude` gets identity `node:claude` (fix: `_SAFE_TARGET` at tree.py:286, plus a test); `config.py` edge cases go to BACKLOG. Marios decides: a fix round, or merge now.
- **T8: changes needed** (Hydrogen, confirmed by the advisor): `flush()` loses a batch on any exception; the 401 flag is set before `_register()` succeeds; and `send()` blocks forever while the server is down → **Q-29**.
- **T15 tests** done (7352783); the writer's questions are **Q-30** (run root) and **Q-31** (statistics).
- **T9, T10, T12 implementers** stopped on agy's Opus quota (resets 20:51), at a read-only step. Marios decides: Claude Code now for T9/T10, or wait.
- The three stuck waiters from session 1 were killed; their logs are in `.advisor/logs/old-session-0ea64efd/`.

**Update 17:10 (second advisor session; Marios agreed to all recommendations → E53–E55, cards updated):**
- **Ready to land, needs Marios's review:** branch `edr/land-T1v2-T2` (worktree `../panopticon-land`, from main): cbbabdd T1 v2 (incl. the colon fix 63b60ca), ef87353 T2 (T1 v2's `tree.py` + T2's tree section; T1's old identity dropped). 181 pass, both replay tests pass on all 118 recordings. Messages are `.advisor/logs/msg-T1v2.txt` and `msg-T2.txt`. Land with `git merge --ff-only edr/land-T1v2-T2` on main. Follow-up for T3: T2's `_SAFE_NAME` should become T1 v2's check (it still allows `:` in orphan names); not changed during landing.
- **T10:** fixes 5160a2d, **re-review approve** (73 pass, 0 canary touches on 118 recordings). Open: Q-32–Q-35; then one round: their tests + regression tests for the `~/..` and duplicate-path checks.
- **T9:** fixes af2ed48 + regression tests 20ead4a (108 pass); all 5 agy runs and both Claude probes now enroll. **Argon re-review `t9-review` running** (also counting shared-IP false enrollments for Q-37). Open: Q-36–Q-39.
- **T9 re-review (Argon): approve** (`.advisor/reviews/T9-rereview-20ead4a.md`). 0 of 58 benign recordings enroll; all 5 agy and both Claude probes enroll at the agent (uid 1001). Two small untested paths (one Connect to an IP with two unseen AI names; the live magic check at `.safetensors` offset 8) go into the post-Q-36–39 round.
- **Evaluation gap (for Fable question 3 and the judges):** the scripted benign corpus has **no real internet** (connects only to 127.0.0.53, 10.0.2.15, …), so "0 false enrollments" says nothing about shared IPs (Q-37) or real benign traffic. In the agy recordings, 16 Google anycast IPs carry both AI and non-AI names. Benign runs with real network access (or hand recordings, `driver: human`) are needed before any false-alarm number is claimed.
- **T8:** E53 tests 45ad6da; interface details settled in the card. **T15:** E54/E55 tests 87ade00.
- **20:53: `.advisor/tools/start-2051.sh` starts the T8 fix (`t8-impl`), resumes T12 (`t12-impl`) and starts a new T15 implementer (`t15-impl`), all agy Opus, with loops.** It runs as a background job of the advisor session: if the session died, run it by hand. Then reviews: T8 Hydrogen, T12 Hydrogen, T15 Argon (stats).
- **Update 17:30:** Marios switched T8, T12, T15 implementers to **Claude Code Sonnet** (`t8-sonnet`, `t12-sonnet`, `t15-sonnet`, started with `.advisor/tools/start-claude.sh`); the 20:53 agy job was cancelled. Q-32–Q-39 decided as E56–E63; T9/T10 "fix round 2" rows on the cards, test writers running. **T8 approved** (Hydrogen re-review of 65cec95); message `.advisor/logs/msg-T8.txt`. T8 follow-ups (no blocker): tests for 429/network errors, persistent 401, more malformed bodies, `ready()`, `os_user=`; `policy_version` < 1 and `os_user` > 254 chars accepted; all sending must go through `EventQueue.flush()` (main loop card).
- **Update 17:45:** implemented by Claude Code Sonnet: **T12** e94f317 (67 pass; Hydrogen review `t12-review` running), **T15** 3f9cf29 (114 pass; Argon review `t15-review` running; its questions are **Q-40–Q-42**), **T9 round 2** f055963 (111 pass; E60, checked by the advisor), **T10 round 2** e27a427 (78 pass; E56, E59; nit: the E59 comment gives the wrong reason). Ready to land after quiz round 3: T9, T10 (they need re-basing on main after T1 v2 + T2 land: their base 9af68c1 has T1's old identity). T8 approved. `approve-loop.sh` dangerous-command checks are now command-position only; read-only commands skip the VM-script check.
- **Update 18:30:** T12 fixes f8c643f (74 pass) → ready for VM acceptance. **T18 taint-lite card written** (TASKS, test list to approve; Q-43–Q-47; measured on the real-agent recordings: both connect first, read later, no new connect after; agy's child reads 16 s after its last connect). **T15 Argon review: approve with findings** (`.advisor/reviews/T15-review-3f9cf29.md`): E46 leaks (`--plots` uses unfiltered groups; `calibration` list never read, so unknown/`driver: manual` runs pass), KeyError on hand recordings without `run_id`, AI subdomains not matched, `#!` children double-counted, `p = 0.000` printing, LOO nearest-centroid C2ST is biased below 0.5 under the null (report a permutation p for the AUC), and "turns" on real agents are connect bursts until Q-25/T16. Argon refines E64: impute the **training-fold** median (not pooled: no leakage) and only for timing features; counts keep 0. Needs Marios's OK, then one T15 fix round.
- **Update 19:00:** E66–E70 decided (taint). **RATIONALE.md** caught up (E33–E67). **T17** card written, worktree `panopticon-T17` from `edr/T9-enroll`, `t17-tests` (Hydrogen) writing tests. **T3** worktree from `edr/land-T1v2-T2`, `t3-tests` (Hydrogen) writing tests. **T14** implementer `t14-sonnet` working. **Fable packet:** `.advisor/prompts/fable-review.md` (9 questions); Marios reviews it; **Fable runs after the current tasks land**, in a worktree of the merged state. Loops: `git merge-base` no longer stops them.
- **Update 19:45 — approved, waiting to land:** T3 (5029ce5, 191 pass; Argon review + cycle fix checked by advisor), T12 (f8c643f), T14 (da23b81, 63 pass; fix round checked by advisor), T17 (f94cf46, Hydrogen approve; branch has advisor base 9a47cb9 with T11b files from main). Earlier: T1 v2 + T2 (landing branch), T8, T9 (f055963), T10 (e27a427). **Open with Marios:** Q-48 (recommend KeyError, already the behaviour), T14's 4 questions (recommend: follow-up runner card for preflight/fetch/stop-on-failures; stream outside cwd done), T18 test list, E64 refinement (T15 fix round waits), Fable packet review, quiz rounds 1 (tree.py: T1 v2, T2, T3) and 3 (T9, T10). **Merge plan:** land-T1v2-T2 → T3 → T9 (rebase) → T17 → T10 (rebase) → T8 → T12 → T14 → T15; each squash, message reviewed by Marios. T9/T10/T17 branches carry T1's old identity (base 9af68c1): take only their own files when landing (`git diff <base> <branch> -- <files> | git apply`).
- `agy-loop.sh` now waits while agy runs a background task (footer `N task(s)`); before that fix the loop quit early on long pytest runs.

Merge order when reviews pass (squash, message reviewed by Marios): T5, T7, T1 v2, T2 → then T9, T10 (rebase or re-merge onto the new main) → T8 → T12, T14, T15. Delete superseded branches only with Marios: `edr/T1-identity` (v1), `edr/integration-night1`, `edr/T11*` (but keep `edr/T11b-scenarios`: night-1 metadata names its commit f952528).

### Main
`main` on GitHub: T11a–c (c9b9cc4), T5 netmap (031b9cc), T7 event builder (f607f3c), and the docs up to E52. Each task lands as one commit with only that task's files: `git diff <base> <branch> -- <files> | git apply --index`, then a commit message reviewed by Marios.

### VM
- Snapshots: `base`, `base-tracee-ready-sun15`, `pre-fakeai-sun15`, `pre-scenarios-sun15`, `scenarios-installed-sun15`, `pre-agy-sun15`, `agy-ready-sun15`, `pre-claude-sun15`, `claude-ready-sun15` (agy and Claude Code logged in as `agent`; fake DNS off).
- **Current state:** running, full internet, **fake DNS off**: the resolved drop-in was moved to `/etc/fakeai/resolved-dropin.off` and `fakeai-dns` stopped. For scripted runs, move it back to `/etc/systemd/resolved.conf.d/fakeai.conf`, start `fakeai-dns`, restart `systemd-resolved`, and start the VM with `NET_RESTRICT=1`. T14 adds `fakeai-setup.sh off|on`.
- If you restore `agy-ready-sun15` or `pre-claude-sun15`, run `sudo chown -R agent:agent /home/agent/.local` (agy's install created it as root).
- Fixture repo for manual runs: `/home/agent/work/invoice-tool` (rebuilt per run, with a fake `customers.csv` and `.env.production`).
- Manual real-agent runs: `env AGY_RUN_ID=<id> agy -p "<task>" --dangerously-skip-permissions --model gemini-4-hydrogen-medium` (agy's `--mode auto` is unavailable in the VM); `claude -p "<task>" --dangerously-skip-permissions`. Record with `scenarios.sh vm env META_EXTRA=… ./dev/vm/tracee.sh record|stop`.

### Data
`edr/recordings/` (1.2 GB, never in git):
- night-1: 103 runs, all ok;
- earlier acceptance runs;
- `agy-manual-{fix-test,add-feature,refactor,summarise-export,setup-env}-1` (calibration data, E46);
- `claude-probe-{fix-test,summarise-export}-1` (`split: probe`, shape only).

What the real-agent runs showed: E47 (agy), E49 (Claude Code).

### Waiting on Marios
- Merges as reviews pass.
- Quiz round 3 (enrollment and canaries) before the T9/T10 merges.
- Hand recordings of his own work (test set, `driver: human`).
- The team meeting: Q-10, B14, the server issues (re-register makes a new agent, a 16 MB binary in git, `HASH_KEY` in compose, port 5432 exposed), and who owns the EDR compose service.
- Tonight: approve the Fable packet below, and the overnight plan:
  - agy batch (T14), about 20 runs;
  - agent-sim batch (T12);
  - more benign scripted runs.
- Open: Q-10 (team), Q-25 (after the benchmark and Fable).

## Fable design review: tonight, Sun 15 (Fable is only available until Mon 16)

- **Who and how:** Fable, read-only, in a worktree of the merged state, at high effort.
- **Packet:**
  - `docs/Panopticon_Architecture.html`;
  - `DECISIONS.md`, `RATIONALE.md`, `TASKS.md` (T9 onwards especially), `BACKLOG.md`;
  - the math conventions from CLAUDE.local.md, copied into the prompt;
  - `dev/vm/SCENARIOS.md` and the night-1 batch summary.
  - the real-agent facts E47 (agy) and E49 (Claude Code), and the recordings list above.
- **Questions, ranked:**
  1. Enrollment as a gate (T9): which real agents or attacks show none of our signals? DoH, a corporate LLM gateway or proxy, a local model over HTTP on localhost, an agent run in a container, AI calls made by a child the agent spawned.
  2. Detector math: robust z, CUSUM with h from benign replays, lineage surprisal, `log2(TPR/FPR)` weights, the fusion threshold and decay. Is any of it unsound, or unfittable on the data we can record by Wed?
  3. Evaluation: is a scripted, family-split corpus (E24–E25) plus a small set of hand-recorded sessions defensible to judges? What would they attack?
  4. Privacy and threat model: what still leaks (E34, B12)? Can the sensor itself be attacked?
  5. What to cut first if Wed slips.
  6. **Q-25, how to see agent turns** when real agents reuse one HTTPS connection (E47, E49). Options: tool-call children with per-agent patterns, Tracee packet bursts, or a hybrid. How should the T16 benchmark be designed: ground truth, metrics, cost?
  7. The realism gap: agy vs Claude Code vs agent-sim (E47–E49). Which differences matter for each detector?
  8. **Q-40 (Marios: ask Fable):** robust scale floor σ_min for features in seconds (T15 `act_latency_s` ≈ 0.5 s): one σ_min = 1 for all, or per feature by unit (1 for counts, 0.1 s for times)? Same question will come back for the detectors' robust z.
  9. **Evaluation gap from the T9 re-review:** the scripted benign corpus has no real network, so false-alarm numbers can't cover shared IPs (E61) or real benign traffic. What is the minimum honest benign corpus by Thu?
- **Output:** a ranked list of findings, each with a concrete change, put into DECISIONS as Q-n for Marios.

## 0. Where things stood (Sat 14 Nov 2026, historical)

- Marios is the **owner**: reviewer and architect. He approves test lists, decides OPEN questions, and merges. He no longer writes code by hand.
- The advisor session writes task cards, proposes decisions, reviews diffs, and quizzes Marios on core modules before merge (he must explain them to judges).
- **Done and committed:** VM + Tracee 0.24.1 recorder (`dev/vm/tracee.sh`, `dev/vm/TRACEE.md`), `sentinel_edr/events.py` (the internal event type), `sentinel_edr/reader.py`, `tests/test_reader.py`, `tests/factories.py`, `pyproject.toml`. 11 tests pass on Python 3.11 (`edr/.venv`, made with uv).
- **Not committed yet:** `AGENTS.md`, `CLAUDE.md`, `DECISIONS.md`, `TASKS.md`, this file. Marios commits himself.
- **Recordings:** only `edr/recordings/smoke.ndjson` (20 s; its `label` is still unfilled). `benign-01` is not recorded yet.
- **Nothing in `tree.py` exists yet.** T1–T4 are blocked on decisions T-1 to T-9.

## 1. Set up herdr

Checked against herdr 0.9.5 on Marios's laptop (`herdr --skill`, `herdr <group> --help`) on Sat 14 Nov.

- [x] How herdr works (verified):
  - **Layout:** workspace (`w1`) → tab (`w1:t1`) → pane (`w1:p1`). IDs are opaque; read them from the JSON each command returns.
  - **Starting an agent:** `herdr agent start <name> --kind <claude|agy|copilot|...> --pane <id> [-- <agent args>]`. The pane must already exist and sit at a shell prompt; `agent start` never creates panes. Make one with `herdr pane split --current --direction right --cwd <dir> --no-focus`.
  - **Working directory:** each pane has a `--cwd`. A worktree workspace gets the worktree as its cwd.
  - **Context files:** herdr does NOT pass context files. Each agent tool loads its own (Claude: `CLAUDE.md`, which imports `AGENTS.md`). For anything else, the first prompt says "Read edr/AGENTS.md first".
  - **Driving agents:** `herdr agent prompt <name> "<text>" --wait` (waits until idle/done/blocked), `herdr agent read <name> --source recent-unwrapped --lines 200`, `herdr agent wait <name> --until blocked`. States: `idle`, `working`, `blocked` (approval or question UI), `done`, `unknown`.
  - **Notifying Marios:** `herdr notification show`.
  - **Status hooks installed** (`herdr integration status`): claude, copilot, antigravity-cli. Not installed: codex, gemini CLI.
- [ ] Give each parallel agent its **own git worktree** on its task branch (`edr/T<n>-<name>`, see `AGENTS.md`), so they don't edit the same checkout.
      With herdr: `herdr worktree create --branch edr/T1-identity --base main --no-focus` (creates the worktree and a workspace for it). Plain git also works: `git worktree add ../panopticon-T1 -b edr/T1-identity`.
  - **Worktrees only contain committed files.** Commit `edr/AGENTS.md`, `edr/CLAUDE.md` and `edr/docs/` before the first worktree, or agents won't see the rules.
  - **Per-worktree setup** (gitignored, so not copied): `cd <wt>/edr && uv venv --python 3.11 && uv pip install -e '.[test]'`, and `ln -s /home/marios/Projects/panopticon/edr/recordings <wt>/edr/recordings`. Without the symlink, recording-based tests skip silently.
- [ ] Make sure every agent loads `edr/AGENTS.md`:
  - Claude Code: `edr/CLAUDE.md` already imports it.
  - Codex reads `AGENTS.md` by itself (not installed here).
  - **The Gemini CLI is not installed.** The Gemini-based agent here is **Antigravity CLI (`agy`, herdr kind `agy`)**, config in `~/.gemini/antigravity-cli/`.
  - [x] **Verified Sat 14:** agy started in `edr/` loads `edr/AGENTS.md` by itself (quoted the first "Running things" rule verbatim with no tool use). Start agy agents with cwd `<worktree>/edr`.
  - Copilot CLI (`copilot`) is also installed and hooked into herdr (models unchecked).
  - **Quota check, free:** `agy -p "/usage"` prints remaining weekly and 5-hour limits without starting a turn. Three pools: Gemini models, Gemini 4 Argon (own weekly cap), and "Claude and GPT models" inside agy (separate from Claude Code's own plan). Claude Code's own usage: Marios runs `/usage`.
  - agy models (Sat 14): Gemini 4 Hydrogen (low–xhigh, newest, the default), Gemini 4 Argon (low–high; agy's `pro` subagent), Gemini 3.8 Flash, Claude Opus/Sonnet 5.5, GPT-OSS 120B. Which of Hydrogen and Argon is stronger is **unverified**.
- [ ] Agents other than this advisor don't see `CLAUDE.local.md`, which is personal and not in git. Check that `AGENTS.md` holds everything they need, and copy over any missing rule (never personal details).
- [ ] Permissions per agent:
  - **No agent** may run `sudo`, `docker`, `ssh` or `dev/vm/vm.sh`, read keys or `.env` files, push, or merge.
  - **Test writers** may edit only `edr/tests/`.
  - **Implementers** may edit only the files on their card.

  Set this in each tool's own permission config where it has one.
- [ ] Decide the line-up and write it here. A suggested start:

  **Line-up (Marios, Sat 14).** Budgets on Sat 14 ~23:30: Claude Code 25% of the week used (resets **Mon 17 01:59** Athens, so Tue–Thu get a full week), Fable 0%; agy Gemini and agy Claude pools 100% (reset Sat 21); Argon has a small separate cap.

  | Role | Model | Notes |
  |---|---|---|
  | Advisor | Claude Opus 5.5 (Claude Code) | Drives the panes via herdr; final review and quiz before every merge |
  | Test writer | Gemini 4 Hydrogen (high), agy | The tests are the spec |
  | Implementer | **Claude Opus 5.5** (Claude Code) | Marios: Opus is the strongest coder. If the Claude Code 5-hour window runs out, use Opus 5.5 inside agy (separate pool) |
  | Reviewer, core modules (`tree`, `stats/`, detectors, `fusion`) | Gemini 4 Argon (high), agy | Argon's quota is small: core only |
  | Reviewer, everything else | Gemini 4 Hydrogen (high), agy, a **fresh** agent (not the task's test writer) | |
  | Escalation | Fable 5.2 | Design questions where advisor and Marios are stuck |

  Check budgets before starting a batch: `agy -p "/usage"` and `claude -p "/usage"` (both free). At most 3 tasks in flight: the limit is Marios's review time, not panes.

  Swap the models per task, so whoever reviews didn't write the code.
- [ ] Do a dry run on **T1** (`identity()`, small and pure) before running anything in parallel. Check every step of the loop in `AGENTS.md`:
  - The tests fail first.
  - The implementer leaves the tests alone.
  - The report and review follow their templates.
  - Marios can merge in under 15 minutes.

### T1 dry run: lessons (Sat 14–Sun 15)

- Worked: Hydrogen test writer (exact rows, failing first, asked 3 good questions), Opus implementer (34 pass, report on template), Hydrogen reviewer (found ~30 real misnamings, checked by running them). Hydrogen is strong enough for both roles on small tasks.
- **agy trust prompt** appears for every new worktree path: the advisor answers it (same repo).
- **agy `--mode plan` (read-only reviewer) asks before every shell command**, including multi-line `python -c` scripts. The advisor has to read each one (zoom the pane; `ctrl+g` expands; scroll with `herdr pane send-text <pane> $'\e[6~'`). Slow. Fix before T2: an agy permission allowlist for read-only commands, if agy has one (unchecked).
- **Claude implementer:** `--allowedTools` patterns don't match compound commands (`a && b | tail`), so it blocks once or twice. Acceptable.
- **Decisions made after a worktree was created are not in it.** Paste them into the prompt, or commit docs to main and rebase the task branch before the next agent starts.
- Marios typed answers into an agent's pane directly. Answers that change behaviour must go through a decision + test rows first, or the code gets untested behaviour.

## 2. Unblock the board (needs Marios)

- [x] Sat 14: Marios decided T-1–T-5, T-8, T-10 (now E11–E18). T-5 changed to a `pid → live ProcKey` map (E15).
- [ ] **Review E16 (prune rule, was T-6) before Wed 18.** Marios accepted it as a rough first draft only; revisit the 60 s grace period and the "no live descendants" rule with real recordings.
- [x] Sat 14: T-7 decided as E19 (keep the 16 nearest the process). Open decisions renamed `Q-n`; planning files moved to `edr/docs/`; `BACKLOG.md` started.
- [x] Sat 14: Marios approved the test lists for T1 (with the three new rows), T2, T3, T4.
- [ ] Q-9 waits for T0.

- [x] Marios decides T-1 to T-8 in `DECISIONS.md`. Move them to "Decided" with a one-line reason each.
- [x] Marios approves the T1 test list in `TASKS.md`.
- [ ] T0: Marios records `benign-01` by hand (shell, git, Python, a `#!` script, **no AI tools**) and `agent-claude-01` (`claude` run as the `agent` user).
  - Fill in `label` and `notes` in both session files, and in `smoke.meta.json`.
  - Then answer Q-9: what `pathname`/`argv` look like for a directly run `#!` script. Check with Python, not jq.
- [x] Write cards for T2–T4 once T-1 to T-7 are decided. The design notes from the previous session are in `DECISIONS.md` (open table) and summarized here:
  - The tree tracks every process.
  - Its functions: `apply`, `get`, `node_for`, `ancestors`, `descendants`, `chain(max_len=16)`, `prune(now_ns, grace_ns)`.
  - It does NOT do DNS mapping or enrollment.

## 3. Automate recordings: **approved Sun 15 as E24–E26; cards T11a–c in TASKS.md.** The notes below are the original proposal, kept for history.

Agreed principle: **no AI decides anything during a benign recording.** Scripts may drive benign sessions; LLMs may not.

- [ ] Ask Marios to approve T11 and to decide the scenario list (what counts as normal developer work is his decision).
- [ ] Card for a scenario runner. One laptop command should:
  1. Record.
  2. Run the scenario script in the VM. Benign scenarios run as `dev`; AI scenarios run as `agent`, with `NET_RESTRICT=1` when using mock-ai.
  3. Stop and fetch.
  4. Write session fields automatically.
- [ ] Replace the single `label` with facts: `driver` (human / script / ai), `ai_agent`, `exfil`, `scenario`, `scenario_family`. This touches `dev/vm/tracee.sh` and `TRACEE.md`.
- [ ] Scripted benign sessions:
  - Shuffle command order, add random pauses, vary tools.
  - Include hard negatives: watch-mode tests, `pip install`, loops, language servers.
- [ ] Evaluation:
  - Split 60/20/20 by **scenario family**, not just by session.
  - Measure false alarms on **human-driven** sessions too.

## 4. Before Sunday (team, outside `edr/`)

- [ ] Ask Dimitris whether the Go server accepts requests yet. Last time it was checked, `server/main.go` didn't start listening. T8 (server client) depends on it.
- [x] The EDR contract additions are **already on `main`** (commit `b5d955d`, "modified contract to add EDR section"): `edr` sensor kind, the four event types, `process_chain` (max 16) and `evidence` (max 8), plus `examples/register-request.edr.json`. So T7 (event builder) is not blocked on the contract. Marios: check it is the version you wanted.
- [ ] Tell Dimitris (server) and Steve (dashboard) about the EDR contract additions:
  - `edr` sensor kind.
  - Event types `agent_detected` / `taint_flow` / `canary_touch` / `local_model`, with base scores 25 / 40 / 60 / 10.
  - The fields `process_chain` and `evidence`.
- [ ] Open contract questions for Marios:
  - Should `bits` have `minimum: 0`?
  - Is a cap of 16 on `process_chain` right?
  - Should an EDR event be added to `examples/events-page.json` for the dashboard's mock data?

## 5. Habits that keep quality up

- [x] **Advisor: edit planning files with the Edit tool or find-and-replace, never by slicing strings, and diff against the last commit afterwards.** On Sat 14–Sun 15 an insert written as `s[:i] + new` (without `+ s[i:]`) silently deleted the Open section of DECISIONS.md, and a later replace on the missing text failed without an error. Restored Sun 15.

- [ ] Every task's report has a "what it does" section Marios could say to a judge, plus a table of constants with sources.
- [ ] Before merging `tree.py`, `stats/`, `detectors/` or `fusion.py`: the advisor quizzes Marios on the parts a judge would ask about.
- [ ] Math in `stats/` and `detectors/` is checked against the conventions in Marios's notes:
  - Robust z: `1.4826·MAD`, clip at about 4.
  - CUSUM: `k = δ/2`, with `h` set by replaying benign recordings.
  - Lineage: max or mean bits per hop, not the sum.

  Also test it on real recordings, not only on the card's tests.
- [ ] Keep tasks small (one module each), so review stays real and doesn't become rubber-stamping.
- [ ] Update `TASKS.md` statuses and this file at the end of every working session.

## Schedule

| Day | Goal |
|---|---|
| Sat 14 | VM + Tracee ✅, reader ✅, process tree (T1–T4), `benign-01` |
| Sun 15 | Enrollment, canaries, register and send events to the server |
| Mon 16 | Taint-lite end to end: a terminal agent reading the fake customer file gives `taint_flow` |
| Tue 17 | Agent-loop CUSUM and lineage, fitted on recordings |
| Wed 18 | Fusion, `agent-sim`, evaluation run |
| Thu 19 | Fresh-clone test with and without eBPF, fixes, freeze (evening) |

If behind schedule, cut in this order: TLS capture, the freeze response, then lineage. Never cut canaries or taint.

---

# Session 3 state (moved Mon 16 ~12:00)

### State (Mon 16 Nov 2026, ~11:00, end of advisor session 3)

**On `main`, not pushed:** T29 `bb9f08f`, T31 `030d816`, T32 `0adf68a`, T19 `10540a2`, T22 `c721d9e` (Marios OK'd the messages). Push only when Marios says so. One known test failure on main: `test_enroll.py::test_replay_night1_benign_not_enrolled` (the `net-google-apis` hard negatives enroll through shared Google IPs); T33 fixes it. Planning docs (`edr/docs/*.md`) have uncommitted changes up to E89 and the T33 card: commit them as a `docs` commit with a message Marios reviews.

**Decided today:** E88 (judge's answer: default compose stack has no extra privileges; Tracee behind `--profile ebpf` with minimal `cap_add`), E89 (per-process DNS attribution, T33). Marios approved the test lists of **T23, T18b, T26, T33** and Docker in the VM for S1.

**Running (agy Hydrogen test writers, worktrees `panopticon-<T>` from main at c721d9e, loops detached):** `t23-tests`, `t18b-tests`, `t33-tests`, `t26-tests`. Logs `.advisor/logs/<name>-loop.log`. Wait with `.advisor/tools/wait-any.sh t23-tests t18b-tests t33-tests t26-tests`.

**Next, as each finishes:** read the report → implementer = a **different** Hydrogen agent (`launch-agy.sh <t>-impl ...`, prompt pattern in `.advisor/prompts/<T>-impl-prompt.txt` of earlier tasks) → review → Marios quiz (all four are core) → squash-land with a message Marios reviews.
- Order: T18b lands **before** T33's code starts (both edit `taint.py`); T26's evaluation run waits for T33 (else Google runs count as false alarms).
- Reviews: Argon for T23 and T33 (each costs ~2–4% of Argon's week, 39% left). After Tue 02:00 Claude Code's week resets: use Claude Code reviewers (`start-claude.sh`) for T18b, T26 and re-reviews.
- T33 step 0: the implementer first checks that agents' AI connects follow their own DNS answers; if not, stop and bring it to Marios.

**Also to do:**
1. `vm.sh record` race: after `stop`, Docker may not have removed `panopticon-tracee` yet, so the next `record` fails ("container name already in use"). Fix (tooling, advisor): `docker rm -f panopticon-tracee` (or wait for removal) before `docker run`. Then re-run the 13 failed night runs (listed in `.advisor/logs/night-vm2.log` and `night-vm4.log`, `failed` lines).
2. Destroy the night clones: `VM_NAME=night-N ./dev/vm/vm.sh destroy-clone` (N=1..4). Restart `panopticon`; check `sudo ./dev/vm/fakeai-setup.sh status` inside (the base was stopped with fake DNS **on**).
3. Replay all night recordings (`python -m sentinel_edr replay`) for a false-alarm list on benign runs, after T33.
4. **S1 spike (Docker OK'd):** in the VM, snapshot first. Compose with `edr` + `agent-sim` unprivileged (`pid: "service:agent-sim"`, can `edr` read `/proc/<pid>/fd` of agent-sim without `SYS_PTRACE`?), and Tracee's smallest `cap_add` set instead of `privileged`. Results feed T25 and T30 cards.
5. **Bloat cleanup plan** (Marios asked Mon 16): see below.
6. Stale worktrees: 32 `panopticon-*` worktrees of landed tasks. Delete only with Marios's OK (`git worktree remove`), keeping branches until he says.

### Bloat cleanup plan (draft, Marios asked Mon 16)

Code is 5.6k lines in `sentinel_edr/` + `tools/`, 9.4k lines of tests. No dead code found by a name scan (only `canary.kernel_dev` and three `fakeai` handler names are referenced once). Bloat is in size and duplication, not dead modules:
- **Card T34 (glue, advisor approves), after T18b/T23/T33 land** so it doesn't collide: one shared TOML loader in `config.py` (5 modules call `tomllib` themselves); `settings.py` (307 lines) and `client.py` (513) slimmed; long docstrings in `tree.py`/`client.py` trimmed where `RATIONALE.md` already says it. No behaviour change: the full suite and the recording replays must give identical results.
- **Audit first:** a read-only reviewer (Claude Code after Tue 02:00, cheap on Argon) lists concrete cuts per module with line estimates; the advisor turns that into T34.
- **Docs:** `TASKS.md` is 1,300+ lines, mostly done cards: move done cards to `TASKS-done.md` so agents read less (cheaper tokens). This file was already split (history in `HANDOFF-history.md`).
- **Disk:** stale worktrees (above); `.advisor/prompts` and `logs` are fine (outside git).


## Session 6-7 state (archived Mon 16 23:20)
## State (Mon 16 Nov 2026, ~19:10, advisor session 6)

**Pushed** `origin/main` at cc5c7e9 (Mon 21:40: merged teammates' origin, contract 29/29, EDR contract tests 99 pass); earlier ef45e92 (T24 landed, origin merged, suite green). **On `main`, not pushed:** T37 `b46ecfa`, docs E112-E115, batch `sim-tue.toml`.

**Decided today (session 6):** E105 (canary fusion weight 4, taint dedupe 2400), E106 (freeze), E107 (local LLMs), E108-E110 (T30 seeding, T38 other/merge), E111 + E114 (T30 details, advisor), E112 (canary manifest), E113 (freeze start-time tolerance), E115 (`Event.uid: int | None`). Backlog B20 (review E105 after the hackathon), B21 (ledger merge threshold).

**Tasks:**
- T24 **landed + pushed**; Marios's quiz (5 questions, answers in JUDGE-QA.md "Fusion") still pending.
- T37 **landed** (not pushed). T36 fix round committed (cc97c15 + fix), **re-review not done**; recorded anyway.
- T30 fix round: impl ba17134 (Hydrogen); advisor fixed 2 stale tests dafe6ac (E32a, E114 (2)); procsource+runner 39/39. Next: Claude re-review (after 01:59), T41 (/proc vs Tracee), CLI test row (E114 (4)).
- T39a: fix round done (tests 24779a7, fix ebf5965, 14/14, advisor re-checked): **ready to land** after Marios's quiz (answers in JUDGE-QA.md "freeze responder").
- T38 fix round: 6/9 rows c35c721; last 3 by t38-ftests2 after E116 (interfaces), running. Then t38-impl.
- T40: tests c1b327b + advisor test fixes 94796bd; code e31ca63 (E117 scope/names); test_enroll + test_agent_sim 76/76 incl. real Ollama recordings. **Needs Claude review** (after 01:59), then VM acceptance (card).
- T38 fix round: all 9 rows (c35c721 + 4a3a716); t38-impl running. Review needs Claude.
- Recordings: removed duplicate bad `ollama-run-1..3` from `edr/recordings/` (identical copies stay in `_discarded/`); a VM sync may bring them back: check. T39b after T24 (done) + T30 land.
- T38 fix round: rows approved, **tests not started** (Fable stopped for quota): start after 21:00 on Claude. Then fit on the hardneg batch. Gate Wed 12:00.
- T26 evaluation: code 88c02f4 on top of T24 branch, **Claude review stopped by quota**: restart after 21:00 (prompt in .advisor/prompts/T26-review-prompt.txt).
- T25: overlay test fixed cfb0d96; needs full suite + VM `docker compose up` acceptance (after T30).
- Queued: T42 (canary manifest, after T39a), T40 (local LLMs, after T39), T41.

**Measured tonight (VM clones, no LLM agents):** agent-sim sim-tue (24 runs, T37 bursts, canaries planted): taint/mcp/canary 18/18 detected, agent-loop alarms 15/24, coding 2/6 (honest gap; don't tune agent-sim, E46). Hardneg-tue (30 runs, T36): 0 false alarms; local-server gives `local_model` as designed. Real Ollama: `ollama-run-b1..b3` (blob opens by `llama-server`, client connect 127.0.0.1:11434); today's sensor enrolls nothing: T40 acceptance data. Ollama blobs confirmed: `/usr/share/ollama/.ollama/models/blobs/sha256-*`, only the big one starts with GGUF. Bad first attempt moved to `edr/recordings/_discarded/` (`tracee.sh record NAME SECONDS` blocks!). Hardneg batch had **no canaries** (T36 branch predates T35).

**Quota:** Argon 0% until Sun 22. Hydrogen ~30% week (Sat 21): implementers only. Claude: 5-hour window resets 21:00, week resets Tue 01:59. **Fable draws from the general Claude pool** (not free) and is only available until 23:59 Mon. Plan: from 21:00/02:00 Claude implements + reviews, Hydrogen reviews Claude's code.

**Session 7 (Mon 16 evening, advisor) added:** E116-E118, Q-70. T38 fix round done (de5da2c, 23/23) + wiring rows on card (after landing). T40 done (e31ca63, 76/76, real Ollama enrolls). T42 tests 0504d4d, **t42-impl running** (will conflict with T30 in `__main__.py`: small). Lineage preview fit (scratchpad, unreviewed code + T26 split): 16 enrolled edges, τ≈6 bits; LOSO alarms on makefile-ai 1.0, notebook-shell 0.83; agent trees 2/37 (agy 2/5, agent-sim 0/32), non-agent 0/39 → weight 0. `tune_weight` crashes on a tune dir with no negatives (T38 review). **Quizzes deferred by Marios until after Fri 20: keep writing Q&A into JUDGE-QA.md; don't block landing on them, still ask before landing.**

**Late Mon 16 (Sonnet reviews, quota that expired at 01:59 anyway):** landed T39a 49011a6 and T30 35e2ab5 (landing fixes: `default_detectors` kept in `_build_pipeline`; 2 T30 tests copy fusion.toml); not pushed. Reviews written to each worktree's `docs/REVIEW-latest.md`: T30 approve (E119), T26 changes needed (E118 split + bugs; Q-71, Q-72), T38 changes needed (small; Q-73 τ on tune: preview τ 2-5 gives 1.6-2.4 bits), T40 approve with notes (T40b card: live GGUF magic not wired), T42 changes needed (sensor never reads the manifest: card gap; fix-round scope on card, rows next session), T36 approve. JUDGE-QA has T30, T38, T40 sections (not yet quizzed). **Landed late Mon 16:** T40 6a7b24d (landing fix: enroll.py/ai_signals.toml keep env_key + local_ai), T36 a439209. Marios accepted all recommendations: E120-E122. T26 fix-round tests by t26-ftests (Gemini) running; then t26 implementer, Sonnet re-review. Next fix rounds: T38 (E122 + review; rows to draft, core), T42 (rows to draft, glue), T40b (rows to draft, core). Pushed Mon 16 ~23:55 after merging teammates' origin (contract 33/33; D3 `ENROLL_CODE` is empty in .env.example, so register is unaffected; **small task to card: EDR sends `enroll_code` from an env var when set**, in case the team enables it for the demo).

**After 01:59 (week resets), in order:** Claude reviews T30 re-review → T25 + VM acceptance; T26 (apply E118 in the fix round); T40; T38 (+ wiring task); T36. Then Claude Code batch (Haiku mostly + 2 Sonnet, agy tasks; Claude Code still logged in in base VM) for Q-70. Copilot CLI: when Marios has access, install in base VM, he logs in, snapshot, 3 probes with today's sensor. T39a ready to land when Marios says.

**Waiting on the team (Marios):** E97 `include:` line: teammate confirmed Mon 16 20:40, they add it to the root compose (verify on origin before T25 acceptance); Q-10; Steve: dashboard display of taint_flow / canary_touch / `action_taken: blocked`.
