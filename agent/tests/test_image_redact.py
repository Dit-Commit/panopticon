"""T21: redacted images from OCR word boxes (panopticon_agent/extract/image_redact.py).

The tests follow the T21 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A62, A79, A85.

Images are created in memory with Pillow, and tesseract calls are monkeypatched
with shutil.which / subprocess.run so tesseract is never executed. All test values
are published test numbers or made up.
"""

import io
import shutil
import subprocess

import pytest
from PIL import Image

from panopticon_agent.dlp import Match
from panopticon_agent.extract.image_redact import (
    Word,
    ocr_words,
    redact_image,
    words_text,
)


def _white_png(width: int = 200, height: int = 50) -> bytes:
    img = Image.new("RGB", (width, height), color=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_words_text_offsets() -> None:
    words = [
        Word("card", 10, 10, 40, 20),
        Word("4111111111111111", 60, 10, 100, 20),
    ]
    text, spans = words_text(words)
    assert text == "card 4111111111111111"
    assert spans == [(0, 4), (5, 21)]


def test_redact_paints_matched_word_black() -> None:
    data = _white_png(200, 50)
    words = [Word("4111111111111111", 60, 10, 100, 20)]
    matches = [Match("credit_card", "4111111111111111", 0, 16)]

    out = redact_image(data, words, matches)
    assert out is not None

    img = Image.open(io.BytesIO(out))
    assert img.format == "PNG"
    rgb = img.convert("RGB")
    for x in range(60, 160):
        for y in range(10, 30):
            assert rgb.getpixel((x, y)) == (0, 0, 0)
    assert rgb.getpixel((5, 5)) == (255, 255, 255)


def test_redact_card_split_over_words() -> None:
    data = _white_png(200, 50)
    words = [
        Word("4111", 10, 10, 30, 20),
        Word("1111", 50, 10, 30, 20),
        Word("1111", 90, 10, 30, 20),
        Word("1111", 130, 10, 30, 20),
    ]
    matches = [Match("credit_card", "4111111111111111", 0, 19)]

    out = redact_image(data, words, matches)
    assert out is not None

    img = Image.open(io.BytesIO(out))
    assert img.format == "PNG"
    rgb = img.convert("RGB")
    for word in words:
        for x in range(word.left, word.left + word.width):
            for y in range(word.top, word.top + word.height):
                assert rgb.getpixel((x, y)) == (0, 0, 0)
    assert rgb.getpixel((5, 5)) == (255, 255, 255)


def test_redact_nothing_matched_returns_none() -> None:
    data = _white_png(200, 50)
    words = [Word("hello", 10, 10, 40, 20)]
    matches = [Match("credit_card", "4111111111111111", 10, 26)]

    assert redact_image(data, words, matches) is None


def test_redact_bad_image_returns_none() -> None:
    words = [Word("4111111111111111", 10, 10, 80, 20)]
    matches = [Match("credit_card", "4111111111111111", 0, 16)]

    assert redact_image(b"not an image", words, matches) is None


def test_ocr_words_parses_tsv(monkeypatch: pytest.MonkeyPatch) -> None:
    tsv = "\n".join(
        [
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
            "4\t1\t1\t1\t1\t0\t10\t20\t170\t15\t-1\tignored",
            "5\t1\t1\t1\t1\t1\t10\t20\t40\t15\t95\tcard",
            "5\t1\t1\t1\t1\t2\t60\t20\t120\t15\t92\t4111111111111111",
        ]
    )

    def _fake_run(cmd: list[str], *args: object, **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout=tsv.encode("utf-8"),
            stderr=b"",
        )

    monkeypatch.setattr(shutil, "which", lambda _cmd: "/usr/bin/tesseract")
    monkeypatch.setattr(subprocess, "run", _fake_run)

    words = ocr_words(_white_png())
    assert words == [
        Word("card", 10, 20, 40, 15),
        Word("4111111111111111", 60, 20, 120, 15),
    ]


def test_ocr_words_missing_tesseract(monkeypatch: pytest.MonkeyPatch) -> None:
    def _missing(*args: object, **kwargs: object) -> object:
        raise FileNotFoundError("tesseract")

    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    monkeypatch.setattr(subprocess, "run", _missing)

    assert ocr_words(_white_png()) is None


def test_ocr_words_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    def _timeout(*args: object, **kwargs: object) -> object:
        raise subprocess.TimeoutExpired(cmd="tesseract", timeout=3)

    monkeypatch.setattr(shutil, "which", lambda _cmd: "/usr/bin/tesseract")
    monkeypatch.setattr(subprocess, "run", _timeout)

    assert ocr_words(_white_png()) is None


# --- T22a: T21 review leftovers ----------------------------------------------


def test_transparent_image_background_white() -> None:
    img = Image.new("RGBA", (200, 50), color=(0, 0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, format="PNG")

    words = [Word("4111111111111111", 60, 10, 100, 20)]
    matches = [Match("credit_card", "4111111111111111", 0, 16)]

    out = redact_image(buf.getvalue(), words, matches)
    assert out is not None

    out_img = Image.open(io.BytesIO(out)).convert("RGB")
    assert out_img.getpixel((5, 5)) == (255, 255, 255)
    assert out_img.getpixel((100, 20)) == (0, 0, 0)


def test_bad_word_box_skipped() -> None:
    data = _white_png(200, 50)
    words = [
        Word("4111111111111111", 60, 10, 100, 20),
        Word("4111111111111111", 10, 10, -50, 20),
    ]
    matches = [
        Match("credit_card", "4111111111111111", 0, 16),
        Match("credit_card", "4111111111111111", 17, 33),
    ]

    out = redact_image(data, words, matches)
    assert out is not None

    out_img = Image.open(io.BytesIO(out))
    assert out_img.format == "PNG"
    rgb = out_img.convert("RGB")
    for x in range(60, 160):
        for y in range(10, 30):
            assert rgb.getpixel((x, y)) == (0, 0, 0)
    assert rgb.getpixel((5, 5)) == (255, 255, 255)


def test_nan_confidence_row_dropped(monkeypatch: pytest.MonkeyPatch) -> None:
    tsv = "\n".join(
        [
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
            "5\t1\t1\t1\t1\t1\t10\t20\t40\t15\tnan\tghost",
            "5\t1\t1\t1\t1\t2\t60\t20\t120\t15\t92\t4111111111111111",
        ]
    )

    def _fake_run(cmd: list[str], *args: object, **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout=tsv.encode("utf-8"),
            stderr=b"",
        )

    monkeypatch.setattr(shutil, "which", lambda _cmd: "/usr/bin/tesseract")
    monkeypatch.setattr(subprocess, "run", _fake_run)

    words = ocr_words(_white_png())
    assert words == [Word("4111111111111111", 60, 20, 120, 15)]

