"""T13: start the agent in one process (panopticon_agent.__main__, pac.pac_for).

The tests follow the T13 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A2, A10, A29, A33, A35, A41, A51-A55,
and B22, B26.

Every test uses tmp_path for the data folder, fakes for serve_pac and run_proxy,
and a fake wait for the sync loop. No test starts mitmproxy, the PAC server, a
socket or a long-running thread.
"""

import copy
import inspect
import json
import logging
import os
import platform
import shutil
import stat
import subprocess
import sys
import threading
import time
import urllib.request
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
    load_fallback_policy,
    main,
    parse_args,
    run_sync_loop,
)
from panopticon_agent import local_ai, mcp_scan
from panopticon_agent import sync as sync_mod
from panopticon_agent.dlp import tier2 as tier2_mod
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
    """Minimal stand-in for ThreadingHTTPServer that records shutdown() and no-ops server_close()."""

    def __init__(self) -> None:
        self.shutdown_called = False

    def shutdown(self) -> None:
        self.shutdown_called = True

    def server_close(self) -> None:
        pass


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


def test_addon_gets_notifier(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A61 / A63 / T15 / A118: build_agent wires a tray.Notifier using agent.current_policy into the addon.
    import panopticon_agent.tray as tray_mod

    calls: list[tuple[str, str, list[str]]] = []
    built: list["_FakeNotifier"] = []

    class _FakeNotifier:
        def __init__(self, *, get_policy=None) -> None:
            self.get_policy = get_policy
            built.append(self)

        def __call__(
            self, tool: str, action: str, categories: list[str], reason: str | None = None
        ) -> None:
            calls.append((tool, action, list(categories)))

    monkeypatch.setattr(tray_mod, "Notifier", _FakeNotifier)

    cfg = Config(server_url="http://localhost:3000", data_dir=tmp_path / "data", fallback_policy_path=EXAMPLE_POLICY_PATH)
    agent = build_agent(cfg)

    assert len(built) == 1
    assert built[0].get_policy is not None
    assert built[0].get_policy() == POLICY

    agent.addon._notify("Claude", "blocked", ["credit_card"])
    assert calls == [("Claude", "blocked", ["credit_card"])]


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
    assert mcp_watch.calls[0] == [
        McpServer("Claude Desktop", "fs", "stdio", "npx", allowed=False, has_secret=False)
    ]
    assert any("RuntimeError" in r.getMessage() for r in caplog.records)
    assert all("SECRET" not in r.getMessage() for r in caplog.records)


# --- T22b: tray on the main thread, Presidio load, flags (A80, A82-A84, A92) ---


class _FakeHeadlessTray:
    """Headless fake TrayIcon (A92): run() returns False at once; stop() is a no-op."""

    def __init__(self, *, on_quit=None, status=None, **kwargs) -> None:
        self.on_quit = on_quit
        self.status = status

    def run(self) -> bool:
        return False

    def stop(self) -> None:
        pass

    def record(self, tool: str, action: str, categories: list[str]) -> None:
        pass


@pytest.fixture(autouse=True)
def _headless_tray_for_main(monkeypatch: pytest.MonkeyPatch) -> None:
    """Give every main() call in this file a headless fake tray unless overridden (A92)."""
    import panopticon_agent.tray as tray_mod

    monkeypatch.setattr(tray_mod, "TrayIcon", _FakeHeadlessTray)
    monkeypatch.setattr(main_mod, "TrayIcon", _FakeHeadlessTray, raising=False)
    if "make_tray" in inspect.signature(main_mod.main).parameters:
        orig_main = main_mod.main

        def wrapped_main(*args, **kwargs):
            kwargs.setdefault("make_tray", _FakeHeadlessTray)
            return orig_main(*args, **kwargs)

        monkeypatch.setattr(main_mod, "main", wrapped_main)
        monkeypatch.setattr(sys.modules[__name__], "main", wrapped_main)


def _isolate_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point Path.home() at an empty folder under tmp_path and stub OS scanners."""
    fake_home = tmp_path / "home"
    fake_home.mkdir(exist_ok=True)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_home))
    monkeypatch.setattr(local_ai, "list_listeners", lambda: [])
    return fake_home


def test_code_dir_flag_repeatable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A83 / T22b: --code-dir is repeatable and collected as a tuple of Paths.
    _isolate_home(tmp_path, monkeypatch)
    cfg = parse_args(["--code-dir", "/a", "--code-dir", "/b"])
    assert cfg.code_dirs == (Path("/a"), Path("/b"))


def test_code_dirs_default(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A83 / T22b: without --code-dir, code_dirs comes from mcp_scan.default_code_dirs(home).
    fake_home = _isolate_home(tmp_path, monkeypatch)
    (fake_home / "code").mkdir()
    cfg = parse_args([])
    assert cfg.code_dirs == tuple(mcp_scan.default_code_dirs(fake_home))
    assert cfg.code_dirs == (fake_home / "code",)


def test_send_mcp_events_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A98 / T24 (was A84 / T22b): sending MCP events defaults to True and --send-mcp-events is True.
    _isolate_home(tmp_path, monkeypatch)
    assert parse_args([]).send_mcp_events is True
    assert parse_args(["--send-mcp-events"]).send_mcp_events is True


def test_empty_extension_id_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T15 review / T22b: --extension-id with an empty value is refused at parse time.
    _isolate_home(tmp_path, monkeypatch)
    with pytest.raises(SystemExit):
        parse_args(["--extension-id", ""])


def test_scanner_tick_sends_mcp_events_when_enabled(tmp_path: Path) -> None:
    # A42 / A84 / T22b: registered + send_mcp_events=True queues one valid mcp_server event per change.
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(json.dumps({"mcpServers": {"fs": {"command": "npx"}}}))
    sync = _FakeSyncState(agent_id=AGENT_ID, policy=dict(POLICY))
    outbox = _FakeOutbox()

    main_mod.scanner_tick(
        sync=sync,
        outbox=outbox,
        local_watch=LocalAIWatch(),
        mcp_watch=McpWatch(),
        list_listeners=lambda: [],
        mcp_paths=[("Claude Desktop", cfg)],
        send_mcp_events=True,
    )

    assert len(outbox.events) == 1
    event = outbox.events[0]
    assert [e.message for e in EVENT_VALIDATOR.iter_errors(event)] == []
    assert event["event_type"] == "mcp_server"
    assert event["agent_id"] == AGENT_ID
    assert event["policy_version"] == POLICY["policy_version"]
    assert event["mcp"]["client"] == "Claude Desktop"
    assert event["mcp"]["name"] == "fs"
    assert event["mcp"]["transport"] == "stdio"
    assert event["mcp"]["target"] == "npx"


def test_scanner_tick_no_mcp_events_by_default(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # A84 / T22b: send_mcp_events=False queues no event and logs counts only.
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(json.dumps({"mcpServers": {"fs": {"command": "npx"}}}))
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
            send_mcp_events=False,
        )

    assert outbox.events == []
    messages = "\n".join(r.getMessage() for r in caplog.records)
    assert "1" in messages
    assert "fs" not in messages


def test_build_agent_loads_tier2_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A80 / A92 / T22b: Tier2() is built once and the same instance goes to PanopticonAddon and serve_localscan.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    created_tier2: list[object] = []

    class _FakeTier2:
        ready = True

        def __init__(self) -> None:
            created_tier2.append(self)

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    addon_tier2s: list[object] = []
    localscan_tier2s: list[object] = []

    def fake_addon(**kwargs):
        addon_tier2s.append(kwargs.get("tier2"))
        return object()

    def fake_serve_localscan(**kwargs):
        localscan_tier2s.append(kwargs.get("tier2"))
        return _FakePacServer()

    monkeypatch.setattr(main_mod, "PanopticonAddon", fake_addon)
    monkeypatch.setattr(main_mod, "serve_localscan", fake_serve_localscan)

    rc = main(
        [
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
            "--extension-id",
            "abcdefghijklmnopabcdefghijklmnop",
        ],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert len(created_tier2) == 1
    assert len(addon_tier2s) == 1
    assert len(localscan_tier2s) == 1
    assert addon_tier2s[0] is created_tier2[0]
    assert localscan_tier2s[0] is created_tier2[0]


def test_main_runs_tray_on_main_thread(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A82 / A92 / T22b: TrayIcon.run() runs on the main thread; proxy runs in another thread.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    main_thread = threading.current_thread()
    tray_threads: list[threading.Thread] = []
    proxy_threads: list[threading.Thread] = []

    class _FakeTray:
        def __init__(self, *, on_quit, status) -> None:
            self._on_quit = on_quit
            self._status = status

        def run(self) -> bool:
            tray_threads.append(threading.current_thread())
            return True

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            # B64: TrayIcon always defines record(); main() reads it without getattr.
            pass

    def fake_run_proxy(_agent: Agent) -> None:
        proxy_threads.append(threading.current_thread())

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=fake_run_proxy,
        make_tray=_FakeTray,
    )

    assert rc == 0
    assert tray_threads == [main_thread]
    assert len(proxy_threads) == 1
    assert proxy_threads[0] is not main_thread


def test_main_headless_when_tray_cannot_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A82 / A92 / T22b: when TrayIcon.run() returns False, main() waits for the proxy thread and returns 0.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    tray_returned = threading.Event()
    proxy_finished = threading.Event()

    class _UnavailableTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            tray_returned.set()
            return False

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            # B64: TrayIcon always defines record(); main() reads it without getattr.
            pass

    def fake_run_proxy(_agent: Agent) -> None:
        tray_returned.wait(timeout=2.0)
        time.sleep(0.05)
        proxy_finished.set()

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=fake_run_proxy,
        make_tray=_UnavailableTray,
    )

    assert rc == 0
    assert proxy_finished.is_set()


def test_quit_stops_everything(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A82 / A92 / T22b: Quit stops proxy, sets sync and scanner stop events, and shuts down PAC and localscan.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    pac_server = _FakePacServer()
    localscan_server = _FakePacServer()
    monkeypatch.setattr(main_mod, "serve_localscan", lambda **_kwargs: localscan_server)

    sync_stops: list[threading.Event] = []
    scanner_stops: list[threading.Event] = []
    orig_sync_loop = main_mod.run_sync_loop
    orig_scanner_loop = main_mod.run_scanner_loop

    def spy_sync_loop(sync, stop, **kwargs):
        sync_stops.append(stop)
        return orig_sync_loop(sync, stop, **kwargs)

    def spy_scanner_loop(tick, stop, **kwargs):
        scanner_stops.append(stop)
        return orig_scanner_loop(tick, stop, **kwargs)

    monkeypatch.setattr(main_mod, "run_sync_loop", spy_sync_loop)
    monkeypatch.setattr(main_mod, "run_scanner_loop", spy_scanner_loop)

    proxy_ready = threading.Event()
    proxy_stopped = threading.Event()
    proxy_stop_calls = 0

    def fake_run_proxy(agent: Agent) -> None:
        def record_stop() -> None:
            nonlocal proxy_stop_calls
            proxy_stop_calls += 1
            proxy_stopped.set()

        agent.stop_proxy = record_stop
        proxy_ready.set()
        proxy_stopped.wait(timeout=2.0)

    class _FakeQuitTray:
        def __init__(self, *, on_quit, status) -> None:
            self._on_quit = on_quit

        def run(self) -> bool:
            assert proxy_ready.wait(timeout=2.0)
            self._on_quit()
            return True

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            # B64: TrayIcon always defines record(); main() reads it without getattr.
            pass

    rc = main(
        [
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
            "--extension-id",
            "abcdefghijklmnopabcdefghijklmnop",
        ],
        serve_pac=lambda _get_policy: pac_server,
        run_proxy=fake_run_proxy,
        make_tray=_FakeQuitTray,
    )

    assert rc == 0
    assert proxy_stop_calls >= 1
    assert proxy_stopped.is_set()
    assert len(sync_stops) == 1 and sync_stops[0].is_set()
    assert len(scanner_stops) == 1 and scanner_stops[0].is_set()
    assert pac_server.shutdown_called is True
    assert localscan_server.shutdown_called is True


def test_localscan_start_failure_stops_pac(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # T15 review / T22b: if serve_localscan raises OSError, PAC server is shut down and main() exits non-zero.
    _isolate_home(tmp_path, monkeypatch)
    pac_server = _FakePacServer()

    def failing_localscan(**_kwargs):
        raise OSError("address already in use")

    monkeypatch.setattr(main_mod, "serve_localscan", failing_localscan)

    try:
        rc = main(
            [
                "--data-dir",
                str(tmp_path / "data"),
                "--fallback-policy",
                str(EXAMPLE_POLICY_PATH),
                "--extension-id",
                "abcdefghijklmnopabcdefghijklmnop",
            ],
            serve_pac=lambda _get_policy: pac_server,
            run_proxy=lambda _agent: None,
        )
    except SystemExit as exc:
        rc = 0 if exc.code is None else exc.code

    assert rc != 0
    assert pac_server.shutdown_called is True


# --- T25: --upstream-ca flag and proxy_options() (A100) ---


def test_upstream_ca_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A100 / T25: --upstream-ca parses to Config.upstream_ca as a Path, defaulting to None.
    _isolate_home(tmp_path, monkeypatch)
    assert parse_args(["--upstream-ca", "/certs/x.pem"]).upstream_ca == Path("/certs/x.pem")
    assert parse_args([]).upstream_ca is None


def test_proxy_options_with_upstream_ca(tmp_path: Path) -> None:
    # A100 / A2 / T25: proxy_options() adds ssl_verify_upstream_trusted_ca when set and leaves A2 values intact.
    ca_path = Path("/certs/x.pem")
    cfg_with = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "with-ca",
        fallback_policy_path=EXAMPLE_POLICY_PATH,
        upstream_ca=ca_path,
    )
    opts_with = build_agent(cfg_with).proxy_options()
    assert opts_with["ssl_verify_upstream_trusted_ca"] == str(ca_path)
    assert opts_with["listen_host"] == PROXY_HOST
    assert opts_with["listen_port"] == PROXY_PORT

    cfg_without = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "without-ca",
        fallback_policy_path=EXAMPLE_POLICY_PATH,
    )
    opts_without = build_agent(cfg_without).proxy_options()
    assert "ssl_verify_upstream_trusted_ca" not in opts_without
    assert opts_without["listen_host"] == PROXY_HOST
    assert opts_without["listen_port"] == PROXY_PORT


def test_proxy_options_never_insecure(tmp_path: Path) -> None:
    # A100 / T25: proxy_options() never sets ssl_insecure, with or without --upstream-ca.
    cfg_without = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "without-ca",
        fallback_policy_path=EXAMPLE_POLICY_PATH,
    )
    cfg_with = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "with-ca",
        fallback_policy_path=EXAMPLE_POLICY_PATH,
        upstream_ca=Path("/certs/x.pem"),
    )
    assert "ssl_insecure" not in build_agent(cfg_without).proxy_options()
    assert "ssl_insecure" not in build_agent(cfg_with).proxy_options()


def test_empty_upstream_ca_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T25 fix round: --upstream-ca with an empty value is refused at parse time (like --extension-id "").
    _isolate_home(tmp_path, monkeypatch)
    with pytest.raises(SystemExit):
        parse_args(["--upstream-ca", ""])


def test_build_agent_reads_enroll_code_from_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A108: build_agent passes PANOPTICON_ENROLL_CODE from env to Sync at register, or omits it when unset.
    sent_bodies: list[dict] = []

    class _FakeResponse:
        status = 401

        def __enter__(self):
            return self

        def __exit__(self, *_exc) -> None:
            return None

        def read(self) -> bytes:
            return b'{"error": "unauthorized"}'

    class _FakeOpener:
        def open(self, request: urllib.request.Request, timeout: float = 0.0) -> _FakeResponse:
            assert request.full_url.endswith("/api/agents/register")
            sent_bodies.append(json.loads(request.data.decode("utf-8")))
            return _FakeResponse()

    monkeypatch.setattr(sync_mod, "make_opener", lambda: _FakeOpener())

    monkeypatch.setenv("PANOPTICON_ENROLL_CODE", "demo-enroll-code")
    agent_with_code = build_agent(
        Config(
            server_url="http://localhost:3000",
            data_dir=tmp_path / "with_code",
            fallback_policy_path=EXAMPLE_POLICY_PATH,
        )
    )
    agent_with_code.sync.tick()

    monkeypatch.delenv("PANOPTICON_ENROLL_CODE", raising=False)
    agent_without_code = build_agent(
        Config(
            server_url="http://localhost:3000",
            data_dir=tmp_path / "without_code",
            fallback_policy_path=EXAMPLE_POLICY_PATH,
        )
    )
    agent_without_code.sync.tick()

    assert len(sent_bodies) == 2
    assert sent_bodies[0]["enroll_code"] == "demo-enroll-code"
    assert "enroll_code" not in sent_bodies[1]


# --- T27: package imports outside the repo (A109) ---


def test_package_imports_outside_the_repo(tmp_path: Path) -> None:
    # A109 / T27: panopticon_agent.__main__ and proxy_addon import cleanly when copied outside the repo.
    pkgs = tmp_path / "site" / "pkgs"
    pkgs.mkdir(parents=True)
    shutil.copytree(
        REPO / "agent" / "panopticon_agent",
        pkgs / "panopticon_agent",
        ignore=shutil.ignore_patterns("__pycache__"),
    )

    env = {k: v for k, v in os.environ.items() if k != "PYTHONSAFEPATH"}
    env["PYTHONPATH"] = str(pkgs)

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import panopticon_agent.__main__, panopticon_agent.proxy_addon; "
                "import panopticon_agent; print(panopticon_agent.__file__)"
            ),
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 0, result.stderr
    imported = Path(result.stdout.strip()).resolve()
    assert imported.is_relative_to(tmp_path.resolve())


def test_main_outside_the_repo_has_no_fallback_policy(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # A51 / A109 / T27: missing fallback policy file returns None and logs one warning naming only the exception class.
    missing = tmp_path / "no-such-policy.json"

    with caplog.at_level(logging.WARNING):
        policy = load_fallback_policy(missing)

    assert policy is None
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    msg = warnings[0].getMessage()
    assert "FileNotFoundError" in msg
    assert str(missing) not in msg
    assert missing.name not in msg


# --- T24: MCP allow-list wiring and default-on events (A94, A96, A98) ---


def test_scanner_tick_passes_policy_list(tmp_path: Path) -> None:
    # A94 / A96 / T24: scanner_tick passes policy.allowed_mcp_servers so mcp.allowed reflects the list.
    cfg = tmp_path / "claude_desktop_config.json"
    cfg.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "allowed_srv": {"command": "npx"},
                    "blocked_srv": {"command": "uvx"},
                }
            }
        )
    )
    policy = dict(POLICY, allowed_mcp_servers=["allowed_srv"])
    sync = _FakeSyncState(agent_id=AGENT_ID, policy=policy)
    outbox = _FakeOutbox()

    main_mod.scanner_tick(
        sync=sync,
        outbox=outbox,
        local_watch=LocalAIWatch(),
        mcp_watch=McpWatch(),
        list_listeners=lambda: [],
        mcp_paths=[("Claude Desktop", cfg)],
        send_mcp_events=True,
    )

    by_name = {e["mcp"]["name"]: e for e in outbox.events}
    assert set(by_name) == {"allowed_srv", "blocked_srv"}
    assert by_name["allowed_srv"]["mcp"]["allowed"] is True
    assert by_name["blocked_srv"]["mcp"]["allowed"] is False


def test_mcp_events_on_by_default(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A98 / T24: mcp_server events are enabled by default; --no-mcp-events disables, --send-mcp-events keeps True.
    _isolate_home(tmp_path, monkeypatch)
    assert parse_args([]).send_mcp_events is True
    assert parse_args(["--no-mcp-events"]).send_mcp_events is False
    assert parse_args(["--send-mcp-events"]).send_mcp_events is True


# --- T23: tier-2 start-up log and presidio logger level (A113) ----------------


def test_start_logs_tier2_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # A113 / T23: build_agent logs one INFO line stating whether tier 2 is ready or not.
    _isolate_home(tmp_path, monkeypatch)

    class _ReadyTier2:
        ready = True

    class _NotReadyTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _ReadyTier2)
    monkeypatch.setattr(main_mod, "Tier2", _ReadyTier2, raising=False)
    with caplog.at_level(logging.INFO, logger=main_mod.__name__):
        build_agent(
            Config(
                server_url="http://localhost:3000",
                data_dir=tmp_path / "ready",
                fallback_policy_path=EXAMPLE_POLICY_PATH,
            )
        )
    ready_infos = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert len(ready_infos) == 1
    assert "tier 2 ready" in ready_infos[0].lower()

    caplog.clear()
    monkeypatch.setattr(tier2_mod, "Tier2", _NotReadyTier2)
    monkeypatch.setattr(main_mod, "Tier2", _NotReadyTier2, raising=False)
    with caplog.at_level(logging.INFO, logger=main_mod.__name__):
        build_agent(
            Config(
                server_url="http://localhost:3000",
                data_dir=tmp_path / "not-ready",
                fallback_policy_path=EXAMPLE_POLICY_PATH,
            )
        )
    not_ready_infos = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert len(not_ready_infos) == 1
    assert "tier 2 not ready" in not_ready_infos[0].lower()


def test_presidio_logger_is_quiet(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A113 / T23: after build_agent, the presidio-analyzer logger level is ERROR.
    _isolate_home(tmp_path, monkeypatch)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    presidio_logger = logging.getLogger("presidio-analyzer")
    old_level = presidio_logger.level
    presidio_logger.setLevel(logging.NOTSET)
    try:
        build_agent(
            Config(
                server_url="http://localhost:3000",
                data_dir=tmp_path / "data",
                fallback_policy_path=EXAMPLE_POLICY_PATH,
            )
        )
        assert presidio_logger.level == logging.ERROR
    finally:
        presidio_logger.setLevel(old_level)


# --- T30: allow_hosts in proxy_options(), run_sync_loop(), and Agent.set_allow_hosts (A116) ---


def test_proxy_options_have_allow_hosts(tmp_path: Path) -> None:
    # A2 / A116 / T30: proxy_options() includes allow_hosts=allow_patterns(policy) and keeps A2 values unchanged.
    from panopticon_agent.proxy_addon import allow_patterns

    cfg_with = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "with-policy",
        fallback_policy_path=EXAMPLE_POLICY_PATH,
    )
    opts_with = build_agent(cfg_with).proxy_options()
    assert opts_with["allow_hosts"] == allow_patterns(POLICY)
    assert opts_with["listen_host"] == PROXY_HOST
    assert opts_with["listen_port"] == PROXY_PORT

    cfg_none = Config(
        server_url="http://localhost:3000",
        data_dir=tmp_path / "no-policy",
        fallback_policy_path=None,
    )
    opts_none = build_agent(cfg_none).proxy_options()
    assert opts_none["allow_hosts"] == allow_patterns(None)
    assert opts_none["listen_host"] == PROXY_HOST
    assert opts_none["listen_port"] == PROXY_PORT


def test_sync_loop_updates_allow_hosts_on_new_policy() -> None:
    # A116 / T30: run_sync_loop calls set_allow_hosts once on policy_version change, not while version stays.
    from panopticon_agent.proxy_addon import allow_patterns

    v4 = copy.deepcopy(POLICY)
    v5 = copy.deepcopy(POLICY)
    v5["policy_version"] = 5
    v5["ai_tool_domains"] = dict(POLICY["ai_tool_domains"])
    v5["ai_tool_domains"]["CustomAI"] = ["custom-ai.example"]

    ticks = 0

    class _FakeSync:
        def __init__(self) -> None:
            self.policy: dict | None = v4

        def tick(self) -> None:
            nonlocal ticks
            ticks += 1
            if ticks >= 2:
                self.policy = v5

    allow_calls: list[list[str]] = []

    def fake_set_allow_hosts(patterns: list[str]) -> None:
        allow_calls.append(list(patterns))

    stop = threading.Event()
    wait_calls = 0

    def fake_wait(_timeout: float) -> bool:
        nonlocal wait_calls
        wait_calls += 1
        if wait_calls >= 3:
            stop.set()
            return True
        return False

    run_sync_loop(_FakeSync(), stop, wait=fake_wait, set_allow_hosts=fake_set_allow_hosts)

    assert ticks == 3
    assert allow_calls == [allow_patterns(v5)]


def test_set_allow_hosts_before_proxy_is_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # A116 / T30: policy changing while set_allow_hosts is None raises nothing; proxy starts with new patterns.
    from panopticon_agent.proxy_addon import allow_patterns

    _isolate_home(tmp_path, monkeypatch)

    v4 = copy.deepcopy(POLICY)
    v5 = copy.deepcopy(POLICY)
    v5["policy_version"] = 5
    v5["ai_tool_domains"] = dict(POLICY["ai_tool_domains"])
    v5["ai_tool_domains"]["CustomAI"] = ["custom-ai.example"]

    class _FakeSync:
        def __init__(self, **_kwargs) -> None:
            self.agent_id = None
            self.hash_key = None
            self.policy: dict | None = v4

        def tick(self) -> None:
            self.policy = v5

    monkeypatch.setattr(main_mod, "Sync", _FakeSync)

    first_tick_handled = threading.Event()
    orig_sync_loop = main_mod.run_sync_loop

    def spy_sync_loop(sync, stop, **kwargs):
        def wait(timeout: float) -> bool:
            first_tick_handled.set()
            return stop.wait(min(timeout, 0.01))

        kwargs.setdefault("wait", wait)
        return orig_sync_loop(sync, stop, **kwargs)

    monkeypatch.setattr(main_mod, "run_sync_loop", spy_sync_loop)

    captured_allow_hosts: list[list[str]] = []

    def fake_run_proxy(agent: Agent) -> None:
        assert agent.set_allow_hosts is None
        assert first_tick_handled.wait(timeout=2.0)
        assert agent.set_allow_hosts is None
        captured_allow_hosts.append(agent.proxy_options()["allow_hosts"])

    with caplog.at_level(logging.WARNING):
        rc = main(
            ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
            serve_pac=lambda _get_policy: _FakePacServer(),
            run_proxy=fake_run_proxy,
        )

    assert rc == 0
    assert captured_allow_hosts == [allow_patterns(v5)]
    assert [
        r for r in caplog.records
        if r.name == main_mod.__name__ and r.levelno >= logging.WARNING
    ] == []


# --- T31: tray last action wiring and tray/headless log lines (A118) ---


def test_tray_records_proxy_decisions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A118 / T31: addon notify calls Notifier and forwards the decision to TrayIcon.record via agent.record_action.
    import panopticon_agent.tray as tray_mod

    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    notifier_calls: list[tuple[str, str, list[str], object]] = []

    class _FakeNotifier:
        def __init__(self, *, get_policy=None) -> None:
            self._get_policy = get_policy

        def __call__(
            self, tool: str, action: str, categories: list[str], reason: str | None = None
        ) -> None:
            notifier_calls.append((tool, action, list(categories), self._get_policy()))

    monkeypatch.setattr(tray_mod, "Notifier", _FakeNotifier)

    recorded: list[tuple[str, str, list[str]]] = []
    tray_running = threading.Event()
    tray_stopped = threading.Event()

    class _FakeTray:
        def __init__(self, *, on_quit, status) -> None:
            self._on_quit = on_quit
            self._status = status

        def run(self) -> bool:
            tray_running.set()
            tray_stopped.wait(timeout=2.0)
            return True

        def stop(self) -> None:
            tray_stopped.set()

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            recorded.append((tool, action, list(categories)))

    seen_record_action: list[object] = []

    def fake_run_proxy(agent: Agent) -> None:
        assert tray_running.wait(timeout=2.0)
        seen_record_action.append(agent.record_action)
        agent.addon._notify("Claude", "blocked", ["credit_card"])

    rc = main(
        ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=fake_run_proxy,
        make_tray=_FakeTray,
    )

    assert rc == 0
    assert len(seen_record_action) == 1 and callable(seen_record_action[0])
    assert recorded == [("Claude", "blocked", ["credit_card"])]
    assert notifier_calls == [("Claude", "blocked", ["credit_card"], POLICY)]


def test_decision_before_the_tray_exists_is_not_lost_for_the_notice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A118 / T31: before main() sets agent.record_action, notify() does not raise and still calls Notifier.
    import panopticon_agent.tray as tray_mod

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    notifier_calls: list[tuple[str, str, list[str]]] = []

    class _FakeNotifier:
        def __init__(self, *, get_policy=None) -> None:
            self._get_policy = get_policy

        def __call__(
            self, tool: str, action: str, categories: list[str], reason: str | None = None
        ) -> None:
            notifier_calls.append((tool, action, list(categories)))

    monkeypatch.setattr(tray_mod, "Notifier", _FakeNotifier)

    agent = build_agent(
        Config(
            server_url="http://localhost:3000",
            data_dir=tmp_path / "data",
            fallback_policy_path=EXAMPLE_POLICY_PATH,
        )
    )

    assert agent.record_action is None
    agent.addon._notify("Claude", "blocked", ["credit_card"])

    assert notifier_calls == [("Claude", "blocked", ["credit_card"])]


def test_tray_record_failure_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # A50(1) / A118 / T31: a raising TrayIcon.record is caught, Notifier still ran, and one class-name-only log is written.
    import panopticon_agent.tray as tray_mod

    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    notifier_calls: list[tuple[str, str, list[str]]] = []

    class _FakeNotifier:
        def __init__(self, *, get_policy=None) -> None:
            self._get_policy = get_policy

        def __call__(
            self, tool: str, action: str, categories: list[str], reason: str | None = None
        ) -> None:
            notifier_calls.append((tool, action, list(categories)))

    monkeypatch.setattr(tray_mod, "Notifier", _FakeNotifier)

    tray_running = threading.Event()
    tray_stopped = threading.Event()

    class _BrokenRecordTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            tray_running.set()
            tray_stopped.wait(timeout=2.0)
            return True

        def stop(self) -> None:
            tray_stopped.set()

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            raise RuntimeError("boom SECRET tray")

    notify_returned = False

    def fake_run_proxy(agent: Agent) -> None:
        nonlocal notify_returned
        assert tray_running.wait(timeout=2.0)
        agent.addon._notify("Claude", "blocked", ["credit_card"])
        notify_returned = True

    with caplog.at_level(logging.WARNING):
        rc = main(
            ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
            serve_pac=lambda _get_policy: _FakePacServer(),
            run_proxy=fake_run_proxy,
            make_tray=_BrokenRecordTray,
        )

    assert rc == 0
    assert notify_returned is True
    assert notifier_calls == [("Claude", "blocked", ["credit_card"])]
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "RuntimeError" in warnings[0].getMessage()
    assert "boom" not in warnings[0].getMessage()
    assert "SECRET" not in warnings[0].getMessage()


def test_notifier_failure_still_records(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # A50(1) / A118 / T31: a raising Notifier is caught (class name logged) and TrayIcon.record is still called.
    import panopticon_agent.tray as tray_mod

    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _BrokenNotifier:
        def __init__(self, *, get_policy=None) -> None:
            pass

        def __call__(
            self, tool: str, action: str, categories: list[str], reason: str | None = None
        ) -> None:
            raise RuntimeError("boom SECRET notifier")

    monkeypatch.setattr(tray_mod, "Notifier", _BrokenNotifier)

    recorded: list[tuple[str, str, list[str]]] = []
    tray_running = threading.Event()
    tray_stopped = threading.Event()

    class _FakeTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            tray_running.set()
            tray_stopped.wait(timeout=2.0)
            return True

        def stop(self) -> None:
            tray_stopped.set()

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            recorded.append((tool, action, list(categories)))

    notify_returned = False

    def fake_run_proxy(agent: Agent) -> None:
        nonlocal notify_returned
        assert tray_running.wait(timeout=2.0)
        agent.addon._notify("Claude", "blocked", ["credit_card"])
        notify_returned = True

    with caplog.at_level(logging.WARNING):
        rc = main(
            ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
            serve_pac=lambda _get_policy: _FakePacServer(),
            run_proxy=fake_run_proxy,
            make_tray=_FakeTray,
        )

    assert rc == 0
    assert notify_returned is True
    assert recorded == [("Claude", "blocked", ["credit_card"])]
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "RuntimeError" in warnings[0].getMessage()
    assert "SECRET" not in warnings[0].getMessage()


def test_main_logs_headless(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # A118 / T31: when TrayIcon.run() returns False, main() logs one INFO line "no tray icon: running headless".
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _UnavailableTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            return False

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            pass

    with caplog.at_level(logging.INFO, logger=main_mod.__name__):
        rc = main(
            ["--data-dir", str(tmp_path / "data"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
            serve_pac=lambda _get_policy: _FakePacServer(),
            run_proxy=lambda _agent: None,
            make_tray=_UnavailableTray,
        )

    assert rc == 0
    headless_infos = [
        r.getMessage()
        for r in caplog.records
        if r.levelno == logging.INFO and "no tray icon: running headless" in r.getMessage()
    ]
    assert headless_infos == ["no tray icon: running headless"]


# --- T36: fallback policy validation and server_close() on exit (B39, A123) ---


def test_fallback_policy_not_an_object_is_ignored(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # A123 / B39: a fallback policy file with JSON that is not an object ([], 123) is ignored with one warning naming the type only.
    for i, (raw, type_name) in enumerate([("[]", "list"), ("123", "int")]):
        path = tmp_path / f"bad_fallback_{i}.json"
        path.write_text(raw, encoding="utf-8")
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger=main_mod.__name__):
            policy = load_fallback_policy(path)

        assert policy is None
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        msg = warnings[0].getMessage()
        assert type_name in msg
        assert raw not in msg
        assert str(path) not in msg
        assert path.name not in msg


def test_servers_closed_on_exit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A123 / B39: main() calls server_close() after shutdown() on both the PAC server and the local scan server.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _ClosingFakeServer:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def shutdown(self) -> None:
            self.calls.append("shutdown")

        def server_close(self) -> None:
            self.calls.append("server_close")

    pac_server = _ClosingFakeServer()
    localscan_server = _ClosingFakeServer()
    monkeypatch.setattr(main_mod, "serve_localscan", lambda **_kwargs: localscan_server)

    rc = main(
        [
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
            "--extension-id",
            "abcdefghijklmnopabcdefghijklmnop",
        ],
        serve_pac=lambda _get_policy: pac_server,
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert pac_server.calls == ["shutdown", "server_close"]
    assert localscan_server.calls == ["shutdown", "server_close"]


# --- T59 fix round ---


def test_main_local_clients_without_extension_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # T59 fix round: --local-clients without --extension-id starts serve_localscan with empty extension_ids and local_clients=True.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    localscan_server = _FakePacServer()
    calls: list[dict] = []

    def fake_serve_localscan(*, extension_ids: set[str], get_policy, **kwargs):
        calls.append({"extension_ids": extension_ids, "get_policy": get_policy, **kwargs})
        return localscan_server

    monkeypatch.setattr(main_mod, "serve_localscan", fake_serve_localscan)

    rc = main(
        [
            "--local-clients",
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
        ],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert len(calls) == 1
    assert calls[0]["extension_ids"] == set()
    assert calls[0]["local_clients"] is True
    assert localscan_server.shutdown_called is True


# --- T62 ---


def test_servers_closed_if_startup_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # B69: if make_tray raises after PAC and localscan servers start, both are shut down and closed.
    _isolate_home(tmp_path, monkeypatch)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _ClosingFakeServer:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def shutdown(self) -> None:
            self.calls.append("shutdown")

        def server_close(self) -> None:
            self.calls.append("server_close")

    pac_server = _ClosingFakeServer()
    localscan_server = _ClosingFakeServer()
    monkeypatch.setattr(main_mod, "serve_localscan", lambda **_kwargs: localscan_server)

    def failing_make_tray(**_kwargs):
        raise RuntimeError("tray init failed")

    with pytest.raises(RuntimeError, match="tray init failed"):
        main(
            [
                "--data-dir",
                str(tmp_path / "data"),
                "--fallback-policy",
                str(EXAMPLE_POLICY_PATH),
                "--extension-id",
                "abcdefghijklmnopabcdefghijklmnop",
            ],
            serve_pac=lambda _get_policy: pac_server,
            run_proxy=lambda _agent: None,
            make_tray=failing_make_tray,
        )

    assert pac_server.calls == ["shutdown", "server_close"]
    assert localscan_server.calls == ["shutdown", "server_close"]


def test_tray_record_called_directly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # B64: main() reads tray_icon.record directly with no getattr fallback, and works when fakes define record().
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    recorded: list[tuple[str, str, list[str]]] = []
    created_trays: list[object] = []

    class _TrayWithRecord:
        def __init__(self, *, on_quit, status) -> None:
            created_trays.append(self)

        def run(self) -> bool:
            return True

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            recorded.append((tool, action, list(categories)))

    seen_record_action: list[object] = []

    def fake_run_proxy(agent: Agent) -> None:
        seen_record_action.append(agent.record_action)
        if agent.record_action is not None:
            agent.record_action("Claude", "blocked", ["credit_card"])

    rc = main(
        ["--data-dir", str(tmp_path / "data-with"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=fake_run_proxy,
        make_tray=_TrayWithRecord,
    )

    assert rc == 0
    assert len(created_trays) == 1
    assert seen_record_action == [created_trays[0].record]
    assert recorded == [("Claude", "blocked", ["credit_card"])]

    class _TrayWithoutRecord:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            return True

        def stop(self) -> None:
            pass

    with pytest.raises(AttributeError):
        main(
            ["--data-dir", str(tmp_path / "data-without"), "--fallback-policy", str(EXAMPLE_POLICY_PATH)],
            serve_pac=lambda _get_policy: _FakePacServer(),
            run_proxy=lambda _agent: None,
            make_tray=_TrayWithoutRecord,
        )


# --- T49 fix round ---


def test_service_gets_run_flags(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # T49 fix: `install --service` passes run flags (--server, repeated --extension-id, --local-clients, --data-dir) into plist ProgramArguments / unit ExecStart in order.
    import plistlib
    import shlex
    from datetime import datetime, timedelta, timezone
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID
    import panopticon_agent.osconf as osconf

    fake_home = _isolate_home(tmp_path, monkeypatch)
    ca_cert = fake_home / ".mitmproxy" / "mitmproxy-ca-cert.pem"
    ca_cert.parent.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Panopticon Test CA")])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    ca_cert.write_bytes(cert.public_bytes(serialization.Encoding.PEM))

    def forbid_real_subprocess(*_args, **_kwargs):
        raise AssertionError("real OS commands must not run in tests")

    monkeypatch.setattr(subprocess, "run", forbid_real_subprocess)
    orig_install = osconf.install

    def fail_if_called(*_args, **_kwargs):
        raise AssertionError("proxy/PAC must not start for install subcommand")

    def find_pair(seq: list[str], flag: str, value: str) -> int:
        for i in range(len(seq) - 1):
            if seq[i] == flag and seq[i + 1] == value:
                return i
        raise AssertionError(f"{[flag, value]} not found in {seq}")

    for target_system in ("Darwin", "Linux"):
        data_dir = tmp_path / f"data-{target_system.lower()}"
        if target_system == "Linux":
            (fake_home / ".pki" / "nssdb").mkdir(parents=True, exist_ok=True)

        def fake_runner(argv: list[str], _sys: str = target_system) -> tuple[int, str]:
            if _sys == "Darwin":
                if argv[:2] == ["networksetup", "-listallnetworkservices"]:
                    return (0, "An asterisk (*) denotes…\nWi-Fi\n")
                if argv[:2] == ["networksetup", "-getautoproxyurl"]:
                    return (0, "URL: (null)\nEnabled: No\n")
            else:
                if argv[:3] == ["gsettings", "get", "org.gnome.system.proxy"]:
                    return (0, "'none'\n" if argv[-1] == "mode" else "''\n")
            return (0, "")

        monkeypatch.setattr(
            osconf,
            "install",
            lambda _sys=target_system, _run=fake_runner, **kwargs: orig_install(
                **{**kwargs, "run": _run, "system": _sys}
            ),
        )

        rc = main(
            [
                "--server",
                "http://panopticon.example:8000",
                "--extension-id",
                "ext-aaa",
                "--extension-id",
                "ext-bbb",
                "--local-clients",
                "--data-dir",
                str(data_dir),
                "install",
                "--service",
            ],
            serve_pac=fail_if_called,
            run_proxy=fail_if_called,
        )
        assert rc == 0

        if target_system == "Darwin":
            plist_path = fake_home / "Library" / "LaunchAgents" / "gr.panopticon.agent.plist"
            prog_args = plistlib.loads(plist_path.read_bytes())["ProgramArguments"]
        else:
            unit_path = fake_home / ".config" / "systemd" / "user" / "panopticon-agent.service"
            exec_lines = [
                line for line in unit_path.read_text(encoding="utf-8").splitlines()
                if line.startswith("ExecStart=")
            ]
            assert len(exec_lines) == 1
            prog_args = shlex.split(exec_lines[0].removeprefix("ExecStart="))

        assert prog_args[:3] == [sys.executable, "-m", "panopticon_agent"]
        rest = prog_args[3:]
        find_pair(rest, "--data-dir", str(data_dir.absolute()))
        i_srv = find_pair(rest, "--server", "http://panopticon.example:8000")
        i_ext1 = find_pair(rest, "--extension-id", "ext-aaa")
        i_ext2 = find_pair(rest, "--extension-id", "ext-bbb")
        assert "--local-clients" in rest
        i_local = rest.index("--local-clients")
        assert i_srv < i_ext1 < i_ext2 < i_local




# --- T56 fix round 2 ---


def test_main_passes_fingerprints_to_localscan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T56 fix round 2 / A146: main() hands serve_localscan callables that return the sync's
    # current fingerprint set and hash key, so /scan and /scan-file find confidential_doc.
    monkeypatch.setattr(Sync, "tick", lambda self: None)
    fp_set = {"version": 7, "documents": [{"label": "Q4 Strategy", "hashes": ["0123456789abcdef"]}]}
    monkeypatch.setattr(Sync, "fingerprints", property(lambda self: fp_set))
    monkeypatch.setattr(Sync, "hash_key", property(lambda self: "test-hash-key"))
    calls: list[dict] = []

    def fake_serve_localscan(**kwargs):
        calls.append(kwargs)
        return _FakePacServer()

    monkeypatch.setattr(main_mod, "serve_localscan", fake_serve_localscan)

    rc = main(
        [
            "--data-dir",
            str(tmp_path / "data"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
            "--extension-id",
            "abcdefghijklmnopabcdefghijklmnop",
        ],
        serve_pac=lambda _get_policy: _FakePacServer(),
        run_proxy=lambda _agent: None,
    )

    assert rc == 0
    assert len(calls) == 1
    assert callable(calls[0]["get_fingerprints"])
    assert callable(calls[0]["get_hash_key"])
    assert calls[0]["get_fingerprints"]() is fp_set
    assert calls[0]["get_hash_key"]() == "test-hash-key"


# --- T72 ---


def test_main_no_unredact_flag() -> None:
    # T72: Config.unredact defaults to True and --no-unredact turns it off.
    assert parse_args([]).unredact is True
    assert parse_args(["--no-unredact"]).unredact is False


# --- T73 ---


def test_main_no_tier3_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T73: --no-tier3 skips building Tier3; by default Tier3 is built when gliner is importable.
    import importlib.machinery
    import types
    from panopticon_agent.dlp import tier3 as tier3_mod

    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    created_tier3: list[object] = []

    class _FakeTier3:
        ready = True

        def __init__(self) -> None:
            created_tier3.append(self)

    monkeypatch.setattr(tier3_mod, "Tier3", _FakeTier3)
    monkeypatch.setattr(main_mod, "Tier3", _FakeTier3, raising=False)

    if "gliner" not in sys.modules:
        fake_gliner = types.ModuleType("gliner")
        fake_gliner.__spec__ = importlib.machinery.ModuleSpec("gliner", None)
        fake_gliner.GLiNER = object  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, "gliner", fake_gliner)

    cfg_off = parse_args(
        [
            "--no-tier3",
            "--data-dir",
            str(tmp_path / "off"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
        ]
    )
    assert cfg_off.tier3 is False
    build_agent(cfg_off)
    assert created_tier3 == []

    cfg_on = parse_args(
        [
            "--data-dir",
            str(tmp_path / "on"),
            "--fallback-policy",
            str(EXAMPLE_POLICY_PATH),
        ]
    )
    assert cfg_on.tier3 is True
    build_agent(cfg_on)
    assert len(created_tier3) == 1


# --- T73 fix round ---


@pytest.fixture(autouse=True)
def _stub_tier3(monkeypatch: pytest.MonkeyPatch) -> None:
    # T73 fix round: stub Tier3 so build_agent tests do not load the real GLiNER model; test_main_no_tier3_flag overrides this.
    from panopticon_agent.dlp import tier3 as tier3_mod

    class _StubTier3:
        ready = False

        def scan(self, text: str) -> list:
            return []

    monkeypatch.setattr(tier3_mod, "Tier3", _StubTier3)
    monkeypatch.setattr(main_mod, "Tier3", _StubTier3, raising=False)


# --- T74 ---


def test_main_restores_signals_when_localscan_stop_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # T74 / B83: main() still restores signal handlers in finally when _stop_server raises for localscan_server.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _UnavailableTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            return False

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            pass

    pac_server = _FakePacServer()
    localscan_server = _FakePacServer()
    monkeypatch.setattr(main_mod, "serve_localscan", lambda **_kwargs: localscan_server)

    orig_stop_server = main_mod._stop_server

    def failing_stop_server(server) -> None:
        if server is localscan_server:
            raise RuntimeError("localscan stop failed")
        orig_stop_server(server)

    monkeypatch.setattr(main_mod, "_stop_server", failing_stop_server)

    restore_calls: list[dict] = []
    orig_restore = main_mod._restore_signal_handlers

    def spy_restore(old: dict) -> None:
        restore_calls.append(dict(old))
        orig_restore(old)

    monkeypatch.setattr(main_mod, "_restore_signal_handlers", spy_restore)

    try:
        main(
            [
                "--data-dir",
                str(tmp_path / "data"),
                "--fallback-policy",
                str(EXAMPLE_POLICY_PATH),
                "--extension-id",
                "abcdefghijklmnopabcdefghijklmnop",
            ],
            serve_pac=lambda _get_policy: pac_server,
            run_proxy=lambda _agent: None,
            make_tray=_UnavailableTray,
        )
    except RuntimeError:
        pass

    assert len(restore_calls) == 1


def test_upstream_ca_strips_spaces() -> None:
    # T74 / B59: --upstream-ca strips leading and trailing spaces around the path.
    assert parse_args(["--upstream-ca", " /certs/mock-ai.pem "]).upstream_ca == Path("/certs/mock-ai.pem")


def test_enroll_code_blank_or_long_warns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # T74 / B59: blank or >128-char PANOPTICON_ENROLL_CODE logs one warning at start without logging the value.
    _isolate_home(tmp_path, monkeypatch)
    monkeypatch.setattr(Sync, "tick", lambda self: None)

    class _FakeTier2:
        ready = False

    monkeypatch.setattr(tier2_mod, "Tier2", _FakeTier2)
    monkeypatch.setattr(main_mod, "Tier2", _FakeTier2, raising=False)

    class _UnavailableTray:
        def __init__(self, *, on_quit, status) -> None:
            pass

        def run(self) -> bool:
            return False

        def stop(self) -> None:
            pass

        def record(self, tool: str, action: str, categories: list[str]) -> None:
            pass

    for idx, bad_code in enumerate(("   ", "E" * 129)):
        monkeypatch.setenv("PANOPTICON_ENROLL_CODE", bad_code)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            rc = main(
                [
                    "--data-dir",
                    str(tmp_path / f"data_{idx}"),
                    "--fallback-policy",
                    str(EXAMPLE_POLICY_PATH),
                ],
                serve_pac=lambda _get_policy: _FakePacServer(),
                run_proxy=lambda _agent: None,
                make_tray=_UnavailableTray,
            )

        assert rc == 0
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        for record in caplog.records:
            assert bad_code not in record.getMessage()
