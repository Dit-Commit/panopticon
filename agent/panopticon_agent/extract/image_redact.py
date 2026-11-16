"""Redacted images: paint the matched words of an image black (T21, A85).

What it does, in the order the caller (T22, `/scan-file`) uses it:
1. ocr_words() runs tesseract on the image and gets every word with its box
   (left, top, width, height in pixels), from tesseract's TSV output.
2. words_text() joins the words into one text, with single spaces, and
   remembers where each word sits in that text. The caller runs dlp.scan() on
   this text, so a Match's start/end point into it.
3. redact_image() paints black every word whose place in the text overlaps a
   match, and returns the result as PNG bytes.
redact_image_matches() does the three steps in one call for `/scan-file` (T22a):
the matches must point into the OCR word text, not into the text file_text found.

T21 review fixes (T22a):
- A transparent image is laid onto white before painting. Dropping the alpha
  channel alone turns transparent pixels into their stored colour, usually black,
  so the whole picture went black.
- A word box with no area, or entirely outside the image, is skipped on its own;
  the other boxes are still painted. Boxes are clipped to the image, so huge
  numbers from tesseract never reach Pillow. If no box could be painted, the
  result is None: an unpainted copy must not pass as redacted.
- A row whose conf is "nan" or "inf" is not a word.

Why word boxes and not character boxes: tesseract's TSV gives boxes per word,
and a card number split over four words ("4111 1111 1111 1111") is covered by
painting the four words. Painting a whole word can hide a little more than
the match; that is the safe side.

Why it never raises and never logs content: it runs on a file the user is
uploading. A broken image must cost "no redacted image" (None), never the
request. Log lines carry only an exception class name or a return code, never
text, word boxes, file bytes or stderr (AGENTS.md: raw content never leaves
the machine).

Why Pillow is imported inside redact_image(): the rest of the agent (and this
module's OCR part) must load on a machine where Pillow is not installed; then
redact_image() returns None, like any other failure.
"""
import io
import logging
import math
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field

from panopticon_agent.dlp import Match
# The same OCR settings as file text extraction (T12), so the words found
# here are the words that were scanned there. Their sources are in files.py
# (OCR_SECONDS: architecture doc, 3 s per file; OCR_LANG: architecture doc,
# English + Greek, Greek data unverified on a given machine).
from panopticon_agent.extract.files import OCR_LANG, OCR_SECONDS

log = logging.getLogger(__name__)

# Card (T21): every painted box is grown by this many pixels on each side, so
# the edges of the letters (anti-aliasing, a box a pixel too tight) are covered.
PAD_PIXELS = 2

# Tesseract TSV columns (tesseract wiki "Command Line Usage", TSV output; the
# header line names them: level page_num block_num par_num line_num word_num
# left top width height conf text). Sure for tesseract 4 and 5, the order is
# taken from the header row anyway, so a reordering would still parse.
_TSV_FIELDS = ("left", "top", "width", "height", "conf", "text")


@dataclass(frozen=True)
class Word:
    """One word tesseract found: its text and its box in pixels."""

    # repr=False: the word may be part of a card number; keep it out of
    # repr() so it can't reach a log line or a traceback by accident.
    text: str = field(repr=False)
    left: int
    top: int
    width: int
    height: int


def ocr_words(data: bytes) -> list[Word] | None:
    """Words and their boxes from tesseract. None when tesseract is missing, fails or times out."""
    path = shutil.which("tesseract")
    if path is None:
        return None
    try:
        # "stdin stdout": read the image from standard input, write to standard
        # output (tesseract manual; same call as files.py, unverified on every
        # version). The last argument "tsv" is a config file shipped with
        # tesseract that switches the output to TSV with word boxes (tesseract
        # manual, "configfile"; sure for tesseract >= 3.05).
        done = subprocess.run(
            [path, "stdin", "stdout", "-l", OCR_LANG, "tsv"],
            input=data,
            capture_output=True,
            timeout=OCR_SECONDS,
        )
    except (OSError, subprocess.SubprocessError) as exc:  # TimeoutExpired is a SubprocessError
        log.debug("ocr words failed: error=%s", type(exc).__name__)
        return None
    if done.returncode != 0:
        # stderr is not logged: it could quote the input.
        log.debug("ocr words failed: returncode=%s", done.returncode)
        return None
    return _parse_tsv(done.stdout.decode("utf-8", errors="replace"))


def _parse_tsv(tsv: str) -> list[Word]:
    """Rows with conf >= 0 and non-empty text, as Words. Bad rows are skipped."""
    lines = tsv.splitlines()
    if not lines:
        return []
    header = lines[0].split("\t")
    if not all(name in header for name in _TSV_FIELDS):
        log.debug("ocr words failed: unexpected tsv header")
        return []
    col = {name: header.index(name) for name in _TSV_FIELDS}
    words: list[Word] = []
    for line in lines[1:]:
        cells = line.split("\t")
        # A row with empty text can come without its last tab; skip short rows.
        if len(cells) < len(header):
            continue
        text = cells[col["text"]].strip()
        try:
            # conf is -1 on rows that are not words (page, block, line);
            # tesseract 5 writes it as a decimal ("95.6"), hence float().
            conf = float(cells[col["conf"]])
            left = int(cells[col["left"]])
            top = int(cells[col["top"]])
            width = int(cells[col["width"]])
            height = int(cells[col["height"]])
        except ValueError:
            continue
        # nan and inf parse as floats but are not confidences (T21 review); nan < 0
        # is False, so without this check a nan row would pass.
        if not math.isfinite(conf) or conf < 0 or not text:
            continue
        words.append(Word(text, left, top, width, height))
    return words


def words_text(words: list[Word]) -> tuple[str, list[tuple[int, int]]]:
    """The words joined with single spaces, and each word's (start, end) in that text."""
    spans: list[tuple[int, int]] = []
    pos = 0
    for word in words:
        spans.append((pos, pos + len(word.text)))
        pos += len(word.text) + 1  # +1 for the space after it
    return " ".join(word.text for word in words), spans


def redact_image(data: bytes, words: list[Word], matches: list[Match]) -> bytes | None:
    """PNG of the image with every word that overlaps a match painted black.

    None when no word overlaps a match, or the image can't be opened or saved
    (or Pillow is not installed). Never raises.
    """
    _, spans = words_text(words)
    # Two half-open ranges [a, b) and [c, d) overlap when a < d and c < b.
    hit = [
        word
        for word, (start, end) in zip(words, spans)
        if any(start < m.end and m.start < end for m in matches)
    ]
    if not hit:
        return None
    try:
        from PIL import Image, ImageDraw  # lazy: see the module docstring

        with Image.open(io.BytesIO(data)) as opened:
            # RGB so that "black" means the same on every input (a palette or
            # greyscale image would read a colour differently). An image with
            # transparency (an alpha band, or a palette/"transparency" entry) is
            # first laid onto white: convert("RGB") alone keeps the colour stored
            # under a transparent pixel, often black (T21 review). Pillow docs,
            # Image.alpha_composite needs two RGBA images of one size; sure.
            if "A" in opened.getbands() or "transparency" in opened.info:
                rgba = opened.convert("RGBA")
                white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                img = Image.alpha_composite(white, rgba).convert("RGB")
            else:
                img = opened.convert("RGB")
        draw = ImageDraw.Draw(img)
        painted = 0
        for word in hit:
            box = _clipped_box(word, img.width, img.height)
            if box is None:
                continue  # no area, or outside the image: skip this word only
            try:
                draw.rectangle(box, fill=(0, 0, 0))
            except Exception as exc:  # one bad box must not cost the image (T21 review)
                log.debug("redact image: box skipped: error=%s", type(exc).__name__)
                continue
            painted += 1
        if painted == 0:
            return None  # nothing hidden: don't hand back a copy that looks redacted
        out = io.BytesIO()
        img.save(out, format="PNG")
        return out.getvalue()
    except Exception as exc:  # any failure (bad bytes, no Pillow, decompression bomb) -> None
        log.debug("redact image failed: error=%s", type(exc).__name__)
        return None


def _clipped_box(word: Word, img_width: int, img_height: int) -> tuple[int, int, int, int] | None:
    """The word's padded box (x0, y0, x1, y1), clipped to the image; None if it has
    no area or lies wholly outside.

    Pillow's rectangle includes both corner pixels (Pillow docs,
    ImageDraw.rectangle, "x1 >= x0 and y1 >= y0"), so the last pixel of the box
    is left + width - 1. Clipping here (not in Pillow) keeps huge numbers from a
    bad TSV row out of Pillow, and x1 < x0 (a negative width) out of it too, where
    it raised ValueError and cost the whole image (T21 review).
    """
    if word.width <= 0 or word.height <= 0:
        return None
    x0 = max(0, word.left - PAD_PIXELS)
    y0 = max(0, word.top - PAD_PIXELS)
    x1 = min(img_width - 1, word.left + word.width - 1 + PAD_PIXELS)
    y1 = min(img_height - 1, word.top + word.height - 1 + PAD_PIXELS)
    if x1 < x0 or y1 < y0:
        return None  # wholly outside the image
    return x0, y0, x1, y1


def redact_image_matches(data: bytes, find: Callable[[str], list[Match]]) -> bytes | None:
    """OCR the image, find matches in its word text, paint them (A85, T22a).

    find(text) returns the matches to paint (the caller's tier 1 + tier 2 and policy
    filter). None when tesseract is missing or fails, nothing matched, or painting
    failed. Never raises; nothing about the content is logged.
    """
    words = ocr_words(data)
    if not words:
        return None
    text, _ = words_text(words)
    try:
        matches = find(text)
    except Exception as exc:  # noqa: BLE001 - see docstring
        log.debug("redact image: find failed: error=%s", type(exc).__name__)
        return None
    if not matches:
        return None
    return redact_image(data, words, matches)
