"""Entry point: `python -m panopticon_agent` starts the whole agent in one process (T13, T15).

What runs, and in which thread (A55, extended in T15):
- main thread: mitmproxy's asyncio loop (DumpMaster embedded, A41) on 127.0.0.1:8899
  with our PanopticonAddon. The addon shows notices through tray.Notifier (T8, A63)
  and names the client process of each connection through proc.py (T11a, A65);
- a daemon thread: the sync loop, calling Sync.tick() every TICK_SECONDS (A35, B26);
- the PAC server's own thread on 127.0.0.1:8898, building proxy.pac from the
  current policy on every request (A52);
- the local scan API's own thread on 127.0.0.1:8897 for the browser extension (T9),
  started only when at least one --extension-id is given (A67);
- a daemon thread: the scanner loop, calling scanner_tick() at start and then every
  SCAN_EVERY seconds: exposed local AI servers (T11b) and MCP servers (T11c).
SIGINT/SIGTERM end the proxy; then every other part is stopped.

Why it is built this way:
- One EventQueue and one Sync are shared by the addon and the sync loop, so the
  policy, the agent id and the hash key are read once, from one object (A41).
  Both are thread-safe: a new SQLite connection per call (A29).
- `main()` takes the PAC starter and the proxy runner as parameters, so tests pass
  fakes and nothing real is started in a test (AGENTS.md).
- State lives in a private per-OS folder (mode 0700), configured by flags only (A53).
- Before the first sync the policy is the contract example file, overridable with
  --fallback-policy; a missing file means no policy until synced (A10, A51).

Two more subcommands (T10, A57): `install` / `uninstall` set and undo the system
proxy and the CA trust once, through osconf; they never start the proxy or the PAC
server. The default run never touches OS settings.

Local AI events are queued only once the agent is registered (A42). MCP servers
send no event until the contract has one (A64, A84): a change is logged as a count
per client, never a server name, command or URL.

Not here: a tray icon (A82, later task).
"""
import argparse
import asyncio
import json
import logging
import os
import platform
import signal
import sys
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from panopticon_agent import local_ai, localscan, mcp_scan, osconf, pac, proc, tray
from panopticon_agent.events import local_ai_event
from panopticon_agent.local_ai import Listener, LocalAIWatch
from panopticon_agent.localscan import serve_localscan
from panopticon_agent.mcp_scan import McpWatch
from panopticon_agent.outbox import EventQueue
from panopticon_agent.proxy_addon import EXAMPLE_POLICY_FILE, PanopticonAddon
from panopticon_agent.sync import HTTP_TIMEOUT, SERVER_URL_DEFAULT, Sync

logger = logging.getLogger(__name__)

# A2: fixed loopback port for the proxy. Sure (decided).
PROXY_HOST, PROXY_PORT = "127.0.0.1", 8899

# How often the loop calls Sync.tick() (A55: "every second"). Ours, not measured.
TICK_SECONDS = 1.0

# How long main() waits for the sync thread on the way out. A tick can be inside an
# HTTP call that takes up to HTTP_TIMEOUT (sync.py); one interval on top. Ours.
# The thread is a daemon, so the process still exits if it is not done by then.
JOIN_SECONDS = HTTP_TIMEOUT + TICK_SECONDS

# How often the local AI and MCP scans run: architecture doc, local_ai.py and
# mcp_scan.py rows ("every 5 min"). Sure that the doc says so.
SCAN_EVERY = 300.0

# File names inside the data folder (A33: state.json; T4: outbox.db). Ours.
STATE_FILE = "state.json"
OUTBOX_FILE = "outbox.db"


# --- configuration ---


def default_data_dir(system: str, home: Path, env: Mapping[str, str]) -> Path:
    """The per-OS user data folder (A53). `system` is platform.system()."""
    if system == "Darwin":
        return home / "Library" / "Application Support" / "Panopticon"
    if system == "Windows":
        # %LOCALAPPDATA% is set on every Windows login; the fallback is its usual value.
        local = env.get("LOCALAPPDATA")
        return (Path(local) if local else home / "AppData" / "Local") / "Panopticon"
    # Linux and anything else: the XDG base directory spec, default ~/.local/share.
    xdg = env.get("XDG_DATA_HOME")
    return (Path(xdg) if xdg else home / ".local" / "share") / "panopticon"


def ensure_data_dir(path: Path) -> Path:
    """Create the data folder with mode 0700 (B22) and return it."""
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    # mkdir's mode is reduced by the umask and ignored for a folder that already
    # exists, so set it again. On Windows chmod only touches the read-only flag.
    path.chmod(0o700)
    return path


# The URL install points the system at (A2: PAC server on 127.0.0.1:8898, path
# /proxy.pac as served by pac.serve_pac). Sure (decided).
PAC_URL = f"http://{pac.PAC_HOST}:{pac.PAC_PORT}/proxy.pac"


def default_ca_cert(home: Path) -> Path:
    """mitmproxy's CA certificate file (A57): ~/.mitmproxy/mitmproxy-ca-cert.pem.

    From mitmproxy's defaults: options.py CONF_DIR "~/.mitmproxy" and CONF_BASENAME
    "mitmproxy"; certs.py create_store names the file "<basename>-ca-cert.pem".
    Sure (venv source, mitmproxy 12.3.1). Only the path is built here; the file is
    not read.
    """
    return home / ".mitmproxy" / "mitmproxy-ca-cert.pem"


@dataclass
class Config:
    server_url: str
    data_dir: Path
    fallback_policy_path: Path | None
    command: str = "run"  # "run" (default), "install" or "uninstall" (T10)
    # Browser extension ids allowed to call the local scan API (A67); empty = API off
    extension_ids: tuple[str, ...] = ()


def parse_args(argv: list[str]) -> Config:
    """Command-line flags (A53). No config file yet."""
    parser = argparse.ArgumentParser(prog="python -m panopticon_agent",
                                     description="Panopticon desktop agent")
    parser.add_argument("--server", default=SERVER_URL_DEFAULT,
                        help=f"Panopticon server URL (default {SERVER_URL_DEFAULT})")
    parser.add_argument("--data-dir", type=Path, default=None,
                        help="folder for state.json and outbox.db (default: per-OS user data folder)")
    parser.add_argument("--fallback-policy", type=Path, default=EXAMPLE_POLICY_FILE,
                        help="policy used until the server sends one (default: the contract example)")
    parser.add_argument("--extension-id", action="append", default=[], dest="extension_ids",
                        metavar="ID",
                        help="Chrome extension id allowed to use the local scan API on "
                             "127.0.0.1:8897; repeatable. Without it the API is not started (A67)")
    # Optional positional, so `python -m panopticon_agent [flags]` still means "run".
    parser.add_argument("command", nargs="?", default="run",
                        choices=["run", "install", "uninstall"],
                        help="run the agent (default), or set up / undo the system "
                             "proxy and CA trust once (T10)")
    args = parser.parse_args(argv)
    data_dir = args.data_dir
    if data_dir is None:
        data_dir = default_data_dir(platform.system(), Path.home(), os.environ)
    return Config(server_url=args.server, data_dir=data_dir,
                  fallback_policy_path=args.fallback_policy, command=args.command,
                  extension_ids=tuple(args.extension_ids))


# --- wiring ---


def load_fallback_policy(path: Path | None) -> dict | None:
    """The policy before the first sync (A51), or None if it can't be read.

    Only the exception class is logged, never the file's contents.
    """
    if path is None:
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:  # missing file, unreadable, not JSON
        logger.warning("fallback policy not loaded (%s): no policy until the first sync",
                       type(exc).__name__)
        return None


class Agent:
    """Everything wired, nothing started."""

    def __init__(self, *, outbox: EventQueue, sync: Sync, addon: PanopticonAddon | None,
                 fallback_policy: dict | None) -> None:
        self.outbox = outbox
        self.sync = sync
        self.addon = addon
        self._fallback_policy = fallback_policy

    def current_policy(self) -> dict | None:
        """The synced policy, else the fallback (A10, A51). Same rule as the addon's."""
        policy = self.sync.policy
        return policy if policy is not None else self._fallback_policy

    def proxy_options(self) -> dict[str, Any]:
        """mitmproxy options: loopback only, fixed port (A2)."""
        return {"listen_host": PROXY_HOST, "listen_port": PROXY_PORT}


def build_agent(config: Config) -> Agent:
    """One outbox, one Sync, one addon sharing both (A29, A33, A41).

    The addon gets the notifier (T8), which reads the current policy for its coach
    text, and the process lookup (T11a). The Agent is made first so the notifier can
    be handed agent.current_policy: the same policy rule everywhere.
    """
    data_dir = ensure_data_dir(config.data_dir)
    outbox = EventQueue(data_dir / OUTBOX_FILE)
    sync = Sync(server_url=config.server_url, state_path=data_dir / STATE_FILE, outbox=outbox)
    fallback = load_fallback_policy(config.fallback_policy_path)
    agent = Agent(outbox=outbox, sync=sync, addon=None, fallback_policy=fallback)
    agent.addon = PanopticonAddon(
        sync=sync, outbox=outbox, fallback_policy=fallback,
        notify=tray.Notifier(get_policy=agent.current_policy),
        process_for_port=proc.process_for_port,
    )
    return agent


# --- the three running parts ---


def run_sync_loop(sync: Any, stop: threading.Event, *, interval: float = TICK_SECONDS,
                  wait: Callable[[float], bool] | None = None) -> None:
    """Call sync.tick() every `interval` seconds until `stop` is set (A35, A55).

    Any exception from tick() is caught and only its class is logged (B26): the
    message could carry a URL or a server answer. `wait` is stop.wait unless a
    test passes a fake; it returns True when it is time to stop.
    """
    if wait is None:
        wait = stop.wait
    while not stop.is_set():
        try:
            sync.tick()
        except Exception as exc:  # noqa: BLE001 - B26: the loop must go on
            logger.warning("sync tick failed: %s", type(exc).__name__)
        if wait(interval):
            break


def scanner_tick(*, sync: Any, outbox: Any, local_watch: LocalAIWatch, mcp_watch: McpWatch,
                 list_listeners: Callable[[], list[Listener]],
                 mcp_paths: list[tuple[str, Path]]) -> None:
    """One round of the local AI scan and the MCP scan. Never raises.

    The two parts have their own try/except, so a failing local AI scan still lets
    the MCP scan run. Only an exception's class is logged: its message could name a
    process, a path or a command line.

    Local AI (T11b, A65): one local_ai_exposed event per new exposure. Before
    register (no agent_id or no policy) nothing is scanned at all (A42), so the
    watch remembers nothing yet and an exposure found before register is still
    reported once the agent is registered.

    MCP (T11c): no event until the contract has one (A64, A84). When the servers
    change, one line per client with its number of servers, nothing else: the
    server names and commands may say what the employee works on.
    """
    try:
        agent_id = sync.agent_id
        policy = sync.policy
        if agent_id is None or policy is None:
            logger.debug("local AI scan skipped: agent not registered")
        else:
            for exposure in local_watch.new_exposures(list_listeners()):
                outbox.put(local_ai_event(agent_id=agent_id,
                                          policy_version=policy["policy_version"],
                                          exposure=exposure))
                logger.info("local AI server exposed: %s on port %d",
                            exposure.server, exposure.port)
    except Exception as exc:  # noqa: BLE001 - the scanner loop must go on
        logger.warning("local AI scan failed: %s", type(exc).__name__)

    try:
        servers = mcp_scan.scan(mcp_paths)
        changed = mcp_watch.changes(servers)
        for client in sorted({s.client for s in changed}):
            # Client is one of our own fixed labels (mcp_scan.config_paths), not file content.
            count = sum(1 for s in servers if s.client == client)
            logger.info("%s: %d MCP servers", client, count)
    except Exception as exc:  # noqa: BLE001 - the scanner loop must go on
        logger.warning("MCP scan failed: %s", type(exc).__name__)


def run_scanner_loop(tick: Callable[[], None], stop: threading.Event, *,
                     interval: float = SCAN_EVERY) -> None:
    """Call tick() at once and then every `interval` seconds until `stop` is set.

    tick is scanner_tick with its arguments bound; it never raises, so no
    try/except here.
    """
    while not stop.is_set():
        tick()
        if stop.wait(interval):
            break


def run_proxy(agent: Agent) -> None:
    """Run mitmproxy embedded in this thread until SIGINT or SIGTERM (A41).

    How DumpMaster is built (checked by reading the venv's source, mitmproxy 12.3.1):
    - master.py, Master.__init__: `self.event_loop = event_loop or
      asyncio.get_running_loop()`, with the comment "We expect an active event loop
      here already". So it is built inside a coroutine run by asyncio.run(), the way
      mitmdump itself does it (tools/main.py, run()). Sure: also checked by building
      one (run() not called) in the venv: outside a loop RuntimeError, inside fine.
    - tools/dump.py: DumpMaster(options, loop=None, with_termlog=True,
      with_dumper=True). Both off: no terminal log and no flow dump, so mitmproxy
      prints no request lines. Sure.
    - optmanager.py, OptManager.update(**kwargs) sets known options and raises
      KeyError for an unknown one; listen_host and listen_port are core options
      (options.py). Sure.
    - Master.shutdown() is thread-safe (call_soon_threadsafe(should_exit.set)), and
      run() then calls the addons' done hook and returns. Sure (source).
    - Signals as in tools/main.py: loop.add_signal_handler, falling back to
      signal.signal where the loop does not support it (Windows). Sure (source);
      the Windows path is unverified by a run.
    - On a startup error (port 8899 taken) the errorcheck addon prints a line to
      stderr and calls sys.exit(1) (addons/errorcheck.py). Sure (source), not run.
    """
    from mitmproxy import options
    from mitmproxy.tools.dump import DumpMaster

    # mitmproxy's own INFO lines ("client connect", "server connect <host:port>")
    # name every host that goes through the proxy; ours log what we decide. Errors
    # still show. Logger names checked in proxy/server.py (logging.getLogger(__name__)).
    logging.getLogger("mitmproxy").setLevel(logging.WARNING)

    async def serve() -> None:
        master = DumpMaster(options.Options(), with_termlog=False, with_dumper=False)
        master.addons.add(agent.addon)
        master.options.update(**agent.proxy_options())

        loop = asyncio.get_running_loop()

        def stop_proxy(*_: Any) -> None:
            loop.call_soon_threadsafe(master.shutdown)

        try:
            loop.add_signal_handler(signal.SIGINT, stop_proxy)
            loop.add_signal_handler(signal.SIGTERM, stop_proxy)
        except NotImplementedError:
            signal.signal(signal.SIGINT, stop_proxy)
            signal.signal(signal.SIGTERM, stop_proxy)
        # As mitmdump does (tools/main.py, mitmproxy issue 6744): a client closing
        # its socket must not kill the process with SIGPIPE.
        if hasattr(signal, "SIGPIPE"):
            signal.signal(signal.SIGPIPE, signal.SIG_IGN)

        logger.info("proxy on %s:%d", PROXY_HOST, PROXY_PORT)
        await master.run()

    asyncio.run(serve())


def run_osconf(config: Config) -> int:
    """`install` / `uninstall` (T10, A57): change OS settings once, start nothing.

    osconf is called through the module (osconf.install), so tests can replace it.
    Each problem is logged as one line; exit 0 if there were none, else 1.
    """
    home = Path.home()
    if config.command == "install":
        problems = osconf.install(data_dir=config.data_dir, ca_cert=default_ca_cert(home),
                                  pac_url=PAC_URL, home=home)
    else:
        problems = osconf.uninstall(data_dir=config.data_dir, home=home)
    for problem in problems:
        logger.error("%s: %s", config.command, problem)
    if problems:
        return 1
    logger.info("%s: done", config.command)
    return 0


def main(argv: list[str] | None = None, *,
         serve_pac: Callable[[Callable[[], dict | None]], Any] = pac.serve_pac,
         run_proxy: Callable[[Agent], None] = run_proxy) -> int:
    """Build, start the PAC server, the local scan API (if any extension id), the
    sync loop and the scanner loop, run the proxy until stopped.

    `install` / `uninstall` go to run_osconf() instead and start nothing (T10).

    Whatever ends the proxy (a normal return after SIGTERM/SIGINT, or Ctrl+C as
    KeyboardInterrupt) both threads are stopped and joined and the PAC server and
    local scan API shut down. Returns 0. A startup error in mitmproxy (SystemExit)
    still runs the clean-up.

    serve_localscan is looked up in this module at call time (imported at the top),
    so a test can replace it with monkeypatch.
    """
    config = parse_args(sys.argv[1:] if argv is None else argv)
    if config.command in ("install", "uninstall"):
        return run_osconf(config)
    agent = build_agent(config)

    pac_server = serve_pac(agent.current_policy)
    logger.info("PAC on http://%s:%d/proxy.pac", pac.PAC_HOST, pac.PAC_PORT)

    # A67: no extension id, no local scan API at all.
    localscan_server = None
    if config.extension_ids:
        localscan_server = serve_localscan(extension_ids=set(config.extension_ids),
                                           get_policy=agent.current_policy)
        logger.info("local scan API on http://%s:%d for %d extension id(s)",
                    localscan.LOCALSCAN_HOST, localscan.LOCALSCAN_PORT,
                    len(config.extension_ids))

    stop = threading.Event()
    sync_thread = threading.Thread(target=run_sync_loop, args=(agent.sync, stop),
                                   name="panopticon-sync", daemon=True)
    sync_thread.start()

    local_watch, mcp_watch = LocalAIWatch(), McpWatch()
    mcp_paths = mcp_scan.config_paths(platform.system(), Path.home(), os.environ)

    def tick() -> None:
        scanner_tick(sync=agent.sync, outbox=agent.outbox, local_watch=local_watch,
                     mcp_watch=mcp_watch, list_listeners=local_ai.list_listeners,
                     mcp_paths=mcp_paths)

    scanner_thread = threading.Thread(target=run_scanner_loop, args=(tick, stop),
                                      name="panopticon-scanner", daemon=True)
    scanner_thread.start()

    try:
        run_proxy(agent)
    except KeyboardInterrupt:
        pass  # Ctrl+C before mitmproxy's own signal handler is in place
    finally:
        logger.info("stopping")
        stop.set()
        for thread in (sync_thread, scanner_thread):
            thread.join(JOIN_SECONDS)
            if thread.is_alive():
                logger.warning("%s still busy after %.0f s; exiting anyway",
                               thread.name, JOIN_SECONDS)
        pac_server.shutdown()
        if localscan_server is not None:
            localscan_server.shutdown()
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    sys.exit(main())
