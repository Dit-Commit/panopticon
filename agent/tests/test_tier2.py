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


# --- T57 fix round ---


def test_amount_near_city_not_address(real_tier2: Tier2) -> None:
    # T57 fix round (A147): a 5-digit amount near a city is not an address.
    assert real_tier2.scan("Paid 12000 euros in Athens") == []


def test_saint_not_address(real_tier2: Tier2) -> None:
    # T57 fix round (A147): "St." as Saint or "street" in prose without a house number is not an address.
    for text in ("St. Andrew's day in London", "the street was busy in Paris"):
        assert real_tier2.scan(text) == []


def test_postcode_next_to_place_found(real_tier2: Tier2) -> None:
    # T57 fix round (A147): a 5-digit postcode right next to a place name counts as an address.
    for text in ("11526 Αθήνα", "Athens 11526"):
        matches = real_tier2.scan(text)
        assert any(m.category == "address" for m in matches), (
            f"no address in {text!r}: {matches}"
        )


def test_missed_formats_found(real_tier2: Tier2) -> None:
    # T57 fix round: missed real address formats listed in T57-review.md finding 4 are detected as address.
    formats = (
        "Deliver to 221 Baker Street",
        "10 Downing Street",
        "123 Main Street",
        "Οδός Ερμού 5",
        "Λεωφόρος Κηφισίας 12",
        "Deliver to 221 Baker St, London",
        "ΟΔΟΣ ΕΡΜΟΥ 5, Αθήνα",
        "Επί της οδού Ερμού 5, Αθήνα",
        "Οδός 28ης Οκτωβρίου 15, Αθήνα",
    )
    for text in formats:
        matches = real_tier2.scan(text)
        assert any(m.category == "address" for m in matches), (
            f"no address in {text!r}: {matches}"
        )


def test_ordinary_sentences_no_address(real_tier2: Tier2) -> None:
    # T57 fix round (A147): 50 ordinary English and Greek sentences naming places (including the 5 review false alarms) yield 0 address matches.
    sentences = (
        # 25 English (first 4 are the English false alarms from T57-review.md findings 1 & 2)
        "Order 45678 was shipped from Rotterdam to Antwerp yesterday.",
        "The museum is located 10 minutes from St. Pancras in London.",
        "We walked 50 meters down the main street in Vienna.",
        "St. Petersburg has more than 300 bridges across the river.",
        "The conference in Madrid starts on 14 May 2025 with 400 guests.",
        "We paid 18500 dollars for the equipment in Chicago last month.",
        "Her flight from Frankfurt to Tokyo takes 12 hours.",
        "The cathedral near St. Stephen's Square in Vienna dates back to 1137.",
        "Around 25000 runners finished the marathon in Berlin on Sunday.",
        "They booked 3 nights at a quiet street hotel in Lisbon.",
        "Ticket 98765 was issued in Dublin on 3 November 2024.",
        "The ferry from Piraeus to Heraklion carries 1200 passengers.",
        "Traffic along the narrow street in Bruges stopped for 20 minutes.",
        "Annual rainfall in Bergen reached 2250 millimeters in 2023.",
        "The exhibition near St. Giles in Edinburgh closes at 6 pm.",
        "Invoice 30412 covers three shipments sent through Hamburg.",
        "Over 15000 students live in Leuven during the academic year.",
        "We found a small bakery on a side street in Prague.",
        "The train from Milan to Florence departed 5 minutes late on 9 June.",
        "Restoration of St. Paul's dome in London cost 40 million pounds.",
        "About 12000 visitors toured the castle in Osaka in April.",
        "Every street in Seville fills up with tourists by 11 am.",
        "Contract 67890 was signed in Zurich on 22 January 2026.",
        "The bridge in Porto stands 60 meters above the Douro river.",
        "Heavy snow delayed 14 flights in Oslo on 18 December.",
        # 25 Greek (first is the Greek false alarm from T57-review.md finding 1)
        "Η παραγγελία 54321 στάλθηκε από τη Θεσσαλονίκη χθες.",
        "Πληρώσαμε 12000 ευρώ στην Αθήνα για τον εξοπλισμό.",
        "Το συνέδριο στην Πάτρα ξεκινά στις 15 Μαρτίου 2025.",
        "Περίπου 35000 θεατές παρακολούθησαν τον αγώνα στον Πειραιά.",
        "Η πτήση από τη Ρόδο προς το Ηράκλειο διαρκεί 55 λεπτά.",
        "Το τιμολόγιο 76543 εκδόθηκε στη Λάρισα την περασμένη εβδομάδα.",
        "Η κεντρική οδός στην Πάτρα ήταν κλειστή για 2 ώρες.",
        "Η έκθεση στο Μουσείο της Ακρόπολης στην Αθήνα κλείνει στις 8.",
        "Πάνω από 18000 φοιτητές σπουδάζουν στα Ιωάννινα φέτος.",
        "Το πλοίο από τον Βόλο για τη Σκιάθο αναχωρεί στις 10 το πρωί.",
        "Ο δρόμος δίπλα στη θάλασσα στο Ναύπλιο ήταν γεμάτος κόσμο.",
        "Αγοράσαμε 150 κιλά ελαιόλαδο από την Καλαμάτα τον Νοέμβριο.",
        "Η γέφυρα στο Ρίο έχει μήκος 2883 μέτρα από το 2004.",
        "Το πακέτο 24680 έφτασε στα Χανιά στις 12 Απριλίου.",
        "Συνολικά 45000 δρομείς συμμετείχαν στον μαραθώνιο της Αθήνας.",
        "Η θερμοκρασία στην Κοζάνη έπεσε στους 3 βαθμούς τον Ιανουάριο.",
        "Μετά από 30 λεπτά οδήγησης φτάσαμε στην Καβάλα.",
        "Η σύμβαση 13579 υπογράφηκε στην Κόρινθο το 2024.",
        "Ο ναός του Αγίου Δημητρίου στη Θεσσαλονίκη δέχεται 500 επισκέπτες την ημέρα.",
        "Η πορεία στον πεζόδρομο της Ξάνθης κράτησε 2 ώρες.",
        "Εκδόθηκαν 11000 εισιτήρια για το φεστιβάλ στην Επίδαυρο.",
        "Το ξενοδοχείο στην Αλεξανδρούπολη έχει 80 δωμάτια.",
        "Η απόσταση από τη Λαμία μέχρι τα Τρίκαλα είναι 125 χιλιόμετρα.",
        "Στις 28 Οκτωβρίου 2025 έγινε παρέλαση στο κέντρο των Σερρών.",
        "Κόστισε 27000 ευρώ η ανακαίνιση του κτιρίου στο Ρέθυμνο.",
    )
    address_hits = [
        (text, match)
        for text in sentences
        for match in real_tier2.scan(text)
        if match.category == "address"
    ]
    assert address_hits == []


# --- T76 ---


def test_project_word_drops_person() -> None:
    # T76: a Presidio PERSON right after a project word ("Project", "έργο") is dropped so tier 3 can classify it as codename.
    for text, needle in (
        ("Summarise Project Bluefin", "Bluefin"),
        ("το έργο Ωκεανός", "Ωκεανός"),
    ):
        start = text.index(needle)
        fake = _FakeAnalyzer([_FakeResult("PERSON", start, start + len(needle), 0.85)])
        matches = Tier2(analyzer=fake).scan(text)
        assert [m for m in matches if m.category == "person_name"] == []


def test_person_without_project_word_kept() -> None:
    # T76: a Presidio PERSON not preceded by a project word is still kept as person_name.
    text = "Write to Maria Papadopoulou"
    start = text.index("Maria Papadopoulou")
    fake = _FakeAnalyzer([_FakeResult("PERSON", start, start + len("Maria Papadopoulou"), 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [
        Match("person_name", "Maria Papadopoulou", start, start + len("Maria Papadopoulou"))
    ]


# --- T76 fix round ---


def test_project_word_inside_person_span_dropped() -> None:
    # T76 fix round: a Presidio PERSON span starting with a project word ("Project Bluefin", "Codename Nightjar") is dropped.
    for text, span in (
        ("Summarise Project Bluefin", "Project Bluefin"),
        ("Codename Nightjar", "Codename Nightjar"),
    ):
        start = text.index(span)
        fake = _FakeAnalyzer([_FakeResult("PERSON", start, start + len(span), 0.85)])
        matches = Tier2(analyzer=fake).scan(text)
        assert [m for m in matches if m.category == "person_name"] == []


# --- T76 fix round 2 ---


def test_person_span_containing_project_word_dropped() -> None:
    # T76 fix round 2: a Presidio PERSON span containing a project word anywhere as a whole word is dropped.
    text = "Summarise Project Bluefin for the board"
    span = "Summarise Project Bluefin"
    start = text.index(span)
    fake = _FakeAnalyzer([_FakeResult("PERSON", start, start + len(span), 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert [m for m in matches if m.category == "person_name"] == []


def test_project_colon_name_dropped() -> None:
    # T76 fix round 2: "Project: Bluefin" drops PERSON whether Presidio tags the whole phrase or only "Bluefin".
    text = "Project: Bluefin"
    for span in ("Project: Bluefin", "Bluefin"):
        start = text.index(span)
        fake = _FakeAnalyzer([_FakeResult("PERSON", start, start + len(span), 0.85)])
        matches = Tier2(analyzer=fake).scan(text)
        assert [m for m in matches if m.category == "person_name"] == []


def test_project_word_inside_longer_word_kept() -> None:
    # T76 fix round 2: a project word inside a longer word ("Projectman Smith") is kept (whole word only).
    text = "Projectman Smith"
    fake = _FakeAnalyzer([_FakeResult("PERSON", 0, len(text), 0.85)])
    matches = Tier2(analyzer=fake).scan(text)
    assert matches == [Match("person_name", text, 0, len(text))]


