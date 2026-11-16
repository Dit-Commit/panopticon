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
