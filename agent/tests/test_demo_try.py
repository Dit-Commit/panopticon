"""T70: "Try it" web page and local demo handler (demo/try/try.py, demo/try/index.html)."""

import ast
import importlib.util
import json
import logging
import sys
import urllib.parse
from collections.abc import Callable
from pathlib import Path
from types import ModuleType

import pytest

REPO = Path(__file__).resolve().parents[2]
TRY_PATH = REPO / "demo" / "try" / "try.py"
INDEX_PATH = REPO / "demo" / "try" / "index.html"


def _load_try() -> ModuleType:
    """Load demo/try/try.py by file path (folder name has no package)."""
    spec = importlib.util.spec_from_file_location("demo_try", TRY_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _unused_scan(_text: str) -> list[dict]:
    raise AssertionError("scan should not be called in this test")


def _unused_send(_text: str) -> tuple[int | None, str | None]:
    raise AssertionError("send should not be called in this test")


def _unused_scan_file(_data: bytes, _file_name: str | None = None) -> list[dict]:
    raise AssertionError("scan_file should not be called in this test")


def _unused_send_file(_data: bytes, _file_name: str | None = None) -> tuple[int | None, str | None]:
    raise AssertionError("send_file should not be called in this test")


def _call_handle(
    try_mod: ModuleType,
    method: str,
    path: str,
    headers: dict[str, str],
    body: bytes,
    *,
    scan: Callable[[str], list[dict]] = _unused_scan,
    send: Callable[[str], tuple[int | None, str | None]] = _unused_send,
    scan_file: Callable[[bytes, str | None], list[dict]] = _unused_scan_file,
    send_file: Callable[[bytes, str | None], tuple[int | None, str | None]] = _unused_send_file,
) -> tuple[int, dict[str, str], bytes]:
    return try_mod.handle(
        method,
        path,
        headers,
        body,
        scan=scan,
        send=send,
        scan_file=scan_file,
        send_file=send_file,
    )


# --- T70 ---


def test_classify_blocked() -> None:
    # T70: status 403 with T47 JSON error body and categories [credit_card] classifies as "blocked" with the message and categories.
    try_mod = _load_try()
    coach_message = "Credit card numbers are blocked by company policy."
    t47_body = json.dumps({"error": {"message": coach_message, "type": "panopticon_blocked"}})
    # Categories use the /scan matches shape: [{"category": str, "count": int}].
    categories = [{"category": "credit_card", "count": 1}]

    result = try_mod.classify("pay 4111 1111 1111 1111", 403, t47_body, categories)

    assert result["result"] == "blocked"
    assert result["categories"] == categories
    assert any(
        isinstance(value, str) and coach_message in value
        for key, value in result.items()
        if key != "result"
    )


def test_classify_redacted() -> None:
    # T70: status 200 where ai_received has [REDACTED:iban] instead of the sent IBAN classifies as "redacted" and shows ai_received.
    try_mod = _load_try()
    sent = "Transfer to GR1601101250000000012300695 please."
    ai_received = "Transfer to [REDACTED:iban] please."
    categories = [{"category": "iban", "count": 1}]

    result = try_mod.classify(sent, 200, ai_received, categories)

    assert result["result"] == "redacted"
    assert result["categories"] == categories
    assert any(
        isinstance(value, str) and ai_received in value
        for key, value in result.items()
        if key != "result"
    )


def test_classify_passed_with_findings() -> None:
    # T70: status 200 with ai_received equal to sent and categories [email] classifies as "passed" with those categories.
    try_mod = _load_try()
    sent = "Contact jane.doe@example.com for details."
    categories = [{"category": "email", "count": 1}]

    result = try_mod.classify(sent, 200, sent, categories)

    assert result["result"] == "passed"
    assert result["categories"] == categories


def test_classify_clean() -> None:
    # T70: status 200 with unchanged text and no categories classifies as "clean".
    try_mod = _load_try()
    sent = "What is the weather in Athens?"

    result = try_mod.classify(sent, 200, sent, [])

    assert result["result"] == "clean"
    assert result["categories"] == []


def test_classify_no_answer() -> None:
    # T70: status None classifies as "error" with the agent-headless hint.
    try_mod = _load_try()
    categories = [{"category": "credit_card", "count": 1}]

    result = try_mod.classify("pay 4111 1111 1111 1111", None, None, categories)

    assert result["result"] == "error"
    assert any(
        isinstance(value, str) and "agent-headless" in value
        for key, value in result.items()
        if key != "result"
    )


def test_handle_try_uses_injected_scan_and_send() -> None:
    # T70: POST /api/try calls injected scan and send with the same text and returns classify fields as JSON.
    try_mod = _load_try()
    prompt = "Transfer to GR1601101250000000012300695"
    scanned: list[str] = []
    sent_to_ai: list[str] = []
    expected_categories = [{"category": "iban", "count": 1}]
    ai_received = "Transfer to [REDACTED:iban]"

    def fake_scan(text: str) -> list[dict]:
        scanned.append(text)
        return expected_categories

    def fake_send(text: str) -> tuple[int, str]:
        sent_to_ai.append(text)
        return 200, ai_received

    status, _, resp_body = _call_handle(
        try_mod,
        "POST",
        "/api/try",
        {"Content-Type": "application/json"},
        json.dumps({"text": prompt}).encode("utf-8"),
        scan=fake_scan,
        send=fake_send,
    )

    assert status == 200
    assert scanned == [prompt]
    assert sent_to_ai == [prompt]
    data = json.loads(resp_body)
    expected = try_mod.classify(prompt, 200, ai_received, expected_categories)
    for key, value in expected.items():
        assert data[key] == value


def test_handle_try_file() -> None:
    # T70: POST /api/try-file calls injected scan_file and send_file with the raw bytes and X-File-Name, returning the classified JSON answer.
    try_mod = _load_try()
    file_bytes = b"%PDF-1.4\npay 4111 1111 1111 1111\n"
    scanned_files: list[tuple[bytes, str | None]] = []
    sent_files: list[tuple[bytes, str | None]] = []
    expected_categories = [{"category": "credit_card", "count": 1}]
    coach_message = "File upload blocked by policy."
    t47_body = json.dumps({"error": {"message": coach_message, "type": "panopticon_blocked"}})

    def fake_scan_file(data: bytes, file_name: str | None = None) -> list[dict]:
        scanned_files.append((data, file_name))
        return expected_categories

    def fake_send_file(data: bytes, file_name: str | None = None) -> tuple[int, str]:
        sent_files.append((data, file_name))
        return 403, t47_body

    status, _, resp_body = _call_handle(
        try_mod,
        "POST",
        "/api/try-file",
        {"X-File-Name": "a.pdf"},
        file_bytes,
        scan_file=fake_scan_file,
        send_file=fake_send_file,
    )

    assert status == 200
    assert scanned_files == [(file_bytes, "a.pdf")]
    assert sent_files == [(file_bytes, "a.pdf")]
    data = json.loads(resp_body)
    assert data["result"] == "blocked"
    assert data["categories"] == expected_categories
    assert any(
        isinstance(value, str) and coach_message in value
        for key, value in data.items()
        if key != "result"
    )


def test_handle_rejects_bad_input() -> None:
    # T70: handle() rejects empty text (400), non-JSON body (400), oversized text (413), and unknown path (404) without sending anything.
    try_mod = _load_try()

    oversized_body = json.dumps({"text": "a" * (1_048_576 + 100)}).encode("utf-8")
    cases = [
        ("POST", "/api/try", json.dumps({"text": ""}).encode("utf-8"), 400),
        ("POST", "/api/try", b"not json", 400),
        ("POST", "/api/try", oversized_body, 413),
        ("GET", "/no-such-route", b"", 404),
    ]
    for method, path, body, expected_status in cases:
        status, _, _ = _call_handle(
            try_mod,
            method,
            path,
            {"Content-Type": "application/json"},
            body,
        )
        assert status == expected_status


def test_handle_serves_page() -> None:
    # T70: GET / returns 200 text/html with the exact contents of demo/try/index.html.
    try_mod = _load_try()
    status, headers, body = _call_handle(try_mod, "GET", "/", {}, b"")

    assert status == 200
    lower_headers = {k.lower(): v for k, v in headers.items()}
    assert lower_headers.get("content-type", "").startswith("text/html")
    assert body == INDEX_PATH.read_bytes()


def test_try_logs_no_text(caplog: pytest.LogCaptureFixture) -> None:
    # T70 / privacy: neither prompt text, card digits, nor file name appear in any DEBUG log record.
    try_mod = _load_try()
    secret_text = "secret-try-prompt 4111 1111 1111 1111"
    secret_file_name = "secret-payroll.pdf"
    secret_file_body = b"secret-file-body 4111111111111111"

    with caplog.at_level(logging.DEBUG):
        _call_handle(
            try_mod,
            "POST",
            "/api/try",
            {"Content-Type": "application/json"},
            json.dumps({"text": secret_text}).encode("utf-8"),
            scan=lambda _t: [{"category": "credit_card", "count": 1}],
            send=lambda _t: (403, json.dumps({"error": {"message": "Blocked", "type": "panopticon_blocked"}})),
        )
        _call_handle(
            try_mod,
            "POST",
            "/api/try-file",
            {"X-File-Name": secret_file_name},
            secret_file_body,
            scan_file=lambda _d, _n=None: [{"category": "credit_card", "count": 1}],
            send_file=lambda _d, _n=None: (403, json.dumps({"error": {"message": "Blocked", "type": "panopticon_blocked"}})),
        )

    forbidden = (
        secret_text,
        "secret-try-prompt",
        "4111 1111 1111 1111",
        "4111111111111111",
        secret_file_name,
        "secret-file-body",
    )
    for record in caplog.records:
        msg = record.getMessage()
        for token in forbidden:
            assert token not in msg


def test_try_stdlib_only() -> None:
    # T70: demo/try/try.py imports only Python standard-library modules.
    assert TRY_PATH.is_file()
    tree = ast.parse(TRY_PATH.read_text(encoding="utf-8"), filename=str(TRY_PATH))
    stdlib = sys.stdlib_module_names

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top_level = alias.name.split(".", 1)[0]
                assert top_level in stdlib, f"Non-stdlib import: {alias.name}"
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0 and node.module is not None, "Relative import in try.py"
            top_level = node.module.split(".", 1)[0]
            assert top_level in stdlib, f"Non-stdlib import: {node.module}"


# --- T70 fix round ---


def _load_mock_ai() -> ModuleType:
    """Load demo/mock-ai/server.py by file path (folder name has a dash)."""
    mock_ai_path = REPO / "demo" / "mock-ai" / "server.py"
    spec = importlib.util.spec_from_file_location("demo_mock_ai_server_for_try", mock_ai_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_scan_file_non_latin1_name_no_crash(monkeypatch: pytest.MonkeyPatch) -> None:
    # T70 fix round: scan_file_bytes percent-encodes non-Latin-1 file names so X-File-Name stays ASCII and decodes back to the original name.
    try_mod = _load_try()
    recorded_headers: list[dict[str, str]] = []

    def fake_post(
        _opener: object, _url: str, _body: bytes, headers: dict[str, str]
    ) -> tuple[int, str]:
        recorded_headers.append(dict(headers))
        return 200, json.dumps({"matches": []})

    monkeypatch.setattr(try_mod, "_post", fake_post)

    matches = try_mod.scan_file_bytes(b"hello", "αρχείο.pdf")

    assert matches == []
    assert len(recorded_headers) == 1
    x_file_name = recorded_headers[0]["X-File-Name"]
    assert x_file_name.isascii()
    assert urllib.parse.unquote(x_file_name) == "αρχείο.pdf"


def test_classify_200_without_echo_is_error() -> None:
    # T70 fix round: status 200 with ai_received=None classifies as "error", both with and without categories.
    try_mod = _load_try()

    without_categories = try_mod.classify("hello", 200, None, [])
    with_categories = try_mod.classify(
        "pay 4111 1111 1111 1111",
        200,
        None,
        [{"category": "credit_card", "count": 1}],
    )

    assert without_categories["result"] == "error"
    assert with_categories["result"] == "error"


def test_classify_short_echo_not_truncated_is_redacted() -> None:
    # T70 fix round: a shorter echo when truncated=False classifies as "redacted", not "clean".
    try_mod = _load_try()

    result = try_mod.classify("hello world", 200, "hello", [], truncated=False)

    assert result["result"] == "redacted"


def test_classify_truncated_echo_split_emoji_not_redacted(monkeypatch: pytest.MonkeyPatch) -> None:
    # T70 fix round: a truncated mock-ai echo that splits an escaped emoji surrogate pair classifies as "clean", not "redacted".
    try_mod = _load_try()
    mock_ai = _load_mock_ai()
    sent = "a" * 3951 + "😀" + "b" * 10

    def fake_post(
        _opener: object, _url: str, body: bytes, _headers: dict[str, str]
    ) -> tuple[int, str]:
        status, data = mock_ai.reply("POST", "/v1/chat", body)
        return status, json.dumps(data)

    monkeypatch.setattr(try_mod, "_post", fake_post)

    status, echo, truncated = try_mod.send_text(try_mod._DIRECT, sent)
    assert status == 200
    assert truncated is True

    result = try_mod.classify(sent, status, echo, [], truncated=truncated)

    assert result["result"] == "clean"
    assert result["categories"] == []
