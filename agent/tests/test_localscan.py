"""T9: local scan API for the browser extension (panopticon_agent.localscan).

The tests follow the T9 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A46, A62, A67, A68.

All requests go directly through localscan.handle() with a fake file_text
returning an object with .text, .scanned and .kind (T12 is not merged yet).
No test starts serve_localscan() or opens a socket.
"""

import base64
import io
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from email.message import Message
from pathlib import Path

import pytest

from panopticon_agent import localscan
from panopticon_agent.__main__ import parse_args
from panopticon_agent.dlp import Match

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
        "masked_text": "pay [REDACTED:credit_card_1]",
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
        "masked_text": "pay [REDACTED:credit_card_1] or mail jane.doe@example.com",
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


# --- T22a: tier 2, redacted images, and T9 review leftovers -------------------


class _FakeTier2:
    """Fake Tier2 exposing .ready and .scan() without loading Presidio."""

    def __init__(
        self,
        finder: Callable[[str], list[Match]] | None = None,
        *,
        ready: bool = True,
    ) -> None:
        self.ready = ready
        self._finder = finder

    def scan(self, text: str) -> list[Match]:
        if self._finder is None:
            return []
        return self._finder(text)


def test_scan_includes_tier2():
    policy = {**POLICY, "dlp_categories": [*POLICY["dlp_categories"], "phone"]}
    phone = "+1 212 555 0100"

    def find_phone(text: str) -> list[Match]:
        idx = text.find(phone)
        if idx == -1:
            return []
        return [Match("phone", phone, idx, idx + len(phone))]

    body = json.dumps({"text": f"Call {phone}"}).encode("utf-8")
    status, _, resp_body = localscan.handle(
        "POST",
        "/scan",
        {"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json"},
        body,
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: policy,
        file_text=_unused_file_text,
        tier2=_FakeTier2(find_phone),
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "phone", "count": 1}],
        "masked_text": "Call [REDACTED:phone_1]",
    }


def test_scan_file_image_returns_redacted_image():
    fake_png = b"\x89PNG\r\n\x1a\nredacted-png"

    def fake_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
        return FakeFileText(text="pay 4111111111111111", scanned=True, kind="image")

    def fake_redact_image(*_args: object, **_kwargs: object) -> bytes:
        return fake_png

    status, _, resp_body = localscan.handle(
        "POST",
        "/scan-file",
        {"Origin": ALLOWED_ORIGIN, "X-File-Name": "card.png"},
        b"\x89PNG\r\n\x1a\nraw-input",
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=fake_file_text,
        redact_image_fn=fake_redact_image,
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "scanned": True,
        "redacted_image": base64.b64encode(fake_png).decode("ascii"),
    }


def test_scan_file_image_without_matches_has_null_image():
    def fake_file_text(data: bytes, file_name: str | None = None) -> FakeFileText:
        return FakeFileText(text="nothing sensitive here", scanned=True, kind="image")

    def fake_redact_image(*_args: object, **_kwargs: object) -> bytes:
        return b"\x89PNG\r\n\x1a\nshould-not-be-used"

    status, _, resp_body = localscan.handle(
        "POST",
        "/scan-file",
        {"Origin": ALLOWED_ORIGIN, "X-File-Name": "clean.png"},
        b"\x89PNG\r\n\x1a\nraw-input",
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=fake_file_text,
        redact_image_fn=fake_redact_image,
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [],
        "scanned": True,
        "redacted_image": None,
    }


def test_huge_content_length_is_400():
    headers = Message()
    headers["Content-Length"] = "1" * 5000
    with pytest.raises(localscan.BadRequest):
        localscan.read_body(headers, io.BytesIO(b""), 100)


class _TrackingBytesIO(io.BytesIO):
    """BytesIO that records .read() calls and its cursor position before close()."""

    def __init__(self, initial_bytes: bytes) -> None:
        super().__init__(initial_bytes)
        self.read_calls: list[int] = []
        self.pos_at_close: int | None = None

    def read(self, size: int | None = -1) -> bytes:
        self.read_calls.append(-1 if size is None else size)
        return super().read(size)

    def close(self) -> None:
        if not self.closed:
            self.pos_at_close = self.tell()
        super().close()


class _FakeSocket:
    """In-memory socket stand-in for testing LocalScanHandler without networking."""

    def __init__(self, raw_request: bytes) -> None:
        self.rfile = _TrackingBytesIO(raw_request)
        self.wbuf = bytearray()

    def makefile(self, mode: str, *_args: object, **_kwargs: object) -> _TrackingBytesIO:
        return self.rfile

    def sendall(self, data: bytes) -> None:
        self.wbuf.extend(data)

    def setsockopt(self, *_args: object) -> None:
        pass

    def settimeout(self, *_args: object) -> None:
        pass

    def close(self) -> None:
        pass


def test_refused_origin_reads_no_body():
    body = b"0123456789"
    head = (
        b"POST /scan HTTP/1.0\r\n"
        b"Host: 127.0.0.1:8897\r\n"
        b"Origin: https://evil.example\r\n"
        b"Content-Length: 10\r\n"
        b"\r\n"
    )
    sock = _FakeSocket(head + body)
    handler_cls = type(
        "RefusedOriginHandler",
        (localscan.LocalScanHandler,),
        {
            "extension_ids": frozenset({ALLOWED_EXT_ID}),
            "get_policy": staticmethod(lambda: POLICY),
            "file_text": staticmethod(_unused_file_text),
        },
    )
    handler_cls(sock, ("127.0.0.1", 12345), None)  # type: ignore[arg-type]

    response_text = bytes(sock.wbuf).decode("utf-8")
    assert response_text.startswith("HTTP/1.0 403 ")
    assert sock.rfile.read_calls == []
    assert sock.rfile.pos_at_close == len(head)


# --- T22a fix round: tier-2 bad offsets (A93) --------------------------------


def test_scan_tier2_bad_offsets_ignored():
    policy = {**POLICY, "dlp_categories": [*POLICY["dlp_categories"], "person_name"]}
    tier2 = _FakeTier2(
        lambda _t: [
            Match("person_name", "a", -5, 2),
            Match("person_name", "b", 0, 10_000),
            Match("person_name", "c", 3, 3),
        ]
    )
    body = json.dumps({"text": "Hello world"}).encode("utf-8")
    status, _, resp_body = localscan.handle(
        "POST",
        "/scan",
        {"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json"},
        body,
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: policy,
        file_text=_unused_file_text,
        tier2=tier2,
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [],
        "masked_text": "Hello world",
    }


# --- T59 ---


def test_no_origin_allowed_with_local_clients():
    # T59: --local-clients allows requests without an Origin header (local CLI tools such as clipctl) and returns 200.
    cfg = parse_args(["--local-clients"])
    assert cfg.local_clients is True
    body = json.dumps({"text": "pay 4111111111111111"}).encode("utf-8")
    status, resp_headers, resp_body = localscan.handle(
        "POST",
        "/scan",
        {"Content-Type": "application/json"},
        body,
        extension_ids=set(),
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
        local_clients=cfg.local_clients,
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "masked_text": "pay [REDACTED:credit_card_1]",
    }
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)


def test_no_origin_refused_by_default():
    # T59: without --local-clients, a request with no Origin header is still refused with 403 (A67).
    cfg = parse_args([])
    assert cfg.local_clients is False
    status, resp_headers, _ = localscan.handle(
        "POST",
        "/scan",
        {"Content-Type": "application/json"},
        b'{"text": "hello"}',
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
        local_clients=cfg.local_clients,
    )
    assert status == 403
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)

    default_status, _, _ = localscan.handle(
        "POST",
        "/scan",
        {"Content-Type": "application/json"},
        b'{"text": "hello"}',
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
    )
    assert default_status == 403


def test_web_origin_still_refused():
    # T59: even with --local-clients on, a web Origin header is still refused with 403 (A67, A76).
    status, resp_headers, _ = localscan.handle(
        "POST",
        "/scan",
        {"Origin": "https://evil.example", "Content-Type": "application/json"},
        b'{"text": "hello"}',
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
        local_clients=True,
    )
    assert status == 403
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)


# --- T59 fix round ---


def test_host_not_local_refused():
    # T59 fix round: DNS-rebinding Host header is refused with 403 on both /scan and /scan-file when --local-clients is on.
    for path, headers, body in [
        ("/scan", {"Host": "evil.example:8897", "Content-Type": "application/json"}, b'{"text": "hello"}'),
        ("/scan-file", {"Host": "evil.example:8897"}, b"hello"),
    ]:
        status, resp_headers, _ = localscan.handle(
            "POST",
            path,
            headers,
            body,
            extension_ids=set(),
            get_policy=lambda: POLICY,
            file_text=_unused_file_text,
            local_clients=True,
        )
        assert status == 403
        assert "access-control-allow-origin" not in _lower_headers(resp_headers)


def test_local_hosts_allowed():
    # T59 fix round: loopback Host headers (127.0.0.1, localhost, [::1] on :8897) are allowed with no Origin when --local-clients is on.
    for host in ("127.0.0.1:8897", "localhost:8897", "[::1]:8897"):
        status, resp_headers, resp_body = localscan.handle(
            "POST",
            "/scan",
            {"Host": host, "Content-Type": "application/json"},
            b'{"text": "hello"}',
            extension_ids=set(),
            get_policy=lambda: POLICY,
            file_text=_unused_file_text,
            local_clients=True,
        )
        assert status == 200
        assert json.loads(resp_body) == {"matches": [], "masked_text": "hello"}
        assert "access-control-allow-origin" not in _lower_headers(resp_headers)


def test_host_checked_for_extension_too():
    # T59 fix round: even with an allowed extension Origin, a non-local Host header is refused with 403.
    status, resp_headers, _ = localscan.handle(
        "POST",
        "/scan",
        {
            "Origin": ALLOWED_ORIGIN,
            "Host": "evil.example:8897",
            "Content-Type": "application/json",
        },
        b'{"text": "hello"}',
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
    )
    assert status == 403
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)


def test_repeated_or_empty_origin_refused():
    # T59 fix round: two Origin headers, Origin: "", and Origin: null are all refused with 403 even when --local-clients is on.
    body = b'{"text": "hello"}'
    head = (
        b"POST /scan HTTP/1.0\r\n"
        b"Host: 127.0.0.1:8897\r\n"
        b"Origin: https://evil.example\r\n"
        + f"Origin: {ALLOWED_ORIGIN}\r\n".encode("ascii")
        + f"Content-Length: {len(body)}\r\n".encode("ascii")
        + b"\r\n"
    )
    sock = _FakeSocket(head + body)
    handler_cls = type(
        "RepeatedOriginHandler",
        (localscan.LocalScanHandler,),
        {
            "extension_ids": frozenset({ALLOWED_EXT_ID}),
            "local_clients": True,
            "get_policy": staticmethod(lambda: POLICY),
            "file_text": staticmethod(_unused_file_text),
        },
    )
    handler_cls(sock, ("127.0.0.1", 12345), None)  # type: ignore[arg-type]

    response_text = bytes(sock.wbuf).decode("utf-8")
    assert response_text.startswith("HTTP/1.0 403 ")
    assert "access-control-allow-origin" not in response_text.lower()
    assert sock.rfile.read_calls == []

    for bad_origin in ("", "null"):
        status, resp_headers, _ = localscan.handle(
            "POST",
            "/scan",
            {
                "Host": "127.0.0.1:8897",
                "Origin": bad_origin,
                "Content-Type": "application/json",
            },
            body,
            extension_ids={ALLOWED_EXT_ID},
            get_policy=lambda: POLICY,
            file_text=_unused_file_text,
            local_clients=True,
        )
        assert status == 403
        assert "access-control-allow-origin" not in _lower_headers(resp_headers)


# --- T56 fix round ---


def test_localscan_reports_confidential_doc():
    # T56 fix round (A146): POST /scan with a copied paragraph reports confidential_doc with the document's label.
    from panopticon_agent.fingerprint import fingerprint_text

    register = json.loads(
        (Path(__file__).resolve().parents[2] / "contract/examples/register-response.json").read_text(encoding="utf-8")
    )
    hash_key = register["hash_key"]
    doc_label = "Q4 Strategy"
    passage = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October. Teams should prioritize database migration milestones, "
        "automate nightly failover verification, and complete security hardening reviews before "
        "customer onboarding expands into Nordic markets next spring."
    )
    fp_set = {
        "version": 1,
        "documents": [{"label": doc_label, "hashes": fingerprint_text(passage, hash_key)}],
    }
    policy = {**POLICY, "dlp_categories": [*POLICY["dlp_categories"], "confidential_doc"]}
    body = json.dumps({"text": f"Summarize this:\n{passage}"}).encode("utf-8")

    status, _, resp_body = localscan.handle(
        "POST",
        "/scan",
        {"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json"},
        body,
        extension_ids={ALLOWED_EXT_ID},
        get_policy=lambda: policy,
        file_text=_unused_file_text,
        get_fingerprints=lambda: fp_set,
        get_hash_key=lambda: hash_key,
    )
    assert status == 200
    data = json.loads(resp_body)
    assert data["matches"] == [{"category": "confidential_doc", "count": 1, "label": doc_label}]
    assert "[CONFIDENTIAL]" in data["masked_text"]
    assert "consolidate" not in data["masked_text"]


# --- T55 fix round ---


def test_localscan_finds_codename():
    # T55 fix round: POST /scan detects a policy keyword and returns codename in matches with the hit masked.
    policy = dict(
        POLICY,
        dlp_categories=[*POLICY["dlp_categories"], "codename"],
        keywords=["Atlas"],
    )
    body = json.dumps({"text": "the Atlas deal"}).encode("utf-8")
    status, _, resp_body = _call(
        "POST",
        "/scan",
        body,
        headers={"Content-Type": "application/json"},
        policy=policy,
    )
    assert status == 200
    data = json.loads(resp_body)
    assert data["matches"] == [{"category": "codename", "count": 1}]
    assert "Atlas" not in data["masked_text"]


# --- T79 ---


def test_localscan_refresh_policy_calls_sync() -> None:
    # T79: POST /refresh-policy from a local client (--local-clients, loopback Host, no Origin) returns 202 and calls refresh_now once.
    calls = 0

    def fake_refresh() -> None:
        nonlocal calls
        calls += 1

    status, resp_headers, _ = localscan.handle(
        "POST",
        "/refresh-policy",
        {"Host": "127.0.0.1:8897"},
        b"",
        extension_ids=set(),
        get_policy=lambda: POLICY,
        file_text=_unused_file_text,
        local_clients=True,
        refresh_now=fake_refresh,
    )
    assert status == 202
    assert calls == 1
    assert "access-control-allow-origin" not in _lower_headers(resp_headers)


def test_localscan_refresh_policy_same_rules_as_scan() -> None:
    # T79: POST /refresh-policy refuses foreign Origins, non-local Hosts, and Origin-less callers without --local-clients like /scan, without calling refresh_now.
    calls = 0

    def fake_refresh() -> None:
        nonlocal calls
        calls += 1

    cases = [
        ({"Host": "127.0.0.1:8897", "Origin": "https://evil.example"}, True),
        ({"Host": "127.0.0.1:8897", "Origin": "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}, False),
        ({"Host": "127.0.0.1:8897"}, False),
        ({"Host": "evil.example:8897"}, True),
    ]
    for headers, local_clients in cases:
        scan_status, _, _ = localscan.handle(
            "POST",
            "/scan",
            {**headers, "Content-Type": "application/json"},
            b'{"text": "hello"}',
            extension_ids={ALLOWED_EXT_ID},
            get_policy=lambda: POLICY,
            file_text=_unused_file_text,
            local_clients=local_clients,
        )
        status, resp_headers, _ = localscan.handle(
            "POST",
            "/refresh-policy",
            headers,
            b"",
            extension_ids={ALLOWED_EXT_ID},
            get_policy=lambda: POLICY,
            file_text=_unused_file_text,
            local_clients=local_clients,
            refresh_now=fake_refresh,
        )
        assert status == scan_status == 403
        assert "access-control-allow-origin" not in _lower_headers(resp_headers)
        assert calls == 0


