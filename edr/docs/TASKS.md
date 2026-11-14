# EDR task board

Status: `blocked` (waiting for a decision or recording) → `ready` (test list approved) → `tests` → `code` → `review` → `done`.
Rules for working on a task are in `../AGENTS.md`. Decisions are in `DECISIONS.md` (decided `E-n`, open `Q-n`).

| # | Task | Day | Status | Needs | Tests by | Code by |
|---|---|---|---|---|---|---|
| T0 | Record `benign-01` (shell, git, Python, a `#!` script; **no AI tools**) and `agent-claude-01` (`claude` as `agent`, labelled AI) | Sat | todo | VM | Marios | Marios |
| T1 | `identity(pathname, argv)` | Sat | ready (shebang row waits for Q-9) | T0 for the last row | | |
| T2 | `ProcessTree.apply`, `get`, `node_for` | Sat | ready | T1 | | |
| T3 | `ancestors`, `descendants`, `chain` | Sat | ready | T2 | | |
| T4 | `prune` | Sat/Sun | ready | T2; E16 is a draft | | |
| T5 | `netmap`: IP → domain from `Dns` answers | Sun | card needed | | | |
| T6 | Replay CLI: `python -m sentinel_edr.replay FILE` prints a summary | Sun | card needed | T2 | | |
| T7 | Event builder: build `agent-event` payloads, validated against `contract/` | Sun | card needed | | | |
| T8 | Server client: register, heartbeat, events, policy | Sun | card needed | the server must accept requests (ask Dimitris) | | |
| T9 | Enrollment | Sun | card needed | T3, T5 | | |
| T10 | Canary files | Sun | card needed | T2 | | |

---

## Cards

### T1: `identity(pathname, argv) -> str`

**Files:** `edr/sentinel_edr/tree.py` (only this function), `edr/tests/test_identity.py`
**Interface:** `identity(pathname: str, argv: tuple[str, ...]) -> str`. A pure function: no tree, no I/O.
**Relies on:** E9, E17 (was T-8), E18 (interpreter list), Q-9

**Test list (approve before writing):**

| Test | Input | Expected |
|---|---|---|
| plain binary | `/usr/bin/git`, `(git, status)` | `git` |
| version stripped | `/usr/bin/python3.12`, `(python3, -m, pytest, -q)` | `python3:pytest` |
| script name, no extension | `/usr/bin/python3.12`, `(python3, /home/dev/x.py)` | `python3:x` |
| node script | `/usr/bin/node`, `(node, /usr/local/bin/claude)` | `node:claude` |
| inline code | `/usr/bin/python3`, `(python3, -c, print(1))` | `python3` (E17) |
| shell with script | `/usr/bin/bash`, `(bash, deploy.sh)` | `bash:deploy` |
| shell with `-c` | `/usr/bin/bash`, `(bash, -c, ls)` | `bash` (E17) |
| REPL | `/usr/bin/python3`, `(python3,)` | `python3` |
| interpreter flags before the script | `/usr/bin/python3`, `(python3, -u, x.py)` | `python3:x` |
| flag that takes an argument | `/usr/bin/python3`, `(python3, -W, ignore, x.py)` | `python3:x` (not `python3:ignore`) |
| `env` is its own exec | `/usr/bin/env`, `(env, node, /usr/local/bin/claude)` | `env` (the following exec of `node` gets its own identity) |
| not an interpreter (E18) | `/usr/bin/perl` is one; `/usr/bin/awk`, `(awk, -f, x.awk)` is not | `perl:x` for `(perl, x.pl)`; `awk` for awk |
| empty argv | `/usr/bin/git`, `()` | `git` (fall back to the pathname) |
| shebang run directly | from `benign-01` (Q-9) | to be filled in after T0 |


**Flags that take an argument** (so the next word is not the script): python `-W -X`; node `-r --require`; shells `-o -O`. Part of this card; Approved with the list, Sat 14.

### T2: `ProcessTree.apply`, `get`, `node_for`

**Files:** `edr/sentinel_edr/tree.py` (the `Node` and `ProcessTree` classes; leave `identity` alone), `edr/tests/test_tree.py`
**Interface:**
```python
@dataclass
class Node:
    key: ProcKey
    parent: ProcKey | None            # recorded at spawn (E4); None if unknown (E13, E14)
    parent_identity_at_spawn: str | None   # the parent's identity when it forked us (E12)
    identity: str                     # current identity, changes on exec (E9)
    ppid_hint: int | None             # only for parent=None nodes (E14)
    children: set[ProcKey]
    exited_ns: int | None             # set when the whole process exits (E6)

class ProcessTree:
    def apply(self, ev: AnyEvent) -> Node | None   # updates the tree, returns the node the event belongs to
    def get(self, key: ProcKey) -> Node | None
    def node_for(self, ev: AnyEvent) -> Node        # via the pid → live ProcKey map (E15); creates an orphan if unknown (E13)
```
**Relies on:** E3, E4, E6, E7, E11, E12, E13, E14, E15
**Note for the implementer:** the parent of a `Fork` is found with the `pid → live ProcKey` map using `ev.pid`, NOT `(parent_pid, parent_start_ns)`: `parent_start_ns` is the start of the parent *thread* (events.py docstring).

**Test list (approve before writing):**

| Test | Given | Expected |
|---|---|---|
| `test_fork_creates_child_linked_to_parent` | parent exec, then fork | child node exists, `parent` = parent key, parent's `children` has it |
| `test_thread_fork_creates_no_node` | fork with `child_tid != child_pid` | no new node (E6) |
| `test_exec_changes_identity_keeps_key` | fork, then child execs `/usr/bin/git` | same key, identity `git` (E3, E9) |
| `test_fork_without_exec_copies_identity` | `python3:train` forks a worker | worker identity `python3:train` (E11) |
| `test_child_remembers_parent_identity_at_spawn` | `env` forks child, then parent execs `node` | child's `parent_identity_at_spawn` is `env` (E12) |
| `test_thread_exit_does_not_end_process` | exit with `process_exit=False` | `exited_ns` stays None (E6) |
| `test_process_exit_marks_exited` | exit with `process_exit=True` | `exited_ns` = event time |
| `test_parent_kept_after_reparenting` | parent exits, later child event has `ppid=1` | child's `parent` is still the original parent (E4) |
| `test_unknown_process_becomes_orphan_with_hint` | first event for a PID is a FileOpen with `ppid=500` | node with `parent=None`, `ppid_hint=500` (E13, E14) |
| `test_non_main_thread_event_finds_process` | event with `tid != pid` and a thread start time | resolves to the process's node, no new node (E15) |
| `test_pid_reuse_creates_new_node` | process exits; later a fork reuses its PID with a new start time | two nodes, the old one unchanged (E3) |
| `test_get_unknown_key_returns_none` | empty tree | `get` returns None |
| `test_smoke_replay_has_only_preexisting_orphans` | `recordings/smoke.ndjson` (skip if missing) | every orphan's first event is not a Fork from inside the recording; no exceptions |

### T3: `ancestors`, `descendants`, `chain`

**Files:** `edr/sentinel_edr/tree.py` (these three methods only), `edr/tests/test_tree_walk.py`
**Interface:** `ancestors(key) -> list[Node]` (nearest first), `descendants(key) -> list[Node]` (any order), `chain(key, max_len=16) -> list[str]` (root → process)
**Relies on:** E12, E19, T2

| Test | Given | Expected |
|---|---|---|
| `test_ancestors_nearest_first` | bash → node:claude → python3 | ancestors of python3: node:claude, bash |
| `test_ancestors_stop_at_orphan` | root has `parent=None` | list ends at the root, no error |
| `test_descendants_include_grandchildren` | a → b → c | descendants of a: b, c |
| `test_chain_root_to_process` | bash → node:claude → python3 | `["bash", "node:claude", "python3"]` |
| `test_chain_uses_identity_at_spawn` | parent was `env` when it forked, then exec'd `node` | chain shows `env` for that hop (E12) |
| `test_chain_truncated_to_near_end` | 20 levels | 16 entries, the last one is the process (E19) |
| `test_chain_matches_contract` | any chain | validates against `process_chain` in `contract/schemas/agent-event.schema.json` (jsonschema) |

### T4: `prune`

**Files:** `edr/sentinel_edr/tree.py` (`prune` only), `edr/tests/test_tree_prune.py`
**Interface:** `prune(now_ns: int, grace_ns: int = 60_000_000_000) -> int` (number removed)
**Relies on:** E16 (**draft**, review before Wed 18), T2

| Test | Given | Expected |
|---|---|---|
| `test_live_process_never_pruned` | live node, any `now_ns` | kept |
| `test_recently_exited_kept` | exited 10 s ago | kept |
| `test_old_exited_leaf_removed` | exited 61 s ago, no children | removed, `get` returns None |
| `test_exited_ancestor_of_live_process_kept` | parent exited 10 min ago, child alive | parent kept (E16) |
| `test_prune_leaves_no_dangling_children` | parent alive, exited child removed | child's key gone from parent's `children` |
| `test_pruned_pid_lookup_cleared` | exited process removed, later event with that PID | treated as unknown, new orphan (E13), not the old node |
