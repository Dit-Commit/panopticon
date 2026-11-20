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


# --- T74 ---


def test_mock_ai_reads_up_to_11_mb(monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B98: mock-ai reads a 10 MiB request body whole while still cutting the echo to MAX_ECHO_CHARS.
    import io

    class _TrackingBytesIO(io.BytesIO):
        def __init__(self, initial_bytes: bytes) -> None:
            super().__init__(initial_bytes)
            self.closed_pos: int | None = None

        def close(self) -> None:
            if not self.closed:
                self.closed_pos = self.tell()
            super().close()

    class _FakeSocket:
        def __init__(self, raw_request: bytes) -> None:
            self.rfile = _TrackingBytesIO(raw_request)
            self.wbuf = bytearray()

        def makefile(self, _mode: str, *_args: object, **_kwargs: object) -> _TrackingBytesIO:
            return self.rfile

        def sendall(self, data: bytes) -> None:
            self.wbuf.extend(data)

        def setsockopt(self, *_args: object) -> None:
            pass

        def settimeout(self, *_args: object) -> None:
            pass

        def close(self) -> None:
            pass

    server = _load_server()
    payload = b"a" * (10 * 1024 * 1024)
    seen_lengths: list[int] = []
    orig_reply = server.reply

    def spy_reply(method: str, path: str, body: bytes) -> tuple[int, dict]:
        seen_lengths.append(len(body))
        return orig_reply(method, path, body)

    monkeypatch.setattr(server, "reply", spy_reply)

    raw_http = (
        f"POST /v1/chat HTTP/1.0\r\n"
        f"Host: mock-ai\r\n"
        f"Content-Length: {len(payload)}\r\n"
        f"\r\n"
    ).encode("utf-8") + payload
    sock = _FakeSocket(raw_http)
    server.Handler(sock, ("127.0.0.1", 12345), None)  # type: ignore[arg-type]

    assert seen_lengths == [len(payload)]
    read_pos = sock.rfile.closed_pos if sock.rfile.closed else sock.rfile.tell()
    assert read_pos == len(raw_http)

    head, _, json_body = bytes(sock.wbuf).partition(b"\r\n\r\n")
    assert b" 200 " in head.splitlines()[0]
    data = json.loads(json_body)
    assert len(data["received"]) == server.MAX_ECHO_CHARS
    assert data["truncated"] is True


def test_mock_ai_cert_tmp_name_unique(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B59: ensure_certificate writes to a unique temp filename in cert_dir on each call and puts the final file in place.
    import subprocess

    server = _load_server()
    cert_dir = tmp_path / "certs"
    key_dir = tmp_path / "keys"
    tmp_paths: list[Path] = []

    def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        out_path = Path(cmd[cmd.index("-out") + 1])
        key_path = Path(cmd[cmd.index("-keyout") + 1])
        tmp_paths.append(out_path)
        out_path.write_text("cert", encoding="utf-8")
        key_path.write_text("key", encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(server.subprocess, "run", fake_run)

    cert1, key1 = server.ensure_certificate(cert_dir, key_dir)
    cert1.unlink()
    key1.unlink()
    cert2, _key2 = server.ensure_certificate(cert_dir, key_dir)

    assert len(tmp_paths) == 2
    assert all(p.parent == cert_dir for p in tmp_paths)
    assert tmp_paths[0].name != tmp_paths[1].name
    assert cert2.is_file()
    assert not tmp_paths[0].exists()
    assert not tmp_paths[1].exists()


def test_mock_ai_key_dir_chmod_existing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T74 / B59: ensure_certificate sets an existing key_dir's mode from 0755 to 0700.
    import stat
    import subprocess
    import sys

    if sys.platform == "win32":
        pytest.skip("POSIX permissions only")

    server = _load_server()
    cert_dir = tmp_path / "certs"
    key_dir = tmp_path / "keys"
    key_dir.mkdir(mode=0o755)
    key_dir.chmod(0o755)

    def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        Path(cmd[cmd.index("-out") + 1]).write_text("cert", encoding="utf-8")
        Path(cmd[cmd.index("-keyout") + 1]).write_text("key", encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(server.subprocess, "run", fake_run)

    server.ensure_certificate(cert_dir, key_dir)
    assert stat.S_IMODE(key_dir.stat().st_mode) == 0o700
