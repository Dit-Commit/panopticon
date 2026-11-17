"""Τρέχει όλες τις επιθέσεις, κρίνει, γράφει report.md, failures.jsonl και regression.jsonl.

Χρήση:
  python3 run.py                         # πλήρες τρέξιμο πάνω στο DLP της ομάδας
  python3 run.py --seed 7                # άλλες τυχαίες τιμές
  python3 run.py --regress               # μόνο τα παλιά failures (γρήγορος έλεγχος μετά από fix)
  python3 run.py --target reference-v0   # πάνω στον μικρό detector (team | reference | reference-v0)
  python3 run.py --round "γύρος 2: split_lines"   # γράφει και μια γραμμή στο rounds.md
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


# ---------- Παραγωγή περιπτώσεων ----------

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


# ---------- Ο oracle: κρίνει ντετερμινιστικά ----------

def _alnum(s: str) -> str:
    """Μόνο γράμματα και ψηφία, NFKC. Για να συγκρίνουμε τιμές ανεξάρτητα από κενά/παύλες."""
    s = unicodedata.normalize("NFKC", s)
    return re.sub(r"[^A-Za-z0-9]", "", s)


def judge(case: dict, result: dict) -> str:
    found = {m["category"] for m in result.get("matches", [])}
    if case["expect"] == "none":
        return "false_positive" if found else "ok"
    if case["category"] not in found:
        return "miss"
    # Ανιχνεύτηκε. Έμεινε η τιμή μέσα στο masked κείμενο;
    secret = _alnum(case["value"])
    masked = _alnum(result.get("masked", ""))
    window = 8                       # 8 συνεχόμενοι χαρακτήρες της τιμής = leak
    for i in range(0, len(secret) - window + 1):
        if secret[i:i + window] in masked:
            return "leak"
    return "ok"


# ---------- Τρέξιμο και report ----------

def run_cases(cases: list[dict]) -> list[dict]:
    rows = []
    for case in cases:
        try:
            result = scan(case["text"])
        except Exception as e:                     # το DLP έσκασε: κι αυτό είναι failure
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
    lines.append(f"Σύνολο: {total} περιπτώσεις, {bad} failures ({100 * bad / total:.1f}%).")
    lines.append("")
    lines.append("| Τεχνική | Σύνολο | OK | Miss | Leak | False positive | Bypass rate |")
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
    lines += ["", "| Κατηγορία | Recall (πιάστηκε και μασκαρίστηκε) |", "| --- | --- |"]
    for cat, c in by_cat.items():
        n = sum(c.values())
        lines.append(f"| {cat} | {100 * c['ok'] / n:.0f}% |")

    lines += ["", "## Παραδείγματα failures", ""]
    shown = set()
    for r in rows:
        if r["verdict"] != "ok" and (r["technique"], r["verdict"]) not in shown:
            shown.add((r["technique"], r["verdict"]))
            lines.append(f"- **{r['technique']} / {r['verdict']}** `{r['id']}`: {r['text'][:90]!r}")
    return "\n".join(lines) + "\n"


def append_round(label: str, rows: list[dict], regress_still: int) -> None:
    """Μία γραμμή στο rounds.md: το slide του pitch χτίζεται μόνο του."""
    detect = [r for r in rows if r["expect"] == "detect"]
    bypass = sum(1 for r in detect if r["verdict"] in ("miss", "leak"))
    fp = sum(1 for r in rows if r["verdict"] == "false_positive")
    if not ROUNDS.exists():
        ROUNDS.write_text(
            "# Red-team γύροι\n\n"
            "| Ημερομηνία | Γύρος | Target | Bypass rate | False positives | `--regress` αποτυγχάνουν |\n"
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
    ap.add_argument("--regress", action="store_true", help="τρέξε μόνο το regression.jsonl")
    ap.add_argument("--target", choices=target_adapter.TARGETS, default=target_adapter.TARGET,
                    help="ποιο DLP χτυπάμε (default: team, ή REDTEAM_TARGET)")
    ap.add_argument("--round", metavar="LABEL", help="γράψε τα αποτελέσματα ως γραμμή στο rounds.md")
    args = ap.parse_args()
    target_adapter.TARGET = args.target

    if args.regress:
        cases = load_jsonl(REGRESSION)
        if not cases:
            print("Το regression.jsonl είναι άδειο. Τρέξε πρώτα χωρίς --regress.")
            return
        rows = run_cases(cases)
        still = [r for r in rows if r["verdict"] != "ok"]
        print(f"[{args.target}] Regression: {len(rows)} παλιά failures, {len(still)} ακόμα αποτυγχάνουν.")
        for r in still:
            print(f"  {r['verdict']:14} {r['id']}")
        raise SystemExit(1 if still else 0)

    cases = build_cases(args.seed, args.per_category)
    rows = run_cases(cases)
    failures = [r for r in rows if r["verdict"] != "ok"]

    REPORT.write_text(write_report(rows), encoding="utf-8")
    save_jsonl(FAILURES, failures)

    # Recursive learning: κάθε νέο failure μπαίνει μόνιμα στο regression set.
    known = {c["id"] for c in load_jsonl(REGRESSION)}
    new = [{k: c[k] for k in CASE_KEYS} for c in failures if c["id"] not in known]
    save_jsonl(REGRESSION, new, mode="a")

    print(f"[{args.target}] {len(rows)} περιπτώσεις, {len(failures)} failures, "
          f"{len(new)} νέα στο regression.jsonl")
    print(f"Report: {REPORT}")

    if args.round:
        regress_rows = run_cases(load_jsonl(REGRESSION))
        still = sum(1 for r in regress_rows if r["verdict"] != "ok")
        append_round(args.round, rows, still)
        print(f"Γύρος καταγράφηκε στο {ROUNDS}")


if __name__ == "__main__":
    main()
