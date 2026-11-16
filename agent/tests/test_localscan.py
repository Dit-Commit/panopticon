"""T9: local scan API for the browser extension (panopticon_agent.localscan).

The tests follow the T9 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A46, A62, A67, A68.

All requests go directly through localscan.handle() with a fake file_text
returning an object with .text, .scanned and .kind (T12 is not merged yet).
No test starts serve_localscan() or opens a socket.
"""

import io
import json
import logging
from dataclasses import dataclass
from email.message import Message
from pathlib import Path

import pytest

from panopticon_agent import localscan

POLICY = json.loads(
    (Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json").read_text()
)

# In this example: dlp_categories = ["iban", "credit_card", "afm", "amka", "api_key"]
# ("email" is not in the policy).
ALLOWED_EXT_ID = "abcdefghijklmnopabcdefghijklmnop"
ALLOWED_ORIGIN = f"chrome-extension://{ALLOWED_EXT_ID}"


@dataclass(frozen=True)
class FakeFileText:
    text: str
    scanned: bool
    kind: str = "text"


def _unused_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
    raise AssertionError("file_text should not be called in this test")


def _lower_headers(headers: dict[str, str]) -> dict[str, str]:
    return {k.lower(): v for k, v in headers.items()}


def _call(
    method: str = "POST",
    path: str = "/scan",
    body: bytes = b"{}",
    *,
    origin: str | None = ALLOWED_ORIGIN,
    headers: dict[str, str] | None = None,
    policy: dict | None = POLICY,
    file_text=None,
) -> tuple[int, dict[str, str], bytes]:
    req_headers: dict[str, str] = {}
    if origin is not None:
        req_headers["Origin"] = origin
    if headers:
        req_headers.update(headers)
    return localscan.handle(
        method,
        path,
        req_headers,
        body,
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: policy,
        file_text=file_text or _unused_file_text,
    )


def test_scan_returns_counts_and_masked_text():
    body = json.dumps({"text": "pay 4111111111111111"}).encode("utf-8")
    status, _, resp_body = _call(
        "POST",
        "/scan",
        body,
        headers={"Content-Type": "application/json"},
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "masked_text": "pay [REDACTED:credit_card]",
    }


def test_scan_only_policy_categories():
    # "email" is detected by scan() but absent from the example policy's dlp_categories (A46).
    body = json.dumps({"text": "pay 4111111111111111 or mail jane.doe@example.com"}).encode("utf-8")
    status, _, resp_body = _call(
        "POST",
        "/scan",
        body,
        headers={"Content-Type": "application/json"},
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "masked_text": "pay [REDACTED:credit_card] or mail jane.doe@example.com",
    }


def test_scan_clean_text():
    body = json.dumps({"text": "hello"}).encode("utf-8")
    status, _, resp_body = _call(
        "POST",
        "/scan",
        body,
        headers={"Content-Type": "application/json"},
    )
    assert status == 200
    assert json.loads(resp_body) == {"matches": [], "masked_text": "hello"}


def test_origin_missing_refused():
    status, _, _ = _call("POST", "/scan", b'{"text": "hello"}', origin=None)
    assert status == 403


def test_origin_other_extension_refused():
    status, _, _ = _call(
        "POST",
        "/scan",
        b'{"text": "hello"}',
        origin="chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
    )
    assert status == 403


def test_origin_web_page_refused():
    status, _, _ = _call(
        "POST",
        "/scan",
        b'{"text": "hello"}',
        origin="https://chatgpt.com",
    )
    assert status == 403


def test_cors_header_echoes_allowed_origin():
    status, resp_headers, _ = _call("POST", "/scan", b'{"text": "hello"}')
    assert status == 200
    assert _lower_headers(resp_headers)["access-control-allow-origin"] == ALLOWED_ORIGIN


def test_preflight_allowed():
    status, resp_headers, _ = _call("OPTIONS", "/scan", b"")
    assert status == 204
    h = _lower_headers(resp_headers)
    assert h["access-control-allow-origin"] == ALLOWED_ORIGIN
    methods = {m.strip().upper() for m in h["access-control-allow-methods"].split(",")}
    assert "POST" in methods
    allow_headers = {hdr.strip().lower() for hdr in h["access-control-allow-headers"].split(",")}
    assert {"content-type", "x-file-name"} <= allow_headers


def test_bad_json_is_400_without_content():
    status, _, resp_body = _call("POST", "/scan", b'{"text": "4111111111111111')
    assert status == 400
    assert b"4111" not in resp_body
    assert "4111" not in resp_body.decode("utf-8")


def test_text_not_a_string_is_400():
    status, _, _ = _call("POST", "/scan", b'{"text": 5}')
    assert status == 400


def test_text_too_big_is_413():
    oversized = b'{"text": "' + (b"a" * localscan.MAX_TEXT_BYTES) + b'"}'
    status, _, _ = _call("POST", "/scan", oversized)
    assert status == 413


def test_unknown_path_is_404():
    status, _, _ = _call("POST", "/other", b'{"text": "hello"}')
    assert status == 404


def test_get_is_405():
    status, _, _ = _call("GET", "/scan", b"")
    assert status == 405


def test_no_policy_is_503():
    status, _, _ = _call("POST", "/scan", b'{"text": "hello"}', policy=None)
    assert status == 503


def test_scan_file_uses_file_text():
    raw = b"%PDF-1.4 fake"
    received: list[tuple[bytes, str | None]] = []

    def fake_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
        received.append((data, file_name))
        return FakeFileText(text="pay 4111111111111111", scanned=True, kind="pdf")

    status, _, resp_body = _call(
        "POST",
        "/scan-file",
        raw,
        headers={"X-File-Name": "a.pdf"},
        file_text=fake_file_text,
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "scanned": True,
    }
    assert received == [(raw, "a.pdf")]


def test_scan_file_not_scanned():
    def fake_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
        return FakeFileText(text="", scanned=False, kind="unknown")

    status, _, resp_body = _call(
        "POST",
        "/scan-file",
        b"\x00\x01\x02",
        file_text=fake_file_text,
    )
    assert status == 200
    assert json.loads(resp_body) == {"matches": [], "scanned": False}


def test_scan_file_too_big_is_413():
    called = False

    def fake_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
        nonlocal called
        called = True
        return FakeFileText(text="", scanned=False, kind="unknown")

    oversized = b"x" * (localscan.MAX_FILE_BYTES + 1)
    status, _, _ = _call("POST", "/scan-file", oversized, file_text=fake_file_text)
    assert status == 413
    assert not called


def test_nothing_logged_has_content(caplog: pytest.LogCaptureFixture):
    body = json.dumps({"text": "pay 4111111111111111"}).encode("utf-8")
    with caplog.at_level(logging.DEBUG):
        status, _, _ = _call(
            "POST",
            "/scan",
            body,
            headers={"Content-Type": "application/json"},
        )
    assert status == 200
    assert "4111" not in caplog.text
    assert all("4111" not in record.getMessage() for record in caplog.records)


def test_listens_on_loopback_8897():
    assert localscan.LOCALSCAN_HOST == "127.0.0.1"
    assert localscan.LOCALSCAN_PORT == 8897


# --- Fix round (T9 review and A76) ---


def test_read_body_negative_length():
    headers = Message()
    headers["Content-Length"] = "-5"
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b""), 100)


def test_read_body_non_numeric_length():
    headers = Message()
    headers["Content-Length"] = "abc"
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b""), 100)


def test_read_body_repeated_length():
    headers = Message()
    headers["Content-Length"] = "5"
    headers["Content-Length"] = "5"
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b"hello"), 100)


def test_read_body_chunked():
    headers = Message()
    headers["Transfer-Encoding"] = "chunked"
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b"0\r\n\r\n"), 100)


def test_read_body_truncated():
    headers = Message()
    headers["Content-Length"] = "10"
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b"abcd"), 100)


def test_read_body_missing_length_is_empty():
    headers = Message()
    assert localscan.read_body(headers, io.BytesIO(b""), 100) == b""


def test_read_body_over_limit_reads_limit_plus_one():
    headers = Message()
    headers["Content-Length"] = "100"
    data = localscan.read_body(headers, io.BytesIO(b"x" * 100), 10)
    assert data == b"x" * 11


def test_two_origin_headers_count_as_none():
    headers = Message()
    headers["Origin"] = "https://chatgpt.com"
    headers["Origin"] = ALLOWED_ORIGIN
    assert localscan.single_header(headers, "Origin") is None


def test_handler_timeout_is_ten_seconds():
    assert localscan.LocalScanHandler.timeout == 10


def test_errors_carry_cors_for_allowed_origin():
    bad_json_status, bad_json_headers, _ = _call("POST", "/scan", b"{bad")
    assert bad_json_status == 400
    assert _lower_headers(bad_json_headers)["access-control-allow-origin"] == ALLOWED_ORIGIN

    oversized = b"x" * (localscan.MAX_TEXT_BYTES + 1)
    too_big_status, too_big_headers, _ = _call("POST", "/scan", oversized)
    assert too_big_status == 413
    assert _lower_headers(too_big_headers)["access-control-allow-origin"] == ALLOWED_ORIGIN

    no_policy_status, no_policy_headers, _ = _call(
        "POST", "/scan", b'{"text": "hello"}', policy=None
    )
    assert no_policy_status == 503
    assert _lower_headers(no_policy_headers)["access-control-allow-origin"] == ALLOWED_ORIGIN


def test_forbidden_has_no_cors():
    status, resp_headers, _ = _call(
        "POST",
        "/scan",
        b'{"text": "hello"}',
        origin="chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
    )
    assert status == 403
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)
