# Red-team harness for the DLP

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · [Dashboard](../dashboard/README.md) · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Attacks the DLP with about 490 synthetic variants of sensitive values, judges each result
deterministically, and keeps every failure as a permanent test in `regression.jsonl`. Python 3.11+,
standard library only, no network.

| File | What it does |
| --- | --- |
| `canaries.py` | Fake IBANs, cards, ΑΦΜ and API keys with valid checksums, plus hard negatives (look-alikes that must not be flagged) |
| `mutators.py` | 12 bypass techniques (8 change the value, 4 change the whole text): spaces, zero-width characters, fullwidth and look-alike letters, Base64, URL-encoding, split lines, ... |
| `target_adapter.py` | The only file that touches the DLP. Targets: `team` (default, `agent/panopticon_agent/dlp`), `reference`, `reference-v0` |
| `run.py` | Generates the cases, runs them, judges them (miss / leak / false positive), writes `report.md`, `failures.jsonl`, `regression.jsonl`, `rounds.md` |
| `attacker.py` | Optional: an LLM invents new techniques. Free and local by default with Ollama (`ollama serve`, `ollama pull huihui_ai/qwen3-abliterated:8b`, about 5 GB, fits in 8 GB of VRAM); `--backend anthropic` uses Claude (paid) |
| `regression.jsonl` | Every failure ever found. Only grows. Committed |
| `rounds.md` | One table row per fix round: the bypass rate going down. Committed |

## The loop

1. `python3 run.py` and open `report.md`: pick the technique with the highest bypass rate.
2. Look at an example in `failures.jsonl` (`text` and `masked`).
3. Fix **one technique** in `agent/panopticon_agent/dlp/` (not one value: also try `--seed 2`).
4. `python3 run.py --regress`: the fewer old failures still fail, the better; 0 means all closed.
5. `python3 run.py --round "round N: <what you fixed>"`: bypass rate down, false positives at 0.

`--regress` exits with code 1 while even one old failure still gets through, so it can run in CI.

## Results so far

| Round | Bypass rate | False positives |
| --- | --- | --- |
| 0, baseline (Tue 17 Nov) | 61.7% | 0 |
| 1 (separators, ΑΦΜ / ΑΜΚΑ context) | 45.0% | 0 |
| 2 (red-team fixes, number runs) | 12.5% | 0 |
| Fri 20 Nov, after T76 (spaced API keys) | 10.3% | 0 |
| Fri 20 Nov, after T78 (split lines, spread keys, LLM tricks) | **0%** | 0 |

What still gets through: of 759 attacks that once got through in earlier rounds, 732 are now
blocked and 27 still get through: reversed
values, digits mixed with letters, and values spread across sentences. Details: [`rounds.md`](rounds.md)
and `report.md` after a run.