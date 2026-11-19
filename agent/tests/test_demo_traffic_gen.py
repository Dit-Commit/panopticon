"""T25: traffic-gen prompt corpus, outcome classification, metrics, and runner (demo/traffic-gen/gen.py)."""

import http.client
import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

from panopticon_agent.dlp import scan

REPO = Path(__file__).resolve().parents[2]
GEN_PATH = REPO / "demo" / "traffic-gen" / "gen.py"
PROMPTS_PATH = REPO / "demo" / "traffic-gen" / "prompts.jsonl"
COMMON_SCHEMA_PATH = REPO / "contract" / "schemas" / "common.schema.json"

TIER1_CATEGORIES = ("credit_card", "iban", "afm", "amka", "api_key", "email")

# Published test values from dev/test-chat/README.md (spaces removed for comparison).
PUBLISHED_TEST_VALUES = {
    "iban": "GR1601101250000000012300695",
    "credit_card": "4111111111111111",
    "afm": "123456783",
    "amka": "15038500003",
}


def _load_gen() -> ModuleType:
    """Load demo/traffic-gen/gen.py by file path (folder name has a dash)."""
    spec = importlib.util.spec_from_file_location("demo_traffic_gen", GEN_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_prompts_file_loads_and_is_labelled() -> None:
    # T25: prompts.jsonl loads via load_prompts(), uses contract dlp_category values, has >=5 clean rows and all tier-1 categories.
    gen = _load_gen()
    prompts = gen.load_prompts(PROMPTS_PATH)
    common = json.loads(COMMON_SCHEMA_PATH.read_text(encoding="utf-8"))
    valid_categories = set(common["$defs"]["dlp_category"]["enum"])

    assert isinstance(prompts, list)
    assert len(prompts) > 0
    for row in prompts:
        assert isinstance(row, dict)
        assert isinstance(row["text"], str) and row["text"]
        assert isinstance(row["expect"], list)
        assert all(isinstance(cat, str) and cat in valid_categories for cat in row["expect"])

    clean_rows = [row for row in prompts if not row["expect"]]
    assert len(clean_rows) >= 5

    present = {cat for row in prompts for cat in row["expect"]}
    for cat in TIER1_CATEGORIES:
        assert cat in present


def test_prompts_use_published_test_values_only() -> None:
    # T25 / AGENTS.md privacy: every credit_card, iban, afm, and amka in prompts.jsonl is a published test value.
    gen = _load_gen()
    prompts = gen.load_prompts(PROMPTS_PATH)

    for row in prompts:
        for match in scan(row["text"]):
            if match.category in PUBLISHED_TEST_VALUES:
                normalized = match.value.replace(" ", "")
                assert normalized == PUBLISHED_TEST_VALUES[match.category]


def test_outcome_block_mode() -> None:
    # T25: in block mode, 403/200 with and without expected categories map to tp, fn, fp, tn.
    gen = _load_gen()
    assert gen.outcome(403, ["credit_card"], "block") == "tp"
    assert gen.outcome(200, ["credit_card"], "block") == "fn"
    assert gen.outcome(403, [], "block") == "fp"
    assert gen.outcome(200, [], "block") == "tn"


def test_metrics() -> None:
    # T25: metrics() computes tp/fp/tn/fn counts and precision/recall from outcomes.
    gen = _load_gen()
    outcomes = ["tp"] * 3 + ["fp"] * 1 + ["fn"] * 1 + ["tn"] * 5
    result = gen.metrics(outcomes)

    assert result["tp"] == 3
    assert result["fp"] == 1
    assert result["fn"] == 1
    assert result["tn"] == 5
    assert result["precision"] == pytest.approx(0.75)
    assert result["recall"] == pytest.approx(0.75)


def test_metrics_no_positives() -> None:
    # T25: when outcomes contain only tn, precision and recall are None without ZeroDivisionError.
    gen = _load_gen()
    result = gen.metrics(["tn", "tn", "tn"])

    assert result["tp"] == 0
    assert result["fp"] == 0
    assert result["fn"] == 0
    assert result["tn"] == 3
    assert result["precision"] is None
    assert result["recall"] is None


def test_run_once_uses_injected_send() -> None:
    # T25: run_once() calls the injected send(text) once per prompt in order and returns metrics.
    gen = _load_gen()
    prompts = [
        {"text": "clean prompt", "expect": []},
        {"text": "card 4111 1111 1111 1111", "expect": ["credit_card"]},
        {"text": "afm 123456783", "expect": ["afm"]},
    ]
    seen: list[str] = []

    def fake_send(text: str) -> int:
        seen.append(text)
        return 403 if "4111" in text else 200

    result = gen.run_once(prompts, fake_send, "block")

    assert seen == [p["text"] for p in prompts]
    assert result["tp"] == 1
    assert result["fp"] == 0
    assert result["tn"] == 1
    assert result["fn"] == 1
    assert result["precision"] == pytest.approx(1.0)
    assert result["recall"] == pytest.approx(0.5)


def test_outcome_other_status_is_error() -> None:
    # T25 fix round / A105: in block mode, only 403 and 200 are judged; other statuses (e.g. 502/404/500) return "error".
    gen = _load_gen()
    for status in (502, 404, 500):
        assert gen.outcome(status, ["credit_card"], "block") == "error"
        assert gen.outcome(status, [], "block") == "error"

    assert gen.outcome(403, ["credit_card"], "block") == "tp"
    assert gen.outcome(403, [], "block") == "fp"
    assert gen.outcome(200, ["credit_card"], "block") == "fn"
    assert gen.outcome(200, [], "block") == "tn"


def test_run_once_counts_error_outcomes() -> None:
    # T25 fix round: 502 responses for labelled and clean prompts count under errors without skewing tp/fp/tn/fn or metrics.
    gen = _load_gen()
    prompts = [
        {"text": "tp-1", "expect": ["credit_card"]},
        {"text": "tp-2", "expect": ["credit_card"]},
        {"text": "tp-3", "expect": ["iban"]},
        {"text": "fn-1", "expect": ["afm"]},
        {"text": "fn-2", "expect": ["amka"]},
        {"text": "fp-1", "expect": []},
        {"text": "tn-1", "expect": []},
        {"text": "err-labelled", "expect": ["credit_card"]},
        {"text": "err-clean", "expect": []},
    ]
    statuses = {
        "tp-1": 403,
        "tp-2": 403,
        "tp-3": 403,
        "fn-1": 200,
        "fn-2": 200,
        "fp-1": 403,
        "tn-1": 200,
        "err-labelled": 502,
        "err-clean": 502,
    }

    result = gen.run_once(prompts, lambda text: statuses[text], "block")

    assert result["errors"] == 2
    assert result["tp"] == 3
    assert result["fp"] == 1
    assert result["fn"] == 2
    assert result["tn"] == 1
    assert result["precision"] == pytest.approx(0.75)
    assert result["recall"] == pytest.approx(0.6)


def test_send_survives_bad_response() -> None:
    # T25 fix round: send_through_proxy returns None instead of raising on http.client BadStatusLine or IncompleteRead.
    gen = _load_gen()

    class _FailingOpener:
        def __init__(self, exc: BaseException) -> None:
            self._exc = exc

        def open(self, request: object, timeout: float | None = None) -> object:
            raise self._exc

    assert gen.send_through_proxy(_FailingOpener(http.client.BadStatusLine("x")), "hello") is None
    assert gen.send_through_proxy(_FailingOpener(http.client.IncompleteRead(b"")), "hello") is None


def test_target_url_rotates(monkeypatch: pytest.MonkeyPatch) -> None:
    # T77 / E174: prompts rotate across the fictional AI tools' host names.
    monkeypatch.delenv("TARGET_HOSTS", raising=False)
    gen = _load_gen()
    assert gen.TARGET_HOSTS == ["mock-ai"]
    urls = [gen.target_url(n, ["a", "b", "c"]) for n in range(6)]
    assert urls == [f"https://{h}/v1/chat" for h in ("a", "b", "c", "a", "b", "c")]
