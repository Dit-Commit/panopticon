"""T11a: process lookup for a client source port (panopticon_agent/proc.py).

The tests follow the T11a card in docs/TASKS.md, one test per row of its test list.
Decision they rely on (docs/DECISIONS.md): A65.

Every test uses SimpleNamespace fakes or monkeypatched psutil functions; no test
depends on real sockets or running processes on this machine.
"""

from types import SimpleNamespace
from typing import Any

import psutil
import pytest

from panopticon_agent.proc import PROXY_PORT, _all_tcp_connections, process_for_port


def test_finds_client_process() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 8899),
        pid=42,
    )

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=lambda pid: {42: "Safari"}[pid],
    )

    assert PROXY_PORT == 8899
    assert result == "Safari"


def test_ignores_other_remote_port() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 443),
        pid=42,
    )

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=lambda pid: "Safari",
    )

    assert result is None


def test_no_connection_returns_none() -> None:
    result = process_for_port(
        50123,
        list_connections=lambda: [],
        process_name=lambda pid: "Safari",
    )

    assert result is None


def test_pid_none_returns_none() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 8899),
        pid=None,
    )

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=lambda pid: "Safari",
    )

    assert result is None


def test_access_denied_returns_none() -> None:
    def raise_denied() -> list[Any]:
        raise psutil.AccessDenied()

    result = process_for_port(
        50123,
        list_connections=raise_denied,
        process_name=lambda pid: "Safari",
    )

    assert result is None


def test_process_gone_returns_none() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 8899),
        pid=42,
    )

    def raise_gone(pid: int) -> str:
        raise psutil.NoSuchProcess(pid)

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=raise_gone,
    )

    assert result is None


def test_long_name_is_cut() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 8899),
        pid=42,
    )
    long_name = "a" * 300

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=lambda pid: long_name,
    )

    assert result == "a" * 128
    assert len(result) == 128


def test_default_lister_falls_back_per_process(monkeypatch: pytest.MonkeyPatch) -> None:
    def deny_net_connections(kind: str = "inet") -> list[Any]:
        assert kind == "tcp"
        raise psutil.AccessDenied()

    class _DeniedProc:
        pid = 10

        def net_connections(self, kind: str = "inet") -> list[Any]:
            assert kind == "tcp"
            raise psutil.AccessDenied(pid=self.pid)

    class _OkProc:
        pid = 42

        def net_connections(self, kind: str = "inet") -> list[Any]:
            assert kind == "tcp"
            return [
                SimpleNamespace(laddr=("127.0.0.1", 50123), raddr=("127.0.0.1", 8899)),
                SimpleNamespace(laddr=("127.0.0.1", 50124), raddr=("127.0.0.1", 443)),
            ]

    monkeypatch.setattr(psutil, "net_connections", deny_net_connections)
    monkeypatch.setattr(psutil, "process_iter", lambda *args, **kwargs: [_DeniedProc(), _OkProc()])

    conns = _all_tcp_connections()

    assert [(c.laddr, c.raddr, c.pid) for c in conns] == [
        (("127.0.0.1", 50123), ("127.0.0.1", 8899), 42),
        (("127.0.0.1", 50124), ("127.0.0.1", 443), 42),
    ]


def test_os_error_returns_none() -> None:
    def raise_os_error() -> list[Any]:
        raise OSError(22, "Invalid argument")

    result_from_lister = process_for_port(
        50123,
        list_connections=raise_os_error,
        process_name=lambda pid: "Safari",
    )
    assert result_from_lister is None

    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=("127.0.0.1", 8899),
        pid=42,
    )

    def raise_os_error_for_pid(pid: int) -> str:
        raise OSError(22, "Invalid argument")

    result_from_namer = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=raise_os_error_for_pid,
    )
    assert result_from_namer is None


def test_fallback_skips_process_with_os_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def deny_net_connections(kind: str = "inet") -> list[Any]:
        assert kind == "tcp"
        raise psutil.AccessDenied()

    class _FirstProc:
        pid = 10

        def net_connections(self, kind: str = "inet") -> list[Any]:
            assert kind == "tcp"
            return [SimpleNamespace(laddr=("127.0.0.1", 50123), raddr=("127.0.0.1", 8899))]

    class _BrokenProc:
        pid = 20

        def net_connections(self, kind: str = "inet") -> list[Any]:
            assert kind == "tcp"
            raise OSError(22, "Invalid argument")

    class _ThirdProc:
        pid = 42

        def net_connections(self, kind: str = "inet") -> list[Any]:
            assert kind == "tcp"
            return [SimpleNamespace(laddr=("127.0.0.1", 50124), raddr=("127.0.0.1", 443))]

    monkeypatch.setattr(psutil, "net_connections", deny_net_connections)
    monkeypatch.setattr(
        psutil,
        "process_iter",
        lambda *args, **kwargs: [_FirstProc(), _BrokenProc(), _ThirdProc()],
    )

    conns = _all_tcp_connections()

    assert [(c.laddr, c.raddr, c.pid) for c in conns] == [
        (("127.0.0.1", 50123), ("127.0.0.1", 8899), 10),
        (("127.0.0.1", 50124), ("127.0.0.1", 443), 42),
    ]


def test_listening_socket_skipped() -> None:
    conn = SimpleNamespace(
        laddr=("127.0.0.1", 50123),
        raddr=(),
        pid=42,
    )

    result = process_for_port(
        50123,
        list_connections=lambda: [conn],
        process_name=lambda pid: "Safari",
    )

    assert result is None

