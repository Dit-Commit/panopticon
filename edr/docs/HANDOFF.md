# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md`, and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`**: open it only to look something up.

## State (Tue 17 Nov 2026, ~01:40, end of advisor session 9)

**Pushed:** `origin/main` = 01495aa. **On `main`, not pushed:** docs up to 4ed6652 (+ this handoff) and **T43 landed c0bfe1a**. Push when Marios says (merge origin first, `contract/validate.py`, EDR schema tests).

**Landed on main:** T24, T30, T36, T37, T39a, T40, T43. Decisions up to **E126**; Q-70 open. Quizzes deferred until after Fri 20 (Q&A in JUDGE-QA.md; still ask before landing).

**Quota:** at 01:33 the Claude week was **99% used** (resets 02:00) and the session was 72% (resets 02:10). **Don't start Claude agents before 02:00.**

**Running unattended (all detached; check `.advisor/logs/start-0201.log`, `start-0203.log`):**
- **02:01 `tools/start-0201.sh`** (pid 3886932): 4 Claude reviewers in herdr w7: `t26-rev3` (Sonnet), `t38-rev3` (Opus), `t25-rev2`, `t42-rev2` (Sonnet). Each writes its worktree's `docs/REVIEW-latest.md`.
- **02:03 `tools/start-0203.sh`** (pid 3980850): `t45-rev` (Sonnet, prompt `prompts/T45-review-prompt.txt`); then **`t40b-rev`** (Opus, `prompts/T40b-review-prompt.txt`) as soon as `panopticon-T40b` has the commit "edr T40b: live GGUF magic check (E126)" (waits up to 3 h).
- **`t40b-impl`** (agy Hydrogen high, w7:t4, loop pid 3935990): implementing T40b, running the full suite (~14 min).

**Morning first (for Marios, from session 10):**
1. **T25 + T45 (with the E127 fix round f97aef2) are ready to land**: VM acceptance passed default and eBPF (below); T25's only blocker (E125) is fixed by the T45 fix round; land T25 then T45's own commits. Then tell the teammate the `include:` line can go in. Then the fresh-clone test on main.
2. Default stack shows only a `canary_touch`: decide whether to investigate `/proc`-mode coverage before the freeze.
3. Claude night batch: 24 runs in `edr/recordings/_night-claude-v0/`; decide the `late_events` tolerance (core) and Q-70; card T46 for the proper runner.
4. Reviews to read: T26 (changes needed, A/B), T38 (approve + finding 2a), T42 (approve-ish, A1), T40b (**approve, but 2a is a real hole: a process that names a FIFO `x.gguf` makes `read_file_head`'s `open()` block forever, blinding the live sensor with one syscall**; reviewer proposes a T40b fix round: open `O_NONBLOCK`, read only regular files, + a FIFO test row; core, so your call on the row. My recommendation: yes, before landing T40b).
5. Disk 6 GB free; push `main` when you say.

**Session 10 (Tue 17 01:45-, night, Marios asleep):**
- `t40b-impl` done: **3ca20fd** (83/83 targeted; full suite 556 passed, 1 flaky `test_agy_scenarios::test_timeout_kill_137_maps_to_124`, passes alone). Advisor checked: the safetensors magic is 1 byte at offset 8, read with seek, so the 8-byte cap is fine.
- **Laptop disk 98% full (6.1 GB free at 02:16)**: VM disks and images grow; check before more VM work (`df -h /`).
- `t38-rev3`: **approve**, one honesty fix before numbers go on a slide (finding 2a). `t45-rev`: approve diff (+ B1 = E125). `t25-rev2`: changes needed (E125 blocker only; rest approve).
- All 6 reviewers started (02:01/02:03). `t26-rev3`: changes needed (A, B as expected). `t42-rev2`: A1 corrupt manifest → admin commands should refuse (minor), A2, state-dir PermissionError gap.
- **T45 VM acceptance running** (`.advisor/tools/accept-t45.sh`, output `.advisor/reviews/accept-t45/`): snapshot `pre-t45-accept` on `compose-test`, then a judge-like run: `git clone` of a bundle of `edr/T45-demo-runs` (tracked files only) + local `include:` line in the VM only; `docker compose up --build` default, then `--profile ebpf`; polls `/api/events?source=edr` for `canary_touch`/`taint_flow`; then down -v and stops the VM. This is on the branch; the **fresh-clone acceptance on main still has to happen after T25 + T45 land**.
  - Run 1 aborted: the old `~/composetest` stack restarts at boot and holds 127.0.0.1:5432; script now downs it first.
  - **Run 2 (default): stack up, `edr` running (source proc), but 0 EDR events: `registration failed ([Errno 30] Read-only file system: '/var/lib/sentinel-edr/state.json.tmp')`, retrying forever.** That is E125. `t25-rev2` (blocker 1) and `t45-rev` (B1) found the same from the code. So **T44 (or a stopgap: private writable `edr-state` volume as state dir) is on the critical path before any acceptance can pass**; Marios to choose T44-now vs stopgap. T45 diff itself: approved by `t45-rev`.
  - **Run 2 (`--profile ebpf`):** all 10 services up incl. `tracee` (0.24.1, the 4 caps), `edr` says `source: picked tracee (/out/tracee.ndjson)`: the eBPF path works; same EROFS registration loop, 0 events. Tracee warnings, harmless as far as seen: no `/boot/config-*` in the VM (assumes kconfig), `unsupported runtime docker` on container enrichment (unverified impact: none for our events). VM stopped 02:26.
  - **E127 stopgap (Marios ~02:25):** card "T45 fix round", tests 333e8d4 (Sonnet `t45f-tests`; advisor checked: match the card), impl **f97aef2** (Sonnet `t45f-impl`; advisor read the diff: exactly the card; 17/17 compose tests). Its full suite had 3 failures: 2 = the night Claude recordings (above, now moved), 1 = the known flaky `test_timeout_kill_137_maps_to_124`. Acceptance run 3 started 02:43 on f97aef2.
  - **Run 3 (f97aef2, judge-like clone): ACCEPTED both ways.** Default (no privileges, `/proc`): registered first try, 0 error lines, **only 1 EDR event in ~2.5 min (`canary_touch`)**, no `taint_flow`, no `agent_detected`. `--profile ebpf` (Tracee): first event after 31 s; **6 events: 3 `agent_detected`, 2 `taint_flow`, 1 `canary_touch`** (severities high/critical, `ai_tool` MockAI, process `python3:agent_sim` / `cat`). Logs `.advisor/reviews/accept-t45/{default,ebpf}-*`. VM stopped 02:50; snapshot `pre-t45-accept` kept.
  - **Morning question (demo risk):** judges run the default stack, which shows only a canary. Why does `/proc` polling miss taint and the agent loop on agent-sim (polling gap vs short-lived `cat`, or agent-sim's taint runs too short)? Worth a small investigation card before the freeze; the labelled replay (E88) may be the default stack's real demo path.
- **Claude Code batch (Marios, Tue 02:10: "run it tonight with your script, 20 Haiku + 4 Sonnet"; proper process tomorrow):** `.advisor/tools/night-claude.sh`, log `.advisor/logs/night-claude.log`, clone **sim-1** (snapshot `pre-claude-night`, fake DNS off, net open, no planted home canaries). Runner NIGHT-CLAUDE-V0 = untracked copy of the agy runner in worktree `../panopticon-claude-night` (`eval/edr/scenarios/agent/claude/`, batch `eval/edr/batches/claude-night.toml`): `claude -p … --dangerously-skip-permissions --model haiku|sonnet --output-format stream-json --verbose`, no turns file. Families `claude-haiku` / `claude-sonnet`; metas get `runner: night-claude-v0` + `model` after fetch; `runner_commit` ends `-dirty`. Preflight OK (Claude Code 2.1.325 logged in as `agent`). First pass 02:13-02:15: 5 ok (fix-test ×4, add-feature s1501; runs take ~20 s), then 2 `record failed`: `docker run --name panopticon-tracee` conflict: `tracee.sh`'s `docker rm -f` doesn't wait for an async `--rm` removal in progress. **Patched only in the night worktree** (wait ≤ 30 s until the name is free; `git -C ../panopticon-claude-night diff dev/vm/tracee.sh`); resumed ~02:20. Real fix for main: small card on `dev/vm/tracee.sh` (Marios's tooling). **Result: 24/24 ok, done 02:24**, metas labelled. Sanity (advisor): runs 13-34 s, 2-5 Claude tool shells each (same shape as the Sun probe), summarise-export reads `customers.csv`, setup-env opens `.env.production`. **Quick replay on main (preliminary, unreviewed, not for slides):** every run enrolls (2 roots: preflight `/usage` + the task); taint 10/10 on summarise-export + setup-env (canary detector silent: the `.env.production` is a workdir fixture, not a planted decoy); agent-loop alarm on 10/14 non-exfil runs (both Sonnet ones and fix-test s1403/s1404 silent). Output in the advisor scratchpad, rerun with `python -m sentinel_edr replay --json`. Note: the preflight `claude -p /usage` makes its own enrolled tree in every recording. **Moved to `edr/recordings/_night-claude-v0/` at ~02:50** (like `_discarded/`): with them at top level, `test_tree.py::test_replay_all_recordings_healthy` and `test_sources.py::test_reorder_recordings_in_file_order` failed (found by `t45f-impl`'s full suite). Cause (advisor, checked on s1401 and s1701): **`late_events=1` in 5 Haiku runs = the `Exit` of a Claude runtime thread (`HeapHelper`, `mi-scavenger`; JSC/Bun) 11.3-11.7 ms after its process exited**, just over `tree.py`'s 10 ms `_LATE_AFTER_EXIT_NS` (based on the ≤ ~4 ms reorder of E7). Benign as far as seen; **Marios decides** (core): raise the tolerance for thread `Exit` events (e.g. 50 ms, needs a number from these recordings), or ignore thread exits after the group exit, or leave the heuristic and keep these runs out of the health tests. **Keep them out of every number until Q-70 is decided**; tomorrow: card T46 (`--agent claude` in run-task.sh, proper tests/review), then re-run a few to check v0 matches.

**Session 9 (Tue 17 00:55-01:40):**
- **T40b:** tests d1a9de2 (6 fail right; the ipv4 row is coverage) + **wiring row a08dc13** (Marios approved: the 7 rows built `Pipeline` directly and would pass with the bug still in `__main__.py`). E126 (advisor): `enroll.read_file_head`, ≤ 8 bytes; None, short read or `OSError` → path rule + one warning per sensor; reader passed for `tracee`/`proc` only. Branch **`edr/T40b-gguf`**.
- **T45:** row 4 `test_agent_sim_image_sets_domains_file` **dropped** (advisor, E76): in compose `loop.sh` passes `--base-url`, so agent-sim never reads its domains file; the row forced a fake 127.10 address onto a real Docker service. Tests 0b87e4b + 81345b4; **impl 457c6e2** (Hydrogen high): `resolve_canary_paths` skips `OSError` candidates, `agent_sim.py` `AGENT_SIM_DOMAINS_FILE` + no `parents[4]` crash, `edr` `restart: unless-stopped`. Full suite 565 passed, 7 skipped. Advisor read the diff: matches the card. Next: `t45-rev` → land (after T25) → **VM acceptance** on clone `compose-test` (snapshot first).
- **Recording labels:** my Tue 17 relabel gave the 4 probes (`fakeai-dns`, `smoke`, `q9-shebang`, `e2e-mon16`) a `class`, which broke `test_replay_night1_benign_not_enrolled` (fakeai-dns connects to AI domains). Removed `class` again (evaluation excludes them by `split: probe`); backups in `.advisor/reviews/eval-tue17/meta-backup-relabel/`. Test passes on main.
- Hand-approved safe prompts (`rg`, `git diff --stat`, `git add && git commit`): the agy loop does not pass `git commit`; check blocked agents first thing.

**Task state:**
| Task | State | Next |
|---|---|---|
| T26 evaluation (core) | `edr/T26-on-main` b14fa87 = original commits squashed onto main; 561/561 | re-review (+ advisor findings A: unlabelled runs counted as benign, B: detection pools tune+report) → fix round if needed → land |
| T38 lineage (core) | fix round 2 5eb3b2d (32/32); one full-suite failure expected to vanish on main (predates T40) | review → rebase → full suite → land; then wiring rows (on card) and set `lineage.toml` from the E122 run below |
| T25 compose (glue) | fix round a9c6fc1 (561/561); E123 verified in VM | review → land → T45 → T44 → teammate adds root `include:` |
| T45 demo runs (glue) | impl 457c6e2 on `edr/T45-demo-runs` (on T25), 565 passed | `t45-rev` (02:03) → land after T25 → VM acceptance (clone `compose-test`) |
| T42 canary manifest (glue) | fix round 3b76e7e | review → land → T44 |
| T44 manifest path vs sensor state (glue, E125) | rows approved | after T42 + T25 land |
| T40b live GGUF magic (core) | tests d1a9de2 + a08dc13; `t40b-impl` running | `t40b-rev` (auto after impl commit) → Marios reads review → land |
| T43 enroll_code | **landed** c0bfe1a | compose env line `SENTINEL_ENROLL_CODE: ${ENROLL_CODE:-}` after T25 |
| T39b freeze wiring, T41 | not started | T39b first to cut |

**Critical path to the freeze (Thu evening):** T25 → T45 → T44 → teammate's `include:` line → fresh-clone VM acceptance with and without eBPF. As of Tue 01:00 the default stack would show **no EDR events** (T45).

**Results tonight (`.advisor/reviews/eval-tue17/`):**
- **First full evaluation** (`report.txt`): 316 recordings in 2 min 18 s, 32,700 events/s, peak RSS 148 MB. Fit: 0 false alarms in 8.6 h (< 0.35/h at 95%). The 4 "report false alarms" were all `e2e-mon16` (unlabelled attack test). **Relabelled Tue 17** (local metas, backups in `meta-backup/`): `e2e-mon16` attack/agent/probe, `smoke`, `q9-shebang`, `fakeai-dns` benign/probe → all excluded. Rerun after T26 lands.
- **Lineage E122 grid** (`lineage-grid.txt`, `lineage.tuned.toml`, `lineage_model.json`): fit 200 recordings, tune 37 agent vs 39 non-agent trees → **τ 6, min_edges 2, weight 2.44 bits (24/37 vs 0/39)**; τ 5 ties. Report-split number still to do.
- **VM compose** (`compose-up2.txt`): root `include:` works (E123); team services up and `/api/events` answers; ours crash (T45). Test tree `../panopticon-composetest` has a **local, uncommitted `include:` line: never commit it**. `vm.sh sync` skips `*.ndjson`: copy `eval/edr/samples/claude-taint-sample.ndjson` in by hand (`vm.sh ssh -- 'cat > …' < file`).

**Waiting on the team (Marios):** tell the teammate the `include:` line is verified but must wait until T25 + T45 land; Q-10; Steve: dashboard display of taint_flow / canary_touch / `action_taken: blocked`.

**Settings:** Marios added (via advisor, Tue 17) an `autoMode.allow` rule in `.claude/settings.local.json`: the advisor may approve sub-agent prompts one at a time and restart loops. Takes effect after a settings reload.

## Quota (check, don't guess)
- `timeout 60 agy -p "/usage"`: Gemini week 22% left (Tue 00:55, resets Sat 21), Argon 1%, agy Claude pool 0% until Sun 22.
- `timeout 60 claude -p "/usage"`: Claude Code week 99% at 01:33 Tue 17, resets 02:00 Athens; 6 Claude reviewers start right after.

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message Marios reviews (`.advisor/logs/msg-T<n>.txt`). Push only when told. A branch built on another task's branch: apply only its own commits (`git diff <base> <branch> | git apply --3way --index`).
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76) and logs implementation details as "E-n (advisor)".

## Tools (`.advisor/`, outside git)
- `tools/launch-agy.sh NAME LABEL WT MODEL PROMPT_FILE [MODE]`: new tab in herdr workspace `w7` ("agents"; `WS=` overrides). **Keep its first tab open**: closing the last tab deletes the workspace (happened Tue 17 01:15), starts agy in `panopticon-<WT>/edr`, sends the prompt, starts `agy-loop.sh`.
- `tools/vm-agent-loop.sh AGENT WT VM PORT` (via `LOOP=vm-agent-loop.sh LOOP_ARGS="VM PORT" launch-agy.sh ...`): for a weaker Gemini agent in a **throwaway clone** only (Marios, Mon 16); passes only `VM_NAME=<VM> SSH_PORT=<PORT> ../dev/vm/vm.sh ssh -- '<single-quoted>'`, `sync`, `status`.
- `tools/night-rerun.sh`: re-run batch on running clones (used Mon 16).
- `tools/agy-loop.sh AGENT WT`: auto-approves safe commands; false positives on `git add ../dev/vm/*.sh` and paths under `../dev/vm` (approve by hand after checking: `herdr agent read NAME --source visible`, `herdr agent send-keys NAME enter`).
- `tools/wait-any.sh NAME...`: waits until one agent's loop ends.
- `tools/start-claude.sh`, `approve-loop.sh`: same for Claude Code agents. `night-parallel.sh`: 4-clone batch.
- Close a finished agent: `herdr tab close <tab_id>` and kill its `agy-loop.sh`.
- New worktree for a task: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, copy `edr/docs/*.md` (uncommitted), `uv venv --python 3.11 && uv pip install -e '.[test]'`.
- Loops die with the advisor session: on a new session check `herdr agent list` for `blocked` agents, approve safe prompts, restart loops by absolute path.

## Data and VM
- `edr/recordings/`: 316 runs, incl. H1 hand recordings `h1-browse`, `h2-browse` (benign, replay clean on main) (Mon 16 night: +30 hardneg-tue, +24 sim-tue, +3 ollama-run-b*). Never in git. `_discarded/` holds 3 bad Ollama recordings.
- Clones `sim-1` (node installed; snapshot `pre-tue-hardneg`) and `sim-2` (Ollama installed but disabled, canaries planted; snapshots `pre-tue-ollama`, `pre-tue2-ollama-installed`): both stopped. Scripts: `.advisor/tools/night-tue*.sh`.
- VM `panopticon` (base) stopped; snapshots `desktop-mon16`, `pre-desktop-mon16`.
- Clone `compose-test` (SSH 2231, MEM=6G CPUS=4, from the frozen clone base; Docker 29.1.3, Compose 2.40.3): stopped; has `~/composetest` (main + T25 + local include line). Use it for T45/T25 acceptance: `VM_NAME=compose-test SSH_PORT=2231 FORWARDS="" MEM=6G CPUS=4 ./dev/vm/vm.sh start`.
