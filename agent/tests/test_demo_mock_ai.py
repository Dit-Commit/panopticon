"""T25: mock-ai reply handler (demo/mock-ai/server.py)."""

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
