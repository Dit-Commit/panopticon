"""T12: extracting text from uploaded files (panopticon_agent/extract/files.py, A66).

The tests follow the T12 card in docs/TASKS.md, one test per row of its test list.
All fixtures (PDF, Office zips, zip-bomb, XML entity bomb, PNG magic bytes) are built
in-memory in this file; no binary fixture files are stored in the repository and the
real tesseract binary is never invoked.

All test values are published examples (Visa 4111111111111111, Greek IBAN GR16...).
"""
import io
import logging
import shutil
import subprocess
import time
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
