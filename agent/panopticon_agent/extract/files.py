"""Text out of an uploaded file: the text that dlp.scan() reads (T12, A66).

What it does: file_text() looks at the first bytes of the file (its "magic
bytes") to decide what it is, then reads the text out of it:
- plain text, JSON, CSV: the bytes decoded as UTF-8;
- PDF: the text layer of every page, with pypdf;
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
over MAX_FILE_BYTES is refused before sniff() even looks at it (A74).

Why it never raises: it runs inside the proxy on a live request. A broken file
must cost one "not scanned" result, never the request. Content is never
logged (AGENTS.md: raw content never leaves the machine); the DEBUG log line
carries only the kind and the exception class name.
"""
import io
import logging
import re
import shutil
import subprocess
import time
import zipfile
from dataclasses import dataclass
from typing import Callable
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
# A74, from the architecture doc's "3 s per file": PDF text extraction stops
# between pages once this many seconds have passed. It cannot stop inside one
# page (a page that repeats a content stream; that needs a worker process,
# backlog). Read at call time, so tests can change it.
PDF_SECONDS = 3.0
# Ours (A74): PDF text longer than this many characters is not scanned.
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
    """The kind of file, from its first bytes only (never from its name)."""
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
            return FileText(data.decode("utf-8"), True, kind)
        if kind == "pdf":
            return _pdf(data)
        if kind in ("docx", "xlsx", "pptx"):
            return FileText(_office(data, kind), True, kind)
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


# --- PDF ---------------------------------------------------------------------


def _pdf(data: bytes) -> FileText:
    """Text layer of every page. No text at all -> not scanned (page OCR is B46).

    Bounded between pages (A74): past PDF_SECONDS or MAX_TEXT_CHARS the whole
    file is not scanned (never a partial result that would look clean), and
    the caller's fail_mode decides.
    """
    # Imported here so that the rest of the module works without pypdf.
    from pypdf import PdfReader

    # Limits we rely on in pypdf itself (read in pypdf 7.1.0 source,
    # pypdf/filters.py): each decompressed stream is capped at 75,000,000
    # bytes (ZLIB_MAX_OUTPUT_LENGTH, LZW_MAX_OUTPUT_LENGTH, ...). There is no
    # time limit inside pypdf, so ours (A74) is checked after each page; one
    # slow page still runs to its end (unverified how long that can be).
    # Anything pypdf raises (it has many exception classes) is caught as
    # Exception by file_text().
    # Module globals are read here, at call time, so monkeypatch works.
    seconds = PDF_SECONDS
    max_chars = MAX_TEXT_CHARS
    start = time.monotonic()
    reader = PdfReader(io.BytesIO(data))
    pages: list[str] = []
    chars = 0
    for page in reader.pages:
        page_text = page.extract_text() or ""
        # Same count as len("\n".join(pages)): one "\n" between pages.
        chars += len(page_text) + (1 if pages else 0)
        pages.append(page_text)
        if chars > max_chars:
            raise _NotScanned("pdf text too long")
        # ">=" so that PDF_SECONDS = 0 means "no time at all".
        if time.monotonic() - start >= seconds:
            raise _NotScanned("pdf too slow")
    text = "\n".join(pages)
    if not text.strip():
        return FileText("", False, "pdf")
    return FileText(text, True, "pdf")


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
