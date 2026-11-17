# Handoff: EDR advisor session

For the next advisor session. Read this file, then `../AGENTS.md`, `DECISIONS.md` (up to **E141**), and only the `TASKS.md` cards you need. Older handoffs are in `HANDOFF-history.md` (session 12 up to 16:25 archived at its end).

## START HERE: end of session 13 (Tue 17 ~19:40; Claude usage ran out, resets 21:19)
**Git:** everything on local `main` is docs only and pushed at the end of the session (see `git log origin/main -1`). Decisions now go up to **E144**.

**Decided this session:** E142 (desktop sessions: benign + agent; IDE completion/chat = benign), E143 (Rule 1 3x3 tune-split grid after T26 r3), E144 (family->split table append-only from eval-wed18; new families assigned once on arrival; retune allowed, say so on the slide). Approved: T47b fix-round row (same-poll attribution, card in TASKS.md "T47b fix round"). Answered T38w's question: `()` default kept (advisor, E76).

**Next, in order (after 21:19):**
1. **T47b fix round** (card "T47b fix round: same-poll attribution"): test writer + implementer (Sonnet pair; branch edr/T47b-agent-root), then land. t47b-rev (Gemini) found it; review `.advisor/reviews/T47b-review.md` = approve otherwise.
2. **T50:** `t50-impl` was on its full suite at 19:00; read its report, then Gemini review.
3. **VM acceptance T39b + T39c** (`accept-block.sh` copy, ebpf part with `EDR_PID_MODE=host`, default part too; snapshot first). T39c: impl c79ebf4, Gemini review approve (`.advisor/reviews/T39c-review.md`).
4. **Land in order:** T39b+T39c -> T26 r3 (Opus final review approve code; judge notes `panopticon-T26/edr/docs/REVIEW-latest.md`) -> T47b (+fix) -> T50 -> T51 -> T38 wiring (`.advisor/reviews/T38w-review.md`) -> T49.
5. **E144 card** (glue): check if T26 r3's split reshuffles when a family is added; if so save/load the table, assign only unknown families. Before the evaluation of record.
6. Fit lineage model + tau on the final split (Wed 15:00 go/cut); Rule 1 grid (E143) + `t49-rev`; evaluation of record into `.advisor/reviews/eval-wed18/`, with and without idle runs.

**Agents (herdr w7):** all idle/done or stopped except `t50-impl` (suite). Approve loops and the watcher died with this session: restart `tools/watch-agents.sh` (background) and `tools/rearm-approve.sh` per active agent. Approve loops stop on "cd + relative read" prompts by design: approve those one at a time.

**Usage (measured):** old Gemini account (Hydrogen High) ~1% weekly per review, 13% left until Sat 21 -> ~13 reviews: **use it for all reviews**. New Gemini account (Flash 3.8, also Claude 4.6 + GPT-OSS; resets Tue 24): Flash High review = **~15% weekly**, ~5 left: overflow only. Flash High calibration on T53's first commit found all 4 known bugs + 3 more (`.advisor/reviews/calib-flash-T53.md`): fine as different-model reviewer. Never use either account for implementers. Keep review prompts tight (diff only, touched tests only).

**VMs:** soak-4 done 19:25 (sim-1). **Sonnet batch cancelled by Marios** (no usage): one partial run `claude-sonnet-add-feature-sonnet-s2504` is in sim-1, not fetched: discard. sim-1 stopped. soak-3 on sim-2 until ~01:30. Relabel loop runs until 03:00. Disk ~10 GB free.

**T53 field report (Dimitris, 19:45):** `start` announced "Recording..." then failed: no Docker daemon at /var/run/docker.sock; nothing recorded. **Quick glue card (first thing):** `start` runs `docker info` BEFORE the consent text and dies with a clear message; `check` prints `docker context show` and warns that Docker Desktop (`desktop-linux`) and rootless Docker won't see the host kernel (unverified with Tracee, likely). Plus the two BACKLOG items (Ctrl-C trap, `stop NAME --dry-run`). Advisor approves rows (E76).

**Waiting on Marios:** `vm.sh fetch` meta fix approval; desktop session Wed morning (now two sessions, E142); send teammates the kit (`dev/record/README.md`, landed + pushed); revoke Copilot OAuth; Sonnet batch rerun or skip.

## Update Tue 17 ~19:00 (session 13, short; usage limit)
- **Landed + pushed:** T53 (a503d6b, desktop kit incl. E142 agent session), E142, E143, card T39c. Teammates can use `dev/record/desktop-session.sh` now (two sessions each).
- **E142:** desktop sessions benign + agent; IDE completion/chat = benign. **E143:** Rule 1 3x3 tune-split grid after T26 r3.
- **T39c** (`edr/T39c-pid-mode`, ../panopticon-T39c): tests cd1f041 (advisor checked); `t39c-impl` (Sonnet) implementing. Next: advisor review -> VM acceptance (`accept-block.sh` ebpf with `EDR_PID_MODE=host`, snapshot first) -> land T39b+T39c.
- **T38 wiring:** advisor review approve (`.advisor/reviews/T38w-review.md`; `()` default kept). Lands after T39b/T51.
- **T49:** Rule 1 done 7940626, suite 664 green; waits for T26 r3, then E143 grid + `t49-rev`.
- **T47b, T50:** follow-up implementations were running full suites (~19:00); read their reports.
- **T26 r3:** `t26f2-rev` rerunning evaluate on restored labels.
- **19:10:** T39c Gemini review **approve** (`.advisor/reviews/T39c-review.md`; ~1% Gemini weekly per review, 13% left until Sat 21). T26 r3 Opus final review **approve (code)**, judge notes in `panopticon-T26/edr/docs/REVIEW-latest.md`. T47b Gemini review (`t47b-rev`) running -> `.advisor/reviews/T47b-review.md`. T50 impl still on its full suite.
- **E144** (append-only family->split table): **next card**: check whether T26 r3's split reshuffles when a family is added; if so, a small glue card (save table at eval-wed18, load it, assign only unknown families). Do before the evaluation of record.
- **19:30:** Sonnet night batch **cancelled** by Marios (no Claude usage left). One run had started: `claude-sonnet-add-feature-sonnet-s2504` is a PARTIAL recording, left in sim-1 (not fetched): discard it. sim-1 stopped. soak-3 on sim-2 continues. Rerun `night-sonnet.sh` later if wanted (snapshot `pre-sonnet-tue`).
- Approve loops stop on "cd + relative read" prompts by design; run `tools/watch-agents.sh` in background and approve one at a time.

## State (Tue 17 Nov 2026, ~18:35, end of advisor session 12)

**Git:** `origin/main` = 28ef4cd. Local `main` is ahead with docs only: 8ac64cb (E135-E138, cards T26 r3 / T47b / T49 fix), b1c4991 (E139, cards T49 extension + T53), 4d4d901 (E140, E141, follow-up rows), plus this handoff. Push only on Marios's word.

**Decided this session (all in DECISIONS.md):** E135 split stratified per class; E136 Claude per model; E137 T47b agent-tree attribution (a) exactly-one rule (b) wording only, no events.py change (c) demo plan reads export + canary; E138 T49 fix round, deadline **Wed 18 12:00**; E139 behavioural enrollment (B25/Rule 1) post-hackathon unless every planned task has landed by Wed 12:00; E140 T47b follow-ups; E141 taint dedupe per (root, label, destination).

**Decided, not yet written as a card:** **T39c** (Marios, ~18:00: "tracee already needs elevated permissions"): in the ebpf profile `edr` gets the host PID namespace via `pid: ${EDR_PID_MODE:-service:agent-sim}` (run `EDR_PID_MODE=host docker compose --profile ebpf up`); README states the risk (edr runs as uid 1000, usually the judge's login, so with demo freeze on + policy block it could stop the judge's own agent); plus T39b's missing **warning log** when a freeze target pid is not visible (`response.py` `_try_stop` returns False silently when `/proc/<pid>/stat` is missing). Write the card (glue, advisor approves rows), then land T39b + T39c.

## Why T39b is not landed yet
VM acceptance (`.advisor/reviews/accept-T39b-block/`, script `accept-block.sh`): default stack OK (canary_touch); ebpf stack sends taint_flow + agent_detected. But with policy `block` (set via API, works now) **no event was `blocked`**: Tracee (`pid: host`) reports host PIDs, `edr` lives in agent-sim's PID namespace, so the freezer's `/proc/<host pid>/stat` lookup fails silently (inferred, matches every log line). Default stack cannot freeze either until T47b (PID 1 blame). Thaw log line proves nothing (nothing was frozen). T39b code itself: review approve, rebased on main (2f45332), full suite green except 2 recording-data tests (fixed by moving files, see Data).

## Tasks in flight (herdr w7)
| Task | Branch / worktree | State | Next |
|---|---|---|---|
| T39b freeze wiring | `edr/T39b-freeze-wiring`, ../panopticon-T39b | approved, accepted except freeze (above) | land with T39c's warning row |
| T26 r3 split per class, Claude per model | `edr/T26-on-main` 42c65ac | **Opus final review running** (`t26f2-rev`), told to rerun evaluate on restored labels | review → land → evaluation of record (Wed, after tonight's data) |
| T47b agent-tree attribution | `edr/T47b-agent-root` (on T39b) 8f63f82 + follow-up tests 8ebc8f1 | `t47b-impl` (Opus) doing E140 follow-ups | Gemini review → land after T39b → **VM acceptance in default stack incl. real SIGSTOP / thaw** (`accept-block.sh`, default part) |
| T50 policy domains | `edr/T50-policy-domains` (on T39b) 2494be3 + follow-up tests d9f84b8 | `t50-impl` doing E141 (taint dedupe key) | review → land |
| T38 wiring | `edr/T38w-lineage-wiring` (on T39b) 1bc5ec9 | implemented (Pipeline(detectors=None) builds lineage when `config/lineage_model.json` exists, advisor E76) | review; fit `lineage_model.json` + τ on E135's split **after T26 r3 lands**; Wed 15:00 go/cut |
| T51 compose/README glue | `edr/T51-glue` 09be43b | **advisor review: approve** (`.advisor/reviews/T51-review.md`) | land after T39b; README root-compose `down -v` form in the README merge |
| T49 B23 + Rule 1 | `edr/T49-behav-enroll` (rebased on main) | fix round done (91cf80e), grid span_s {3,5,10,20,40} (f786a5d), Rule 1 tests 261d1a6; `t49-impl` implementing Rule 1 | after T26 r3: run `--rule b23` and `--rule rule1` on the final split → review `t49-rev` |
| T53 desktop recording kit | `edr/T53-desktop-kit` 0ffd346 | `t53-impl` (Sonnet) implementing | advisor review (tooling) → land → send to teammates |

Landing order: T39b(+T39c) → T26 r3 → T47b → T50 → T51 → T38 wiring → T49 → T53. Each: rebase, full suite (watch for recording-data failures), VM run if runtime behaviour changes, squash-land with `.advisor/logs/msg-T<n>.txt`, no Co-Authored-By.

## B23 / behavioural enrollment (research, E139)
- Root cause (advisor, measured): Copilot opens ~5 HTTPS connections in the first ~2 s and reuses them; B23's per-turn `connect()` rule can't see it (Copilot 7/90).
- `b23-brain` (Gemini medium) Rule 1: external-443 process as root + >= 2 child-exec gaps >= 1 s. **Audit (Sonnet, `../panopticon-B23/edr/scratch/b23-audit.md`)**: Copilot **87/90** (not 90/93: probes), benign 1/330 in 14.5 h, but the only realistic benign data (2 hand browsing sessions) fires 1/2 (Firefox); no time window; 21/90 Copilot runs sit exactly at the threshold; not held out. Verdict: real lead, not a breakthrough. Copilot is now "seen": a further honest unseen test needs a new agent (Aider, Codex CLI, opencode, Gemini CLI).
- **Marios does a 30-60 min developer session in the base VM desktop (snapshot `desktop-mon16`) Wed morning**; teammates use T53's kit once it lands.

## Data and VMs
- **Label trap (found 18:20):** `vm.sh fetch` = `rsync -az`, overwrites laptop-side meta edits whenever the VM still holds the original. It had wiped `runner`/`model` on the 24 Claude runs, `runner` on 93 Copilot runs and the 3 probes' `split`. Restored by `.advisor/tools/relabel.py` (idempotent; rules copied from the batch scripts); a loop re-runs it every 5 min until 03:00 (`.advisor/logs/relabel-loop.log`). Backup of all metas: `recordings/_labels-backup-20261117T1818/`. **Every evaluation between ~16:25 and 18:25 used broken labels.** Proposed proper fix (Marios to approve, his tooling): `vm.sh fetch` never overwrites an existing `.meta.json`.
- Moved to `_discarded/`: `python-notebook-shell-s9105` (270 FileOpens up to 1.1 s out of order, likely load; Marios A); re-fetched `ollama-run-1/2/3` duplicates removed (identical copies).
- Tonight (`.advisor/tools/vm-queue5.sh`, `soak4.sh`, logs `.advisor/reviews/vm-queue5/`): **soak-2 done 18:05** (base VM); **soak-3** on sim-2 (55 runs incl. idle, seeds 10001-11510, ~01:30); **soak-4** on sim-1 (44 active runs, no idle, seeds 12001-13403, ~21:30); then **13 Sonnet runs** on sim-1 (`night-sonnet.sh`, waits for sim-1, snapshot `pre-sonnet-tue`, report-only by E132). Evaluation should show false alarms per host-hour **with and without idle runs**.
- Base VM snapshots kept: `base`, `claude-ready-sun15`, `desktop-mon16`, `pre-soak-2` (10 others deleted; freed only ~1.2 GB). **Disk: 11 GB free (96%)**: watch it; old worktree venvs and `clone-base`-backed VMs are the next candidates (ask first).
- Copilot cleanup still pending: Marios revokes the OAuth app; then roll sim-1 back to `pre-copilot` (after the Sonnet batch).

## Waiting on Marios
1. Approve the `vm.sh fetch` meta fix (his tooling). 2. Desktop session Wed morning. 3. Teammates on Linux for T53. 4. Push main when he says. 5. Revoke Copilot OAuth.

## Standing rules (also in memory and CLAUDE.local.md)
- Advisor may run `dev/vm/vm.sh`; snapshot before any VM change; sub-agents never run vm.sh, ssh, sudo or docker.
- No `Co-Authored-By` in any commit. Push only when told. Never decide an open `Q-n`; Marios approves core test lists, the advisor glue/tooling (E76).
- Quizzes deferred until after Fri 20 (Q&A in JUDGE-QA.md, private, never commit).
- Don't edit a bash script while it runs (it broke accept-block.sh's tail once): copy it and run the copy.
- Input-box text in agent panes may be herdr autocomplete ghost text, not Marios.

## Tools (`.advisor/`, outside git)
- `tools/start-claude.sh NAME LABEL CWD MODEL` + `herdr agent prompt NAME "$(cat prompts/X)"` + `rearm-approve.sh NAME WT STOPFILE`; `launch-agy.sh NAME LABEL WT MODEL PROMPTFILE` for Gemini. `watch-agents.sh` (run with run_in_background; ignores agents whose `logs/<name>.stop` exists).
- `accept-block.sh` (`BR= TAG= [BLOCK_ONLY=1]`): judge-like clone on `compose-test`, default stack + ebpf with policy block -> monitor; state T read from `/proc/*/stat` in agent-sim (no `ps` in the image). Run a copy (`accept-block-run.sh`).
- `relabel.py`, `vm-queue5.sh`, `soak4.sh`, `night-sonnet.sh`.
- `edr/scratch/` is in the repo's local `.git/info/exclude` (never committed).
