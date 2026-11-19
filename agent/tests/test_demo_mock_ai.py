"""T25: mock-ai reply handler (demo/mock-ai/server.py)."""

import base64
import importlib.util
import json
import logging
from pathlib import Path
from types import ModuleType

import pytest

REPO = Path(__file__).resolve().parents[2]
SERVER_PATH = REPO / "demo" / "mock-ai" / "server.py"


def _load_server() -> ModuleType:
    """Load demo/mock-ai/server.py by file path (folder name has a dash)."""
    spec = importlib.util.spec_from_file_location("demo_mock_ai_server", SERVER_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_mock_ai_chat_reply() -> None:
    # T25: POST /v1/chat with a JSON body returns 200 and a non-empty canned dict reply.
    server = _load_server()
    body = json.dumps({"prompt": "Hello"}).encode("utf-8")
    status, data = server.reply("POST", "/v1/chat", body)

    assert status == 200
    assert isinstance(data, dict)
    assert len(data) > 0


def test_mock_ai_unknown_path() -> None:
    # T25: unknown routes such as GET /x return 404.
    server = _load_server()
    status, data = server.reply("GET", "/x", b"")

    assert status == 404
    assert isinstance(data, dict)


def test_mock_ai_logs_size_only(caplog: pytest.LogCaptureFixture) -> None:
    # T25 / AGENTS.md privacy: reply() logs sizes only and never logs prompt text or card digits.
    server = _load_server()
    body = json.dumps({"prompt": "card 4111 1111 1111 1111"}).encode("utf-8")

    with caplog.at_level(logging.DEBUG):
        status, _ = server.reply("POST", "/v1/chat", body)

    assert status == 200
    assert len(caplog.records) >= 1
    for record in caplog.records:
        msg = record.getMessage()
        assert "4111 1111 1111 1111" not in msg
        assert "4111111111111111" not in msg


def test_openssl_san_lists_every_host() -> None:
    # T77 / E174: the certificate names every alias traffic-gen asks for.
    server = _load_server()
    cmd = server.openssl_command(Path("/k.pem"), Path("/c.pem"), ["mock-ai", "demo-writer"])
    assert "subjectAltName=DNS:mock-ai,DNS:demo-writer" in cmd
    assert "/CN=mock-ai" in cmd
    default = server.openssl_command(Path("/k.pem"), Path("/c.pem"))
    assert "subjectAltName=DNS:mock-ai" in default


# --- T70 ---


def test_mock_ai_echoes_received(caplog: pytest.LogCaptureFixture) -> None:
    # T70: reply("POST", "/v1/chat", body) echoes the body text in data["received"] without logging body text.
    server = _load_server()
    body_text = json.dumps({"messages": [{"role": "user", "content": "card 4111 1111 1111 1111"}]})
    body = body_text.encode("utf-8")

    with caplog.at_level(logging.DEBUG):
        status, data = server.reply("POST", "/v1/chat", body)

    assert status == 200
    assert data["received"] == body_text
    for record in caplog.records:
        msg = record.getMessage()
        assert body_text not in msg
        assert "4111 1111 1111 1111" not in msg
        assert "4111111111111111" not in msg


def test_mock_ai_received_capped() -> None:
    # T70: reply("POST", "/v1/chat", body) caps data["received"] to the first 4000 characters.
    server = _load_server()
    text = ("a" * 5000) + ("b" * 5000)
    status, data = server.reply("POST", "/v1/chat", text.encode("utf-8"))

    assert status == 200
    assert len(data["received"]) == 4000
    assert data["received"] == text[:4000]


# --- T70 fix round ---


def test_mock_ai_truncated_flag() -> None:
    # T70 fix round: reply() sets truncated=False for a 100-char body and truncated=True for a 10,000-char body.
    server = _load_server()

    status_short, data_short = server.reply("POST", "/v1/chat", b"a" * 100)
    status_long, data_long = server.reply("POST", "/v1/chat", b"a" * 10_000)

    assert status_short == 200
    assert data_short["truncated"] is False
    assert status_long == 200
    assert data_long["truncated"] is True


# --- T72 ---


def test_mock_ai_reply_echo_and_b64() -> None:
    # T72: POST /v1/chat returns reply_echo starting with "You wrote: " + body and received_b64 decoding to the body.
    server = _load_server()
    body_text = json.dumps({"messages": [{"role": "user", "content": "Hello [REDACTED:email_1]"}]})
    body = body_text.encode("utf-8")

    status, data = server.reply("POST", "/v1/chat", body)

    assert status == 200
    assert data["reply_echo"].startswith("You wrote: " + body_text)
    assert base64.b64decode(data["received_b64"]).decode("utf-8") == body_text
