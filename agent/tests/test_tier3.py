"""T73: tier 3 GLiNER DLP detection (panopticon_agent.dlp.tier3).

The tests follow the T73 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A79, A113, A145, B99, T72.

All tests except ``test_tier3_real_model_finds_project`` use a fake GLiNER model
object exposing ``predict_entities(text, labels, threshold=...)``; the real-model
test skips unless ``gliner`` can be imported.
"""

import logging
from typing import Any

import pytest

from panopticon_agent.dlp import Match


class _FakeModel:
    """Minimal stand-in for GLiNER recording calls and returning preset spans."""

    def __init__(self, entities: list[dict[str, Any]] | None = None) -> None:
        self._entities = entities or []
        self.calls: list[tuple[str, list[str], float]] = []

    def predict_entities(
        self,
        text: str,
        labels: list[str],
        threshold: float = 0.5,
        **kwargs: object,
    ) -> list[dict[str, Any]]:
        self.calls.append((text, list(labels), threshold))
        return [dict(e) for e in self._entities]


# --- T73 ---


def test_tier3_maps_labels_to_categories() -> None:
    # T73: project name, internal codename and company name map to codename; password maps to api_key with exact offsets.
    from panopticon_agent.dlp.tier3 import Tier3

    text = "Project Bluefin codename Nightjar for Acme Corp uses secret123."
    spans = [
        ("Project Bluefin", "project name", 0.9),
        ("Nightjar", "internal codename", 0.85),
        ("Acme Corp", "company name", 0.8),
        ("secret123", "password", 0.95),
    ]
    fake = _FakeModel(
        [
            {
                "start": text.index(val),
                "end": text.index(val) + len(val),
                "text": val,
                "label": label,
                "score": score,
            }
            for val, label, score in spans
        ]
    )

    matches = Tier3(fake).scan(text)

    assert matches == [
        Match("codename", "Project Bluefin", text.index("Project Bluefin"), text.index("Project Bluefin") + len("Project Bluefin")),
        Match("codename", "Nightjar", text.index("Nightjar"), text.index("Nightjar") + len("Nightjar")),
        Match("codename", "Acme Corp", text.index("Acme Corp"), text.index("Acme Corp") + len("Acme Corp")),
        Match("api_key", "secret123", text.index("secret123"), text.index("secret123") + len("secret123")),
    ]
    for m in matches:
        assert text[m.start:m.end] == m.value


def test_tier3_drops_low_scores() -> None:
    # T73: spans below 0.7 are dropped while spans at 0.7 or above are kept.
    from panopticon_agent.dlp.tier3 import Tier3

    text = "Project Alpha and Project Bluefin"
    a_start = text.index("Project Alpha")
    b_start = text.index("Project Bluefin")
    fake = _FakeModel(
        [
            {
                "start": a_start,
                "end": a_start + len("Project Alpha"),
                "text": "Project Alpha",
                "label": "project name",
                "score": 0.69,
            },
            {
                "start": b_start,
                "end": b_start + len("Project Bluefin"),
                "text": "Project Bluefin",
                "label": "project name",
                "score": 0.7,
            },
        ]
    )

    matches = Tier3(fake).scan(text)

    assert matches == [
        Match("codename", "Project Bluefin", b_start, b_start + len("Project Bluefin")),
    ]


def test_tier3_never_person() -> None:
    # T73: "person" is never included in the labels passed to GLiNER.
    from panopticon_agent.dlp.tier3 import Tier3

    fake = _FakeModel()
    Tier3(fake).scan("Ask John Smith about Project Bluefin")

    assert len(fake.calls) >= 1
    passed_labels = [lbl.lower() for _, labels, _ in fake.calls for lbl in labels]
    assert "person" not in passed_labels


def test_tier3_not_ready_returns_empty(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # T73: when the model fails to load, ready is False, scan() returns [], and the exception class name is logged once.
    from panopticon_agent.dlp import tier3 as tier3_mod
    from panopticon_agent.dlp.tier3 import Tier3

    def _boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("secret model failure")

    patched = False
    try:
        import gliner
    except ImportError:
        pass
    else:
        monkeypatch.setattr(gliner.GLiNER, "from_pretrained", _boom)
        patched = True

    if hasattr(tier3_mod, "GLiNER"):
        monkeypatch.setattr(tier3_mod, "GLiNER", _boom)
        patched = True

    with caplog.at_level(logging.WARNING):
        t3 = Tier3()

    assert t3.ready is False
    assert t3.scan("Summarise Project Bluefin for the board") == []
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    msg = warnings[0].getMessage()
    if patched:
        assert "RuntimeError" in msg
    else:
        assert "ModuleNotFoundError" in msg or "ImportError" in msg
    assert "secret model failure" not in caplog.text


def test_tier3_error_in_scan_returns_empty(caplog: pytest.LogCaptureFixture) -> None:
    # T73: if predict_entities raises during scan(), [] is returned and no input text is logged.
    from panopticon_agent.dlp.tier3 import Tier3

    class _ErrorModel:
        def predict_entities(self, *args: object, **kwargs: object) -> list[dict[str, Any]]:
            raise RuntimeError("Project Bluefin secret")

    with caplog.at_level(logging.DEBUG):
        matches = Tier3(_ErrorModel()).scan("Summarise Project Bluefin secret")

    assert matches == []
    assert any("RuntimeError" in r.getMessage() for r in caplog.records)
    assert "Project Bluefin" not in caplog.text
    assert "secret" not in caplog.text


def test_tier3_long_text_chunked_offsets() -> None:
    # T73: a 3,000-character text is chunked and a match in the second chunk has offsets in the full text.
    from panopticon_agent.dlp.tier3 import Tier3

    needle = "Project Bluefin"
    prefix = "word " * 596
    text = prefix + needle + " here"
    assert len(text) == 3000

    class _ChunkRecordingModel:
        def __init__(self) -> None:
            self.chunks: list[str] = []

        def predict_entities(
            self,
            chunk: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, Any]]:
            self.chunks.append(chunk)
            pos = chunk.find(needle)
            if pos != -1:
                return [
                    {
                        "start": pos,
                        "end": pos + len(needle),
                        "text": needle,
                        "label": "project name",
                        "score": 0.9,
                    }
                ]
            return []

    fake = _ChunkRecordingModel()
    matches = Tier3(fake).scan(text)

    assert len(fake.chunks) >= 2
    expected_start = len(prefix)
    assert matches == [
        Match("codename", needle, expected_start, expected_start + len(needle)),
    ]
    assert text[matches[0].start:matches[0].end] == needle


def test_tier3_logs_no_text(caplog: pytest.LogCaptureFixture) -> None:
    # T73: scanning at DEBUG logs neither the input text nor any matched value.
    from panopticon_agent.dlp.tier3 import Tier3

    text = "Summarise Project Bluefin for Acme Corp with password huntertwo"
    spans = [
        ("Project Bluefin", "project name", 0.9),
        ("Acme Corp", "company name", 0.85),
        ("huntertwo", "password", 0.92),
    ]
    fake = _FakeModel(
        [
            {
                "start": text.index(val),
                "end": text.index(val) + len(val),
                "text": val,
                "label": label,
                "score": score,
            }
            for val, label, score in spans
        ]
    )

    with caplog.at_level(logging.DEBUG):
        matches = Tier3(fake).scan(text)

    assert len(matches) == 3
    for record in caplog.records:
        msg = record.getMessage()
        for forbidden in ("Summarise", "Project Bluefin", "Bluefin", "Acme Corp", "Acme", "huntertwo"):
            assert forbidden not in msg


def test_tier3_real_model_finds_project() -> None:
    # T73: real GLiNER model finds Project Bluefin and Ωκεανός as codename, and finds nothing in an ordinary prompt.
    pytest.importorskip("gliner")
    from panopticon_agent.dlp.tier3 import Tier3

    t3 = Tier3()
    assert t3.ready is True

    en_matches = t3.scan("Summarise Project Bluefin for the board")
    assert any(m.category == "codename" and "Bluefin" in m.value for m in en_matches)

    el_matches = t3.scan("Ετοίμασε αναφορά για το έργο Ωκεανός")
    assert any(m.category == "codename" and "Ωκεανός" in m.value for m in el_matches)

    assert t3.scan("What is the capital of France?") == []


# --- T73 fix round ---


def test_tier3_skips_placeholders() -> None:
    # T73 fix round: spans over [REDACTED:...] and [CODENAME_...] placeholders are dropped.
    from panopticon_agent.dlp.tier3 import Tier3

    text = "My password is [REDACTED:api_key_1] for [CODENAME_2] today."
    spans = [
        ("[REDACTED:api_key_1]", "password", 0.95),
        ("[CODENAME_2]", "project name", 0.9),
    ]
    fake = _FakeModel(
        [
            {
                "start": text.index(val),
                "end": text.index(val) + len(val),
                "text": val,
                "label": label,
                "score": score,
            }
            for val, label, score in spans
        ]
    )

    assert Tier3(fake).scan(text) == []


def test_tier3_reads_only_last_2000_chars() -> None:
    # T73 fix round: on a 5,000-character text, Tier3 scans only the last 2,000 chars and maps match offsets to the full text.
    from panopticon_agent.dlp.tier3 import Tier3

    needle = "Project Bluefin"
    head = "head " * 600
    tail = ("tail " * 396) + needle + " end."
    text = head + tail
    assert len(head) == 3000
    assert len(tail) == 2000
    assert len(text) == 5000

    class _RecordingModel:
        def __init__(self) -> None:
            self.chunks: list[str] = []

        def predict_entities(
            self,
            chunk: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, Any]]:
            self.chunks.append(chunk)
            pos = chunk.find(needle)
            if pos != -1:
                return [
                    {
                        "start": pos,
                        "end": pos + len(needle),
                        "text": needle,
                        "label": "project name",
                        "score": 0.9,
                    }
                ]
            return []

    fake = _RecordingModel()
    matches = Tier3(fake).scan(text)

    assert "".join(fake.chunks) == text[-2000:]
    expected_start = text.index(needle)
    assert matches == [
        Match("codename", needle, expected_start, expected_start + len(needle)),
    ]
    assert text[matches[0].start:matches[0].end] == needle


def test_tier3_long_word_chunk_capped() -> None:
    # T73 fix round: a 10,000-character unbroken word is passed to the model only in chunks of at most 2,000 characters.
    from panopticon_agent.dlp.tier3 import Tier3

    class _RecordingModel:
        def __init__(self) -> None:
            self.chunks: list[str] = []

        def predict_entities(
            self,
            chunk: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, Any]]:
            self.chunks.append(chunk)
            return []

    fake = _RecordingModel()
    Tier3(fake).scan("a" * 10_000)

    assert len(fake.chunks) >= 1
    assert all(1 <= len(chunk) <= 2000 for chunk in fake.chunks)


def test_tier3_inside_confidential_doc_kept() -> None:
    # T73 fix round: outside() ignores confidential_doc matches, so a tier-3 match inside a fingerprinted passage is kept.
    from panopticon_agent.dlp.tier3 import outside

    conf_doc = Match("confidential_doc", "Q4 Plan", 0, 500, label="Q4 Plan")
    t3_match = Match("codename", "Project Bluefin", 120, 135)

    assert outside([t3_match], [conf_doc]) == [t3_match]


def test_tier3_loggers_quiet_after_load(monkeypatch: pytest.MonkeyPatch) -> None:
    # T73 fix round: gliner and transformers loggers stay at WARNING or higher even if loading resets them to INFO.
    from panopticon_agent.dlp import tier3 as tier3_mod
    from panopticon_agent.dlp.tier3 import Tier3

    monkeypatch.setenv("TRANSFORMERS_VERBOSITY", "info")
    gliner_log = logging.getLogger("gliner")
    transformers_log = logging.getLogger("transformers")
    old_gliner = gliner_log.level
    old_transformers = transformers_log.level

    def fake_load() -> _FakeModel:
        gliner_log.setLevel(logging.INFO)
        transformers_log.setLevel(logging.INFO)
        return _FakeModel()

    monkeypatch.setattr(tier3_mod, "_load_model", fake_load)
    try:
        t3 = Tier3()
        assert t3.ready is True
        assert gliner_log.level >= logging.WARNING
        assert transformers_log.level >= logging.WARNING
    finally:
        gliner_log.setLevel(old_gliner)
        transformers_log.setLevel(old_transformers)


# --- T76 ---


def test_tier3_reads_head_and_tail() -> None:
    # T76: on a 5,000-character text, Tier3 scans the first 1,000 and last 1,000 chars and maps match offsets to the full text.
    from panopticon_agent.dlp.tier3 import Tier3

    head_needle = "Project Alpha"
    tail_needle = "Project Bluefin"
    head = ("head " * 20) + head_needle + " " + ("word " * 177) + " "
    middle = "midl " * 600
    tail = ("tail " * 180) + tail_needle + " " + ("endd " * 16) + "done"
    text = head + middle + tail
    assert len(head) == 1000
    assert len(middle) == 3000
    assert len(tail) == 1000
    assert len(text) == 5000

    class _RecordingModel:
        def __init__(self) -> None:
            self.chunks: list[str] = []

        def predict_entities(
            self,
            chunk: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, Any]]:
            self.chunks.append(chunk)
            entities: list[dict[str, Any]] = []
            for needle in (head_needle, tail_needle):
                pos = chunk.find(needle)
                if pos != -1:
                    entities.append(
                        {
                            "start": pos,
                            "end": pos + len(needle),
                            "text": needle,
                            "label": "project name",
                            "score": 0.9,
                        }
                    )
            return entities

    fake = _RecordingModel()
    matches = Tier3(fake).scan(text)

    assert "".join(fake.chunks) == text[:1000] + text[-1000:]
    head_start = text.index(head_needle)
    tail_start = text.index(tail_needle)
    assert matches == [
        Match("codename", head_needle, head_start, head_start + len(head_needle)),
        Match("codename", tail_needle, tail_start, tail_start + len(tail_needle)),
    ]
    for m in matches:
        assert text[m.start:m.end] == m.value


def test_tier3_short_text_whole() -> None:
    # T76: on a 1,500-character text (<= 2,000), Tier3 passes all of it to the model once.
    from panopticon_agent.dlp.tier3 import Tier3

    text = "word " * 300
    assert len(text) == 1500

    class _RecordingModel:
        def __init__(self) -> None:
            self.chunks: list[str] = []

        def predict_entities(
            self,
            chunk: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, Any]]:
            self.chunks.append(chunk)
            return []

    fake = _RecordingModel()
    Tier3(fake).scan(text)

    assert fake.chunks == [text]

