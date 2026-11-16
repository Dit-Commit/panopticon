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

import panopticon_agent.__main__ as main_mod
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
from panopticon_agent.local_ai import Listener, LocalAIWatch
from panopticon_agent.mcp_scan import McpServer, McpWatch
from panopticon_agent.pac import pac_for, serve_pac  # noqa: F401
from panopticon_agent.sync import SERVER_URL_DEFAULT, Sync
from panopticon_agent.tray import Notifier

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "contract") not in sys.path:
    sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

EVENT_VALIDATOR = validator_for("agent-event.schema.json")
REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text())
AGENT_ID = REGISTER["agent_id"]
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


# --- T15: flags, local scan API, notifier, scanner tick ---


class _FakeSyncState:
    """Minimal stand-in for Sync exposing .agent_id and .policy."""

    def __init__(self, *, agent_id: str | None, policy: dict | None) -> None:
        self.agent_id = agent_id
        self.policy = policy


class _FakeOutbox:
    """Minimal stand-in for EventQueue recording queued events."""

    def __init__(self) -> None:
        self.events: list[dict] = []

    def put(self, event: dict) -> None:
        self.events.append(event)


class _FakeMcpWatch:
    """Minimal stand-in for McpWatch recording changes() calls."""

    def __init__(self) -> None:
        self.calls: list[list[McpServer]] = []

    def changes(self, servers: list[McpServer]) -> list[McpServer]:
        self.calls.append(list(servers))
        return list(servers)


def test_extension_id_flag_repeatable() -> None:
    # A67 / T15: --extension-id is repeatable and collected as a tuple of ids.
    cfg = parse_args(["--extension-id", "a", "--extension-id", "b"])
    assert cfg.extension_ids == ("a", "b")


def test_localscan_not_started_without_ids(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A67 / T15: serve_localscan is not started when no --extension-id is given.
    monkeypatch.setattr(Sync, "tick", lambda self: None)
    calls: list[dict] = []

    def fake_serve_localscan(**kwargs):
        calls.append(kwargs)
        return _FakePacServer()

    monkeypatch.setattr(main_mod, "serve_localscan", fake_serve_localscan)

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert calls == []


def test_localscan_started_with_ids(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A67 / T15: --extension-id starts serve_localscan with extension_ids={...} and shuts it down on exit.
    monkeypatch.setattr(Sync, "tick", lambda self: None)
    localscan_server = _FakePacServer()
    calls: list[dict] = []

    def fake_serve_localscan(*, extension_ids: set[str], get_policy, **kwargs):
        calls.append({"extension_ids": extension_ids, "get_policy": get_policy, **kwargs})
        return localscan_server

    monkeypatch.setattr(main_mod, "serve_localscan", fake_serve_localscan)

    ext_id = "abcdefghijklmnopabcdefghijklmnop"
    rc = main(
        [
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
            "--extension-id",
            ext_id,
        ],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert len(calls) == 1
    assert calls[0]["extension_ids"] == {ext_id}
    assert calls[0]["get_policy"]() == POLICY
    assert localscan_server.shutdown_called is True


def test_addon_gets_notifier(tmp_path: Path) -> None:
    # A61 / A63 / T15: build_agent wires a tray.Notifier using agent.current_policy into the addon.
    cfg = Config(server_url="http://localhost:3000", data_dir=tmp_path / "data", fallback_policy_path=EXAMPLE_POLICY_PATH)
    agent = build_agent(cfg)

    assert isinstance(agent.addon._notify, Notifier)
    assert agent.addon._notify._get_policy() == POLICY


def test_scanner_tick_queues_local_ai_events() -> None:
    # A65 / T15: registered sync + one exposure queues one schema-valid local_ai_exposed event.
    sync = _FakeSyncState(agent_id=AGENT_ID, policy=dict(POLICY))
    outbox = _FakeOutbox()
    listeners = [Listener("0.0.0.0", 11434, "ollama", "ollama serve")]

    main_mod.scanner_tick(
        sync=sync,
        outbox=outbox,
        local_watch=LocalAIWatch(),
        mcp_watch=McpWatch(),
        list_listeners=lambda: listeners,
        mcp_paths=[],
    )

    assert len(outbox.events) == 1
    event = outbox.events[0]
    assert [e.message for e in EVENT_VALIDATOR.iter_errors(event)] == []
    assert event["event_type"] == "local_ai_exposed"
    assert event["agent_id"] == AGENT_ID
    assert event["policy_version"] == POLICY["policy_version"]
    assert event["local_ai"] == {
        "port": 11434,
        "bind_address": "0.0.0.0",
        "server": "Ollama",
    }


def test_scanner_tick_skips_when_not_registered() -> None:
    # A42 / T15: when agent_id is None, scanner_tick queues no event and does not raise.
    sync = _FakeSyncState(agent_id=None, policy=dict(POLICY))
    outbox = _FakeOutbox()
    listeners = [Listener("0.0.0.0", 11434, "ollama", "ollama serve")]

    main_mod.scanner_tick(
        sync=sync,
        outbox=outbox,
        local_watch=LocalAIWatch(),
        mcp_watch=McpWatch(),
        list_listeners=lambda: listeners,
        mcp_paths=[],
    )

    assert outbox.events == []


def test_scanner_tick_mcp_logs_count_only(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    # A64 / T15: MCP server changes are logged as counts only (no server names) and queue no event.
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "secret-a": {"command": "npx"},
                    "secret-b": {"command": "uvx"},
                }
            }
        )
    )
    sync = _FakeSyncState(agent_id=AGENT_ID, policy=dict(POLICY))
    outbox = _FakeOutbox()

    with caplog.at_level(logging.INFO):
        main_mod.scanner_tick(
            sync=sync,
            outbox=outbox,
            local_watch=LocalAIWatch(),
            mcp_watch=McpWatch(),
            list_listeners=lambda: [],
            mcp_paths=[("Claude Desktop", cfg)],
        )

    assert outbox.events == []
    messages = "\n".join(r.getMessage() for r in caplog.records)
    assert "2" in messages
    assert "secret-a" not in messages
    assert "secret-b" not in messages


def test_scanner_tick_survives_errors(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    # T15: an error in list_listeners is caught (class name only) and the MCP scan still runs.
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(json.dumps({"mcpServers": {"fs": {"command": "npx"}}}))

    def broken_listeners() -> list[Listener]:
        raise RuntimeError("boom SECRET listener")

    sync = _FakeSyncState(agent_id=AGENT_ID, policy=dict(POLICY))
    outbox = _FakeOutbox()
    mcp_watch = _FakeMcpWatch()

    with caplog.at_level(logging.INFO):
        main_mod.scanner_tick(
            sync=sync,
            outbox=outbox,
            local_watch=LocalAIWatch(),
            mcp_watch=mcp_watch,
            list_listeners=broken_listeners,
            mcp_paths=[("Claude Desktop", cfg)],
        )

    assert len(mcp_watch.calls) == 1
    assert mcp_watch.calls[0] == [McpServer("Claude Desktop", "fs", "stdio", "npx")]
    assert any("RuntimeError" in r.getMessage() for r in caplog.records)
    assert all("SECRET" not in r.getMessage() for r in caplog.records)

