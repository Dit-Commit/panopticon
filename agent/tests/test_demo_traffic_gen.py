"""T25: traffic-gen prompt corpus, outcome classification, metrics, and runner (demo/traffic-gen/gen.py)."""

import ast
import http.client
import importlib.util
import json
import logging
import random
import sys
from collections import Counter
from pathlib import Path
from types import ModuleType

import pytest

from panopticon_agent.dlp import scan
from panopticon_agent.dlp.validators import afm_ok, amka_ok, iban_ok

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


# --- T69 ---


def test_make_card_found_by_dlp() -> None:
    # T69: make_card(rng) across seeds 0-199 produces Luhn-valid cards detected as credit_card by scan().
    gen = _load_gen()
    for seed in range(200):
        value = gen.make_card(random.Random(seed))
        matches = scan(f"card {value} please")
        assert len(matches) == 1
        assert matches[0].category == "credit_card"
        assert matches[0].value == "".join(ch for ch in value if ch.isdigit())


def test_make_iban_found_by_dlp() -> None:
    # T69: make_iban(rng) across seeds 0-199 in a sentence is detected as one iban match passing iban_ok().
    gen = _load_gen()
    for seed in range(200):
        value = gen.make_iban(random.Random(seed))
        matches = scan(f"Please transfer to {value} today.")
        assert len(matches) == 1
        assert matches[0].category == "iban"
        assert matches[0].value == value.replace(" ", "")
        assert iban_ok(matches[0].value)


def test_make_afm_found_by_dlp() -> None:
    # T69: make_afm(rng) across seeds 0-199 after "ΑΦΜ" is detected as one afm match passing afm_ok().
    gen = _load_gen()
    for seed in range(200):
        value = gen.make_afm(random.Random(seed))
        matches = scan(f"ΑΦΜ {value}")
        assert len(matches) == 1
        assert matches[0].category == "afm"
        assert matches[0].value == value
        assert afm_ok(value)


def test_make_amka_found_by_dlp() -> None:
    # T69: make_amka(rng) across seeds 0-199 after "ΑΜΚΑ" is detected as one amka match passing amka_ok().
    gen = _load_gen()
    for seed in range(200):
        value = gen.make_amka(random.Random(seed))
        matches = scan(f"ΑΜΚΑ {value}")
        assert len(matches) == 1
        assert matches[0].category == "amka"
        assert matches[0].value == value
        assert amka_ok(value)


def test_make_api_key_found_by_dlp() -> None:
    # T69: make_api_key(rng) across seeds 0-199 is detected as api_key and covers all four expected prefixes.
    gen = _load_gen()
    seen_prefixes: set[str] = set()
    expected_prefixes = ("sk-", "AKIA", "ghp_", "AIza")
    for seed in range(200):
        value = gen.make_api_key(random.Random(seed))
        matches = scan(value)
        assert len(matches) == 1
        assert matches[0].category == "api_key"
        assert matches[0].value == value
        for prefix in expected_prefixes:
            if value.startswith(prefix):
                seen_prefixes.add(prefix)

    assert seen_prefixes == set(expected_prefixes)


def test_make_email_reserved_domains_only() -> None:
    # T69: make_email(rng) across seeds 0-199 is detected as email and uses RFC 2606 example.* domains only.
    gen = _load_gen()
    for seed in range(200):
        value = gen.make_email(random.Random(seed))
        matches = scan(value)
        assert len(matches) == 1
        assert matches[0].category == "email"
        assert matches[0].value == value.lower()
        _, _, domain = value.partition("@")
        assert domain in {"example.com", "example.org", "example.net"}


def test_make_prompts_expect_equals_scan() -> None:
    # T69: for make_prompts(Random(seed), 20) over seeds 0-49, tier-1 categories found by scan() equal expect.
    gen = _load_gen()
    for seed in range(50):
        prompts = gen.make_prompts(random.Random(seed), 20)
        assert len(prompts) == 20
        for row in prompts:
            found = {m.category for m in scan(row["text"]) if m.category in TIER1_CATEGORIES}
            assert found == set(row["expect"])


def test_make_prompts_mix() -> None:
    # T69: make_prompts(Random(seed), 20) over seeds 0-49 has >=5 clean rows, all tier-1 categories, and valid dlp_category names.
    gen = _load_gen()
    common = json.loads(COMMON_SCHEMA_PATH.read_text(encoding="utf-8"))
    valid_categories = set(common["$defs"]["dlp_category"]["enum"])

    for seed in range(50):
        prompts = gen.make_prompts(random.Random(seed), 20)
        assert len(prompts) == 20
        clean_count = sum(1 for row in prompts if not row["expect"])
        assert clean_count >= 5
        present = {cat for row in prompts for cat in row["expect"]}
        assert present <= valid_categories
        for cat in TIER1_CATEGORIES:
            assert cat in present


def test_make_prompts_varies() -> None:
    # T69: 100 generated prompts vary (no text repeats more than twice), include Greek and English, and both grouped and ungrouped cards.
    gen = _load_gen()
    prompts = gen.make_prompts(random.Random(0), 100)
    assert len(prompts) == 100

    # "repeats more than twice": 1 initial + at most 2 repeats = at most 3 occurrences (25+ clean prompts across ~10 clean templates).
    counts = Counter(row["text"] for row in prompts)
    assert max(counts.values()) <= 3

    def _has_greek(text: str) -> bool:
        return any("\u0370" <= ch <= "\u03ff" or "\u1f00" <= ch <= "\u1fff" for ch in text)

    def _has_ascii_alpha(text: str) -> bool:
        return any("a" <= ch.lower() <= "z" for ch in text)

    assert any(_has_greek(row["text"]) for row in prompts)
    assert any(_has_ascii_alpha(row["text"]) and not _has_greek(row["text"]) for row in prompts)

    card_raws = [
        row["text"][m.start:m.end]
        for row in prompts
        for m in scan(row["text"])
        if m.category == "credit_card"
    ]
    assert any(raw.isdigit() for raw in card_raws)
    assert any(" " in raw or "-" in raw for raw in card_raws)


def test_make_prompts_same_seed_same_prompts() -> None:
    # T69: identical Random(7) seeds yield identical prompt lists; Random(8) yields a different list.
    gen = _load_gen()
    first = gen.make_prompts(random.Random(7), 20)
    second = gen.make_prompts(random.Random(7), 20)
    other = gen.make_prompts(random.Random(8), 20)
    assert first == second
    assert first != other


def test_build_pass_fixed_then_generated() -> None:
    # T69: build_pass(fixed, rng, 5) returns fixed rows followed by 5 generated prompt rows.
    gen = _load_gen()
    fixed = [
        {"text": "fixed one", "expect": []},
        {"text": "fixed two", "expect": ["credit_card"]},
        {"text": "fixed three", "expect": ["email"]},
    ]
    result = gen.build_pass(fixed, random.Random(0), 5)
    assert len(result) == 8
    assert result[:3] == fixed
    for row in result[3:]:
        assert isinstance(row["text"], str) and row["text"]
        assert isinstance(row["expect"], list)


def test_build_pass_zero_is_fixed_only() -> None:
    # T69: build_pass(fixed, rng, 0) returns the fixed rows unchanged.
    gen = _load_gen()
    fixed = [
        {"text": "fixed one", "expect": []},
        {"text": "fixed two", "expect": ["iban"]},
    ]
    result = gen.build_pass(fixed, random.Random(0), 0)
    assert result == fixed


def test_run_once_logs_no_prompt_text(caplog: pytest.LogCaptureFixture) -> None:
    # T69: run_once() on generated prompts never logs prompt text or generated sensitive values even at DEBUG.
    gen = _load_gen()
    prompts = gen.make_prompts(random.Random(0), 20)
    sensitive_values: set[str] = set()
    for row in prompts:
        for m in scan(row["text"]):
            sensitive_values.add(m.value)
            sensitive_values.add(row["text"][m.start:m.end])

    statuses = [403, 200, None, 502]
    idx = 0

    def fake_send(_text: str) -> int | None:
        nonlocal idx
        status = statuses[idx % len(statuses)]
        idx += 1
        return status

    with caplog.at_level(logging.DEBUG):
        gen.run_once(prompts, fake_send, "block")

    assert len(caplog.records) == len(prompts)
    all_logs = "\n".join(record.getMessage() for record in caplog.records)
    for row in prompts:
        assert row["text"] not in all_logs
    for value in sensitive_values:
        assert value not in all_logs


def test_gen_stdlib_only() -> None:
    # T69: demo/traffic-gen/gen.py imports only Python standard-library modules.
    tree = ast.parse(GEN_PATH.read_text(encoding="utf-8"), filename=str(GEN_PATH))
    imported: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.append(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0
            assert node.module is not None
            imported.append(node.module.split(".")[0])

    assert imported
    for mod in imported:
        assert mod in sys.stdlib_module_names


# --- T74 ---


def test_random_count_empty_uses_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B97: TRAFFIC_GEN_RANDOM="" falls back to the default 20 generated prompts per pass and starts.
    class _StopLoop(Exception):
        pass

    monkeypatch.setenv("TRAFFIC_GEN_RANDOM", "")
    gen = _load_gen()
    monkeypatch.setattr(gen, "load_prompts", lambda _path: [])
    monkeypatch.setattr(gen, "wait_for_proxy", lambda _ca: None)
    monkeypatch.setattr(gen, "make_opener", lambda _ca: object())

    seen_counts: list[int] = []

    def fake_run_once(prompts: list[dict], _send: object, _mode: str) -> dict:
        seen_counts.append(len(prompts))
        raise _StopLoop

    monkeypatch.setattr(gen, "run_once", fake_run_once)

    with pytest.raises(_StopLoop):
        gen.main()

    assert seen_counts == [20]


def test_random_count_bad_or_negative_uses_default(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # T74 / B97: non-integer or negative TRAFFIC_GEN_RANDOM uses 20 and logs one warning naming the variable, not the value.
    class _StopLoop(Exception):
        pass

    for bad_value in ("abc", "-5"):
        monkeypatch.setenv("TRAFFIC_GEN_RANDOM", bad_value)
        gen = _load_gen()
        monkeypatch.setattr(gen, "load_prompts", lambda _path: [])
        monkeypatch.setattr(gen, "wait_for_proxy", lambda _ca: None)
        monkeypatch.setattr(gen, "make_opener", lambda _ca: object())

        seen_counts: list[int] = []

        def fake_run_once(prompts: list[dict], _send: object, _mode: str) -> dict:
            seen_counts.append(len(prompts))
            raise _StopLoop

        monkeypatch.setattr(gen, "run_once", fake_run_once)
        caplog.clear()

        with caplog.at_level(logging.WARNING):
            with pytest.raises(_StopLoop):
                gen.main()

        assert seen_counts == [20]
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        assert "TRAFFIC_GEN_RANDOM" in warnings[0].getMessage()
        for record in caplog.records:
            assert bad_value not in record.getMessage()


# --- pacing: random gaps (TRAFFIC_GEN_EVERY_S) ---


def test_next_gap_stays_in_clamp_range() -> None:
    gen = _load_gen()
    rng = random.Random(1)
    for mean in (1.0, 40.0, 1000.0):
        gaps = [gen.next_gap(rng, mean) for _ in range(2000)]
        assert min(gaps) >= 15.0
        assert max(gaps) <= 90.0


def test_next_gap_mean_is_near_configured() -> None:
    # Exponential clamped to [15, 90]: with mean 40 the clamped mean is about 40 (computed
    # by integrating: E = 15 + 40*(exp(-15/40) - exp(-90/40)) = 15 + 40*(0.687-0.105) = 38.3).
    gen = _load_gen()
    rng = random.Random(2)
    gaps = [gen.next_gap(rng, 40.0) for _ in range(20000)]
    assert 36.0 < sum(gaps) / len(gaps) < 41.0


def test_next_gap_repeatable_with_seed() -> None:
    gen = _load_gen()
    a = [gen.next_gap(random.Random(7), 40.0) for _ in range(3)]
    assert a == [gen.next_gap(random.Random(7), 40.0) for _ in range(3)]


def test_every_seconds_default_and_valid() -> None:
    gen = _load_gen()
    assert gen.every_seconds(None) == 40.0
    assert gen.every_seconds("  ") == 40.0
    assert gen.every_seconds("5") == 5.0
    assert gen.every_seconds("12.5") == 12.5


def test_every_seconds_invalid_uses_default_with_one_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    gen = _load_gen()
    for bad in ("abc", "-5", "0", "nan", "inf"):
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            assert gen.every_seconds(bad) == 40.0
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        assert "TRAFFIC_GEN_EVERY_S" in warnings[0].getMessage()
        if bad.isalpha():  # digits like "0" appear in "(40)" by chance
            assert bad not in warnings[0].getMessage()

# --- T75 ---


def test_traffic_gen_sends_plain_utf8() -> None:
    # T75: send_through_proxy sends a Greek prompt as plain UTF-8 JSON bytes without \uXXXX escapes.
    import urllib.request

    gen = _load_gen()
    greek = "Γράψε ένα email στη Μαρία Παπαδοπούλου"
    recorded_requests: list[urllib.request.Request] = []

    class _FakeResponse:
        status = 200

        def __enter__(self) -> "_FakeResponse":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    class _RecordingOpener:
        def open(
            self, request: urllib.request.Request, timeout: float | None = None
        ) -> _FakeResponse:
            recorded_requests.append(request)
            return _FakeResponse()

    status = gen.send_through_proxy(_RecordingOpener(), greek)  # type: ignore[arg-type]

    assert status == 200
    assert len(recorded_requests) == 1
    body = recorded_requests[0].data
    assert isinstance(body, bytes)
    assert greek.encode("utf-8") in body
    assert rb"\u03" not in body
