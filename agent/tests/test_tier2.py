"""T18: Presidio tier 2 PII detection (panopticon_agent.dlp.tier2).

The tests follow the T18 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A46, A79, A80, A86.

All tests except the two ``real_*`` tests use fake analyzer objects; the ``real_*``
tests load the real Presidio engine once in a module-scoped fixture and skip if
presidio-analyzer, spacy, or either small model (en_core_web_sm, el_core_news_sm)
is missing.
"""

from dataclasses import dataclass
import logging

import pytest

from panopticon_agent.dlp import Match
from panopticon_agent.dlp import tier2 as tier2_mod
from panopticon_agent.dlp.tier2 import Tier2
from panopticon_agent.events import redacted_snippet


@dataclass(frozen=True)
class _FakeResult:
    entity_type: str
    start: int
    end: int
    score: float


class _FakeAnalyzer:
    """Minimal stand-in for presidio AnalyzerEngine recording language calls."""

    def __init__(self, results: list[_FakeResult] | None = None) -> None:
        self._results = results or []
        self.languages: list[str] = []

    def analyze(
        self,
        text: str,
        language: str = "en",
        entities: list[str] | None = None,
        **kwargs: object,
    ) -> list[_FakeResult]:
        self.languages.append(language)
        return list(self._results)


@pytest.fixture(scope="module")
def real_tier2() -> Tier2:
    pytest.importorskip("presidio_analyzer")
    spacy = pytest.importorskip("spacy")
    for model in ("en_core_web_sm", "el_core_news_sm"):
        if not spacy.util.is_package(model):
            pytest.skip(f"spaCy model {model} not installed")
    t2 = Tier2()
    assert t2.ready is True
    return t2


def test_person_maps_to_person_name() -> None:
    text = "John Smith works here."
    fake = _FakeAnalyzer([_FakeResult("PERSON", 0, 10, 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [Match("person_name", text[0:10], 0, 10)]


def test_phone_maps_to_phone() -> None:
    text = "Call +1 212 555 0100 today"
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", 5, 20, 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [Match("phone", "+1 212 555 0100", 5, 20)]


def test_low_score_dropped() -> None:
    text = "John Smith"
    fake = _FakeAnalyzer([_FakeResult("PERSON", 0, 10, 0.5)])
    assert Tier2(analyzer=fake).scan(text) == []


def test_phone_kept_at_base_score() -> None:
    text = "+1 212 555 0100"
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", 0, 15, 0.4)])
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [Match("phone", text, 0, 15)]


def test_other_entities_ignored() -> None:
    text = "Athens jane@example.com"
    fake = _FakeAnalyzer(
        [
            _FakeResult("LOCATION", 0, 6, 0.9),
            _FakeResult("EMAIL_ADDRESS", 7, 23, 0.95),
        ]
    )
    assert Tier2(analyzer=fake).scan(text) == []


def test_greek_text_also_runs_el() -> None:
    text = "Please send the file to Ο Γιώργος today, thanks a lot"
    fake = _FakeAnalyzer()
    Tier2(analyzer=fake).scan(text)
    assert set(fake.languages) == {"en", "el"}


def test_latin_text_runs_en_only() -> None:
    text = "Call John Smith today"
    fake = _FakeAnalyzer()
    Tier2(analyzer=fake).scan(text)
    assert fake.languages == ["en"]


def test_overlap_keeps_higher_score() -> None:
    text = "Dr. John Smith"
    fake = _FakeAnalyzer(
        [
            _FakeResult("PERSON", 0, 14, 0.7),
            _FakeResult("PERSON", 4, 14, 0.9),
        ]
    )
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [Match("person_name", "John Smith", 4, 14)]


def test_analyzer_error_returns_empty(caplog: pytest.LogCaptureFixture) -> None:
    class _ErrorAnalyzer:
        def analyze(self, *args: object, **kwargs: object) -> list[_FakeResult]:
            raise RuntimeError("John Smith")

    with caplog.at_level(logging.WARNING):
        matches = Tier2(analyzer=_ErrorAnalyzer()).scan("Call John Smith")

    assert matches == []
    assert any("RuntimeError" in r.getMessage() for r in caplog.records)
    assert "John" not in caplog.text


def test_not_ready_returns_empty(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def _boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("secret model failure")

    patched = False
    try:
        import presidio_analyzer
        import presidio_analyzer.nlp_engine
    except ImportError:
        pass
    else:
        monkeypatch.setattr(presidio_analyzer, "AnalyzerEngine", _boom)
        monkeypatch.setattr(presidio_analyzer.nlp_engine, "NlpEngineProvider", _boom)
        patched = True

    if hasattr(tier2_mod, "AnalyzerEngine"):
        monkeypatch.setattr(tier2_mod, "AnalyzerEngine", _boom)
        patched = True
    if hasattr(tier2_mod, "NlpEngineProvider"):
        monkeypatch.setattr(tier2_mod, "NlpEngineProvider", _boom)
        patched = True

    with caplog.at_level(logging.WARNING):
        t2 = Tier2()

    assert t2.ready is False
    assert t2.scan("Call John Smith on +1 212 555 0100") == []
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    if patched:
        assert "RuntimeError" in warnings[0].getMessage()
    assert "secret model failure" not in caplog.text


def test_real_english_name_and_phone(real_tier2: Tier2) -> None:
    text = "Call John Smith on +1 212 555 0100"
    matches = real_tier2.scan(text)
    categories = {m.category for m in matches}
    assert "person_name" in categories
    assert "phone" in categories


def test_real_greek_name(real_tier2: Tier2) -> None:
    text = "Ο Γιώργος Παπαδόπουλος έστειλε"
    matches = real_tier2.scan(text)
    categories = {m.category for m in matches}
    assert "person_name" in categories


# --- Fix round (A87) ---


def test_bare_digit_run_not_phone() -> None:
    text = '{"t": 1731767440}'
    start = text.index("1731767440")
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", start, start + 10, 0.4)])
    assert Tier2(analyzer=fake).scan(text) == []


def test_plus_prefixed_phone_kept() -> None:
    text = "+30 210 6543210"
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", 0, len(text), 0.4)])
    assert Tier2(analyzer=fake).scan(text) == [Match("phone", text, 0, len(text))]


def test_separated_phone_kept() -> None:
    text = "210-654-3210"
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", 0, len(text), 0.4)])
    assert Tier2(analyzer=fake).scan(text) == [Match("phone", text, 0, len(text))]


def test_context_word_phone_kept() -> None:
    text = "tel 2106543210"
    start = text.index("2106543210")
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", start, len(text), 0.4)])
    assert Tier2(analyzer=fake).scan(text) == [
        Match("phone", "2106543210", start, len(text))
    ]


def test_greek_context_word_phone_kept() -> None:
    text = "τηλ. 2106543210"
    start = text.index("2106543210")
    fake = _FakeAnalyzer([_FakeResult("PHONE_NUMBER", start, len(text), 0.4)])
    assert Tier2(analyzer=fake).scan(text) == [
        Match("phone", "2106543210", start, len(text))
    ]


def test_real_greek_landline(real_tier2: Tier2) -> None:
    matches = real_tier2.scan("Τηλ: 210 1234567")
    assert any(m.category == "phone" for m in matches)


def test_mostly_greek_skips_english() -> None:
    text = "Ο Γιώργος έστειλε μήνυμα"
    fake = _FakeAnalyzer()
    Tier2(analyzer=fake).scan(text)
    assert fake.languages == ["el"]


def test_long_text_is_chunked() -> None:
    name = "John Smith"
    filler = "word " * 239_998
    text = filler + name
    assert len(text) == 1_200_000

    class _ChunkRecordingAnalyzer:
        def __init__(self) -> None:
            self.lengths: list[int] = []

        def analyze(
            self,
            text: str,
            language: str = "en",
            entities: list[str] | None = None,
            **kwargs: object,
        ) -> list[_FakeResult]:
            self.lengths.append(len(text))
            pos = text.find(name)
            if pos != -1:
                return [_FakeResult("PERSON", pos, pos + len(name), 0.85)]
            return []

    fake = _ChunkRecordingAnalyzer()
    matches = Tier2(analyzer=fake).scan(text)

    assert len(fake.lengths) >= 3
    assert all(length <= 500 * 1024 for length in fake.lengths)
    expected_start = len(filler)
    assert matches == [Match("person_name", name, expected_start, expected_start + len(name))]


def test_presidio_logger_held_at_warning() -> None:
    Tier2(analyzer=_FakeAnalyzer())
    assert logging.getLogger("presidio-analyzer").level >= logging.WARNING


def test_bad_positions_dropped() -> None:
    text = "John Smith"
    fake = _FakeAnalyzer(
        [
            _FakeResult("PERSON", -1, 4, 0.9),
            _FakeResult("PERSON", 5, 5, 0.9),
            _FakeResult("PERSON", 0, len(text) + 1, 0.9),
        ]
    )
    assert Tier2(analyzer=fake).scan(text) == []


def test_partial_overlap_keeps_both() -> None:
    text = "John +301234"
    fake = _FakeAnalyzer(
        [
            _FakeResult("PERSON", 0, 10, 0.7),
            _FakeResult("PHONE_NUMBER", 5, 12, 0.9),
        ]
    )
    assert Tier2(analyzer=fake).scan(text) == [
        Match("person_name", text[0:10], 0, 10),
        Match("phone", text[5:12], 5, 12),
    ]


# --- T61 ---


def test_greek_label_words_not_person() -> None:
    # T61 (B58): Greek label words such as "Τηλέφωνο" returned as PERSON by Presidio are not reported as person_name
    text = "Τηλέφωνο: +30 210 1234567"
    fake = _FakeAnalyzer([_FakeResult("PERSON", 0, len("Τηλέφωνο"), 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert [m for m in matches if m.category == "person_name"] == []


# --- T57 ---


def test_greek_street_address_found(real_tier2: Tier2) -> None:
    # T57: Presidio LOCATION with a nearby Greek street pattern / 5-digit postcode is reported as address.
    matches = real_tier2.scan("Λεωφ. Κηφισίας 12, 11526 Αθήνα")
    assert any(m.category == "address" for m in matches)


def test_city_alone_not_address(real_tier2: Tier2) -> None:
    # T57: a bare city LOCATION with no nearby street pattern or 5-digit postcode is not an address.
    assert real_tier2.scan("I live in Athens") == []


def test_address_masked_fully() -> None:
    # T57: an address match in redacted_snippet is masked as [ADDRESS] with nothing of it visible.
    addr = "Λεωφ. Κηφισίας 12, 11526 Αθήνα"
    text = f"Deliver to {addr} today"
    start = text.index(addr)
    match = Match(category="address", value=addr, start=start, end=start + len(addr))
    snippet = redacted_snippet(text, [match])
    assert snippet == "Deliver to [ADDRESS] today"

