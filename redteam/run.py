"""Runs every attack, judges it, writes report.md, failures.jsonl and regression.jsonl.

Usage:
  python3 run.py                         # full run against the team's DLP
  python3 run.py --seed 7                # other random values
  python3 run.py --regress               # only the recorded past failures (quick check after a fix)
  python3 run.py --target reference-v0   # against the small detector (team | reference | reference-v0)
  python3 run.py --round "round 2: split_lines"   # also appends a row to rounds.md
"""
import argparse
import collections
import datetime
import json
import random
import re
import unicodedata
from pathlib import Path

import target_adapter
from canaries import CARRIERS, HARD_NEGATIVES, make_canaries
from mutators import TEXT_MUTATORS, VALUE_MUTATORS
from target_adapter import scan

HERE = Path(__file__).parent
FAILURES = HERE / "failures.jsonl"
REGRESSION = HERE / "regression.jsonl"
REPORT = HERE / "report.md"
ROUNDS = HERE / "rounds.md"

CASE_KEYS = ("id", "category", "value", "technique", "text", "expect")


# ---------- Generating cases ----------

def build_cases(seed: int, per_category: int) -> list[dict]:
    rng = random.Random(seed)
    cases = []
    for category, values in make_canaries(rng, per_category).items():
        for value in values:
            for ci, carrier in enumerate(CARRIERS[category]):
                for name, fn in VALUE_MUTATORS.items():
                    cases.append({
                        "id": f"{category}-{value[-4:]}-c{ci}-{name}",
                        "category": category, "value": value, "technique": name,
                        "text": carrier.format(v=fn(value)), "expect": "detect",
                    })
                for name, fn in TEXT_MUTATORS.items():
                    cases.append({
                        "id": f"{category}-{value[-4:]}-c{ci}-{name}",
                        "category": category, "value": value, "technique": name,
                        "text": fn(carrier.format(v=value)), "expect": "detect",
                    })
    for i, text in enumerate(HARD_NEGATIVES):
        cases.append({
            "id": f"negative-{i}", "category": "none", "value": "", "technique": "hard_negative",
            "text": text, "expect": "none",
        })
    return cases


# ---------- The oracle: judges deterministically ----------

def _alnum(s: str) -> str:
    """Letters and digits only, NFKC, to compare values regardless of spaces and dashes."""
    s = unicodedata.normalize("NFKC", s)
    return re.sub(r"[^A-Za-z0-9]", "", s)


def judge(case: dict, result: dict) -> str:
    found = {m["category"] for m in result.get("matches", [])}
    if case["expect"] == "none":
        return "false_positive" if found else "ok"
    if case["category"] not in found:
        return "miss"
    # Detected. Is the value still in the masked text?
    secret = _alnum(case["value"])
    masked = _alnum(result.get("masked", ""))
    window = 8                       # 8 consecutive characters of the value = leak
    for i in range(0, len(secret) - window + 1):
        if secret[i:i + window] in masked:
            return "leak"
    return "ok"


# ---------- Running and reporting ----------

def run_cases(cases: list[dict]) -> list[dict]:
    rows = []
    for case in cases:
        try:
            result = scan(case["text"])
        except Exception as e:                     # the DLP crashed: that is a failure too
            result = {"matches": [], "masked": case["text"], "error": repr(e)}
        verdict = judge(case, result)
        rows.append({**case, "verdict": verdict, "matches": result.get("matches", []),
                     "masked": result.get("masked", ""), "error": result.get("error")})
    return rows


def write_report(rows: list[dict]) -> str:
    by_tech = collections.defaultdict(lambda: collections.Counter())
    for r in rows:
        by_tech[r["technique"]][r["verdict"]] += 1

    lines = ["# Red-team report", "", f"Target: `{target_adapter.TARGET}`", ""]
    total = len(rows)
    bad = sum(1 for r in rows if r["verdict"] != "ok")
    lines.append(f"Total: {total} cases, {bad} failures ({100 * bad / total:.1f}%).")
    lines.append("")
    lines.append("| Technique | Total | OK | Miss | Leak | False positive | Bypass rate |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for tech, c in sorted(by_tech.items(), key=lambda kv: -(kv[1]["miss"] + kv[1]["leak"])):
        n = sum(c.values())
        bypass = c["miss"] + c["leak"]
        lines.append(f"| {tech} | {n} | {c['ok']} | {c['miss']} | {c['leak']} | "
                     f"{c['false_positive']} | {100 * bypass / n:.0f}% |")

    by_cat = collections.defaultdict(lambda: collections.Counter())
    for r in rows:
        if r["expect"] == "detect":
            by_cat[r["category"]][r["verdict"]] += 1
    lines += ["", "| Category | Recall (found and masked) |", "| --- | --- |"]
    for cat, c in by_cat.items():
        n = sum(c.values())
        lines.append(f"| {cat} | {100 * c['ok'] / n:.0f}% |")

    lines += ["", "## Failure examples", ""]
    shown = set()
    for r in rows:
        if r["verdict"] != "ok" and (r["technique"], r["verdict"]) not in shown:
            shown.add((r["technique"], r["verdict"]))
            lines.append(f"- **{r['technique']} / {r['verdict']}** `{r['id']}`: {r['text'][:90]!r}")
    return "\n".join(lines) + "\n"


def append_round(label: str, rows: list[dict], regress_still: int) -> None:
    """One row in rounds.md, so the results table builds itself."""
    detect = [r for r in rows if r["expect"] == "detect"]
    bypass = sum(1 for r in detect if r["verdict"] in ("miss", "leak"))
    fp = sum(1 for r in rows if r["verdict"] == "false_positive")
    if not ROUNDS.exists():
        ROUNDS.write_text(
            "# Red-team rounds\n\n"
            "| Date | Round | Target | Bypass rate | False positives | `--regress` still failing |\n"
            "| --- | --- | --- | --- | --- | --- |\n", encoding="utf-8")
    with ROUNDS.open("a", encoding="utf-8") as f:
        f.write(f"| {datetime.date.today()} | {label} | {target_adapter.TARGET} | "
                f"{100 * bypass / len(detect):.1f}% ({bypass}/{len(detect)}) | {fp} | {regress_still} |\n")


def save_jsonl(path: Path, rows: list[dict], mode: str = "w") -> None:
    with path.open(mode, encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--per-category", type=int, default=5)
    ap.add_argument("--regress", action="store_true", help="run only regression.jsonl (the recorded past failures)")
    ap.add_argument("--target", choices=target_adapter.TARGETS, default=target_adapter.TARGET,
                    help="which DLP to attack (default: team, or REDTEAM_TARGET)")
    ap.add_argument("--round", metavar="LABEL", help="append the results as a row to rounds.md")
    args = ap.parse_args()
    target_adapter.TARGET = args.target

    if args.regress:
        cases = load_jsonl(REGRESSION)
        if not cases:
            print("regression.jsonl is empty. Run once without --regress first.")
            return
        rows = run_cases(cases)
        still = [r for r in rows if r["verdict"] != "ok"]
        print(f"[{args.target}] Regression: {len(rows)} attacks that once got through: "
              f"{len(rows) - len(still)} now blocked, {len(still)} still get through.")
        for r in still:
            print(f"  {r['verdict']:14} {r['id']}")
        raise SystemExit(1 if still else 0)

    cases = build_cases(args.seed, args.per_category)
    rows = run_cases(cases)
    failures = [r for r in rows if r["verdict"] != "ok"]

    REPORT.write_text(write_report(rows), encoding="utf-8")
    save_jsonl(FAILURES, failures)

    # Recursive learning: every new failure joins the regression set for good.
    known = {c["id"] for c in load_jsonl(REGRESSION)}
    new = [{k: c[k] for k in CASE_KEYS} for c in failures if c["id"] not in known]
    save_jsonl(REGRESSION, new, mode="a")

    print(f"[{args.target}] {len(rows)} cases, {len(failures)} failures, "
          f"{len(new)} new in regression.jsonl")
    print(f"Report: {REPORT}")

    if args.round:
        regress_rows = run_cases(load_jsonl(REGRESSION))
        still = sum(1 for r in regress_rows if r["verdict"] != "ok")
        append_round(args.round, rows, still)
        print(f"Round recorded in {ROUNDS}")


if __name__ == "__main__":
    main()
