# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md` (up to **E131**), and only the `TASKS.md` cards you need. **Everything older is in `HANDOFF-history.md`** (sessions 9-10 archived at its end): open it only to look something up.

## State (Tue 17 Nov 2026, ~13:20, end of advisor session 11)

**Git:** `main` is 30+ commits ahead of `origin/main`, **not pushed**: push only when Marios says (merge origin first, `python contract/validate.py`, EDR schema tests). Landed this session: **T25** b5e66cd, **T45** 7de2c1a (+ E127 stopgap), Copilot inventory f84bf70, docs (T47, T42f2+T44, T40b fix, T26 f2, T38 f3, T48 cards; E128-E131; B23-B25).

**Full suite on main after T25+T45:** 568 passed, 7 skipped, 1 known flaky (`test_agy_scenarios::test_timeout_kill_137_maps_to_124`, passes alone).

**Fresh-clone acceptance of `main` PASSED both ways** (`.advisor/tools/accept-main.sh`, logs `.advisor/reviews/accept-main/`, VM `compose-test`, snapshot `pre-main-accept`): default (no privileges, `/proc`) `canary_touch` after 92 s (4 benign "registration failed, retrying" lines while the server starts); `--profile ebpf` 5 events (2 `taint_flow`, 2 `agent_detected`, 1 `canary_touch`) after 31 s. Uses a LOCAL `include:` line in the VM clone only (teammate still has to add it to the root file).

**Quota (Tue ~11:20):** Claude Code week 5% used (resets Tue 24 02:00). Copilot (Student plan, Fusion only, cannot pick a model): ~15 of 200 AI credits used, resets in ~13 days. Gemini week ~22% left (Tue 00:55).

**Disk:** 20 GB free after Marios deleted winboat (was 98%). Check `df -h /` before VM work.

## Agents running (herdr workspace w7; keep its first tab `1` open)

Each has `approve-loop.sh` plus **`rearm-approve.sh NAME WT STOPFILE`** (new: restarts the approve loop whenever the agent is blocked; it runs until `.advisor/logs/<name>.stop` exists: **touch that file when an agent is finished** and close its tab).

| Agent | Worktree / branch | Doing | Next |
|---|---|---|---|
| `t39b-tests` (Sonnet) | `panopticon-T39b` / `edr/T39b-freeze-wiring` | the 9 approved rows with E131's interfaces (answers sent ~13:15) | read report → implementer (different agent; Opus or agy) → reviewer of another model |
| `t42f2-tests` (Sonnet) | `panopticon-T42` / `edr/T42-canary-manifest` (rebased on main) | 8 rows committed a815002 (all fail right); now editing the old corrupt-manifest test (advisor decision, E76) | implementer → review → VM acceptance (`accept-main.sh` with `BR=edr/T42-canary-manifest`) → land T42 + T44 together |
| `t40bf-impl` (Sonnet) | `panopticon-T40b` / `edr/T40b-gguf` | FIFO fix; test 7d50688 by `t40bf-tests` (closed) | short review (Opus) → rebase on main → land T40b (whole branch: 3ca20fd + tests + fix) |
| `t38f3-tests` (Sonnet) | `panopticon-T38` / `edr/T38-lineage` (rebased on main ~12:30) | 3 approved rows (LOSO at the chosen point) | implementer → review → full suite → land T38; then wiring rows and `lineage.toml` from the E122 grid |
| `t48-tests` (Sonnet) | `panopticon-T48` / `edr/T48-thread-exit` (new) | 3 approved rows (E130) | implementer → land → **move `recordings/_night-claude-v0/` and `_copilot-v0/` back into `recordings/`** → full suite |

Implementers must be different agents from the test writers; reviewers a different model from the implementer.

## Waiting on Marios (in the order that unblocks most)

1. **T26 fix round 2 rows** (card at the end of TASKS.md: unlabelled excluded, headline = report split, delay per split, test-split line, Copilot → `test` (E128), probes excluded). Then rebase T26 on main, tests, impl, rerun the evaluation after T48.
2. **T47 default-stack choice.** Reports: `../panopticon-T47/scratch/T47-A-report.md`, `T47-B-report.md`. Default `/proc` mode: 0/27 runs give taint or `agent_detected` (commands live ~3.6 ms, in-process read ~0.06 ms, poll gap up to 1 s). Both recommend **inotify on sensitive files (live `taint_flow` 6/6, 0.35% CPU) + the E88 labelled replay service (for `agent_detected`; compose has none today; contract has no replay flag, label = hostname) + honest README**. **Check first (advisor):** in `/proc` mode inotify events are attributed to the container root `bash:loop` (PID 1), an ancestor of the enrolled `python3:agent_sim`: taint may not fire in compose, and the freeze can't signal PID 1 (`response.py` excludes it; kernel ignores SIGSTOP to a namespace's init from inside, unverified). T39b's VM acceptance should use `--profile ebpf`.
3. **Q-70's remaining part (B):** split of the Claude Haiku runs tune/report. Copilot is decided (E128: never tuned on, own line).
4. Tell the teammate the root `include:` line can go in (verified on main in the VM). Steve: dashboard display of `taint_flow`, `canary_touch`, `action_taken: blocked`.
5. Push `main`.
6. Copilot cleanup when done with it: revoke the "GitHub Copilot CLI" OAuth app on GitHub, then roll `sim-1` back to `pre-copilot` (plaintext token in `/home/agent/.copilot/config.json`, mode 0600). Don't snapshot `sim-1` before that.

## Results this session

- **Copilot CLI (unseen agent, E128):** 3 probes + 30 runs on `sim-1` (runner COPILOT-V0, untracked in `../panopticon-claude-night`: `eval/edr/scenarios/agent/copilot/`, batches `copilot-probe.toml`, `copilot-tue.toml`, schema.toml allows `copilot` there only). Before inventory: 0/33 enrolled. After f84bf70 (preliminary, unreviewed, not for slides until T26 f2 + T48): 33/33 enrolled, `agent_detected` 31/33 (Wilson 80-98%), `taint_flow` 14/14 exfil runs (79-100%), ≥1 event 32/33. All 33 used `gpt-5.6-luna`: "any model" can't be claimed with this plan. Recordings in `recordings/_copilot-v0/` (3 had `late_events=1`, E130). Product findings: Copilot stores its login in plaintext without a keyring; its API host is a GitHub load balancer shared with other GitHub hosts (works because of E89).
- **Tracee permissions:** Gemini claimed BPF+PERFMON suffice; our S1 measurement says Tracee 0.24.1 on kernel 6.8 dies without SYS_ADMIN (`createNewInnerMap ... operation not permitted`); our set (4 caps, no seccomp/apparmor exceptions, no debugfs mounts) is smaller than Gemini's recipe. README should explain SYS_ADMIN.
- **`vm.sh fetch` re-copies everything in the VM's `~/recordings`**: it brought the 24 moved Claude runs back to top level (removed after `cmp`). Put a fix in card T46.

## Queued (not started)

- **Small glue card after T42 lands** (touches compose.yaml): README `down -v` after the ebpf profile (stale `tracee.ndjson` makes `auto` pick Tracee), SELinux `:z` on tracee's policy mount, README sentences on the 443 sysctl, PID 1 = bash, and why SYS_ADMIN.
- **T46**: proper `run-task.sh --agent claude|copilot` (fold NIGHT-CLAUDE-V0 and COPILOT-V0), header schema `copilot`, `vm.sh fetch` trap, `tracee.sh` name-wait fix.
- Backlog B23 (offline behavioural-enrollment experiment, priority 1), B24 (EDR takes `ai_tool_domains` from the policy), B25.
- Compose env line `SENTINEL_ENROLL_CODE: ${ENROLL_CODE:-}` (T43 follow-up).

## Progress estimate (advisor, Tue 13:20; a judgement, not a measurement)

About **75% of the freeze scope**. Detection core (tree, enrollment, canaries, taint, agent loop, fusion, reporting, `/proc` fallback, compose) is landed and passes a judge-like clone both ways. Left: lineage land (T38 f3), freeze wiring (T39b), T40b FIFO, T42+T44, T48, evaluation fix + rerun (T26 f2), the default-stack demo fix (T47), final fresh-clone run, README/judge docs. Weakest point: the default stack shows only a canary.

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Squash-land each task with only its files and a message in `.advisor/logs/msg-T<n>.txt`. Push only when told. Branch on another task's branch: apply only its own commits.
- Never decide an open `Q-n`. Marios approves core test lists; the advisor approves glue/tooling (E76).
- Quizzes deferred until after Fri 20 (Q&A in JUDGE-QA.md).

## Tools (`.advisor/`, outside git)
- `tools/start-claude.sh NAME LABEL CWD MODEL` (+ `herdr agent prompt NAME "$(cat prompts/X)"`, then `approve-loop.sh NAME WT` and `rearm-approve.sh NAME WT STOPFILE`). `launch-agy.sh` for agy.
- `approve-loop.sh` stops on paths outside the worktree: put inputs the agent needs into the worktree (e.g. `../scratch/`).
- `accept-main.sh` (judge-like clone of `BR`, default + ebpf, on `compose-test`), `copilot-probe.sh`, `copilot-tue.sh`, `night-claude.sh`, `wait-any.sh`.
- New worktree: `git worktree add -b edr/T<n>-<name> ../panopticon-T<n> main`, symlink `edr/recordings` to main's, `uv venv --python 3.11 && uv pip install -e '.[test]'` (main's venv now needs `pyyaml`: done).

## Data and VMs
- `recordings/`: top level as before; `_night-claude-v0/` (24 Claude runs) and `_copilot-v0/` (33 Copilot runs) kept out until T48 lands; `_discarded/` 3 bad Ollama runs.
- `sim-1` (SSH 2241): stopped; Copilot logged in as `agent`; snapshots `pre-tue-hardneg`, `pre-claude-night`, `pre-copilot`.
- `compose-test` (SSH 2231, MEM=6G): stopped; snapshots `pre-t45-accept`, `pre-main-accept`.
- `sim-2` (Ollama), base `panopticon` (13 snapshots; 1, 9, 13 worth keeping if space is needed): stopped.
