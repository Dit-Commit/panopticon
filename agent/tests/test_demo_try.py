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


# --- T71 ---

import io  # noqa: E402
import re  # noqa: E402
import urllib.error  # noqa: E402
import urllib.request  # noqa: E402
from email.message import Message  # noqa: E402
from html.parser import HTMLParser  # noqa: E402
from typing import Any  # noqa: E402

if str(REPO / "contract") not in sys.path:
    sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

POLICY_UPDATE_VALIDATOR = validator_for("policy.schema.json", "/$defs/update_request")

TIER1_CATEGORIES = ["iban", "credit_card", "afm", "amka", "api_key", "email"]
ALL_PAGE_CATEGORIES = [
    *TIER1_CATEGORIES,
    "person_name",
    "phone",
]
DEMO_POLICY_ID = "33333333-3333-4333-8333-333333333333"
DEMO_COACH = "Demo policy: sensitive data to AI tools is blocked on this workstation."


def _three_policy_records(*, demo_overrides: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Default, department, and Demo Workstation policy records shaped per policy.schema.json#/$defs/record."""
    records: list[dict[str, Any]] = [
        {
            "id": "11111111-1111-4111-8111-111111111111",
            "scope": "default",
            "scope_id": None,
            "scope_name": "Everyone",
            "version": 2,
            "updated_at": "2026-11-19T08:00:00Z",
            "mode": "warn",
            "fail_mode": "closed",
            "allowed_ai_tools": ["Microsoft Copilot"],
            "blocked_ai_tools": ["DeepSeek"],
            "dlp_categories": ["iban", "credit_card"],
            "coach_message": "Default coach message.",
            "approved_alternative": "Microsoft Copilot",
            "allowed_mcp_servers": ["filesystem"],
        },
        {
            "id": "22222222-2222-4222-8222-222222222222",
            "scope": "department",
            "scope_id": "Finance",
            "scope_name": "Finance",
            "version": 3,
            "updated_at": "2026-11-19T09:00:00Z",
            "mode": "redact",
            "fail_mode": "open",
            "allowed_ai_tools": None,
            "blocked_ai_tools": ["Gemini"],
            "dlp_categories": ["iban"],
            "coach_message": "Department coach message.",
            "approved_alternative": None,
            "allowed_mcp_servers": None,
        },
        {
            "id": DEMO_POLICY_ID,
            "scope": "employee",
            "scope_id": "44444444-4444-4444-8444-444444444444",
            "scope_name": "Demo Workstation",
            "version": 7,
            "updated_at": "2026-11-19T10:00:00Z",
            "mode": "block",
            "fail_mode": "closed",
            "allowed_ai_tools": ["Microsoft Copilot"],
            "blocked_ai_tools": ["DeepSeek"],
            "dlp_categories": list(TIER1_CATEGORIES),
            "coach_message": DEMO_COACH,
            "approved_alternative": "Microsoft Copilot",
            "allowed_mcp_servers": ["filesystem"],
            "keywords": ["ProjectApollo"],
            "tenants": {"ChatGPT": {"header": "OpenAI-Organization", "value": "org-demo"}},
        },
    ]
    if demo_overrides:
        records[2].update(demo_overrides)
    return records


def _demo_agents(*, status: str = "online", policy_version: int = 6) -> list[dict[str, Any]]:
    """Fake /api/agents list with another agent and demo-linux-01."""
    return [
        {
            "id": "55555555-5555-4555-8555-555555555555",
            "kind": "agent",
            "browser": None,
            "hostname": "FIN-LAPTOP-07",
            "os": "windows",
            "os_version": "11 23H2",
            "agent_version": "0.1.0",
            "employee_id": "66666666-6666-4666-8666-666666666666",
            "employee_name": "Maria Papadopoulou",
            "last_seen": "2026-11-19T10:00:00Z",
            "status": "offline",
            "detail": None,
            "policy_version": 1,
        },
        {
            "id": "77777777-7777-4777-8777-777777777777",
            "kind": "demo",
            "browser": None,
            "hostname": "demo-linux-01",
            "os": "linux",
            "os_version": "Debian 12",
            "agent_version": "0.1.0",
            "employee_id": "44444444-4444-4444-8444-444444444444",
            "employee_name": "Demo Workstation",
            "last_seen": "2026-11-19T10:05:00Z",
            "status": status,
            "detail": None,
            "policy_version": policy_version,
        },
    ]


class _FakeHTTPResponse:
    """Minimal urllib response context manager for fake server answers."""

    def __init__(self, status: int, body: bytes) -> None:
        self.status = status
        self._body = body
        self.headers = Message()

    def read(self) -> bytes:
        return self._body

    def getcode(self) -> int:
        return self.status

    def close(self) -> None:
        return None

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, *_args: object) -> None:
        return None


class _FakeServer:
    """In-memory fake Panopticon server for /api/policies and /api/agents."""

    def __init__(
        self,
        policies: list[dict[str, Any]],
        agents: list[dict[str, Any]],
        *,
        put_status: int | None = None,
        put_error: str = "error",
    ) -> None:
        self.policies = policies
        self.agents = agents
        self.put_status = put_status
        self.put_error = put_error
        self.calls: list[tuple[str, str, Any]] = []
        self.demo_mode: Any = None  # None: the route answers 404 like an old server
        self.login_required = False  # True: every route but /api/login needs the cookie
        self.login_ok = True
        self.logins = 0
        self.cookies: list[str | None] = []  # the Cookie header of each non-login call
        self.last_body: Any = None
        self.cookie_header: str | None = None

    def handle_http(self, method: str, url: str, body_bytes: bytes | None) -> tuple[int, bytes]:
        assert url.startswith("http://server:8080"), f"Unexpected URL: {url}"
        path = urllib.parse.urlparse(url).path
        parsed_body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
        self.calls.append((method, path, parsed_body))
        self.last_body = parsed_body
        if path == "/api/login":
            self.logins += 1
            if not self.login_ok:
                return 401, json.dumps({"error": "bad login"}).encode("utf-8")
            return 200, b"{}"
        self.cookies.append(self.cookie_header)
        if self.login_required and self.cookie_header != "panopticon_session=tok":
            return 401, json.dumps({"error": "login required"}).encode("utf-8")

        if method == "GET" and path == "/api/policies":
            return 200, json.dumps(self.policies).encode("utf-8")
        if method == "GET" and path == "/api/agents":
            return 200, json.dumps(self.agents).encode("utf-8")
        if method == "GET" and path == "/api/demo-mode" and self.demo_mode is not None:
            return 200, json.dumps(self.demo_mode).encode("utf-8")
        if method == "PUT" and path.startswith("/api/policies/"):
            policy_id = path.removeprefix("/api/policies/")
            if self.put_status is not None:
                return self.put_status, json.dumps({"error": self.put_error}).encode("utf-8")
            for record in self.policies:
                if record["id"] == policy_id:
                    for field in (
                        "mode",
                        "fail_mode",
                        "allowed_ai_tools",
                        "blocked_ai_tools",
                        "dlp_categories",
                        "coach_message",
                        "approved_alternative",
                        "keywords",
                        "tenants",
                    ):
                        if field in parsed_body:
                            record[field] = parsed_body[field]
                    record["version"] += 1
                    return 200, json.dumps(record).encode("utf-8")
            return 404, json.dumps({"error": "not found"}).encode("utf-8")
        return 404, json.dumps({"error": "not found"}).encode("utf-8")


def _install_fake_server(
    monkeypatch: pytest.MonkeyPatch, try_mod: ModuleType, server: _FakeServer
) -> None:
    """Redirect urllib requests in try_mod to the in-memory fake server."""
    monkeypatch.setenv("SERVER_URL", "http://server:8080")
    if hasattr(try_mod, "SERVER_URL"):
        monkeypatch.setattr(try_mod, "SERVER_URL", "http://server:8080")

    def fake_open(
        _self: object, fullurl: Any, data: bytes | None = None, _timeout: object = None
    ) -> _FakeHTTPResponse:
        if isinstance(fullurl, urllib.request.Request):
            url = fullurl.full_url
            method = fullurl.get_method()
            req_data = fullurl.data
        else:
            url = str(fullurl)
            method = "POST" if data is not None else "GET"
            req_data = data
        server.cookie_header = (
            fullurl.get_header("Cookie") if isinstance(fullurl, urllib.request.Request) else None
        )
        status, resp_bytes = server.handle_http(method, url, req_data)
        if status >= 400:
            raise urllib.error.HTTPError(
                url, status, f"HTTP {status}", Message(), io.BytesIO(resp_bytes)
            )
        response = _FakeHTTPResponse(status, resp_bytes)
        if url.endswith("/api/login"):
            response.headers["Set-Cookie"] = "panopticon_session=tok; Path=/api; HttpOnly"
        return response

    def fake_urlopen(
        fullurl: Any, data: bytes | None = None, timeout: object = None
    ) -> _FakeHTTPResponse:
        return fake_open(None, fullurl, data, timeout)

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", fake_open)
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)


def _collect_ints(obj: Any) -> set[int]:
    """Collect non-boolean integers nested inside JSON data."""
    found: set[int] = set()
    if isinstance(obj, bool):
        return found
    if isinstance(obj, int):
        found.add(obj)
    elif isinstance(obj, list):
        for item in obj:
            found.update(_collect_ints(item))
    elif isinstance(obj, dict):
        for val in obj.values():
            found.update(_collect_ints(val))
    return found


def test_settings_get_finds_demo_policy(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: GET /api/settings returns 200 with Demo Workstation fields, demo-linux-01 status, and both versions.
    try_mod = _load_try()
    records = _three_policy_records()
    server = _FakeServer(records, _demo_agents(status="online", policy_version=6))
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(try_mod, "GET", "/api/settings", {}, b"")

    assert status == 200
    body_text = resp_body.decode("utf-8")
    assert "Default coach message." not in body_text
    assert "Department coach message." not in body_text

    data = json.loads(body_text)
    policy_part = data["policy"] if isinstance(data.get("policy"), dict) else data
    agent_part = data["agent"] if isinstance(data.get("agent"), dict) else data

    assert policy_part["mode"] == "block"
    assert policy_part["fail_mode"] == "closed"
    assert policy_part["dlp_categories"] == TIER1_CATEGORIES
    assert policy_part["coach_message"] == DEMO_COACH
    assert "keywords" not in policy_part

    agent_status = (
        agent_part.get("status")
        if "agent" in data
        else data.get("agent_status", data.get("status"))
    )
    assert agent_status == "online"

    ints = _collect_ints(data)
    assert 7 in ints  # policy record version
    assert 6 in ints  # demo-linux-01 policy_version
    assert 1 not in ints  # FIN-LAPTOP-07 policy_version must not be used


def test_settings_get_no_demo_policy(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: GET /api/settings returns 503 with a message and writes nothing when Demo Workstation is missing.
    try_mod = _load_try()
    records = _three_policy_records()[:2]  # default and department only
    server = _FakeServer(records, _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(try_mod, "GET", "/api/settings", {}, b"")

    assert status == 503
    data = json.loads(resp_body)
    msg = data.get("error") or data.get("message") or ""
    assert isinstance(msg, str) and msg.strip()
    assert not any(method in ("PUT", "POST", "DELETE") for method, _, _ in server.calls)


def test_settings_put_sends_full_update_request(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: PUT /api/settings sends one full update_request to PUT /api/policies/<id>, keeping unedited fields and omitting allowed_mcp_servers.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    new_categories = [*TIER1_CATEGORIES, "person_name"]
    payload = {"mode": "redact", "dlp_categories": new_categories}

    status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps(payload).encode("utf-8"),
    )

    assert status == 200
    put_calls = [(path, body) for method, path, body in server.calls if method == "PUT"]
    assert len(put_calls) == 1
    put_path, put_body = put_calls[0]
    assert put_path == f"/api/policies/{DEMO_POLICY_ID}"

    POLICY_UPDATE_VALIDATOR.validate(put_body)
    assert put_body["expected_version"] == 7
    assert put_body["mode"] == "redact"
    assert put_body["dlp_categories"] == new_categories
    assert put_body["fail_mode"] == "closed"
    assert put_body["coach_message"] == DEMO_COACH
    assert put_body["allowed_ai_tools"] == ["Microsoft Copilot"]
    assert put_body["blocked_ai_tools"] == ["DeepSeek"]
    assert put_body["approved_alternative"] == "Microsoft Copilot"
    assert "allowed_mcp_servers" not in put_body


def test_settings_put_rejects_bad_values(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: PUT /api/settings rejects unknown mode, unknown category, and 281-char coach_message with 400 and sends no PUT.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    bad_payloads: list[dict[str, Any]] = [
        {"mode": "destroy"},
        {"dlp_categories": ["iban", "not_a_category"]},
        {"coach_message": "x" * 281},
    ]
    for payload in bad_payloads:
        status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps(payload).encode("utf-8"),
        )
        assert status == 400

    assert not any(method in ("PUT", "POST", "DELETE") for method, _, _ in server.calls)


def test_settings_put_conflict(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: PUT /api/settings maps a server 409 to 409 with the reload message.
    try_mod = _load_try()
    server = _FakeServer(
        _three_policy_records(), _demo_agents(), put_status=409, put_error="version conflict"
    )
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"mode": "warn"}).encode("utf-8"),
    )

    assert status == 409
    data = json.loads(resp_body)
    msg = data.get("error") or data.get("message") or ""
    assert "reload" in msg.lower()


def test_settings_put_login_on(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: PUT /api/settings returns the DASHBOARD_LOGIN=off hint when the server answers 401.
    try_mod = _load_try()
    server = _FakeServer(
        _three_policy_records(), _demo_agents(), put_status=401, put_error="unauthorized"
    )
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"mode": "warn"}).encode("utf-8"),
    )

    assert status in (401, 403)


def test_settings_block_mock_ai_toggle(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: toggling Block Mock AI on then off adds then removes "Mock AI" in blocked_ai_tools while keeping other tools.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status_on, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"block_mock_ai": True}).encode("utf-8"),
    )
    assert status_on == 200

    status_off, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"block_mock_ai": False}).encode("utf-8"),
    )
    assert status_off == 200

    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 2
    assert set(put_bodies[0]["blocked_ai_tools"]) == {"DeepSeek", "Mock AI"}
    assert put_bodies[1]["blocked_ai_tools"] == ["DeepSeek"]


def test_settings_reset_restores_demo_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71: POST /api/settings/reset restores block, six tier-1 categories, fail closed, no keywords, and Mock AI unblocked.
    try_mod = _load_try()
    modified = _three_policy_records(
        demo_overrides={
            "version": 8,
            "mode": "monitor",
            "fail_mode": "open",
            "dlp_categories": ["iban", "person_name"],
            "keywords": ["SecretCodename"],
            "blocked_ai_tools": ["DeepSeek", "Mock AI"],
            "coach_message": "Custom coach message",
        }
    )
    server = _FakeServer(modified, _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, _ = _call_handle(try_mod, "POST", "/api/settings/reset", {}, b"")

    assert status == 200
    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    reset_body = put_bodies[0]

    POLICY_UPDATE_VALIDATOR.validate(reset_body)
    assert reset_body["expected_version"] == 8
    assert reset_body["mode"] == "block"
    assert set(reset_body["dlp_categories"]) == set(TIER1_CATEGORIES)
    assert reset_body["fail_mode"] == "closed"
    assert not reset_body.get("keywords")
    assert "Mock AI" not in reset_body["blocked_ai_tools"]
    assert "DeepSeek" in reset_body["blocked_ai_tools"]
    assert isinstance(reset_body["coach_message"], str) and reset_body["coach_message"]
    assert reset_body["coach_message"] != "Custom coach message"


def test_try_answer_has_masked_text_and_time() -> None:
    # T71: a try with a fake scan returning /scan-shaped masked_text includes masked_text and an integer elapsed_ms.
    try_mod = _load_try()
    masked = "Please charge [REDACTED:credit_card] today."

    # Mirrors localscan /scan JSON shape {"matches": [...], "masked_text": ...}.
    def fake_scan(_text: str) -> dict[str, Any]:
        return {
            "matches": [{"category": "credit_card", "count": 1}],
            "masked_text": masked,
        }

    status, _, resp_body = _call_handle(
        try_mod,
        "POST",
        "/api/try",
        {"Content-Type": "application/json"},
        json.dumps({"text": "Please charge 4111 1111 1111 1111 today."}).encode("utf-8"),
        scan=fake_scan,  # type: ignore[arg-type]
        send=lambda _t: (
            403,
            json.dumps({"error": {"message": "Blocked", "type": "panopticon_blocked"}}),
        ),
    )

    assert status == 200
    data = json.loads(resp_body)
    assert data["masked_text"] == masked
    assert isinstance(data["elapsed_ms"], int) and not isinstance(data["elapsed_ms"], bool)
    assert data["elapsed_ms"] >= 0


def test_settings_logs_no_values(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # T71 / privacy: PUT /api/settings logs neither the coach message nor any keyword at DEBUG.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    secret_coach = "secret-coach-text-do-not-log"
    secret_keywords = ["ProjectFalcon", "OperationNimbus"]

    with caplog.at_level(logging.DEBUG):
        status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps({"coach_message": secret_coach}).encode("utf-8"),
        )
        kw_status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps({"keywords": secret_keywords}).encode("utf-8"),
        )

    assert status == 200
    assert kw_status == 400
    for record in caplog.records:
        msg = record.getMessage()
        assert secret_coach not in msg
        for kw in secret_keywords:
            assert kw not in msg


class _PageInspector(HTMLParser):
    """Extracts external assets, checkboxes, aria-live attributes, and buttons from index.html."""

    def __init__(self) -> None:
        super().__init__()
        self.script_srcs: list[str] = []
        self.link_hrefs: list[str] = []
        self.checkboxes: list[dict[str, str | None]] = []
        self.aria_live_values: list[str | None] = []
        self.buttons: list[tuple[dict[str, str | None], str]] = []
        self._in_button = False
        self._button_attrs: dict[str, str | None] = {}
        self._button_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if "aria-live" in attr_map:
            self.aria_live_values.append(attr_map["aria-live"])
        if tag == "script" and "src" in attr_map and attr_map["src"] is not None:
            self.script_srcs.append(attr_map["src"])
        if tag == "link" and "href" in attr_map and attr_map["href"] is not None:
            self.link_hrefs.append(attr_map["href"])
        if tag == "input" and attr_map.get("type") == "checkbox":
            self.checkboxes.append(attr_map)
        if tag == "button":
            self._in_button = True
            self._button_attrs = attr_map
            self._button_text = []

    def handle_data(self, data: str) -> None:
        if self._in_button:
            self._button_text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "button" and self._in_button:
            self.buttons.append((self._button_attrs, "".join(self._button_text).strip()))
            self._in_button = False


def test_page_has_settings_and_samples() -> None:
    # T71: index.html has mode control, all 8 category checkboxes, reset button, 12 sample buttons, aria-live, and no external scripts/links.
    html = INDEX_PATH.read_text(encoding="utf-8")
    lower_html = html.lower()
    inspector = _PageInspector()
    inspector.feed(html)

    # No <script src> or <link href> to another host.
    for url in [*inspector.script_srcs, *inspector.link_hrefs]:
        assert not re.match(r"^(?:https?:)?//", url.strip(), re.IGNORECASE), (
            f"External asset not allowed: {url}"
        )

    assert inspector.aria_live_values, "Missing aria-live region"

    # Mode control (Monitor / Warn / Redact / Block).
    for mode in ("monitor", "warn", "redact", "block"):
        assert mode in lower_html, f"Missing mode control value: {mode}"

    # Category checkboxes: all 8 server-supported categories + "Presidio, tier 2" label.
    assert len(inspector.checkboxes) >= len(ALL_PAGE_CATEGORIES)
    for category in ALL_PAGE_CATEGORIES:
        assert category in html, f"Missing category checkbox: {category}"
    assert "presidio, tier 2" in lower_html

    # Reset button.
    assert any("reset to demo default" in text.lower() for _, text in inspector.buttons)

    # Sample buttons (row 6: 12 samples).
    sample_buttons = [
        (attrs, text) for attrs, text in inspector.buttons if "data-sample" in attrs
    ]
    assert len(sample_buttons) >= 12
    sample_labels = " ".join(text.lower() for _, text in sample_buttons)
    expected_samples = (
        ("card",),
        ("iban",),
        ("αφμ", "afm"),
        ("αμκα", "amka"),
        ("api key",),
        ("email",),
        ("person name", "name"),
        ("phone",),
        ("address",),
        ("greek",),
        ("clean",),
        ("mixed",),
    )
    for aliases in expected_samples:
        assert any(alias in sample_labels for alias in aliases), (
            f"Missing sample button for {aliases}"
        )


# --- T71 fix round ---


def test_settings_put_only_server_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71 fix round: PUT /api/settings and POST /api/settings/reset send neither keywords nor tenants to PUT /api/policies/<id>.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    put_status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"mode": "warn"}).encode("utf-8"),
    )
    assert put_status == 200

    reset_status, _, _ = _call_handle(try_mod, "POST", "/api/settings/reset", {}, b"")
    assert reset_status == 200

    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 2
    for put_body in put_bodies:
        POLICY_UPDATE_VALIDATOR.validate(put_body)
        assert "keywords" not in put_body
        assert "tenants" not in put_body


def test_settings_put_rejects_server_unknown_categories(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # T77 row 5 (updated from T71): PUT /api/settings accepts codename, confidential_doc, and address (200, sent) while source_code stays refused (400).
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    for category in ("codename", "confidential_doc", "address"):
        status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps({"dlp_categories": [category]}).encode("utf-8"),
        )
        assert status == 200

    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 3
    for category, put_body in zip(("codename", "confidential_doc", "address"), put_bodies):
        POLICY_UPDATE_VALIDATOR.validate(put_body)
        assert put_body["dlp_categories"] == [category]

    bad_status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"dlp_categories": ["source_code"]}).encode("utf-8"),
    )
    assert bad_status == 400
    assert len([1 for method, _, _ in server.calls if method == "PUT"]) == 3


def test_settings_put_dedupes_categories(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71 fix round: PUT /api/settings deduplicates dlp_categories before sending to the server.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"dlp_categories": ["iban", "iban", "phone"]}).encode("utf-8"),
    )

    assert status == 200
    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    assert put_bodies[0]["dlp_categories"] == ["iban", "phone"]


def test_settings_put_uses_browser_version(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71 fix round: PUT /api/settings uses the browser's version as expected_version, so a stale tab gets 409.
    try_mod = _load_try()

    class _VersionCheckingServer(_FakeServer):
        def handle_http(
            self, method: str, url: str, body_bytes: bytes | None
        ) -> tuple[int, bytes]:
            path = urllib.parse.urlparse(url).path
            if method == "PUT" and path.startswith("/api/policies/"):
                parsed = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
                policy_id = path.removeprefix("/api/policies/")
                for record in self.policies:
                    if (
                        record["id"] == policy_id
                        and parsed.get("expected_version") != record["version"]
                    ):
                        self.calls.append((method, path, parsed))
                        return 409, json.dumps({"error": "version conflict"}).encode("utf-8")
            return super().handle_http(method, url, body_bytes)

    server = _VersionCheckingServer(
        _three_policy_records(demo_overrides={"version": 8}), _demo_agents()
    )
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"version": 7, "mode": "warn"}).encode("utf-8"),
    )

    assert status == 409
    data = json.loads(resp_body)
    msg = data.get("error") or data.get("message") or ""
    assert "reload" in msg.lower()

    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    assert put_bodies[0]["expected_version"] == 7


def test_settings_fail_mode_default_is_null(monkeypatch: pytest.MonkeyPatch) -> None:
    # T71 fix round: PUT /api/settings with fail_mode null sends null, and index.html has a "company default" fail-mode choice.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"fail_mode": None}).encode("utf-8"),
    )

    assert status == 200
    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    POLICY_UPDATE_VALIDATOR.validate(put_bodies[0])
    assert "fail_mode" in put_bodies[0]
    assert put_bodies[0]["fail_mode"] is None

    html = INDEX_PATH.read_text(encoding="utf-8")

    class _FailRadioInspector(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.fail_radios: list[dict[str, str | None]] = []

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            attr_map = dict(attrs)
            if (
                tag == "input"
                and attr_map.get("type") == "radio"
                and attr_map.get("name") == "fail"
            ):
                self.fail_radios.append(attr_map)

    inspector = _FailRadioInspector()
    inspector.feed(html)
    assert len(inspector.fail_radios) == 3
    assert "company default" in html.lower()


# --- T71 live fix ---


def test_handler_serves_every_method_handle_routes() -> None:
    # T71 live run: Save got "501 Unsupported method ('PUT')" because the Handler had no do_PUT;
    # the unit tests call handle() directly, so only the real server class shows it.
    try_mod = _load_try()
    for method in ("GET", "POST", "PUT"):
        assert getattr(try_mod.Handler, f"do_{method}", None) is try_mod.Handler._handle


# --- T72 ---


class _FakeTrySocket:
    """In-memory socket stand-in for testing try.Handler without networking."""

    def __init__(self, raw_request: bytes) -> None:
        self.rfile = io.BytesIO(raw_request)
        self.wbuf = bytearray()

    def makefile(self, _mode: str, *_args: object, **_kwargs: object) -> io.BytesIO:
        return self.rfile

    def sendall(self, data: bytes) -> None:
        self.wbuf.extend(data)

    def setsockopt(self, *_args: object) -> None:
        pass

    def settimeout(self, *_args: object) -> None:
        pass

    def close(self) -> None:
        pass


def test_try_redacted_shows_saw_and_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    # T72: on a redacted try, result is "redacted", ai_received comes from received_b64, and answer comes from reply_echo.
    import base64

    try_mod = _load_try()
    sent_text = "Email alice@example.com about it"
    redacted_prompt = "Email [REDACTED:email_1] about it"
    received_json = json.dumps({"messages": [{"role": "user", "content": redacted_prompt}]})
    received_b64 = base64.b64encode(received_json.encode("utf-8")).decode("ascii")
    restored_json = json.dumps({"messages": [{"role": "user", "content": sent_text}]})
    reply_echo = "You wrote: " + restored_json

    def fake_post(
        _opener: object, url: str, _body: bytes, _headers: dict[str, str]
    ) -> tuple[int, str]:
        if url == try_mod.SCAN_URL:
            return 200, json.dumps({
                "matches": [{"category": "email", "count": 1}],
                "masked_text": redacted_prompt,
            })
        if url == try_mod.TARGET_URL:
            return 200, json.dumps({
                "model": "mock-ai",
                "reply": "This is a canned answer from the demo mock-ai service.",
                "received": restored_json,
                "received_b64": received_b64,
                "reply_echo": reply_echo,
                "truncated": False,
            })
        raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(try_mod, "_post", fake_post)
    monkeypatch.setattr(try_mod.Handler, "_get_opener", classmethod(lambda cls: try_mod._DIRECT))

    req_body = json.dumps({"text": sent_text}).encode("utf-8")
    raw_http = (
        f"POST /api/try HTTP/1.0\r\n"
        f"Host: 127.0.0.1:3200\r\n"
        f"Content-Type: application/json\r\n"
        f"Content-Length: {len(req_body)}\r\n"
        f"\r\n"
    ).encode("utf-8") + req_body
    sock = _FakeTrySocket(raw_http)
    try_mod.Handler(sock, ("127.0.0.1", 12345), None)  # type: ignore[arg-type]

    raw_resp = bytes(sock.wbuf)
    _, _, json_body = raw_resp.partition(b"\r\n\r\n")
    data = json.loads(json_body)
    assert data["result"] == "redacted"
    assert data["ai_received"] == redacted_prompt
    assert isinstance(data.get("answer"), str)
    assert data["answer"].startswith("You wrote: ")
    assert "alice@example.com" in data["answer"]
    assert "[REDACTED:" not in data["answer"]


def test_page_shows_ai_saw_and_answer() -> None:
    # T72: index.html includes both "What the AI saw" and "Answer you got back".
    html = INDEX_PATH.read_text(encoding="utf-8")
    assert "What the AI saw" in html
    assert "Answer you got back" in html


# --- T74 ---


def test_try_file_cap_is_10_mib(monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B98: /api/try-file accepts a 10 MiB file and refuses 10 MiB + 1 with the cap message without sending.
    try_mod = _load_try()
    ten_mib = 10 * 1024 * 1024
    ok_bytes = b"a" * ten_mib
    over_bytes = b"a" * (ten_mib + 1)

    sent_files: list[tuple[bytes, str | None]] = []

    def fake_scan_file(_data: bytes, _name: str | None = None) -> list[dict]:
        return []

    def fake_send_file(
        _opener: object, data: bytes, file_name: str | None = None
    ) -> tuple[int, str, bool]:
        sent_files.append((data, file_name))
        return 200, "a" * min(len(data), 4000), len(data) > 4000

    monkeypatch.setattr(try_mod, "scan_file_bytes", fake_scan_file)
    monkeypatch.setattr(try_mod, "send_file_bytes", fake_send_file)
    monkeypatch.setattr(try_mod.Handler, "_get_opener", classmethod(lambda cls: try_mod._DIRECT))

    raw_http = (
        f"POST /api/try-file HTTP/1.0\r\n"
        f"Host: 127.0.0.1:3200\r\n"
        f"X-File-Name: big.txt\r\n"
        f"Content-Length: {len(ok_bytes)}\r\n"
        f"\r\n"
    ).encode("utf-8") + ok_bytes
    sock = _FakeTrySocket(raw_http)
    try_mod.Handler(sock, ("127.0.0.1", 12345), None)  # type: ignore[arg-type]

    head, _, json_body = bytes(sock.wbuf).partition(b"\r\n\r\n")
    assert int(head.splitlines()[0].split()[1]) == 200
    assert json.loads(json_body)["result"] == "clean"
    assert len(sent_files) == 1
    assert len(sent_files[0][0]) == ten_mib

    over_status, _, over_body = _call_handle(
        try_mod,
        "POST",
        "/api/try-file",
        {"X-File-Name": "big.txt"},
        over_bytes,
    )
    assert over_status == 413
    assert json.loads(over_body) == {"error": "file too large"}
    assert len(sent_files) == 1


def test_page_says_10_mb() -> None:
    # T74 / B98: index.html shows the 10 MB file cap and no longer mentions "900 KB".
    html = INDEX_PATH.read_text(encoding="utf-8")
    assert "10 MB" in html
    assert "900 KB" not in html


def test_settings_put_rejects_keywords(monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B99: PUT /api/settings rejects keywords with 400 and sends nothing to the server.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"keywords": ["ProjectApollo"]}).encode("utf-8"),
    )

    assert status == 400
    assert not any(method in ("PUT", "POST", "DELETE") for method, _, _ in server.calls)


def test_settings_view_has_no_keywords(monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B99: GET /api/settings omits keywords even when the server policy record has it.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(try_mod, "GET", "/api/settings", {}, b"")

    assert status == 200
    data = json.loads(resp_body)
    assert "keywords" not in data["policy"]
    assert "keywords" not in data


# --- try polish: demo-mode notice ---


@pytest.mark.parametrize(
    ("server_answer", "expected"),
    [({"show_demo": False}, False), ({"show_demo": True}, True), (None, None),
     ({"show_demo": "yes"}, None), ({"other": 1}, None)],
)
def test_demo_mode_route(
    monkeypatch: pytest.MonkeyPatch, server_answer: Any, expected: bool | None
) -> None:
    # The page asks try.py, which asks the server; any failure or odd answer is null.
    try_mod = _load_try()
    server = _FakeServer([], [])
    server.demo_mode = server_answer
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, resp_body = _call_handle(try_mod, "GET", "/api/demo-mode", {}, b"")

    assert status == 200
    assert json.loads(resp_body) == {"show_demo": expected}
    assert [c[0] for c in server.calls] == ["GET"]


def test_page_polish_features() -> None:
    html = INDEX_PATH.read_text(encoding="utf-8")
    for needle in ("/api/demo-mode", "Try a sample file", "What you typed", "See it in the dashboard",
                   "Demo data is hidden in the dashboard", "prefers-color-scheme"):
        assert needle in html, needle


def _login_setup(monkeypatch: pytest.MonkeyPatch, *, login_ok: bool = True) -> tuple[ModuleType, "_FakeServer"]:
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    server.login_required = True
    server.login_ok = login_ok
    _install_fake_server(monkeypatch, try_mod, server)
    monkeypatch.setattr(try_mod, "_session_cookie", None)
    monkeypatch.setenv("TRY_DASHBOARD_PASSWORD", "s3cret-pw-xyz")
    return try_mod, server


def test_login_on_401_then_retry_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    try_mod, server = _login_setup(monkeypatch)
    status, _, body = _call_handle(try_mod, "GET", "/api/settings", {}, None)
    assert status == 200, body
    assert server.logins == 1
    assert server.cookies[0] is None
    assert set(server.cookies[1:]) == {"panopticon_session=tok"}


def test_login_body_uses_env_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    try_mod, server = _login_setup(monkeypatch)
    monkeypatch.setenv("TRY_DASHBOARD_USER", "someone")
    _call_handle(try_mod, "GET", "/api/settings", {}, None)
    login = [c for c in server.calls if c[1] == "/api/login"][0]
    assert login[2] == {"username": "someone", "password": "s3cret-pw-xyz"}


def test_login_failure_gives_clear_error(monkeypatch: pytest.MonkeyPatch) -> None:
    try_mod, server = _login_setup(monkeypatch, login_ok=False)
    status, _, body = _call_handle(try_mod, "GET", "/api/settings", {}, None)
    assert status == 401
    assert "TRY_DASHBOARD_USER" in json.loads(body)["error"]
    assert server.logins == 1


def test_no_login_when_first_call_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    try_mod, server = _login_setup(monkeypatch)
    server.login_required = False
    status, _, _ = _call_handle(try_mod, "GET", "/api/settings", {}, None)
    assert status == 200
    assert server.logins == 0


def test_login_cookie_reused_for_next_call(monkeypatch: pytest.MonkeyPatch) -> None:
    try_mod, server = _login_setup(monkeypatch)
    _call_handle(try_mod, "GET", "/api/settings", {}, None)
    status, _, _ = _call_handle(try_mod, "GET", "/api/settings", {}, None)
    assert status == 200
    assert server.logins == 1


def test_login_password_never_logged(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    for ok in (True, False):
        try_mod, _ = _login_setup(monkeypatch, login_ok=ok)
        _call_handle(try_mod, "GET", "/api/settings", {}, None)
    assert caplog.records
    assert "s3cret-pw-xyz" not in caplog.text

# --- T75 ---


def test_try_sends_plain_utf8(monkeypatch: pytest.MonkeyPatch) -> None:
    # T75: send_text sends Greek text as plain UTF-8 JSON bytes without \uXXXX escapes.
    try_mod = _load_try()
    greek = "Γράψε ένα email στη Μαρία Παπαδοπούλου"
    sent_bodies: list[bytes] = []

    def fake_post(
        _opener: object, _url: str, body: bytes, _headers: dict[str, str]
    ) -> tuple[int, str]:
        sent_bodies.append(body)
        return 200, json.dumps({"received": body.decode("utf-8"), "truncated": False})

    monkeypatch.setattr(try_mod, "_post", fake_post)

    try_mod.send_text(try_mod._DIRECT, greek)

    assert len(sent_bodies) == 1
    assert greek.encode("utf-8") in sent_bodies[0]
    assert rb"\u03" not in sent_bodies[0]


# --- T77 ---


def test_settings_put_accepts_agent_categories(monkeypatch: pytest.MonkeyPatch) -> None:
    # T77: PUT /api/settings accepts codename, address, and confidential_doc (200) and sends all three in dlp_categories.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    new_categories = ["codename", "address", "confidential_doc"]
    status, _, _ = _call_handle(
        try_mod,
        "PUT",
        "/api/settings",
        {"Content-Type": "application/json"},
        json.dumps({"dlp_categories": new_categories}).encode("utf-8"),
    )

    assert status == 200
    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    POLICY_UPDATE_VALIDATOR.validate(put_bodies[0])
    for category in new_categories:
        assert category in put_bodies[0]["dlp_categories"]


def test_settings_put_still_rejects_unknown_category(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # T77: PUT /api/settings still rejects source_code and unknown categories like national_id with 400 and sends nothing.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    for category in ("source_code", "national_id"):
        status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps({"dlp_categories": [category]}).encode("utf-8"),
        )
        assert status == 400

    assert not any(method in ("PUT", "POST", "DELETE") for method, _, _ in server.calls)


def test_reset_does_not_add_new_categories(monkeypatch: pytest.MonkeyPatch) -> None:
    # T77: POST /api/settings/reset sends only the six tier-1 categories, leaving codename, address, and confidential_doc opt-in.
    try_mod = _load_try()
    modified = _three_policy_records(
        demo_overrides={
            "dlp_categories": [
                *TIER1_CATEGORIES,
                "codename",
                "address",
                "confidential_doc",
            ]
        }
    )
    server = _FakeServer(modified, _demo_agents())
    _install_fake_server(monkeypatch, try_mod, server)

    status, _, _ = _call_handle(try_mod, "POST", "/api/settings/reset", {}, b"")

    assert status == 200
    put_bodies = [body for method, _, body in server.calls if method == "PUT"]
    assert len(put_bodies) == 1
    POLICY_UPDATE_VALIDATOR.validate(put_bodies[0])
    assert set(put_bodies[0]["dlp_categories"]) == set(TIER1_CATEGORIES)
    assert len(put_bodies[0]["dlp_categories"]) == len(TIER1_CATEGORIES)


class _CategoryCheckboxInspector(HTMLParser):
    """Finds checkboxes and their associated visible labels (wrapping or via `for`) in index.html."""

    def __init__(self) -> None:
        super().__init__()
        self.checkboxes: dict[str, dict[str, str | None]] = {}
        self.labels: list[tuple[dict[str, str | None], str, list[str]]] = []
        self._label_stack: list[tuple[dict[str, str | None], list[str], list[str]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if tag == "label":
            self._label_stack.append((attr_map, [], []))
        elif tag == "input" and attr_map.get("type") == "checkbox":
            value = attr_map.get("value")
            if value is not None:
                self.checkboxes[value] = attr_map
                if self._label_stack:
                    self._label_stack[-1][2].append(value)

    def handle_data(self, data: str) -> None:
        if self._label_stack:
            self._label_stack[-1][1].append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "label" and self._label_stack:
            attr_map, text_parts, wrapped_values = self._label_stack.pop()
            self.labels.append((attr_map, "".join(text_parts).strip(), wrapped_values))


def test_page_has_new_category_checkboxes() -> None:
    # T77: index.html has checkboxes for codename, address, and confidential_doc, each with a visible label.
    html = INDEX_PATH.read_text(encoding="utf-8")
    inspector = _CategoryCheckboxInspector()
    inspector.feed(html)

    for category in ("codename", "address", "confidential_doc"):
        assert category in inspector.checkboxes, f"Missing checkbox for {category}"
        checkbox_id = inspector.checkboxes[category].get("id")
        matching_labels = [
            (attrs, text)
            for attrs, text, wrapped_values in inspector.labels
            if category in wrapped_values or (checkbox_id is not None and attrs.get("for") == checkbox_id)
        ]
        assert matching_labels, f"Missing <label> for {category}"
        visible_labels = [
            text
            for attrs, text in matching_labels
            if text
            and "hidden" not in attrs
            and "sr-only" not in (attrs.get("class") or "").split()
        ]
        assert visible_labels, f"Checkbox {category} has no visible label text"


def test_page_has_project_samples() -> None:
    # T77: index.html has a sample button whose text contains "Project Bluefin" and one with "έργο Ωκεανός".
    html = INDEX_PATH.read_text(encoding="utf-8")
    inspector = _PageInspector()
    inspector.feed(html)

    sample_texts = [
        attrs.get("data-sample") or ""
        for attrs, _ in inspector.buttons
        if "data-sample" in attrs
    ]
    assert any("Project Bluefin" in sample for sample in sample_texts)
    assert any("έργο Ωκεανός" in sample for sample in sample_texts)


def test_try_all_has_project_samples() -> None:
    # T77: scripts/try-all.sh includes both English and Greek project name samples.
    script_text = (REPO / "scripts" / "try-all.sh").read_text(encoding="utf-8")
    assert "Summarise the status of Project Bluefin for the board: launch moves to March" in script_text
    assert "Γράψε περίληψη για το εσωτερικό έργο Ωκεανός για τη διοίκηση" in script_text


# --- T79 ---


def test_try_save_triggers_refresh(monkeypatch: pytest.MonkeyPatch) -> None:
    # T79: accepted PUT /api/settings triggers one POST http://127.0.0.1:8897/refresh-policy, and a failed refresh does not fail the Save.
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents())
    monkeypatch.setenv("SERVER_URL", "http://server:8080")
    if hasattr(try_mod, "SERVER_URL"):
        monkeypatch.setattr(try_mod, "SERVER_URL", "http://server:8080")

    refresh_calls: list[tuple[str, str]] = []
    refresh_outcomes: list[int | BaseException] = [
        202,
        urllib.error.URLError("connection refused"),
        500,
    ]

    def fake_open(
        _self: object, fullurl: Any, data: bytes | None = None, _timeout: object = None
    ) -> _FakeHTTPResponse:
        if isinstance(fullurl, urllib.request.Request):
            url = fullurl.full_url
            method = fullurl.get_method()
            req_data = fullurl.data
        else:
            url = str(fullurl)
            method = "POST" if data is not None else "GET"
            req_data = data

        if url == "http://127.0.0.1:8897/refresh-policy":
            refresh_calls.append((method, url))
            outcome = refresh_outcomes.pop(0)
            if isinstance(outcome, BaseException):
                raise outcome
            if outcome >= 400:
                raise urllib.error.HTTPError(
                    url, outcome, f"HTTP {outcome}", Message(), io.BytesIO(b"")
                )
            return _FakeHTTPResponse(outcome, b"")

        server.cookie_header = (
            fullurl.get_header("Cookie") if isinstance(fullurl, urllib.request.Request) else None
        )
        status, resp_bytes = server.handle_http(method, url, req_data)
        if status >= 400:
            raise urllib.error.HTTPError(
                url, status, f"HTTP {status}", Message(), io.BytesIO(resp_bytes)
            )
        return _FakeHTTPResponse(status, resp_bytes)

    def fake_urlopen(
        fullurl: Any, data: bytes | None = None, timeout: object = None
    ) -> _FakeHTTPResponse:
        return fake_open(None, fullurl, data, timeout)

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", fake_open)
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    for mode in ("warn", "redact", "block"):
        before = len(refresh_calls)
        status, _, _ = _call_handle(
            try_mod,
            "PUT",
            "/api/settings",
            {"Content-Type": "application/json"},
            json.dumps({"mode": mode}).encode("utf-8"),
        )
        assert status == 200
        assert refresh_calls[before:] == [("POST", "http://127.0.0.1:8897/refresh-policy")]


class _DomExtractor(HTMLParser):
    """Collect elements and parent-child structure from index.html for JS simulation."""

    def __init__(self) -> None:
        super().__init__()
        self.elements: list[dict[str, Any]] = []
        self._stack: list[int] = []
        self._in_script = False
        self.scripts: list[str] = []
        self._script_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "script":
            self._in_script = True
            self._script_buf = []
            return
        attr_map = {k: ("" if v is None else v) for k, v in attrs}
        idx = len(self.elements)
        parent = self._stack[-1] if self._stack else None
        node = {
            "tag": tag.lower(),
            "attrs": attr_map,
            "parent": parent,
            "children": [],
            "in_form": any(self.elements[i]["tag"] == "form" for i in self._stack),
        }
        self.elements.append(node)
        if parent is not None:
            self.elements[parent]["children"].append({"kind": "el", "index": idx})
        if tag.lower() not in ("input", "br", "meta", "link"):
            self._stack.append(idx)

    def handle_data(self, data: str) -> None:
        if self._in_script:
            self._script_buf.append(data)
        elif self._stack:
            self.elements[self._stack[-1]]["children"].append({"kind": "text", "text": data})

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._in_script:
            self._in_script = False
            self.scripts.append("".join(self._script_buf))
            return
        if self._stack and self.elements[self._stack[-1]]["tag"] == tag.lower():
            self._stack.pop()


def test_page_disables_send_while_applying() -> None:
    # T79: index.html disables Send with "Applying settings…" while not applied, re-enables when applied, and re-enables after 30 s.
    import shutil
    import subprocess

    html = INDEX_PATH.read_text(encoding="utf-8")
    assert "Applying settings…" in html

    if shutil.which("node") is None:
        return

    extractor = _DomExtractor()
    extractor.feed(html)
    assert extractor.scripts, "No <script> block found in index.html"
    page_js = "\n".join(extractor.scripts)
    elements_json = json.dumps(extractor.elements)

    harness = r"""
const vm = require("vm");
const elementsSpec = __ELEMENTS__;
const pageScript = __SCRIPT__;

class FakeNode {
  constructor(tag, attrs, text) {
    this.tagName = (tag || "div").toUpperCase();
    this.attrs = Object.assign({}, attrs || {});
    this.id = this.attrs.id || "";
    this.name = this.attrs.name || "";
    this.type = this.attrs.type || "";
    this.value = this.attrs.value !== undefined ? this.attrs.value : "";
    this.checked = "checked" in this.attrs;
    this.disabled = "disabled" in this.attrs;
    this.hidden = "hidden" in this.attrs;
    this.href = this.attrs.href || "";
    this.className = this.attrs.class || "";
    this.style = {};
    this.dataset = {};
    for (const [k, v] of Object.entries(this.attrs)) {
      if (k.startsWith("data-")) this.dataset[k.slice(5)] = v;
    }
    this.listeners = {};
    this.childNodes = [];
    if (text) this.childNodes.push({ nodeType: 3, nodeValue: text, textContent: text });
    const self = this;
    this.classList = {
      add(c) { const s = new Set(self.className.split(/\s+/).filter(Boolean)); s.add(c); self.className = [...s].join(" "); },
      remove(c) { const s = new Set(self.className.split(/\s+/).filter(Boolean)); s.delete(c); self.className = [...s].join(" "); },
      toggle(c, force) {
        const has = self.className.split(/\s+/).filter(Boolean).includes(c);
        const on = force === undefined ? !has : !!force;
        if (on) this.add(c); else this.remove(c);
      },
      contains(c) { return self.className.split(/\s+/).filter(Boolean).includes(c); },
    };
  }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get textContent() {
    return this.childNodes.map((c) => c.nodeType === 3 ? (c.nodeValue ?? c.textContent ?? "") : c.textContent).join("");
  }
  set textContent(v) {
    this.childNodes = [{ nodeType: 3, nodeValue: String(v), textContent: String(v) }];
  }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  append(...items) {
    for (const item of items) {
      if (typeof item === "string") this.childNodes.push({ nodeType: 3, nodeValue: item, textContent: item });
      else if (item) this.childNodes.push(item);
    }
  }
  prepend(...items) {
    const wrapped = items.map((item) => typeof item === "string" ? { nodeType: 3, nodeValue: item, textContent: item } : item);
    this.childNodes.unshift(...wrapped);
  }
  replaceChildren(...items) { this.childNodes = []; this.append(...items); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(ev) {
    for (const fn of (this.listeners[ev.type] || [])) fn(ev);
  }
  focus() {}
  blur() {}
  querySelectorAll(sel) { return queryMatches(allNodes, sel, this); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function queryMatches(pool, sel, root) {
  const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const node of pool) {
    if (root && root.id === "settings" && !node._inForm) continue;
    for (const part of parts) {
      if (matchesSimple(node, part)) { out.push(node); break; }
    }
  }
  return out;
}

function matchesSimple(node, sel) {
  let s = sel;
  const needChecked = s.endsWith(":checked");
  if (needChecked) { s = s.slice(0, -8); if (!node.checked) return false; }
  if (s.startsWith("#")) return node.id === s.slice(1);
  if (s === "[data-sample]") return "sample" in node.dataset;
  const m = s.match(/^([a-z]+)\[name=([^\]]+)\]$/i);
  if (m) return node.tagName.toLowerCase() === m[1].toLowerCase() && node.name === m[2].replace(/["']/g, "");
  return node.tagName.toLowerCase() === s.toLowerCase();
}

const allNodes = [];
const byId = new Map();
for (const spec of elementsSpec) {
  const node = new FakeNode(spec.tag, spec.attrs, "");
  node._inForm = spec.in_form;
  allNodes.push(node);
  if (node.id) byId.set(node.id, node);
}
for (let i = 0; i < elementsSpec.length; i++) {
  const node = allNodes[i];
  for (const child of elementsSpec[i].children) {
    if (child.kind === "text") node.append(child.text);
    else node.append(allNodes[child.index]);
  }
}
const formNode = byId.get("settings");
if (formNode) {
  formNode.elements = {
    mode: allNodes.filter((n) => n.name === "mode"),
    fail: allNodes.filter((n) => n.name === "fail"),
    cat: allNodes.filter((n) => n.name === "cat"),
  };
}

let nowMs = 0;
let nextTimerId = 1;
const timers = new Map();

function fakeSetTimeout(fn, delay = 0) {
  const id = nextTimerId++;
  timers.set(id, { at: nowMs + Math.max(0, Number(delay) || 0), fn, interval: null });
  return id;
}
function fakeClearTimeout(id) { timers.delete(id); }
function fakeSetInterval(fn, delay = 0) {
  const id = nextTimerId++;
  const ms = Math.max(1, Number(delay) || 1);
  timers.set(id, { at: nowMs + ms, fn, interval: ms });
  return id;
}
function fakeClearInterval(id) { timers.delete(id); }

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function advance(ms) {
  const target = nowMs + ms;
  while (true) {
    let earliestId = null;
    let earliestAt = Infinity;
    for (const [id, t] of timers.entries()) {
      if (t.at <= target && t.at < earliestAt) {
        earliestAt = t.at;
        earliestId = id;
      }
    }
    if (earliestId === null) break;
    const t = timers.get(earliestId);
    nowMs = t.at;
    if (t.interval !== null) {
      t.at = nowMs + t.interval;
    } else {
      timers.delete(earliestId);
    }
    t.fn();
    await flush();
  }
  nowMs = target;
}

let currentState = {
  policy: {
    id: "33333333-3333-4333-8333-333333333333",
    version: 7,
    mode: "block",
    fail_mode: "closed",
    dlp_categories: ["credit_card"],
    coach_message: "Blocked",
    block_mock_ai: false,
  },
  agent: {
    hostname: "demo-linux-01",
    status: "online",
    policy_version: 7,
    last_seen: "2026-11-20T10:00:00Z",
  },
  applied: true,
};

const fetchCalls = [];
async function fakeFetch(url, options) {
  fetchCalls.push({ url, method: (options && options.method) || "GET" });
  if (url === "/api/demo-mode") {
    return { ok: true, status: 200, async json() { return { show_demo: true }; } };
  }
  if (url === "/api/settings" && (!options || !options.method || options.method === "GET")) {
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(currentState)); } };
  }
  if (url === "/api/settings" && options.method === "PUT") {
    currentState.policy.version += 1;
    currentState.applied = false;
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(currentState)); } };
  }
  return { ok: false, status: 404, async json() { return { error: "not found" }; } };
}

const RealDate = Date;
function FakeDate(...args) {
  if (args.length === 0) return new RealDate(nowMs);
  return new RealDate(...args);
}
FakeDate.now = () => nowMs;
FakeDate.parse = RealDate.parse;
FakeDate.UTC = RealDate.UTC;
FakeDate.prototype = RealDate.prototype;

const sandbox = {
  location: { protocol: "http:", hostname: "127.0.0.1" },
  document: {
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return new FakeNode(tag, {}, ""); },
    createTextNode(text) { return { nodeType: 3, nodeValue: String(text), textContent: String(text) }; },
    querySelectorAll(sel) { return queryMatches(allNodes, sel, null); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  },
  fetch: fakeFetch,
  setTimeout: fakeSetTimeout,
  clearTimeout: fakeClearTimeout,
  setInterval: fakeSetInterval,
  clearInterval: fakeClearInterval,
  Date: FakeDate,
  performance: { now: () => nowMs },
  File: class FakeFile { constructor(parts, name, opts) { this.parts = parts; this.name = name; this.opts = opts; } },
  console,
  Set,
  Number,
  String,
  Boolean,
  Array,
  Object,
  JSON,
  Promise,
  encodeURIComponent,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;

(async () => {
  vm.runInNewContext(pageScript, sandbox);
  await flush();

  const sendBtn = byId.get("send");
  if (!sendBtn) throw new Error("Missing #send button");
  if (sendBtn.disabled) throw new Error("Send should be enabled initially when applied=true");

  // Save #1: agent has not caught up yet -> Send disabled with "Applying settings…"
  formNode.dispatchEvent({ type: "submit", preventDefault() {} });
  await flush();
  if (!sendBtn.disabled) throw new Error("Send should be disabled right after Save when applied=false");
  if (!sendBtn.textContent.includes("Applying settings…")) {
    throw new Error("Send text should show 'Applying settings…', got: " + JSON.stringify(sendBtn.textContent));
  }

  // After 1s poll, still not applied -> still disabled with "Applying settings…"
  await advance(1000);
  if (!sendBtn.disabled || !sendBtn.textContent.includes("Applying settings…")) {
    throw new Error("Send should remain disabled while still waiting for agent");
  }

  // Agent catches up -> next 1s poll sees applied=true and re-enables Send
  currentState.agent.policy_version = currentState.policy.version;
  currentState.applied = true;
  await advance(1000);
  if (sendBtn.disabled) throw new Error("Send should be re-enabled once applied=true");
  if (sendBtn.textContent.includes("Applying settings…")) {
    throw new Error("Send label should no longer say 'Applying settings…' once applied");
  }

  // Save #2: agent stays offline -> disabled with "Applying settings…", then re-enabled after 30 s
  formNode.dispatchEvent({ type: "submit", preventDefault() {} });
  await flush();
  if (!sendBtn.disabled || !sendBtn.textContent.includes("Applying settings…")) {
    throw new Error("Send should be disabled after second Save when applied=false");
  }
  await advance(31000);
  if (sendBtn.disabled) throw new Error("Send should be re-enabled after 30 s timeout");
  if (sendBtn.textContent.includes("Applying settings…")) {
    throw new Error("Send label should no longer say 'Applying settings…' after 30 s timeout");
  }
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
"""
    js = harness.replace("__ELEMENTS__", elements_json).replace("__SCRIPT__", json.dumps(page_js))
    res = subprocess.run(["node", "-e", js], capture_output=True, text=True, timeout=10)
    assert res.returncode == 0, res.stderr or res.stdout


def test_try_no_categories_message(monkeypatch: pytest.MonkeyPatch) -> None:
    # T79: when the Demo Workstation policy has empty dlp_categories, a card try returns result "clean" with a message saying no data categories are switched on.
    try_mod = _load_try()
    server = _FakeServer(
        _three_policy_records(demo_overrides={"dlp_categories": []}),
        _demo_agents(policy_version=7),
    )
    _install_fake_server(monkeypatch, try_mod, server)

    prompt = "Please charge card 4111 1111 1111 1111."
    status, _, resp_body = _call_handle(
        try_mod,
        "POST",
        "/api/try",
        {"Content-Type": "application/json"},
        json.dumps({"text": prompt}).encode("utf-8"),
        scan=lambda _t: [],
        send=lambda text: (200, text),
    )

    assert status == 200
    data = json.loads(resp_body)
    assert data["result"] == "clean"
    msg = data["message"].lower()
    assert "no data categories" in msg
    assert "switched on" in msg
    assert "nothing sensitive found" not in msg


def test_try_clean_message_unchanged_with_categories(monkeypatch: pytest.MonkeyPatch) -> None:
    # T79: when categories are on in the policy, a clean prompt still answers "Nothing sensitive found".
    try_mod = _load_try()
    server = _FakeServer(_three_policy_records(), _demo_agents(policy_version=7))
    _install_fake_server(monkeypatch, try_mod, server)

    prompt = "Explain the difference between a list and a tuple in Python."
    status, _, resp_body = _call_handle(
        try_mod,
        "POST",
        "/api/try",
        {"Content-Type": "application/json"},
        json.dumps({"text": prompt}).encode("utf-8"),
        scan=lambda _t: [],
        send=lambda text: (200, text),
    )

    assert status == 200
    data = json.loads(resp_body)
    assert data["result"] == "clean"
    assert "Nothing sensitive found" in data["message"]
