"""False-positive check: how often each DLP tier flags ordinary text (T76 card rows 1-2).

Run from agent/:  python -m eval.fp_check

Every text in negatives.jsonl (200 made-up everyday prompts and snippets, 100 English
and 100 Greek, none holding sensitive data) goes through tier 1 (dlp.scan) and, when
installed, tier 2 (Presidio) and tier 3 (GLiNER). Any match on these texts is a false
alarm. For each tier it prints how many texts had any match out of 200, and for each
category how many texts had it and their ids.

Why it is built this way:
- It measures, it does not gate: the exit code is always 0 (card row 2). Tier 1 is
  gated by tests/test_fp_check.py instead (no tier-1 hit on the set).
- Each tier is counted on its own, before the pipeline merges them (tier 3 drops what
  tiers 1 and 2 already matched, tier3.outside), so each number is that tier's own rate.
- Never the matched text or value is printed, only categories, counts and ids, as for
  events (AGENTS.md privacy rule); the set is made up, but the habit is kept.
- Tiers 2 and 3 are optional extras (A79, T73): when their packages are missing, or the
  model does not load (Tier2/Tier3 not ready), the tier is reported as not run.
- agent/eval is a namespace package (no __init__.py), importable as `eval` when the
  current directory is agent/ (python -m, pytest's rootdir). It is not part of the
  installed panopticon_agent package, so it never ships with the agent.
"""

import importlib.util
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable

from panopticon_agent.dlp import Match, scan, tier2, tier3

NEGATIVES = Path(__file__).resolve().parent / "negatives.jsonl"


def _installed(*modules: str) -> bool:
    """Every one of the modules can be imported (found without importing it)."""
    return all(importlib.util.find_spec(name) is not None for name in modules)


def load_negatives(path: Path = NEGATIVES) -> list[dict[str, str]]:
    """The rows of negatives.jsonl: {"id", "lang", "kind", "text"}."""
    with path.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def _tiers() -> tuple[list[tuple[str, Callable[[str], list[Match]]]], list[str]]:
    """(name, scan function) for each tier that runs, and the names of those that don't."""
    run: list[tuple[str, Callable[[str], list[Match]]]] = [("tier 1", scan)]
    skipped: list[str] = []
    # Looked up on the modules at call time (tier2.Tier2), so a test can put a fake in
    for name, modules, build in (
        ("tier 2", ("presidio_analyzer", "spacy"), lambda: tier2.Tier2()),
        ("tier 3", ("gliner",), lambda: tier3.Tier3()),
    ):
        engine: Any = build() if _installed(*modules) else None
        if engine is not None and engine.ready:
            run.append((name, engine.scan))
        else:
            skipped.append(name)
    return run, skipped


def main() -> int:
    rows = load_negatives()
    total = len(rows)
    run, skipped = _tiers()
    for name, scan_text in run:
        hit_texts = 0
        by_category: dict[str, list[str]] = defaultdict(list)
        for row in rows:
            categories = Counter(m.category for m in scan_text(row["text"]))
            if categories:
                hit_texts += 1
            for category in sorted(categories):
                by_category[category].append(row["id"])
        print(f"{name}: {hit_texts}/{total} texts with any match")
        for category in sorted(by_category):
            ids = by_category[category]
            print(f"  {category}: {len(ids)} texts ({', '.join(ids)})")
    if skipped:
        print(f"not run (not installed or not ready): {' and '.join(skipped)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
