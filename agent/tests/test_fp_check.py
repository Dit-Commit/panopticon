"""T76: false-positive benchmark and eval/fp_check.py tests.

The tests follow the T76 card in docs/TASKS.md, one test per row of its test list.
Tests for eval/fp_check.py use fake Tier2/Tier3 objects and monkeypatched module
discovery; they never load real Presidio/GLiNER models or open network connections.
"""

import importlib.util
import json
import re
import sys
import types
from pathlib import Path

import pytest

from panopticon_agent.dlp import Match, scan
from panopticon_agent.dlp import tier2 as tier2_mod
from panopticon_agent.dlp import tier3 as tier3_mod

AGENT_DIR = Path(__file__).resolve().parents[1]
NEGATIVES_PATH = AGENT_DIR / "eval" / "negatives.jsonl"


# --- T76 ---


def test_negatives_file_shape() -> None:
    # T76 / T78: eval/negatives.jsonl has at least 200 lines (at least 100 en, at least 100 el), unique ids, and all required fields.
    assert NEGATIVES_PATH.exists(), f"missing {NEGATIVES_PATH}"
    lines = NEGATIVES_PATH.read_text(encoding="utf-8").splitlines()
    assert len(lines) >= 200

    rows = [json.loads(line) for line in lines]
    ids: set[str] = set()
    langs: dict[str, int] = {"en": 0, "el": 0}
    for row in rows:
        for field in ("id", "lang", "kind", "text"):
            assert field in row
            assert isinstance(row[field], str) and row[field] != ""
        ids.add(row["id"])
        assert row["lang"] in langs
        langs[row["lang"]] += 1

    assert len(ids) == len(rows)
    assert langs["en"] >= 100
    assert langs["el"] >= 100


def test_negatives_have_no_tier1_hits() -> None:
    # T76: every text in eval/negatives.jsonl produces zero tier-1 matches.
    assert NEGATIVES_PATH.exists(), f"missing {NEGATIVES_PATH}"
    rows = [json.loads(line) for line in NEGATIVES_PATH.read_text(encoding="utf-8").splitlines()]
    hits = []
    for row in rows:
        matches = scan(row["text"])
        if matches:
            hits.append((row["id"], matches))
    assert hits == []


def test_fp_check_prints_counts_not_text(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # T76: fp_check prints per-tier and per-category counts, never the input text or matched value.
    from eval import fp_check

    sentinel_value = "SecretSentinelValue"
    seen_texts: list[str] = []

    class _FakeTier2:
        def __init__(self) -> None:
            self.ready = True

        def scan(self, text: str) -> list[Match]:
            seen_texts.append(text)
            if len(seen_texts) == 1:
                return [Match("person_name", sentinel_value, 0, min(len(sentinel_value), len(text)))]
            return []

    class _FakeTier3:
        def __init__(self) -> None:
            self.ready = True

        def scan(self, text: str) -> list[Match]:
            return []

    real_find_spec = importlib.util.find_spec

    def _fake_find_spec(name: str, package: str | None = None) -> object:
        if name in ("presidio_analyzer", "spacy", "gliner"):
            return object()
        return real_find_spec(name, package)

    monkeypatch.setattr(importlib.util, "find_spec", _fake_find_spec)
    monkeypatch.setitem(sys.modules, "presidio_analyzer", types.ModuleType("presidio_analyzer"))
    monkeypatch.setitem(sys.modules, "gliner", types.ModuleType("gliner"))
    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(tier3_mod, "Tier3", _FakeTier3)
    if hasattr(fp_check, "Tier2"):
        monkeypatch.setattr(fp_check, "Tier2", _FakeTier2)
    if hasattr(fp_check, "Tier3"):
        monkeypatch.setattr(fp_check, "Tier3", _FakeTier3)

    rc = fp_check.main()
    assert rc in (None, 0)

    out = capsys.readouterr().out
    assert re.search(r"tier\s*1", out, re.I)
    assert re.search(r"tier\s*2", out, re.I)
    assert "person_name" in out
    assert re.search(r"\b1\b", out)
    assert sentinel_value not in out
    assert len(seen_texts) >= 1
    assert seen_texts[0] not in out


def test_fp_check_without_tier2_tier3(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # T76: when neither tier 2 nor tier 3 is installed, fp_check prints tier 1 counts and says tiers 2 and 3 were not run.
    from eval import fp_check

    real_find_spec = importlib.util.find_spec

    def _no_tiers_find_spec(name: str, package: str | None = None) -> object:
        if name in ("presidio_analyzer", "spacy", "gliner"):
            return None
        return real_find_spec(name, package)

    def _missing(*args: object, **kwargs: object) -> None:
        raise ModuleNotFoundError("not installed")

    monkeypatch.setattr(importlib.util, "find_spec", _no_tiers_find_spec)
    monkeypatch.setitem(sys.modules, "presidio_analyzer", None)
    monkeypatch.setitem(sys.modules, "spacy", None)
    monkeypatch.setitem(sys.modules, "gliner", None)
    monkeypatch.setattr(tier2_mod, "_build_analyzer", _missing)
    monkeypatch.setattr(tier3_mod, "_load_model", _missing)

    rc = fp_check.main()
    assert rc in (None, 0)

    out = capsys.readouterr().out
    total = len(NEGATIVES_PATH.read_text(encoding="utf-8").splitlines())
    assert re.search(r"tier\s*1", out, re.I)
    assert str(total) in out
    assert not re.search(r"tier\s*[23]\s*:\s*\d+\s*/\s*200", out, re.I)
    assert any(
        "2" in line
        and "3" in line
        and any(w in line.lower() for w in ("not run", "not installed", "unavailable", "skipped"))
        for line in out.splitlines()
    )


# --- T78 ---


def test_negatives_still_clean() -> None:
    # T78: negatives.jsonl includes at least 20 new hard negatives and tier 1 produces no match on any row.
    assert NEGATIVES_PATH.exists(), f"missing {NEGATIVES_PATH}"
    rows = [json.loads(line) for line in NEGATIVES_PATH.read_text(encoding="utf-8").splitlines()]
    assert len(rows) >= 220
    hits = []
    for row in rows:
        matches = scan(row["text"])
        if matches:
            hits.append((row["id"], matches))
    assert hits == []

