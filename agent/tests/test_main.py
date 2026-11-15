"""T13: start the agent in one process (panopticon_agent.__main__, pac.pac_for).

The tests follow the T13 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A2, A10, A29, A33, A35, A41, A51-A55,
and B22, B26.

Every test uses tmp_path for the data folder, fakes for serve_pac and run_proxy,
and a fake wait for the sync loop. No test starts mitmproxy, the PAC server, a
socket or a long-running thread.
"""

import json
import logging
import os
import platform
import stat
import sys
import threading
from pathlib import Path

import pytest

from panopticon_agent.__main__ import (
    PROXY_HOST,
    PROXY_PORT,
    TICK_SECONDS,
    Agent,
    Config,
    build_agent,
    default_data_dir,
    ensure_data_dir,
    main,
    parse_args,
    run_sync_loop,
)
from panopticon_agent.pac import pac_for, serve_pac  # noqa: F401
from panopticon_agent.sync import SERVER_URL_DEFAULT, Sync

REPO = Path(__file__).resolve().parents[2]
EXAMPLE_POLICY_PATH = REPO / "contract/examples/policy-effective.json"
POLICY = json.loads(EXAMPLE_POLICY_PATH.read_text())


class _FakePacServer:
    """Minimal stand-in for ThreadingHTTPServer that only records shutdown()."""

    def __init__(self) -> None:
        self.shutdown_called = False

    def shutdown(self) -> None:
        self.shutdown_called = True


def test_default_data_dir_per_os(tmp_path: Path) -> None:
    # A53: per-OS user data folder on macOS, Linux (with/without XDG_DATA_HOME), Windows.
    home = tmp_path / "home"
    xdg = str(tmp_path / "xdg")
    local_app_data = str(tmp_path / "LocalAppData")

    assert default_data_dir("Darwin", home, {}) == home / "Library" / "Application Support" / "Panopticon"
    assert default_data_dir("Linux", home, {}) == home / ".local" / "share" / "panopticon"
    assert default_data_dir("Linux", home, {"XDG_DATA_HOME": xdg}) == Path(xdg) / "panopticon"
    assert default_data_dir("Windows", home, {"LOCALAPPDATA": local_app_data}) == Path(local_app_data) / "Panopticon"


def test_data_dir_is_private(tmp_path: Path) -> None:
    # B22 / A53: data folder is created with mode 0700 on POSIX systems.
    if sys.platform == "win32":
        pytest.skip("POSIX permissions only")

    target = tmp_path / "p"
    result = ensure_data_dir(target)

    assert result == target
    assert target.is_dir()
    assert stat.S_IMODE(target.stat().st_mode) == 0o700


def test_parse_args_defaults() -> None:
    # A51 / A53: empty argv selects SERVER_URL_DEFAULT, OS data dir, and example policy.
    cfg = parse_args([])

    assert isinstance(cfg, Config)
    assert cfg.server_url == SERVER_URL_DEFAULT
    assert cfg.data_dir == default_data_dir(platform.system(), Path.home(), os.environ)
    assert cfg.fallback_policy_path == EXAMPLE_POLICY_PATH


def test_parse_args_overrides(tmp_path: Path) -> None:
    # A53: --server, --data-dir, and --fallback-policy override the defaults.
    data_dir = tmp_path / "X"
    fallback = tmp_path / "Y.json"
    cfg = parse_args(
        [
            "--server",
            "http://srv:3000",
            "--data-dir",
            str(data_dir),
            "--fallback-policy",
            str(fallback),
        ]
    )

    assert cfg.server_url == "http://srv:3000"
    assert cfg.data_dir == data_dir
    assert cfg.fallback_policy_path == fallback


def test_build_agent_wires_one_outbox_and_one_sync(tmp_path: Path) -> None:
    # A29 / A33 / A41: one outbox.db and one state.json in data_dir, shared with the addon.
    data_dir = tmp_path / "data"
    cfg = Config(server_url="http://localhost:3000", data_dir=data_dir, fallback_policy_path=EXAMPLE_POLICY_PATH)

    agent = build_agent(cfg)

    assert isinstance(agent, Agent)
    assert Path(agent.outbox._path) == data_dir / "outbox.db"
    assert agent.sync._state_path == data_dir / "state.json"
    assert agent.addon._sync is agent.sync
    assert agent.addon._outbox is agent.outbox


def test_current_policy_prefers_synced(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A10 / A51: current_policy() returns sync.policy when set, else the fallback policy.
    cfg = Config(server_url="http://localhost:3000", data_dir=tmp_path / "data", fallback_policy_path=EXAMPLE_POLICY_PATH)
    agent = build_agent(cfg)

    assert agent.current_policy() == POLICY

    synced_policy = dict(POLICY)
    synced_policy["version"] = 99
    monkeypatch.setattr(type(agent.sync), "policy", property(lambda self: synced_policy))

    assert agent.current_policy() == synced_policy


def test_missing_fallback_file_means_none(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    # A51: missing fallback policy file does not raise, returns None, and logs a WARNING.
    missing = tmp_path / "missing-policy.json"
    cfg = Config(server_url="http://localhost:3000", data_dir=tmp_path / "data", fallback_policy_path=missing)

    with caplog.at_level(logging.WARNING):
        agent = build_agent(cfg)

    assert agent.current_policy() is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_proxy_options_are_loopback(tmp_path: Path) -> None:
    # A2: proxy listens on 127.0.0.1:8899 only.
    cfg = Config(server_url="http://localhost:3000", data_dir=tmp_path / "data", fallback_policy_path=EXAMPLE_POLICY_PATH)
    agent = build_agent(cfg)
    opts = agent.proxy_options()

    assert PROXY_HOST == "127.0.0.1"
    assert PROXY_PORT == 8899
    assert opts["listen_host"] == "127.0.0.1"
    assert opts["listen_port"] == 8899


def test_sync_loop_survives_exceptions(caplog: pytest.LogCaptureFixture) -> None:
    # B26 / A55: sync loop catches exceptions from tick(), logs class name only, and continues.
    calls = 0

    class _FakeSync:
        def tick(self) -> None:
            nonlocal calls
            calls += 1
            if calls <= 2:
                raise RuntimeError("boom SECRET payload")

    stop = threading.Event()
    wait_calls = 0

    def fake_wait(timeout: float) -> bool:
        nonlocal wait_calls
        wait_calls += 1
        if wait_calls >= 4:
            stop.set()
            return True
        return False

    with caplog.at_level(logging.DEBUG):
        run_sync_loop(_FakeSync(), stop, wait=fake_wait)

    assert calls == 4
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("RuntimeError" in msg for msg in warnings)
    assert all("SECRET" not in r.getMessage() for r in caplog.records)


def test_sync_loop_waits_interval() -> None:
    # A55: sync loop passes TICK_SECONDS to wait() on each iteration.
    class _FakeSync:
        def tick(self) -> None:
            pass

    stop = threading.Event()
    waits: list[float] = []

    def fake_wait(timeout: float) -> bool:
        waits.append(timeout)
        if len(waits) >= 2:
            stop.set()
            return True
        return False

    run_sync_loop(_FakeSync(), stop, wait=fake_wait)

    assert waits == [TICK_SECONDS, TICK_SECONDS]


def test_main_starts_and_stops_everything(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A41 / A55: main wires PAC getter, starts daemon sync thread, runs proxy, and shuts down cleanly.
    tick_calls: list[Sync] = []
    monkeypatch.setattr(Sync, "tick", lambda self: tick_calls.append(self))

    pac_server = _FakePacServer()
    captured_getter = None
    captured_policy_during_proxy = None
    threads_before = set(threading.enumerate())
    spawned_threads: set[threading.Thread] = set()

    def fake_serve_pac(get_policy):
        nonlocal captured_getter
        captured_getter = get_policy
        return pac_server

    def fake_run_proxy(agent: Agent) -> None:
        nonlocal captured_policy_during_proxy
        spawned_threads.update(set(threading.enumerate()) - threads_before)
        captured_policy_during_proxy = captured_getter() if captured_getter is not None else None
        assert captured_policy_during_proxy == agent.current_policy()

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=fake_serve_pac,
        run_proxy=fake_run_proxy,
    )

    assert rc == 0
    assert captured_getter is not None
    assert captured_policy_during_proxy == POLICY
    assert len(spawned_threads) >= 1
    assert all(t.daemon for t in spawned_threads)
    assert all(not t.is_alive() for t in spawned_threads)
    assert pac_server.shutdown_called is True


def test_main_stops_on_keyboard_interrupt(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A55: KeyboardInterrupt from run_proxy stops the sync thread and PAC server and returns 0.
    tick_calls: list[Sync] = []
    monkeypatch.setattr(Sync, "tick", lambda self: tick_calls.append(self))

    pac_server = _FakePacServer()
    threads_before = set(threading.enumerate())
    spawned_threads: set[threading.Thread] = set()

    def fake_serve_pac(get_policy):
        return pac_server

    def fake_run_proxy(agent: Agent) -> None:
        spawned_threads.update(set(threading.enumerate()) - threads_before)
        raise KeyboardInterrupt

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=fake_serve_pac,
        run_proxy=fake_run_proxy,
    )

    assert rc == 0
    assert len(spawned_threads) >= 1
    assert all(not t.is_alive() for t in spawned_threads)
    assert pac_server.shutdown_called is True


def test_pac_follows_the_current_policy() -> None:
    # A52: pac_for(get_policy) returns all-DIRECT when policy is None, and updates when policy changes.
    current: list[dict | None] = [None]
    get_policy = lambda: current[0]  # noqa: E731

    pac_none = pac_for(get_policy)
    assert "FindProxyForURL" in pac_none
    assert 'return "DIRECT";' in pac_none
    assert "PROXY " not in pac_none

    current[0] = POLICY
    pac_first = pac_for(get_policy)
    assert f"PROXY {PROXY_HOST}:{PROXY_PORT}" in pac_first
    assert '"chatgpt.com"' in pac_first

    updated = dict(POLICY)
    updated["ai_tool_domains"] = dict(POLICY["ai_tool_domains"])
    updated["ai_tool_domains"]["CustomAI"] = ["custom-ai.example"]
    current[0] = updated
    pac_second = pac_for(get_policy)
    assert '"custom-ai.example"' in pac_second


def test_main_install_subcommand(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A57 / T10: `install` subcommand calls osconf.install without starting proxy or PAC server.
    import panopticon_agent.osconf as osconf

    data_dir = tmp_path / "data"
    calls: list[dict] = []
    next_result: list[str] = []

    def fake_install(**kwargs) -> list[str]:
        calls.append(kwargs)
        return list(next_result)

    monkeypatch.setattr(osconf, "install", fake_install)

    def fail_if_called(*args, **kwargs):
        raise AssertionError("proxy/PAC must not start for install subcommand")

    assert main(["install", "--data-dir", str(data_dir)], serve_pac=fail_if_called, run_proxy=fail_if_called) == 0
    assert len(calls) == 1
    assert calls[0]["data_dir"] == data_dir
    assert calls[0]["pac_url"] == "http://127.0.0.1:8898/proxy.pac"

    next_result = ["something failed"]
    assert main(["install", "--data-dir", str(data_dir)], serve_pac=fail_if_called, run_proxy=fail_if_called) == 1


def test_main_uninstall_subcommand(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A57 / T10: `uninstall` subcommand calls osconf.uninstall without starting proxy or PAC server.
    import panopticon_agent.osconf as osconf

    data_dir = tmp_path / "data"
    calls: list[dict] = []
    next_result: list[str] = []

    def fake_uninstall(**kwargs) -> list[str]:
        calls.append(kwargs)
        return list(next_result)

    monkeypatch.setattr(osconf, "uninstall", fake_uninstall)

    def fail_if_called(*args, **kwargs):
        raise AssertionError("proxy/PAC must not start for uninstall subcommand")

    assert main(["uninstall", "--data-dir", str(data_dir)], serve_pac=fail_if_called, run_proxy=fail_if_called) == 0
    assert len(calls) == 1
    assert calls[0]["data_dir"] == data_dir

    next_result = ["something failed"]
    assert main(["uninstall", "--data-dir", str(data_dir)], serve_pac=fail_if_called, run_proxy=fail_if_called) == 1

