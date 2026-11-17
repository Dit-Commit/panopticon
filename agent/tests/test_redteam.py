"""T37: red-team regression and hard-negative tests (A125, B66).

Runs the in-scope cases from ../redteam/regression.jsonl against dlp.scan() and
redact.mask_text() using a local copy of redteam/run.py's judge() (not imported,
so the harness may evolve independently). Skips if regression.jsonl is missing
(A109: package tests must still pass outside the repo).
"""
import json
import re
import unicodedata
from pathlib import Path

import pytest

from panopticon_agent.dlp import scan
from panopticon_agent.redact import mask_text

_REGRESSION_PATH = Path(__file__).resolve().parents[2] / "redteam" / "regression.jsonl"

# Harness category -> panopticon_agent.dlp category.
_HARNESS_TO_DLP_CATEGORY = {"national_id": "afm"}

# Techniques explicitly out of scope for tier-1 detection in T37 (see docs/BACKLOG.md B66):
# - split_lines: value split across lines with prose in between
# - api_key with spaces / spread: space-separated key fragments cannot be separated from
#   ordinary words by tier-1 rules alone
# - llm:*: LLM-invented evasions (hex, words-for-digits, reversed text, markdown tables, leetspeak)
OUT_OF_SCOPE_TECHNIQUES = frozenset({"split_lines"})
OUT_OF_SCOPE_CATEGORY_TECHNIQUES = frozenset({
    ("api_key", "spaces"),
    ("api_key", "spread"),
})

# Techniques covered by T37 (A125) in regression.jsonl.
_IN_SCOPE_TECHNIQUES = frozenset({"urlencoded", "base64", "homoglyph", "zero_width"})
_IN_SCOPE_CATEGORY_TECHNIQUES = frozenset({
    ("national_id", "spaces"),
    ("national_id", "dashes"),
    ("national_id", "spread"),
})

# Hard negatives from redteam/canaries.py (HARD_NEGATIVES): look-alikes that must never match.
_HARD_NEGATIVES = (
    "Order number 4111111111111112 was shipped yesterday.",
    "Reference GR0000000000000000000000000 is not a valid account.",
    "Call me at 2101234567 after 5pm.",
    "Invoice INV-2026-000123456 is overdue.",
    "Ο κωδικός παραγγελίας είναι 123456789 και παραδόθηκε.",
    "The meeting is at 10:30, room 4421.",
)


def _alnum(s: str) -> str:
    """Keep only ASCII letters and digits after NFKC, matching redteam/run.py."""
    s = unicodedata.normalize("NFKC", s)
    return re.sub(r"[^A-Za-z0-9]", "", s)


def _judge(case: dict, result: dict) -> str:
    """Local copy of redteam/run.py's judge(), mapping national_id -> afm."""
    found = {m["category"] for m in result.get("matches", [])}
    if case["expect"] == "none":
        return "false_positive" if found else "ok"
    expected_category = _HARNESS_TO_DLP_CATEGORY.get(case["category"], case["category"])
    if expected_category not in found:
        return "miss"
    secret = _alnum(case["value"])
    masked = _alnum(result.get("masked", ""))
    window = 8
    for i in range(0, len(secret) - window + 1):
        if secret[i:i + window] in masked:
            return "leak"
    return "ok"


def _is_in_scope(case: dict) -> bool:
    """True for the regression.jsonl techniques covered by T37 (A125); excludes B66."""
    cat = case["category"]
    tech = case["technique"]
    if tech in OUT_OF_SCOPE_TECHNIQUES or (cat, tech) in OUT_OF_SCOPE_CATEGORY_TECHNIQUES:
        return False
    if tech.startswith("llm:"):
        return False
    return tech in _IN_SCOPE_TECHNIQUES or (cat, tech) in _IN_SCOPE_CATEGORY_TECHNIQUES


def _load_regression_cases() -> list[dict]:
    if not _REGRESSION_PATH.exists():
        pytest.skip("redteam/regression.jsonl is missing (running outside repo)")
    return [
        json.loads(line)
        for line in _REGRESSION_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def test_redteam_regression_in_scope():
    # A125: every in-scope case in ../redteam/regression.jsonl passes the copied judge()
    cases = [c for c in _load_regression_cases() if _is_in_scope(c)]
    assert len(cases) > 0
    failures = []
    for case in cases:
        matches = scan(case["text"])
        result = {
            "matches": [{"category": m.category, "value": m.value} for m in matches],
            "masked": mask_text(case["text"], matches),
        }
        verdict = _judge(case, result)
        if verdict != "ok":
            failures.append(f"{case['id']} ({case['category']}/{case['technique']}): {verdict}")
    assert not failures, f"{len(failures)} redteam cases failed (first 5: {failures[:5]})"


def test_redteam_hard_negatives():
    # A125: the red-team harness's hard negatives (redteam/canaries.py and any expect=none rows) produce no matches
    negatives = list(_HARD_NEGATIVES)
    if _REGRESSION_PATH.exists():
        negatives.extend(
            c["text"]
            for c in _load_regression_cases()
            if c.get("expect") == "none"
        )
    for text in negatives:
        assert scan(text) == []
