"""T12: extracting text from uploaded files (panopticon_agent/extract/files.py, A66).

The tests follow the T12 card in docs/TASKS.md, one test per row of its test list.
All fixtures (PDF, Office zips, zip-bomb, XML entity bomb, PNG magic bytes) are built
in-memory in this file; no binary fixture files are stored in the repository and the
real tesseract binary is never invoked.

All test values are published examples (Visa 4111111111111111, Greek IBAN GR16...).
"""
import io
import logging
import os
from pathlib import Path
import shutil
import signal
import struct
import subprocess
import sys
import time
from typing import Any
import zipfile

import pytest

from panopticon_agent.extract import files
from panopticon_agent.extract.files import (
    MAX_FILE_BYTES,
    MAX_UNZIPPED_BYTES,
    MAX_ZIP_ENTRIES,
    OCR_SECONDS,
    FileText,
    file_text,
    sniff,
)

_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
_S_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

# Minimal PNG magic header (file signature + IHDR chunk start)
_PNG_BYTES = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"


def _make_pdf(text: str) -> bytes:
    """Build a minimal valid 1-page PDF with a Helvetica text stream."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n"
        ),
        (
            b"4 0 obj\n<< /Length "
            + str(len(stream)).encode("ascii")
            + b" >>\nstream\n"
            + stream
            + b"\nendstream\nendobj\n"
        ),
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)
    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(buf)


def _make_pdf_pages(pages: list[str]) -> bytes:
    """Build a minimal valid multi-page PDF with Helvetica text streams."""
    objs: list[bytes] = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"",  # placeholder for /Pages once page object numbers are known
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    kids: list[str] = []
    for text in pages:
        page_num = len(objs) + 1
        stream_num = page_num + 1
        kids.append(f"{page_num} 0 R")
        stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
        objs.append(
            f"{page_num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Contents {stream_num} 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n".encode(
                "ascii"
            )
        )
        objs.append(
            f"{stream_num} 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii")
            + stream
            + b"\nendstream\nendobj\n"
        )
    kids_str = " ".join(kids)
    objs[1] = (
        f"2 0 obj\n<< /Type /Pages /Kids [{kids_str}] /Count {len(pages)} >>\nendobj\n".encode(
            "ascii"
        )
    )
    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)
    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(buf)


def _make_zip(
    entries: dict[str, bytes],
    *,
    compression: int = zipfile.ZIP_STORED,
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=compression) as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return buf.getvalue()


def _make_docx_runs(runs: list[str]) -> bytes:
    w_runs = "".join(f"<w:r><w:t>{r}</w:t></w:r>" for r in runs)
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<w:document xmlns:w="{_W_NS}">'
        f"<w:body><w:p>{w_runs}</w:p></w:body>"
        "</w:document>"
    ).encode("utf-8")
    return _make_zip({"word/document.xml": doc_xml})


def _make_xlsx(shared_strings: list[str], numeric_cells: list[str]) -> bytes:
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<workbook xmlns="{_S_NS}">'
        '<sheets><sheet name="Sheet1" sheetId="1"/></sheets>'
        "</workbook>"
    ).encode("utf-8")
    si_xml = "".join(f"<si><t>{s}</t></si>" for s in shared_strings)
    sst_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<sst xmlns="{_S_NS}" count="{len(shared_strings)}" uniqueCount="{len(shared_strings)}">'
        f"{si_xml}</sst>"
    ).encode("utf-8")
    cells_xml = "".join(
        f'<c r="A{i + 1}" t="s"><v>{i}</v></c>' for i in range(len(shared_strings))
    ) + "".join(
        f'<c r="B{i + 1}"><v>{val}</v></c>' for i, val in enumerate(numeric_cells)
    )
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<worksheet xmlns="{_S_NS}">'
        f"<sheetData><row r=\"1\">{cells_xml}</row></sheetData>"
        "</worksheet>"
    ).encode("utf-8")
    return _make_zip(
        {
            "xl/workbook.xml": workbook_xml,
            "xl/sharedStrings.xml": sst_xml,
            "xl/worksheets/sheet1.xml": sheet_xml,
        }
    )


def _make_pptx(texts: list[str]) -> bytes:
    pres_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<p:presentation xmlns:p="{_P_NS}"/>'
    ).encode("utf-8")
    a_runs = "".join(f"<a:p><a:r><a:t>{t}</a:t></a:r></a:p>" for t in texts)
    slide_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<p:sld xmlns:p="{_P_NS}" xmlns:a="{_A_NS}">'
        "<p:cSld><p:spTree><p:sp><p:txBody>"
        f"{a_runs}"
        "</p:txBody></p:sp></p:spTree></p:cSld>"
        "</p:sld>"
    ).encode("utf-8")
    return _make_zip(
        {
            "ppt/presentation.xml": pres_xml,
            "ppt/slides/slide1.xml": slide_xml,
        }
    )


def test_plain_text() -> None:
    assert file_text(b"card 4111111111111111") == FileText(
        "card 4111111111111111", True, "text"
    )


def test_json_and_csv_are_text() -> None:
    json_raw = '{"card": "4111111111111111"}'
    csv_raw = "name,card\nAlice,4111111111111111\n"
    assert file_text(json_raw.encode("utf-8"), file_name="data.json") == FileText(
        json_raw, True, "text"
    )
    assert file_text(csv_raw.encode("utf-8"), file_name="data.csv") == FileText(
        csv_raw, True, "text"
    )


def test_kind_from_bytes_not_name() -> None:
    pdf = _make_pdf("IBAN GR16 0110 1250 0000 0001 2300 695")
    res = file_text(pdf, file_name="notes.txt")
    assert res.kind == "pdf"


def test_pdf_text_layer() -> None:
    pdf = _make_pdf("IBAN GR16 0110 1250 0000 0001 2300 695")
    res = file_text(pdf)
    assert res.scanned is True
    assert res.kind == "pdf"
    assert "GR16" in res.text


def test_broken_pdf_not_scanned() -> None:
    res = file_text(b"%PDF-1.4 garbage")
    assert res.scanned is False
    assert res.kind == "pdf"


def test_docx_text() -> None:
    data = _make_docx_runs(["first run", "4111111111111111"])
    res = file_text(data)
    assert res.scanned is True
    assert res.kind == "docx"
    assert "first run" in res.text
    assert "4111111111111111" in res.text


def test_xlsx_text_and_numbers() -> None:
    data = _make_xlsx(shared_strings=["card"], numeric_cells=["4111111111111111"])
    res = file_text(data)
    assert res.scanned is True
    assert res.kind == "xlsx"
    assert "card" in res.text
    assert "4111111111111111" in res.text


def test_pptx_text() -> None:
    data = _make_pptx(["slide card 4111111111111111"])
    res = file_text(data)
    assert res.scanned is True
    assert res.kind == "pptx"
    assert "4111111111111111" in res.text


def test_other_zip_not_scanned() -> None:
    data = _make_zip({"a.txt": b"4111111111111111"})
    res = file_text(data)
    assert res.scanned is False
    assert res.kind == "unknown"


def test_zip_too_big_unzipped_not_scanned() -> None:
    half_plus = (MAX_UNZIPPED_BYTES // 2) + 1024
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<w:document xmlns:w="{_W_NS}">'
        "<w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body>"
        "</w:document>"
    ).encode("utf-8")
    data = _make_zip(
        {
            "word/document.xml": doc_xml,
            "word/zeros1.bin": b"\x00" * half_plus,
            "word/zeros2.bin": b"\x00" * half_plus,
        },
        compression=zipfile.ZIP_DEFLATED,
    )
    t0 = time.monotonic()
    res = file_text(data)
    elapsed = time.monotonic() - t0
    assert res.scanned is False
    assert elapsed < 2.0


def test_zip_too_many_entries_not_scanned() -> None:
    entries: dict[str, bytes] = {
        "word/document.xml": (
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<w:document xmlns:w="{_W_NS}">'
            "<w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body>"
            "</w:document>"
        ).encode("utf-8"),
    }
    for i in range(MAX_ZIP_ENTRIES):
        entries[f"word/e_{i}.txt"] = b""
    data = _make_zip(entries)
    res = file_text(data)
    assert res.scanned is False


def test_xml_entity_bomb_not_scanned() -> None:
    bomb_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<!DOCTYPE lolz [\n"
        '  <!ENTITY lol "lol">\n'
        '  <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">\n'
        '  <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">\n'
        '  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">\n'
        '  <!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">\n'
        '  <!ENTITY lol5 "&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;">\n'
        '  <!ENTITY lol6 "&lol5;&lol5;&lol5;&lol5;&lol5;&lol5;&lol5;&lol5;&lol5;&lol5;">\n'
        '  <!ENTITY lol7 "&lol6;&lol6;&lol6;&lol6;&lol6;&lol6;&lol6;&lol6;&lol6;&lol6;">\n'
        '  <!ENTITY lol8 "&lol7;&lol7;&lol7;&lol7;&lol7;&lol7;&lol7;&lol7;&lol7;&lol7;">\n'
        '  <!ENTITY lol9 "&lol8;&lol8;&lol8;&lol8;&lol8;&lol8;&lol8;&lol8;&lol8;&lol8;">\n'
        "]>\n"
        f'<w:document xmlns:w="{_W_NS}">'
        "<w:body><w:p><w:r><w:t>&lol9;</w:t></w:r></w:p></w:body>"
        "</w:document>"
    ).encode("utf-8")
    data = _make_zip({"word/document.xml": bomb_xml})
    t0 = time.monotonic()
    res = file_text(data)
    elapsed = time.monotonic() - t0
    assert res.scanned is False
    assert elapsed < 2.0


def test_image_with_ocr() -> None:
    res = file_text(_PNG_BYTES, ocr=lambda _data: "card 4111111111111111")
    assert res.scanned is True
    assert res.kind == "image"
    assert res.text == "card 4111111111111111"


def test_image_ocr_unavailable() -> None:
    res = file_text(_PNG_BYTES, ocr=lambda _data: None)
    assert res.scanned is False
    assert res.kind == "image"


def test_default_ocr_missing_command(monkeypatch: pytest.MonkeyPatch) -> None:
    def _missing(*args: object, **kwargs: object) -> object:
        raise FileNotFoundError("tesseract")

    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    monkeypatch.setattr(subprocess, "run", _missing)
    res = file_text(_PNG_BYTES)
    assert res.scanned is False
    assert res.kind == "image"


def test_default_ocr_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    def _timeout(*args: object, **kwargs: object) -> object:
        raise subprocess.TimeoutExpired(cmd="tesseract", timeout=OCR_SECONDS)

    monkeypatch.setattr(shutil, "which", lambda _cmd: "/usr/bin/tesseract")
    monkeypatch.setattr(subprocess, "run", _timeout)
    res = file_text(_PNG_BYTES)
    assert res.scanned is False
    assert res.kind == "image"


def test_too_big_not_scanned() -> None:
    res = file_text(b"a" * (MAX_FILE_BYTES + 1))
    assert res.scanned is False


def test_binary_unknown() -> None:
    res = file_text(b"\x00\x01\x02")
    assert res.scanned is False
    assert res.kind == "unknown"


def test_nothing_logged_has_content(caplog: pytest.LogCaptureFixture) -> None:
    data = _make_docx_runs(["card 4111111111111111"])
    with caplog.at_level(logging.DEBUG):
        res = file_text(data)
    assert res.scanned is True
    assert "4111" not in caplog.text
    for record in caplog.records:
        assert "4111" not in record.getMessage()


def test_pdf_time_budget_not_scanned(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(files, "PDF_SECONDS", 0.0)
    pdf = _make_pdf_pages(["page 1 card 4111111111111111", "page 2 text", "page 3 text"])
    res = file_text(pdf)
    assert res.scanned is False
    assert res.kind == "pdf"


def test_pdf_text_cap_not_scanned(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(files, "MAX_TEXT_CHARS", 10)
    pdf = _make_pdf("card 4111111111111111")
    res = file_text(pdf)
    assert res.scanned is False
    assert res.kind == "pdf"


def test_too_big_file_is_not_sniffed(monkeypatch: pytest.MonkeyPatch) -> None:
    called = False

    def _boom(_data: bytes) -> str:
        nonlocal called
        called = True
        raise RuntimeError("sniff must not be called")

    monkeypatch.setattr(files, "sniff", _boom)
    res = file_text(b"a" * (MAX_FILE_BYTES + 1))
    assert not called
    assert res.scanned is False


def test_sniff_zip_entry_cap() -> None:
    entries: dict[str, bytes] = {
        "word/document.xml": (
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<w:document xmlns:w="{_W_NS}">'
            "<w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body>"
            "</w:document>"
        ).encode("utf-8"),
    }
    for i in range(MAX_ZIP_ENTRIES):
        entries[f"word/e_{i}.txt"] = b""
    data = _make_zip(entries)
    assert sniff(data) == "unknown"


# --- T17: OCR of scanned PDF pages, and a hard PDF timeout (A81, B53) --------

_OCR_LOG_ENV = "_PANOPTICON_TEST_OCR_LOG"


def _make_image_only_pdf(pages: int = 1) -> bytes:
    """Build a valid PDF with image-only pages and no text layer."""
    from PIL import Image

    buf = io.BytesIO()
    imgs = [Image.new("RGB", (200, 100), color="white") for _ in range(pages)]
    imgs[0].save(buf, format="PDF", save_all=True, append_images=imgs[1:])
    return buf.getvalue()


def _make_repeated_stream_pdf(repeat: int = 200, ops_per_stream: int = 1000) -> bytes:
    """Build a 1-page PDF whose /Contents repeats one stream object `repeat` times."""
    chunk = b"BT /F1 12 Tf 72 720 Td (a) Tj ET\n" * ops_per_stream
    refs = " ".join(["4 0 R"] * repeat)
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Contents ["
            + refs.encode("ascii")
            + b"] /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n"
        ),
        (
            b"4 0 obj\n<< /Length "
            + str(len(chunk)).encode("ascii")
            + b" >>\nstream\n"
            + chunk
            + b"\nendstream\nendobj\n"
        ),
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)
    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(buf)


def _ocr_card_on_png(data: bytes) -> str:
    if not data.startswith(b"\x89PNG"):
        return "not-png"
    return "card 4111111111111111"


def _ocr_record_call(data: bytes) -> str:
    log_path = os.environ.get(_OCR_LOG_ENV)
    if log_path:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write("1\n")
    return "ocr text"


def _ocr_none_record_call(data: bytes) -> None:
    log_path = os.environ.get(_OCR_LOG_ENV)
    if log_path:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write("1\n")
    return None


def _worker_sleep(seconds: float) -> str:
    time.sleep(seconds)
    return "done"


def _worker_ok() -> str:
    return "ok"


def _worker_boom() -> str:
    raise RuntimeError("secret 4111111111111111")


def test_scanned_pdf_page_is_ocred() -> None:
    pdf = _make_image_only_pdf(1)
    res = file_text(pdf, ocr=_ocr_card_on_png)
    assert res.scanned is True
    assert res.kind == "pdf"
    assert "4111111111111111" in res.text


def test_text_pages_are_not_ocred(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    log_path = tmp_path / "ocr_calls.txt"
    monkeypatch.setenv(_OCR_LOG_ENV, str(log_path))
    pdf = _make_pdf("card 4111111111111111")
    res = file_text(pdf, ocr=_ocr_record_call)
    assert res.scanned is True
    assert "4111111111111111" in res.text
    assert not log_path.exists()


def test_ocr_page_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    log_path = tmp_path / "ocr_calls.txt"
    monkeypatch.setenv(_OCR_LOG_ENV, str(log_path))
    pdf = _make_image_only_pdf(12)
    res = file_text(pdf, ocr=_ocr_record_call)
    calls = log_path.read_text(encoding="utf-8").splitlines() if log_path.exists() else []
    assert len(calls) == 10
    assert res.scanned is False
    assert res.kind == "pdf"


def test_no_ocr_available_pdf_not_scanned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    log_path = tmp_path / "ocr_calls.txt"
    monkeypatch.setenv(_OCR_LOG_ENV, str(log_path))
    pdf = _make_image_only_pdf(1)
    res = file_text(pdf, ocr=_ocr_none_record_call)
    calls = log_path.read_text(encoding="utf-8").splitlines() if log_path.exists() else []
    assert len(calls) >= 1
    assert res.scanned is False
    assert res.kind == "pdf"


def test_worker_timeout_kills() -> None:
    t0 = time.monotonic()
    with pytest.raises(files._NotScanned):
        files._run_in_worker(_worker_sleep, (5.0,), 0.5)
    assert time.monotonic() - t0 < 2.0


def test_worker_returns_result() -> None:
    assert files._run_in_worker(_worker_ok, (), 2.0) == "ok"


def test_worker_crash_not_scanned() -> None:
    with pytest.raises(files._NotScanned) as exc_info:
        files._run_in_worker(_worker_boom, (), 2.0)
    assert "4111" not in str(exc_info.value)
    assert "secret" not in str(exc_info.value)


def test_heavy_single_page_pdf_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(files, "PDF_SECONDS", 0.5)
    pdf = _make_repeated_stream_pdf(repeat=200)
    t0 = time.monotonic()
    res = file_text(pdf)
    elapsed = time.monotonic() - t0
    assert res.scanned is False
    assert res.kind == "pdf"
    assert elapsed < 3.0


# --- T17 fix round (A89) -----------------------------------------------------

_CHILD_PID_ENV = "_PANOPTICON_TEST_CHILD_PID"
_PNG_SIZE_ENV = "_PANOPTICON_TEST_PNG_SIZE"


def _make_pdf_with_bad_resources(resources_text: str) -> bytes:
    """Build a minimal 1-page PDF whose /Resources is a string (triggers pypdf warning)."""
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources (" + resources_text.encode("latin-1") + b") >>\nendobj\n"
        ),
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)
    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(buf)


def _ocr_spawn_child(_data: bytes) -> str:
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"])
    pid_path = os.environ.get(_CHILD_PID_ENV)
    if pid_path:
        Path(pid_path).write_text(str(proc.pid), encoding="utf-8")
    proc.wait()
    return "ocr"


def _ocr_record_png_size(data: bytes) -> str:
    assert data.startswith(b"\x89PNG\r\n\x1a\n")
    assert data[12:16] == b"IHDR"
    w, h = struct.unpack(">II", data[16:24])
    size_path = os.environ.get(_PNG_SIZE_ENV)
    if size_path:
        Path(size_path).write_text(f"{w},{h}", encoding="utf-8")
    return "card 4111111111111111"


def test_worker_does_not_print_pdf_content(
    capfd: pytest.CaptureFixture[str],
) -> None:
    pdf = _make_pdf_with_bad_resources("SECRET_4111111111111111")
    file_text(pdf, ocr=_ocr_card_on_png)
    captured = capfd.readouterr()
    assert "SECRET" not in captured.out
    assert "SECRET" not in captured.err


def test_timeout_kills_worker_children(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid_path = tmp_path / "child.pid"
    monkeypatch.setenv(_CHILD_PID_ENV, str(pid_path))
    monkeypatch.setattr(files, "PDF_OCR_SECONDS", 2.0)
    pdf = _make_image_only_pdf(1)
    res = file_text(pdf, ocr=_ocr_spawn_child)
    assert res.scanned is False
    assert pid_path.exists()
    pid = int(pid_path.read_text(encoding="utf-8").strip())
    try:
        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            pytest.fail(f"child process {pid} still alive after 1 s")
    finally:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def test_huge_page_render_is_capped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from PIL import Image

    max_pixels = files.MAX_RENDER_PIXELS
    size_path = tmp_path / "png_size.txt"
    monkeypatch.setenv(_PNG_SIZE_ENV, str(size_path))
    buf = io.BytesIO()
    # 100 px at 0.5 dpi = 200 in * 72 pt/in = 14400 x 14400 pt without a huge image buffer
    Image.new("RGB", (100, 100), color="white").save(buf, format="PDF", resolution=0.5)
    res = file_text(buf.getvalue(), ocr=_ocr_record_png_size)
    assert res.scanned is True
    assert size_path.exists()
    w, h = (int(x) for x in size_path.read_text(encoding="utf-8").split(","))
    assert w > 0 and h > 0
    assert w * h <= max_pixels


def test_no_ocr_worker_when_budget_spent(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = 0
    orig_run_in_worker = files._run_in_worker

    def _counting_worker(
        fn: Any, args: tuple[Any, ...], seconds: float
    ) -> Any:
        nonlocal calls
        calls += 1
        return orig_run_in_worker(fn, args, seconds)

    monkeypatch.setattr(files, "PDF_OCR_SECONDS", 0.0)
    monkeypatch.setattr(files, "_run_in_worker", _counting_worker)
    pdf = _make_image_only_pdf(1)
    res = file_text(pdf, ocr=_ocr_card_on_png)
    assert calls == 1
    assert res.scanned is False
    assert res.kind == "pdf"


# --- T64 ---


def test_text_file_char_limit() -> None:
    # B56: a text file past MAX_TEXT_CHARS returns scanned False.
    size = 3 * 1024 * 1024
    assert size > files.MAX_TEXT_CHARS
    res = file_text(b"a" * size)
    assert res.scanned is False


def test_sniff_size_guard() -> None:
    # B56: a direct sniff() call past MAX_FILE_BYTES is refused as "unknown".
    size = 20 * 1024 * 1024
    assert size > MAX_FILE_BYTES
    assert sniff(b"a" * size) == "unknown"
