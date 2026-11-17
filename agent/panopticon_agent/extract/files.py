"""Text out of an uploaded file: the text that dlp.scan() reads (T12, A66).

What it does: file_text() looks at the first bytes of the file (its "magic
bytes") to decide what it is, then reads the text out of it:
- plain text, JSON, CSV: the bytes decoded as UTF-8;
- PDF: the text layer of every page, with pypdf; pages with no text layer
  are rendered with pypdfium2 and OCR'd (T17, A81);
- DOCX / XLSX / PPTX: these are zip files of XML; the text elements are read
  with the standard library (zipfile + xml.etree);
- PNG / JPEG / WebP images: OCR through the `tesseract` command, only when it
  is installed.
Anything else, or anything that fails, comes back with scanned=False so the
caller can report "not scanned" instead of "clean".

Why magic bytes and not the file name: a name is chosen by the user and can
lie ("notes.txt" that is really a PDF). The architecture doc says the reader
is chosen by magic bytes, not by file extension.

Why the limits: an uploaded file is untrusted. A zip can declare a small size
and unpack to gigabytes (a "zip bomb"), and an XML file can define entities
that expand to gigabytes ("billion laughs"), and a small PDF can keep pypdf
busy for seconds (the T12 review timed a 78 KB PDF at 16 s). Every limit below
is checked before the expensive step, and reads are capped as well. A file
over MAX_FILE_BYTES is refused before sniff() even looks at it (A74), and
sniff() refuses one itself when called directly (T64, B56). Text of any kind
(plain, PDF, Office) longer than MAX_TEXT_CHARS is not scanned (T64, B56).

Why it never raises: it runs inside the proxy on a live request. A broken file
must cost one "not scanned" result, never the request. Content is never
logged (AGENTS.md: raw content never leaves the machine); the DEBUG log line
carries only the kind and the exception class name.

Why PDFs are read in a worker process (T17, A81, B53): pypdf has no time
limit of its own, and one page can keep it busy for seconds (a page whose
content repeats one stream). A check between pages can't stop that; only
killing the process that runs it can. So all PDF parsing, rendering and OCR
runs in a separate process that _run_in_worker() kills at its budget. The
"spawn" start method is used: it starts a fresh Python, so the worker does
not inherit the proxy's threads and sockets the way "fork" would.

What the T17 review added (A89):
- the worker silences the `pypdf` logger: pypdf's warnings about a broken
  file quote the raw PDF object, and in the worker nothing configures
  logging, so they would go to stderr (the terminal or the service log);
- the worker leads its own process group, and the whole group is killed,
  so a tesseract started from the worker can't outlive it;
- a page is never rendered bigger than MAX_RENDER_PIXELS: a page can claim
  any size, and at 200 dpi a large one would need gigabytes of memory;
- when the text pass has used up the whole OCR budget, no OCR worker is
  started at all.
"""
import io
import logging
import math
import multiprocessing
import os
import re
import signal
import shutil
import subprocess
import struct
import time
import zipfile
import zlib
from dataclasses import dataclass
from typing import Any, Callable
from xml.etree import ElementTree

log = logging.getLogger(__name__)

# T12 card / architecture doc: bigger uploads are not scanned at all
# (same 10 MB cap as request bodies in the proxy).
MAX_FILE_BYTES = 10 * 1024 * 1024
# Ours (T12 card, A75): the sum of the declared uncompressed sizes of ALL the
# zip's entries (not only the ones we read) may not go over this. Real
# Office files are far smaller; unverified for very large spreadsheets.
MAX_UNZIPPED_BYTES = 50 * 1024 * 1024
# Ours (T12 card): a zip with more entries than this is not opened further.
# Checked in _sniff_zip() (A74) and again in _office().
MAX_ZIP_ENTRIES = 2000
# A74, from the architecture doc's "3 s per file": the budget of a PDF that
# needs no OCR. Since T17 (A81, B53) it is a hard limit: the worker process
# that reads the PDF is killed when it runs out, even inside one page. Read
# at call time in this (the caller's) process, so tests can change it.
PDF_SECONDS = 3.0
# A81 / architecture doc ("10 OCR pages"): at most this many pages without a
# text layer are OCR'd; a PDF with more is not scanned (never a partial result).
PDF_OCR_PAGES = 10
# A81: the whole-file budget of a PDF that needs OCR (text pass included).
# The doc's 3 s fits only 1-2 OCR pages. Read at call time.
PDF_OCR_SECONDS = 10.0
# A81: resolution of the page image handed to OCR. 200 dpi is our choice in
# A81; tesseract's documentation recommends at least 300 dpi for best
# accuracy (unverified how much 200 dpi costs on real scans).
PDF_RENDER_DPI = 200
# A89 (T17 review): a rendered page has at most this many pixels; a bigger
# page is rendered below PDF_RENDER_DPI. 25 million is a 5000 x 5000 image,
# or an A4 page at about 500 dpi, so a normal page at 200 dpi (A4: about
# 1650 x 2340, computed from 595 x 842 pt) is never scaled down. Grayscale
# is one byte per pixel, so about 25 MB of memory. The figure is A89's
# choice, not a measured limit.
MAX_RENDER_PIXELS = 25_000_000
# Ours (A74): text longer than this many characters is not scanned. PDF
# since A74; plain text and Office files too since T64 (B56).
# About 2 MB of text, far more than a normal document; a bound on memory and
# on the DLP scan that follows, not a measured figure. Read at call time.
MAX_TEXT_CHARS = 2_000_000
# Architecture doc ("10 OCR pages and 3 s per file").
OCR_SECONDS = 3.0
# Architecture doc: English + Greek. Unverified that the Greek ("ell")
# language data is installed on a given machine; tesseract then fails and
# the image is reported as not scanned.
OCR_LANG = "eng+ell"

# OOXML namespaces, from ECMA-376 (the Office Open XML standard). Sure.
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_S_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

# The part that marks each Office format (ECMA-376 default part names). Sure
# for files saved by Office and LibreOffice; a file could rename them through
# [Content_Types].xml, which we don't follow (unverified how common that is).
_OFFICE_MARKERS = (
    ("word/document.xml", "docx"),
    ("xl/workbook.xml", "xlsx"),
    ("ppt/presentation.xml", "pptx"),
)

# Slide and sheet parts: ppt/slides/slide1.xml, xl/worksheets/sheet1.xml, ...
_SLIDE_RE = re.compile(r"^ppt/slides/slide(\d+)\.xml$")
_SHEET_RE = re.compile(r"^xl/worksheets/sheet(\d+)\.xml$")


@dataclass(frozen=True)
class FileText:
    text: str
    scanned: bool  # False: nothing could be read (too big, broken, unknown, no OCR)
    kind: str  # "text", "pdf", "docx", "xlsx", "pptx", "image", "unknown"


class _NotScanned(Exception):
    """Raised inside this module when a limit is hit; file_text() catches it."""


def sniff(data: bytes) -> str:
    """The kind of file, from its first bytes only (never from its name).

    A file over MAX_FILE_BYTES is "unknown" (T64, B56): file_text() refuses it
    first, but a direct caller would otherwise have it decoded whole as UTF-8 or
    its zip directory parsed.
    """
    if len(data) > MAX_FILE_BYTES:
        return "unknown"
    # File signatures: PDF 1.7 spec (ISO 32000) "%PDF-"; PNG spec; JPEG SOI
    # marker FF D8 FF; WebP is a RIFF container with "WEBP" at offset 8;
    # zip local file header "PK\x03\x04" (PKWARE APPNOTE). Sure.
    if data.startswith(b"%PDF"):
        return "pdf"
    if data.startswith(b"PK\x03\x04"):
        return _sniff_zip(data)
    if data.startswith(b"\x89PNG") or data.startswith(b"\xff\xd8\xff"):
        return "image"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image"
    # Text: valid UTF-8 and no NUL byte (binary formats are full of NULs;
    # real text never has one).
    if b"\x00" in data:
        return "unknown"
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return "unknown"
    return "text"


def _sniff_zip(data: bytes) -> str:
    # Only the central directory (the zip's table of contents) is read here,
    # never an entry's content.
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            infos = zf.infolist()
    except Exception:  # broken zip: zipfile raises BadZipFile and others
        return "unknown"
    # A74: past MAX_ZIP_ENTRIES we stop and call it unknown, before building
    # the name set. zipfile has already parsed the central directory by now
    # (it does so on open); that is bounded by MAX_FILE_BYTES, which
    # file_text() checks first.
    if len(infos) > MAX_ZIP_ENTRIES:
        return "unknown"
    names = {info.filename for info in infos}
    for marker, kind in _OFFICE_MARKERS:
        if marker in names:
            return kind
    return "unknown"


def file_text(
    data: bytes,
    file_name: str | None = None,
    *,
    ocr: Callable[[bytes], str | None] | None = None,
) -> FileText:
    """Read the text out of a file. Never raises.

    file_name is accepted for the caller's convenience but is not used to
    choose the reader: magic bytes only. ocr defaults to the tesseract command.
    """
    kind = "unknown"
    try:
        if len(data) > MAX_FILE_BYTES:
            # Too big to scan at all. Refused before sniff(), which would
            # decode the whole file as UTF-8 or parse a zip's central
            # directory (A74, T12 review); the kind stays "unknown".
            return FileText("", False, kind)
        kind = sniff(data)
        if kind == "text":
            return _within_text_limit(data.decode("utf-8"), kind)
        if kind == "pdf":
            return _pdf(data, ocr or _tesseract)
        if kind in ("docx", "xlsx", "pptx"):
            return _within_text_limit(_office(data, kind), kind)
        if kind == "image":
            text = (ocr or _tesseract)(data)
            if text is None:
                return FileText("", False, kind)
            return FileText(text, True, kind)
        return FileText("", False, kind)
    except Exception as exc:  # never raise: one broken file costs "not scanned"
        # Kind and exception class only: an exception message can quote content.
        log.debug("file not scanned: kind=%s error=%s", kind, type(exc).__name__)
        return FileText("", False, kind)


def _within_text_limit(text: str, kind: str) -> FileText:
    """FileText of `text`, or _NotScanned past MAX_TEXT_CHARS (T64, B56; as PDFs, A74).

    MAX_TEXT_CHARS is read here, at call time, so tests can change it.
    """
    if len(text) > MAX_TEXT_CHARS:
        raise _NotScanned("text too long")
    return FileText(text, True, kind)


# --- PDF ---------------------------------------------------------------------


def _pdf(data: bytes, ocr: Callable[[bytes], str | None]) -> FileText:
    """Text of a PDF: the text layer, plus OCR of pages that have none (A81).

    Runs in this process, but every step that parses the file runs in a
    worker process (_run_in_worker), in two passes:
    1. the text layer of every page, within PDF_SECONDS (A74);
    2. only if some pages have no text: those pages rendered and OCR'd, so
       that the whole file stays within PDF_OCR_SECONDS (A81).
    A text-only PDF therefore never gets the longer OCR budget. Two workers
    instead of one: each pass gets its own plain budget, and the second is
    only started when needed. Any limit hit -> _NotScanned (file_text()
    turns it into scanned False): never a partial result that looks clean.

    ocr must be a module-level function: it is pickled into the worker.
    """
    # Module globals are read here, at call time and in this process, so
    # monkeypatch works (the spawned worker imports a fresh copy of the
    # module and would not see a patched value).
    start = time.monotonic()
    max_chars = MAX_TEXT_CHARS
    pages: list[str] = _run_in_worker(_pdf_text_pages, (data, max_chars), PDF_SECONDS)

    # Pages whose text layer is empty or only whitespace: scanned pages.
    blank = [i for i, text in enumerate(pages) if not text.strip()]
    if blank:
        # Whatever is left of the OCR budget after the text pass.
        left = PDF_OCR_SECONDS - (time.monotonic() - start)
        if left <= 0:
            # A89 (T17 review): the text pass used the whole budget, so the
            # OCR could not finish anyway. Starting a worker would only cost
            # a new Python process (spawn) to be killed at once.
            raise _NotScanned("pdf ocr budget spent")
        ocr_texts: list[str] = _run_in_worker(
            _pdf_ocr_pages,
            (data, blank, ocr, PDF_OCR_PAGES, PDF_RENDER_DPI, MAX_RENDER_PIXELS),
            left,
        )
        for i, text in zip(blank, ocr_texts):
            pages[i] = text

    text = "\n".join(pages)
    # Checked again here: OCR text counts too.
    if len(text) > max_chars:
        raise _NotScanned("pdf text too long")
    if not text.strip():
        return FileText("", False, "pdf")
    return FileText(text, True, "pdf")


def _pdf_text_pages(data: bytes, max_chars: int) -> list[str]:
    """Worker pass 1: the pypdf text layer of every page, "" for a page with none.

    Runs in the worker process. The time limit is the worker's kill, not a
    check here.
    """
    # Imported here so that the rest of the module works without pypdf.
    from pypdf import PdfReader

    # Limits we rely on in pypdf itself (read in pypdf 7.1.0 source,
    # pypdf/filters.py): each decompressed stream is capped at 75,000,000
    # bytes (ZLIB_MAX_OUTPUT_LENGTH, LZW_MAX_OUTPUT_LENGTH, ...). There is no
    # time limit inside pypdf; that is why this runs in a killable worker.
    reader = PdfReader(io.BytesIO(data))
    pages: list[str] = []
    chars = 0
    for page in reader.pages:
        page_text = page.extract_text() or ""
        # Same count as len("\n".join(pages)): one "\n" between pages.
        chars += len(page_text) + (1 if pages else 0)
        pages.append(page_text)
        # Stop early on memory, not only at the end (A74).
        if chars > max_chars:
            raise _NotScanned("pdf text too long")
    return pages


def _pdf_ocr_pages(
    data: bytes,
    page_indexes: list[int],
    ocr: Callable[[bytes], str | None],
    max_pages: int,
    dpi: int,
    max_pixels: int,
) -> list[str]:
    """Worker pass 2: render each listed page to PNG and OCR it, in page order.

    Runs in the worker process. At most max_pages pages are OCR'd; if more
    are listed, the ones OCR'd are dropped and the file is not scanned (A81:
    "stopping early -> scanned False"). ocr returning None (no tesseract, or
    it failed) also means not scanned: a scanned page we couldn't read
    must not look clean. A page is rendered at `dpi`, or lower when that
    would give more than max_pixels pixels (A89).
    """
    # Imported here so that the rest of the module works without pypdfium2.
    import pypdfium2

    texts: list[str] = []
    doc = pypdfium2.PdfDocument(data)
    try:
        for i in page_indexes[:max_pages]:
            page = doc[i]
            width_pt, height_pt = page.get_size()
            scale = _render_scale(width_pt, height_pt, dpi, max_pixels)
            # grayscale=True: one byte per pixel ("L"), checked with
            # pypdfium2 5.15.2 (bitmap.mode == "L", n_channels == 1).
            bitmap = page.render(scale=scale, grayscale=True)
            png = _gray_png(bytes(bitmap.buffer), bitmap.width, bitmap.height, bitmap.stride)
            text = ocr(png)
            if text is None:
                raise _NotScanned("pdf page ocr unavailable")
            texts.append(text)
    finally:
        doc.close()
    if len(page_indexes) > max_pages:
        raise _NotScanned("pdf too many ocr pages")
    return texts


def _render_scale(width_pt: float, height_pt: float, dpi: int, max_pixels: int) -> float:
    """Pixels per PDF unit for one page: dpi / 72, lowered to fit max_pixels (A89)."""
    # PDF user space is 1/72 inch per unit by default (ISO 32000-1, 8.3.2.3),
    # so dpi / 72 pixels per unit gives `dpi`. A page with its own /UserUnit
    # comes out at a different resolution (pypdfium2 render() docstring:
    # "usually 1/72in"); unverified how common that is.
    scale = dpi / 72

    # The bitmap size pypdfium2 will use: it rounds each side up, read in
    # pypdfium2 5.15.2 source (_helpers/page.py, render():
    # math.ceil(get_width() * scale)). Sure for that version.
    def pixels(s: float) -> int:
        return math.ceil(width_pt * s) * math.ceil(height_pt * s)

    if pixels(scale) <= max_pixels:
        return scale  # the normal case: the page fits at `dpi`
    # Too big: the scale that gives exactly max_pixels in area ...
    scale = math.sqrt(max_pixels / (width_pt * height_pt))
    # ... and a little less while rounding up still pushes it over (each side
    # can gain up to one pixel). Ends: at a tiny scale each side is 1 pixel.
    while pixels(scale) > max_pixels:
        scale *= 0.99
    return scale


def _gray_png(pixels: bytes, width: int, height: int, stride: int) -> bytes:
    """An 8-bit grayscale PNG from raw rows, with the standard library only.

    Written here rather than with Pillow so that T17 adds one dependency
    (pypdfium2, A79), not two. Layout from the PNG spec (W3C PNG, 2nd ed.):
    signature; IHDR (width, height, bit depth 8, colour type 0 = greyscale,
    compression 0, filter 0, interlace 0); IDAT = zlib data of every row
    prefixed with filter byte 0 ("None"); IEND. Each chunk is length,
    type, data, CRC-32 of type + data. Sure.
    """

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    # A bitmap row can be padded to `stride` bytes; only `width` are pixels.
    rows = b"".join(
        b"\x00" + pixels[y * stride : y * stride + width] for y in range(height)
    )
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


# --- Worker process ----------------------------------------------------------


def _run_in_worker(fn: Callable[..., Any], args: tuple[Any, ...], seconds: float) -> Any:
    """fn(*args) in a separate process, killed after `seconds` (A81, B53).

    Returns fn's result. Raises _NotScanned when the worker runs out of
    time, dies, or fn raises. fn and args must be picklable (fn defined at
    module level), because "spawn" starts a fresh interpreter and sends
    them to it.

    Nothing from the worker's exception goes into the _NotScanned message
    or the log: only its class name is logged, at DEBUG, since a message
    can quote the file's content.
    """
    # "spawn": a fresh interpreter (Python docs, multiprocessing "Contexts
    # and start methods"). Sure. Not "fork": the caller has threads (the
    # proxy), and forking a threaded process is unsafe (same docs).
    ctx = multiprocessing.get_context("spawn")
    # One-way pipe: the worker sends exactly one (ok, value) message.
    receiver, sender = ctx.Pipe(duplex=False)
    # daemon=True: if this process exits, the worker is terminated too
    # (Python docs, Process.daemon). Sure.
    proc = ctx.Process(target=_worker_main, args=(sender, fn, args), daemon=True)
    proc.start()
    # Our copy of the sending end is closed, so that recv() sees EOF if the
    # worker dies without sending (Python docs, Connection.recv: EOFError
    # when there is nothing left and the other end was closed). Sure.
    sender.close()
    try:
        # poll(timeout) waits until there is data or the time is up (Python
        # docs, Connection.poll). Negative budgets are treated as zero.
        if not receiver.poll(max(seconds, 0.0)):
            raise _NotScanned("worker timed out")
        ok, value = receiver.recv()
    except EOFError:
        # The worker died without a result (crash, killed by the OS).
        raise _NotScanned("worker died") from None
    finally:
        # First the worker's whole process group (A89, T17 review): that is
        # the worker and anything it started, such as tesseract. Killing
        # only the worker would leave its children running on their own.
        # Done every time, not only on timeout: after a crash or a normal
        # end it removes children left behind, and otherwise finds nothing.
        # Done before is_alive() below, which reaps the worker: until then
        # its pid can't be reused, so the group id is still ours.
        _kill_group(proc.pid)
        # Then the worker itself if still running (it may have been killed
        # before it made its own group), and always join so no zombie
        # process is left. kill() is SIGKILL on POSIX (Python docs,
        # Process.kill). Sure.
        if proc.is_alive():
            proc.kill()
        proc.join()
        receiver.close()
    if not ok:
        log.debug("worker failed: error=%s", value)
        raise _NotScanned("worker failed")
    return value


def _kill_group(pid: int | None) -> None:
    """SIGKILL the process group the worker leads (A89). POSIX only."""
    # os.killpg / signal.SIGKILL exist on POSIX only (Python docs, os.killpg:
    # "Availability: Unix"). Windows support comes after the pitch (A79), so
    # there the worker alone is killed, as before. Sure.
    if pid is None or not hasattr(os, "killpg"):
        return
    try:
        # The group id is the worker's pid, because the worker called
        # setpgrp() (POSIX: a new group takes its leader's pid). Sure.
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # ProcessLookupError: no such group, i.e. the worker hasn't made it
        # yet (killed while still starting) or the group is already empty.
        # PermissionError: macOS reports EPERM for a group whose only member
        # is a zombie (checked on this Mac with fork + setpgrp + exit, then
        # killpg before waitpid; unverified on Linux).
        # Either way nothing of ours is left running in that group.
        pass


def _worker_main(sender: Any, fn: Callable[..., Any], args: tuple[Any, ...]) -> None:
    """Runs in the worker: call fn, send (True, result) or (False, class name)."""
    # A89 (T17 review): the worker leads a new process group, so that
    # _kill_group() can kill it together with every process it starts
    # (children join their parent's group unless they ask otherwise; POSIX
    # setpgid). Done before fn, so no child can start outside the group.
    # POSIX only (Python docs, os.setpgrp: "Availability: Unix"). Sure.
    if hasattr(os, "setpgrp"):
        os.setpgrp()
    # A89 (T17 review): pypdf reports problems in a broken PDF as WARNING log
    # lines that quote the raw PDF object (seen in the review: a /Resources
    # string printed in full). Nothing configures logging in this fresh
    # process, so Python's last-resort handler would print them to stderr.
    # CRITICAL keeps them out; pypdf's loggers are all under "pypdf"
    # (pypdf 7.1.0: every logger_warning / logger_error call passes
    # source=__name__, and the two module loggers use __name__ too; checked
    # with grep). Sure for that version.
    logging.getLogger("pypdf").setLevel(logging.CRITICAL)
    try:
        result = fn(*args)
    except BaseException as exc:  # everything, so no traceback (with content) hits stderr
        # The class name only: the exception's message can quote content.
        sender.send((False, type(exc).__name__))
    else:
        sender.send((True, result))
    finally:
        sender.close()


# --- Office (zip of XML) -----------------------------------------------------


def _office(data: bytes, kind: str) -> str:
    """Text of a DOCX / XLSX / PPTX. Raises _NotScanned when a limit is hit."""
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        infos = zf.infolist()
        # Limits from the central directory, before any entry is unpacked.
        if len(infos) > MAX_ZIP_ENTRIES:
            raise _NotScanned("too many entries")
        # All entries are counted, not only the ones we read: a zip that claims
        # to hold more than this is not a normal Office file.
        if sum(info.file_size for info in infos) > MAX_UNZIPPED_BYTES:
            raise _NotScanned("too big unzipped")
        reader = _ZipReader(zf)
        names = [info.filename for info in infos]
        if kind == "docx":
            root = reader.xml("word/document.xml")
            return "\n".join(_texts(root, f"{{{_W_NS}}}t"))
        if kind == "pptx":
            parts: list[str] = []
            for name in _numbered(names, _SLIDE_RE):
                parts.extend(_texts(reader.xml(name), f"{{{_A_NS}}}t"))
            return "\n".join(parts)
        return _xlsx(reader, names)


class _ZipReader:
    """Reads zip entries with a running byte budget.

    The declared sizes were checked already, but they are written by whoever
    made the zip and can lie. So every read is capped too: each entry is read
    with at most (budget left + 1) bytes, and going over the budget stops.
    """

    def __init__(self, zf: zipfile.ZipFile) -> None:
        self._zf = zf
        self._left = MAX_UNZIPPED_BYTES

    def read(self, name: str) -> bytes:
        with self._zf.open(name) as f:
            raw = f.read(self._left + 1)
        if len(raw) > self._left:
            raise _NotScanned("too big unzipped")
        self._left -= len(raw)
        return raw

    def xml(self, name: str) -> ElementTree.Element:
        return _parse_xml(self.read(name))


def _parse_xml(raw: bytes) -> ElementTree.Element:
    # Any DOCTYPE is refused before parsing. That is the simplest guard
    # against entity expansion ("billion laughs"): entities can only be
    # defined inside a DOCTYPE, and Office never writes one in these parts
    # (ECMA-376; sure for Office and LibreOffice output). The check covers
    # UTF-8 and UTF-16 encodings, the two an XML parser must accept.
    for marker in (
        b"<!DOCTYPE",
        "<!DOCTYPE".encode("utf-16-le"),
        "<!DOCTYPE".encode("utf-16-be"),
    ):
        if marker in raw:
            raise _NotScanned("doctype")
    return ElementTree.fromstring(raw)


def _texts(root: ElementTree.Element, tag: str) -> list[str]:
    """The text of every element with this tag, in document order."""
    return [el.text for el in root.iter(tag) if el.text]


def _numbered(names: list[str], pattern: re.Pattern[str]) -> list[str]:
    """Names matching pattern, in the order of their number (slide2 before slide10)."""
    found = [(int(m.group(1)), n) for n in names if (m := pattern.match(n))]
    return [n for _, n in sorted(found)]


def _xlsx(reader: _ZipReader, names: list[str]) -> str:
    """Shared strings, then every sheet's own values (numbers, inline strings)."""
    parts: list[str] = []
    if "xl/sharedStrings.xml" in names:
        parts.extend(_texts(reader.xml("xl/sharedStrings.xml"), f"{{{_S_NS}}}t"))
    for name in _numbered(names, _SHEET_RE):
        root = reader.xml(name)
        for cell in root.iter(f"{{{_S_NS}}}c"):
            # t="s": the value is an index into the shared strings, which
            # were read above; the index itself is not text.
            if cell.get("t") == "s":
                continue
            parts.extend(_texts(cell, f"{{{_S_NS}}}v"))
            # t="inlineStr": the text sits in <is><t>…</t></is> in the cell.
            parts.extend(_texts(cell, f"{{{_S_NS}}}t"))
    return "\n".join(parts)


# --- Images ------------------------------------------------------------------


def _tesseract(data: bytes) -> str | None:
    """OCR with the tesseract command. None when it is missing, fails or times out."""
    path = shutil.which("tesseract")
    if path is None:
        return None
    try:
        # "stdin stdout": tesseract reads the image from standard input and
        # writes the text to standard output (tesseract manual, "stdin" and
        # "stdout" as file names; unverified on every version). Nothing is
        # written to disk.
        done = subprocess.run(
            [path, "stdin", "stdout", "-l", OCR_LANG],
            input=data,
            capture_output=True,
            timeout=OCR_SECONDS,
        )
    except (OSError, subprocess.SubprocessError) as exc:  # TimeoutExpired is a SubprocessError
        log.debug("ocr failed: error=%s", type(exc).__name__)
        return None
    if done.returncode != 0:
        # stderr is not logged: it could quote the input.
        log.debug("ocr failed: returncode=%s", done.returncode)
        return None
    return done.stdout.decode("utf-8", errors="replace")
