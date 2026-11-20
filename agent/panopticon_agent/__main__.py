"""Entry point: `python -m panopticon_agent` starts the whole agent in one process (T13, T15).

What runs, and in which thread (A55, changed by A82 in T22b):
- main thread: the tray icon (tray.TrayIcon, A82): status, last action, Quit. macOS
  wants the icon on the main thread (pystray docs, Icon.run). If the icon can't start
  (no GUI), the main thread just waits for the proxy thread: headless, as before.
  One INFO line says which: "tray icon running" (tray.py) or "no tray icon: running
  headless" (here), so a smoke run's log shows whether the icon was up (T31, A118);
- the "panopticon-proxy" thread: mitmproxy's asyncio loop (DumpMaster embedded, A41)
  on 127.0.0.1:8899 with our PanopticonAddon. The addon tells decide_notify() about
  each warned, redacted or blocked request; that shows the notice through
  tray.Notifier (T8, A63) and puts the decision on the tray's "last action" line
  (T31, A118). The addon also names the client process of each connection through
  proc.py (T11a, A65);
- a daemon thread: the sync loop, calling Sync.tick() every TICK_SECONDS (A35, B26);
- the PAC server's own thread on 127.0.0.1:8898, building proxy.pac from the
  current policy on every request (A52);
- the local scan API's own thread on 127.0.0.1:8897 for the browser extension (T9),
  started only when at least one --extension-id or --local-clients is given
  (A67, T59);
- a daemon thread: the scanner loop, calling scanner_tick() at start and then every
  SCAN_EVERY seconds: exposed local AI servers (T11b) and MCP servers (T11c).
Quit, SIGINT and SIGTERM (A82) all go through one stop path: the tray icon and the
proxy are told to stop, and then every other part is stopped. The signal handlers
are installed by main() on the main thread, since Python only allows that there.
The proxy ending on its own (a startup error) takes the agent down the same way.

Why it is built this way:
- One EventQueue and one Sync are shared by the addon and the sync loop, so the
  policy, the agent id and the hash key are read once, from one object (A41).
  Both are thread-safe: a new SQLite connection per call (A29).
- `main()` takes the PAC starter, the proxy runner and the tray maker as parameters
  (A92), so tests pass fakes and nothing real is started in a test (AGENTS.md).
- Tier 2 (Presidio, A80) is loaded once in build_agent and the same object goes to
  the addon and the local scan API. If it can't load, it is "not ready" and tier 1
  runs alone.
- Tier 3 (GLiNER, T73) is built the same way, once, when the optional `tier3` extra
  is installed (the `gliner` package can be found) and --no-tier3 is not given. Without
  the extra it is not built at all, so a laptop without it logs one INFO line, not a
  load-failure warning.
- State lives in a private per-OS folder (mode 0700), configured by flags only (A53).
- Before the first sync the policy is the contract example file, overridable with
  --fallback-policy; a missing file means no policy until synced (A10, A51).

Two more subcommands (T10, A57): `install` / `uninstall` set and undo the system
proxy and the CA trust once, through osconf; they never start the proxy or the PAC
server. The default run never touches OS settings. `install` also points command-line
tools at the proxy (T49); `install --service` also runs the agent as a per-user
service that starts at login (T52), and `uninstall` stops and removes it.

Local AI events are queued only once the agent is registered (A42). MCP servers
send an mcp_server event by default (A98; it was opt-in with --send-mcp-events under
A84) and only once registered (A42). With --no-mcp-events a change is logged as a
count per client instead, never a server name, command or URL. --send-mcp-events is
still accepted so old command lines start (A98). The MCP scan reads the clients'
global files and the project files under --code-dir (A83), and compares each server
with the synced policy's allowed_mcp_servers (T24, A96).

The tray's last-action line (T31, A118): the addon's notify is decide_notify(),
which calls the Notifier and then agent.record_action. record_action is None until
main() sets it to the tray icon's record(), right after the tray is made, so a
decision before that (or with no main() at all) still gets its notice. Each part
has its own try/except: one failing never stops the other, and neither reaches the
addon (A50 (1)).

--upstream-ca FILE (T25, A100) is for the Compose demo only: mitmproxy then trusts
that one PEM file (the demo mock-ai's self-signed certificate) when it checks the
AI server's certificate, through its option ssl_verify_upstream_trusted_ca.
Verification stays on; ssl_insecure is never set. With the flag, that file
replaces mitmproxy's default trust list (certifi) instead of adding to it
(net/tls.py, create_proxy_server_context: certifi is used only when no CA file
or folder is given; venv source, mitmproxy 12.3.1), so it is not for a laptop.

Only AI hosts are decrypted (T30, A116): the proxy starts with mitmproxy's
allow_hosts option built from the current policy (proxy_addon.allow_patterns). When
the sync loop sees a new policy version it hands the new patterns to
Agent.request_allow_hosts, which passes them to the proxy thread through
agent.set_allow_hosts (set by run_proxy, like stop_proxy, A92). Until then the old
list applies: at most one tick.
"""
import argparse
import asyncio
import functools
import importlib.util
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
from panopticon_agent.dlp.tier2 import Tier2
# tier3 imports no gliner at import time (only inside Tier3), so this is safe without
# the tier3 extra.
from panopticon_agent.dlp.tier3 import Tier3
from panopticon_agent.events import local_ai_event
from panopticon_agent.local_ai import Listener, LocalAIWatch
from panopticon_agent.localscan import serve_localscan
from panopticon_agent.mcp_scan import McpWatch, mcp_event
from panopticon_agent.outbox import EventQueue
from panopticon_agent.proxy_addon import EXAMPLE_POLICY_FILE, PanopticonAddon, allow_patterns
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
    # T52: `install --service` also installs the agent as a per-user service
    service: bool = False
    # Browser extension ids allowed to call the local scan API (A67); empty and
    # local_clients off = API off
    extension_ids: tuple[str, ...] = ()
    # T59: local programs (no Origin header, e.g. clipctl) may call the local scan API
    local_clients: bool = False
    # Folders walked for project MCP files (A83): --code-dir, else the defaults that exist
    code_dirs: tuple[Path, ...] = ()
    # Queue mcp_server events: on by default since the server accepts them (A98)
    send_mcp_events: bool = True
    # Extra CA file for the AI server's certificate (A100, T25 demo); None = mitmproxy's default
    upstream_ca: Path | None = None
    # T72: put the real values back into the AI's answer in redact mode; --no-unredact
    # turns it off (the placeholders are still numbered)
    unredact: bool = True
    # T73: tier 3 (GLiNER) on when the tier3 extra is installed; --no-tier3 turns it off
    tier3: bool = True
    # T49 fix round: the run flags given on this command line, passed on to the
    # service that `install --service` writes (--data-dir is added by osconf)
    service_flags: tuple[str, ...] = ()


def _extension_id(value: str) -> str:
    """argparse type for --extension-id: an empty id is refused (T15 review).

    An empty id would never match a real extension's origin, so it can only be a
    mistake (an unset shell variable, for instance).
    """
    if not value.strip():
        raise argparse.ArgumentTypeError("must not be empty")
    return value


def _upstream_ca(value: str) -> Path:
    """argparse type for --upstream-ca: spaces around it stripped (T74), an empty path
    refused (T25 review).

    Path("") is Path("."), the current folder: mitmproxy would only fail on the
    first upstream TLS connection, far from the mistake (an unset shell variable).
    Checked: `Path("") == Path(".")` in Python 3.11+. Sure.
    """
    # T74 (B59): spaces around the path (a quoted Compose value) are not part of it.
    value = value.strip()
    if not value:
        raise argparse.ArgumentTypeError("must not be empty")
    return Path(value)


# register-request.schema.json: enroll_code "maxLength": 128. Sure (source).
ENROLL_CODE_MAX = 128


def _check_enroll_code(code: str | None) -> None:
    """One start-up warning (T74, B59) for an enrollment code that is set but blank, or
    longer than the contract allows: register would then fail with 401 or 400, far
    from the mistake. Never the value (D3: never logged). The code is still passed on
    as it is; unset or empty means none, as before."""
    if not code:
        return
    if not code.strip() or len(code) > ENROLL_CODE_MAX:
        logger.warning("PANOPTICON_ENROLL_CODE is blank or longer than %d characters; "
                       "registration will likely be refused", ENROLL_CODE_MAX)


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
                        metavar="ID", type=_extension_id,
                        help="Chrome extension id allowed to use the local scan API on "
                             "127.0.0.1:8897; repeatable. Without it (and without --local-clients) "
                             "the API is not started (A67)")
    parser.add_argument("--local-clients", action="store_true", default=False,
                        help="let local programs (requests with no Origin header, such as "
                             "clipctl) use the local scan API on 127.0.0.1:8897; web pages "
                             "stay refused. Starts the API even without --extension-id (T59)")
    parser.add_argument("--code-dir", action="append", default=None, dest="code_dirs",
                        type=Path, metavar="DIR",
                        help="folder searched for project MCP files; repeatable. Replaces the "
                             "defaults (~/code, ~/workspace, ~/projects, ~/src, ~/dev, "
                             "~/Developer, those that exist) (A83)")
    # A98: on by default. Both flags write the same value; the last one given wins.
    parser.add_argument("--send-mcp-events", action="store_true", default=True,
                        help="send an event for each new or changed MCP server; the "
                             "default, kept so old command lines still start (A98)")
    parser.add_argument("--no-mcp-events", action="store_false", dest="send_mcp_events",
                        help="don't send MCP server events; log a count per client "
                             "instead (A98)")
    parser.add_argument("--upstream-ca", type=_upstream_ca, default=None, metavar="FILE",
                        help="PEM file mitmproxy trusts for the AI server's certificate, "
                             "instead of the usual CA list. Demo only (T25, A100)")
    parser.add_argument("--no-unredact", action="store_false", dest="unredact",
                        help="in redact mode, leave the placeholders in the AI's answer "
                             "instead of putting the real values back (T72)")
    parser.add_argument("--no-tier3", action="store_false", dest="tier3",
                        help="don't load tier 3 (GLiNER: project names, codenames, "
                             "company names, passwords), even when the tier3 extra is "
                             "installed (T73)")
    parser.add_argument("--service", action="store_true", default=False,
                        help="with install: also run the agent as a per-user service "
                             "that starts at login (T52)")
    # Optional positional, so `python -m panopticon_agent [flags]` still means "run".
    parser.add_argument("command", nargs="?", default="run",
                        choices=["run", "install", "uninstall"],
                        help="run the agent (default), or set up / undo the system "
                             "proxy and CA trust once (T10)")
    args = parser.parse_args(argv)
    data_dir = args.data_dir
    if data_dir is None:
        data_dir = default_data_dir(platform.system(), Path.home(), os.environ)
    # A83: --code-dir replaces the defaults; it does not add to them.
    code_dirs = args.code_dirs
    if code_dirs is None:
        code_dirs = mcp_scan.default_code_dirs(Path.home())
    return Config(server_url=args.server, data_dir=data_dir,
                  fallback_policy_path=args.fallback_policy, command=args.command,
                  service=args.service,
                  extension_ids=tuple(args.extension_ids),
                  local_clients=args.local_clients, code_dirs=tuple(code_dirs),
                  send_mcp_events=args.send_mcp_events, upstream_ca=args.upstream_ca,
                  unredact=args.unredact, tier3=args.tier3,
                  service_flags=_service_flags(args))


def _service_flags(args: argparse.Namespace) -> tuple[str, ...]:
    """T49 fix round: the run flags for `install --service`, so the service runs the
    agent as this command line would. --data-dir is not here: osconf adds it.

    Only flags that were given go in: the --code-dir defaults stay out, so the
    service still finds folders created later (A83). Paths are made absolute,
    since launchd / systemd start the service in another working folder.
    """
    flags = ["--server", args.server]
    for ext_id in args.extension_ids:
        flags += ["--extension-id", ext_id]
    if args.local_clients:
        flags.append("--local-clients")
    for code_dir in args.code_dirs or ():
        flags += ["--code-dir", str(code_dir.absolute())]
    if not args.send_mcp_events:
        flags.append("--no-mcp-events")
    if not args.unredact:
        flags.append("--no-unredact")
    if not args.tier3:
        flags.append("--no-tier3")
    return tuple(flags)


# --- wiring ---


def load_fallback_policy(path: Path | None) -> dict | None:
    """The policy before the first sync (A51), or None if it can't be read.

    Only the exception class is logged, never the file's contents.
    B39 (A123): JSON that is not an object ([], 123, "x") counts as no fallback, with
    one warning naming its type only; used as the policy, it would make the PAC server
    answer 500 and hand the addon a non-dict.
    """
    if path is None:
        return None
    try:
        policy = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:  # missing file, unreadable, not JSON
        logger.warning("fallback policy not loaded (%s): no policy until the first sync",
                       type(exc).__name__)
        return None
    if not isinstance(policy, dict):
        logger.warning("fallback policy is a JSON %s, not an object: no policy until the first sync",
                       type(policy).__name__)
        return None
    return policy


def _stop_server(server: Any) -> None:
    """B39 (A123): shutdown() stops serve_forever(); server_close() then closes the
    listening socket (socketserver docs: shutdown does not close it). server_close()
    runs even when shutdown() raises, so the port is always released."""
    try:
        server.shutdown()
    finally:
        server.server_close()


class Agent:
    """Everything wired, nothing started."""

    def __init__(self, *, outbox: EventQueue, sync: Sync, addon: PanopticonAddon | None,
                 fallback_policy: dict | None, tier2: Tier2 | None = None,
                 upstream_ca: Path | None = None, tier3: Tier3 | None = None) -> None:
        self.outbox = outbox
        self.sync = sync
        self.addon = addon
        self.tier2 = tier2
        self.tier3 = tier3  # T73; None = off
        self._fallback_policy = fallback_policy
        self._upstream_ca = upstream_ca
        # A92: run_proxy sets stop_proxy once mitmproxy is built; None before.
        # _stop_requested remembers a stop that came before that, so it is not lost.
        self._lock = threading.Lock()
        self._stop_proxy: Callable[[], None] | None = None
        self._stop_requested = False
        # T30 (A116): run_proxy sets set_allow_hosts the same way. Patterns that came
        # before it was set wait in _pending_allow_hosts, so a new policy is not lost.
        self._set_allow_hosts: Callable[[list[str]], None] | None = None
        self._pending_allow_hosts: list[str] | None = None
        # T31 (A118): the tray's record(tool, action, categories), set by main() right
        # after the tray is made; None before (and in tests without main()).
        # A plain attribute, no lock: main() sets it once, before it starts the proxy
        # thread, the only thread that reads it (through decide_notify), so the proxy
        # thread never runs before the value is in place. Reading or writing one
        # attribute is a single step under CPython's GIL, so a reader sees either the
        # old value or the new one, never half of one; the worst a race could do is
        # miss the tray line for one decision while the notice is still shown. Sure
        # for CPython with the GIL (the CPython we run); free-threaded builds unverified.
        self.record_action: Callable[[str, str, list[str]], None] | None = None

    @property
    def stop_proxy(self) -> Callable[[], None] | None:
        """The callable that stops mitmproxy, or None while it is not built (A92)."""
        with self._lock:
            return self._stop_proxy

    @stop_proxy.setter
    def stop_proxy(self, fn: Callable[[], None] | None) -> None:
        # Quit or a signal can come while mitmproxy is still being built, when there is
        # nothing to call yet. Then the stop is done here, as soon as there is.
        with self._lock:
            self._stop_proxy = fn
            call_now = fn is not None and self._stop_requested
        if call_now:
            self._call_stop(fn)

    def request_proxy_stop(self) -> None:
        """Stop the proxy now, or as soon as run_proxy sets stop_proxy. Never raises."""
        with self._lock:
            self._stop_requested = True
            fn = self._stop_proxy
        if fn is not None:
            self._call_stop(fn)

    @staticmethod
    def _call_stop(fn: Callable[[], None]) -> None:
        try:
            fn()
        except Exception as exc:  # noqa: BLE001 - e.g. the loop already closed
            logger.debug("proxy stop: %s", type(exc).__name__)

    @property
    def set_allow_hosts(self) -> Callable[[list[str]], None] | None:
        """The callable that sets mitmproxy's allow_hosts, or None while it is not built (T30)."""
        with self._lock:
            return self._set_allow_hosts

    @set_allow_hosts.setter
    def set_allow_hosts(self, fn: Callable[[list[str]], None] | None) -> None:
        # The proxy is built from proxy_options(), read before this is set. A policy
        # that changed in between is sent now, so the proxy doesn't keep the old list.
        with self._lock:
            self._set_allow_hosts = fn
            pending = self._pending_allow_hosts if fn is not None else None
            if pending is not None:
                self._pending_allow_hosts = None
        if fn is not None and pending is not None:
            self._call_set_allow_hosts(fn, pending)

    def request_allow_hosts(self, patterns: list[str]) -> None:
        """Give the proxy new allow_hosts now, or as soon as run_proxy sets
        set_allow_hosts (T30, A116). Never raises; the sync loop calls it."""
        with self._lock:
            fn = self._set_allow_hosts
            if fn is None:
                self._pending_allow_hosts = list(patterns)
        if fn is not None:
            self._call_set_allow_hosts(fn, list(patterns))

    @staticmethod
    def _call_set_allow_hosts(fn: Callable[[list[str]], None], patterns: list[str]) -> None:
        try:
            fn(patterns)
        except Exception as exc:  # noqa: BLE001 - e.g. the loop already closed
            logger.debug("allow_hosts update: %s", type(exc).__name__)

    def current_policy(self) -> dict | None:
        """The synced policy, else the fallback (A10, A51). Same rule as the addon's."""
        policy = self.sync.policy
        return policy if policy is not None else self._fallback_policy

    def proxy_options(self) -> dict[str, Any]:
        """mitmproxy options: loopback only, fixed port (A2), plus the demo CA (A100).

        ssl_verify_upstream_trusted_ca is a mitmproxy option of type Optional[str],
        "Path to a PEM formatted trusted CA certificate" (options.py; venv source,
        mitmproxy 12.3.1). The file is read on the first upstream TLS connection, not
        here (net/tls.py loads it in create_proxy_server_context, which is cached per
        path). Sure (source), not run live. ssl_insecure is never set (A100).

        allow_hosts (T30, A116): only hosts matching one of these patterns are
        decrypted; see proxy_addon.allow_patterns for how mitmproxy matches them.
        Built from current_policy(), the same rule as everywhere (A10, A51).
        """
        options: dict[str, Any] = {"listen_host": PROXY_HOST, "listen_port": PROXY_PORT,
                                   "allow_hosts": allow_patterns(self.current_policy())}
        if self._upstream_ca is not None:
            options["ssl_verify_upstream_trusted_ca"] = str(self._upstream_ca)
        return options


def decide_notify(agent: Agent, notifier: Callable[[str, str, list[str]], None],
                  warned: set[str]) -> Callable[[str, str, list[str]], None]:
    """The addon's notify (T31, A118): the notice first, then the tray's last action.

    The addon calls it for warned, redacted and blocked, never for logged (A61);
    it does that filtering itself, so nothing is filtered here. Each part has its own
    try/except, so one failing never stops the other, and nothing reaches the addon
    (A50 (1)). A failure is logged once per part ("notice", "tray"), class name only:
    the message could hold anything. `warned` holds the parts already logged; one set
    per agent, made by build_agent.
    """
    def warn_once(part: str, exc: Exception) -> None:
        if part in warned:
            return
        warned.add(part)
        logger.warning("%s update failed: %s", part, type(exc).__name__)

    def notify(tool: str, action: str, categories: list[str]) -> None:
        try:
            notifier(tool, action, categories)
        except Exception as exc:  # noqa: BLE001 - A50 (1)
            warn_once("notice", exc)
        record = agent.record_action  # read once; see Agent.__init__ on threads
        if record is None:  # no tray yet (or none at all): the notice is enough
            return
        try:
            record(tool, action, categories)
        except Exception as exc:  # noqa: BLE001 - A50 (1)
            warn_once("tray", exc)

    return notify


def build_agent(config: Config) -> Agent:
    """One outbox, one Sync, one Tier2, one addon sharing them (A29, A33, A41, A80).

    The addon gets decide_notify (T31): the notifier (T8), which reads the current
    policy for its coach text, then the tray's last action. And the process lookup
    (T11a). The Agent is made first so the notifier can
    be handed agent.current_policy: the same policy rule everywhere.

    Tier2() is built here, once (A80): loading Presidio and the spaCy models takes
    seconds. Tier2 catches its own load errors and is then "not ready" (tier 1
    alone); `Tier2` is looked up in this module at call time so tests can replace it.
    Tier3() the same (T73), only when config.tier3 and the tier3 extra is installed.
    """
    data_dir = ensure_data_dir(config.data_dir)
    outbox = EventQueue(data_dir / OUTBOX_FILE)
    # D3: the enrollment code comes from the environment only, never a flag (ps, shell history).
    enroll_code = os.environ.get("PANOPTICON_ENROLL_CODE")
    _check_enroll_code(enroll_code)
    sync = Sync(server_url=config.server_url, state_path=data_dir / STATE_FILE, outbox=outbox,
                enroll_code=enroll_code)
    fallback = load_fallback_policy(config.fallback_policy_path)
    # A113: Presidio logs about 15 warnings while it loads and one per scan ("Entity
    # CARDINAL is not mapped..."), which bury our own lines; errors still show. Set
    # before Tier2() so the load is quiet too; Tier2 only raises a level below WARNING,
    # so ERROR stays. The logger name "presidio-analyzer" was checked in
    # presidio-analyzer 2.2.366 (dlp/tier2.py, Tier2.__init__). Sure.
    logging.getLogger("presidio-analyzer").setLevel(logging.ERROR)
    tier2 = Tier2()
    # A113: one line saying whether tier 2 runs (in the smoke run it was silently off).
    # Reading .ready may raise (A93): then it counts as not ready.
    try:
        tier2_ready = bool(tier2.ready)
    except Exception:  # noqa: BLE001 - A93
        tier2_ready = False
    if tier2_ready:
        logger.info("tier 2 ready")
    else:
        logger.info("tier 2 not ready: tier 1 only")
    tier3 = _build_tier3(config)
    agent = Agent(outbox=outbox, sync=sync, addon=None, fallback_policy=fallback, tier2=tier2,
                  upstream_ca=config.upstream_ca, tier3=tier3)
    agent.addon = PanopticonAddon(
        sync=sync, outbox=outbox, fallback_policy=fallback,
        notify=decide_notify(agent, tray.Notifier(get_policy=agent.current_policy), set()),
        process_for_port=proc.process_for_port,
        tier2=tier2,
        unredact=config.unredact,
        tier3=tier3,
    )
    return agent


def _build_tier3(config: Config) -> Tier3 | None:
    """T73: the one Tier3, or None when --no-tier3 is given or the tier3 extra is not
    installed.

    find_spec only looks for the `gliner` package; it does not import it (stdlib
    importlib.util docs; sure), so checking is cheap and a laptop without the extra
    gets no load-failure warning. Tier3() then loads the model (~10 s) and logs its
    own state: "tier 3 ready", or one warning with the error's class name. Nothing is
    logged here: build_agent's one start-up line stays tier 2's (A113, T23 test).
    """
    if not config.tier3 or importlib.util.find_spec("gliner") is None:
        return None
    return Tier3()


# --- the three running parts ---


def _policy_version(policy: dict | None) -> Any:
    """The synced policy's version, or None when there is no synced policy yet."""
    return None if policy is None else policy.get("policy_version")


def run_sync_loop(sync: Any, stop: threading.Event, *, interval: float = TICK_SECONDS,
                  wait: Callable[[float], bool] | None = None,
                  set_allow_hosts: Callable[[list[str]], None] | None = None) -> None:
    """Call sync.tick() every `interval` seconds until `stop` is set (A35, A55).

    Any exception from tick() is caught and only its class is logged (B26): the
    message could carry a URL or a server answer. `wait` is stop.wait unless a
    test passes a fake; it returns True when it is time to stop.

    T30 (A116): after each tick, if the synced policy's version is not the one seen
    before, set_allow_hosts gets allow_patterns(new policy), once per change. The
    first version seen is the one before the first tick: the proxy is built from
    that policy (or from the fallback, when there is none yet).
    """
    if wait is None:
        wait = stop.wait
    # Without set_allow_hosts (tests of the tick loop alone) the policy is never read.
    seen_version = _policy_version(sync.policy) if set_allow_hosts is not None else None
    while not stop.is_set():
        try:
            sync.tick()
            if set_allow_hosts is not None:
                policy = sync.policy
                version = _policy_version(policy)
                if policy is not None and version != seen_version:
                    set_allow_hosts(allow_patterns(policy))
                seen_version = version
        except Exception as exc:  # noqa: BLE001 - B26: the loop must go on
            logger.warning("sync tick failed: %s", type(exc).__name__)
        if wait(interval):
            break


def scanner_tick(*, sync: Any, outbox: Any, local_watch: LocalAIWatch, mcp_watch: McpWatch,
                 list_listeners: Callable[[], list[Listener]],
                 mcp_paths: list[tuple[str, Path]], send_mcp_events: bool = False) -> None:
    """One round of the local AI scan and the MCP scan. Never raises.

    The two parts have their own try/except, so a failing local AI scan still lets
    the MCP scan run. Only an exception's class is logged: its message could name a
    process, a path or a command line.

    Local AI (T11b, A65): one local_ai_exposed event per new exposure. Before
    register (no agent_id or no policy) nothing is scanned at all (A42), so the
    watch remembers nothing yet and an exposure found before register is still
    reported once the agent is registered.

    MCP (T11c, T22b): with send_mcp_events, one mcp_server event per new or changed
    server (A84); before register nothing is scanned, as for local AI (A42). The
    scan gets the synced policy's allowed_mcp_servers (T24, A96): None when the
    policy has no list or there is no policy yet, so "allowed" is then left out.
    send_mcp_events defaults to False here; the command line turns it on (A98).
    Without send_mcp_events, when the servers change,
    one line per client with its number of servers, nothing else: the server names
    and commands may say what the employee works on.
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
        # Read once, like the local AI part above: register can land between two reads.
        agent_id = sync.agent_id
        policy = sync.policy
        registered = agent_id is not None and policy is not None
        if send_mcp_events and not registered:
            # Like local AI: no scan before register, so the watch remembers nothing
            # yet and a server found now still gets its event once registered.
            logger.debug("MCP scan skipped: agent not registered")
            return
        # T24 (A96): the list from the same policy read above; None = no list.
        # A non-list can't reach here: sync refuses such a policy (_valid_policy).
        allowed = policy.get("allowed_mcp_servers") if policy is not None else None
        servers = mcp_scan.scan(mcp_paths, allowed)
        changed = mcp_watch.changes(servers)
        if send_mcp_events:
            for server in changed:
                outbox.put(mcp_event(agent_id=agent_id,
                                     policy_version=policy["policy_version"],
                                     server=server))
            if changed:
                logger.info("MCP servers: %d event(s) queued", len(changed))
        else:
            for client in sorted({s.client for s in changed}):
                # Client is one of our own fixed labels (mcp_scan), not file content.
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
    """Run mitmproxy embedded in this thread until agent.stop_proxy() is called (A41, A92).

    main() runs this in the "panopticon-proxy" thread (A82). Signals are main()'s job:
    Python only lets the main thread install signal handlers (signal module docs:
    "only the main thread is allowed to set a new signal handler"; asyncio's
    add_signal_handler has the same limit through set_wakeup_fd). Sure (docs).

    How DumpMaster is built (checked by reading the venv's source, mitmproxy 12.3.1):
    - master.py, Master.__init__: `self.event_loop = event_loop or
      asyncio.get_running_loop()`, with the comment "We expect an active event loop
      here already". So it is built inside a coroutine run by asyncio.run(), the way
      mitmdump itself does it (tools/main.py, run()). Sure: also checked by building
      one (run() not called) in the venv: outside a loop RuntimeError, inside fine.
      asyncio.run() makes a new loop in whatever thread calls it. Sure (docs).
    - tools/dump.py: DumpMaster(options, loop=None, with_termlog=True,
      with_dumper=True). Both off: no terminal log and no flow dump, so mitmproxy
      prints no request lines. Sure.
    - optmanager.py, OptManager.update(**kwargs) sets known options and raises
      KeyError for an unknown one; listen_host and listen_port are core options
      (options.py). Sure.
    - Master.shutdown() is thread-safe (call_soon_threadsafe(should_exit.set)), and
      run() then calls the addons' done hook and returns. Sure (source).
    - Master.run() starts with `self.should_exit.clear()`. stop_proxy is set just
      before `await master.run()`, with no await in between, so a stop scheduled at
      once (Quit came early, Agent.stop_proxy's setter) runs only after that clear,
      at run()'s first await, and is not wiped out. Sure (source), not run.
    - On a startup error (port 8899 taken) the errorcheck addon prints a line to
      stderr and calls sys.exit(1) (addons/errorcheck.py). Sure (source), not run.
      In this thread that SystemExit ends run_proxy; main() turns it into its exit code.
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

        def stop_proxy() -> None:
            loop.call_soon_threadsafe(master.shutdown)

        def set_allow_hosts(patterns: list[str]) -> None:
            # T30 (A116): options are changed on mitmproxy's own loop, like shutdown.
            # OptManager.update sets the option and runs the addons' configure hook;
            # NextLayer.configure recompiles allow_hosts (addons/next_layer.py:93-99)
            # and _ignore_connection reads ctx.options.allow_hosts on each new
            # decision (next_layer.py:245-249). So it applies to the next connection;
            # an open tunnel keeps what it was given. Sure (source read), not run live.
            loop.call_soon_threadsafe(functools.partial(master.options.update,
                                                        allow_hosts=patterns))

        logger.info("proxy on %s:%d", PROXY_HOST, PROXY_PORT)
        agent.stop_proxy = stop_proxy  # A92; see the should_exit note above
        agent.set_allow_hosts = set_allow_hosts  # T30; sends a policy that came early
        try:
            await master.run()
        finally:
            # The loop closes after this; a later call would go into a dead loop.
            agent.set_allow_hosts = None
            agent.stop_proxy = None

    asyncio.run(serve())


def run_osconf(config: Config) -> int:
    """`install` / `uninstall` (T10, A57): change OS settings once, start nothing.

    osconf is called through the module (osconf.install), so tests can replace it.
    Each problem is logged as one line; exit 0 if there were none, else 1.
    """
    home = Path.home()
    if config.command == "install":
        problems = osconf.install(data_dir=config.data_dir, ca_cert=default_ca_cert(home),
                                  pac_url=PAC_URL, home=home, service=config.service,
                                  service_flags=list(config.service_flags))
    else:
        problems = osconf.uninstall(data_dir=config.data_dir, home=home)
    for problem in problems:
        logger.error("%s: %s", config.command, problem)
    if problems:
        return 1
    logger.info("%s: done", config.command)
    return 0


# Status line in the tray menu (A82: "registered / waiting for server"). Ours.
STATUS_REGISTERED = "Panopticon: registered"
STATUS_WAITING = "Panopticon: waiting for server"

# How often the main thread wakes up while it waits for the proxy thread headless.
# Thread.join() can be interrupted by signals on POSIX (threading docs: lock
# acquires are interruptible since 3.2), but a timeout makes sure the handlers run
# on every OS. Ours.
HEADLESS_POLL = 0.5


def _install_signal_handlers(stop_all: Callable[[], None]) -> dict[int, Any]:
    """SIGINT and SIGTERM call stop_all (A82); SIGPIPE ignored. Returns the old handlers.

    Only the main thread may install handlers (ValueError elsewhere, signal docs);
    main() normally runs there. The handler runs on the main thread between Python
    bytecodes (signal docs). While pystray's native loop owns the main thread (macOS
    NSApplication.run), when exactly that happens is unverified; Evgenii checks it live.
    """
    def on_signal(_signum: int, _frame: Any) -> None:
        # The handler runs on the main thread, which may be holding the tray's or the
        # agent's lock at that moment (threading.Lock is not reentrant), so the work
        # is done in a short thread of its own instead of here.
        threading.Thread(target=stop_all, name="panopticon-stop", daemon=True).start()

    old: dict[int, Any] = {}
    try:
        for sig in (signal.SIGINT, signal.SIGTERM):
            old[sig] = signal.signal(sig, on_signal)
        # As mitmdump does (tools/main.py, mitmproxy issue 6744): a client closing its
        # socket must not kill the process with SIGPIPE. Process-wide, so done here.
        if hasattr(signal, "SIGPIPE"):
            old[signal.SIGPIPE] = signal.signal(signal.SIGPIPE, signal.SIG_IGN)
    except ValueError:  # not on the main thread
        logger.warning("signal handlers not installed: not on the main thread")
    return old


def _restore_signal_handlers(old: dict[int, Any]) -> None:
    for sig, handler in old.items():
        signal.signal(sig, handler)


def main(argv: list[str] | None = None, *,
         serve_pac: Callable[[Callable[[], dict | None]], Any] = pac.serve_pac,
         run_proxy: Callable[[Agent], None] = run_proxy,
         make_tray: Callable[..., Any] = tray.TrayIcon) -> int:
    """Build, start the PAC server, the local scan API (if any extension id), the
    sync loop, the scanner loop and the proxy thread, then run the tray icon on
    this (main) thread until something stops the agent (A82, A92).

    `install` / `uninstall` go to run_osconf() instead and start nothing (T10).

    One stop path, stop_all(), for Quit, SIGINT, SIGTERM and the proxy ending on its
    own: it stops the tray icon and the proxy. Then the sync and scanner threads are
    stopped and joined, and the PAC server and local scan API shut down. Returns 0;
    the proxy's SystemExit code (mitmproxy startup error) if it had one; 1 if the
    local scan API could not start (the PAC server is shut down first).

    B69: once the PAC server is up, any error before the tray runs (make_tray
    raising, a tray without record(), Ctrl+C) still shuts down and closes the PAC
    server and the local scan API, then the error goes on to the caller.

    serve_localscan and Tier2 are looked up in this module at call time (imported at
    the top), so a test can replace them with monkeypatch.
    """
    config = parse_args(sys.argv[1:] if argv is None else argv)
    if config.command in ("install", "uninstall"):
        return run_osconf(config)
    agent = build_agent(config)

    pac_server = serve_pac(agent.current_policy)
    logger.info("PAC on http://%s:%d/proxy.pac", pac.PAC_HOST, pac.PAC_PORT)

    # B69: from here on everything runs inside one try, so an error or Ctrl+C before
    # the tray runs (make_tray raising, a tray without record, ...) still shuts down
    # and closes the PAC server and the local scan API, and stops started threads.
    localscan_server = None
    old_handlers: dict[int, Any] = {}
    stop = threading.Event()
    try:
        # A67: no extension id, no local scan API at all, unless --local-clients (T59).
        if config.extension_ids or config.local_clients:
            try:
                localscan_server = serve_localscan(extension_ids=set(config.extension_ids),
                                                   local_clients=config.local_clients,
                                                   get_policy=agent.current_policy,
                                                   tier2=agent.tier2,
                                                   tier3=agent.tier3,
                                                   # T56 fix round 2 (A146): /scan and
                                                   # /scan-file use the synced set too,
                                                   # read fresh per request like the proxy.
                                                   get_fingerprints=lambda: agent.sync.fingerprints,
                                                   get_hash_key=lambda: agent.sync.hash_key,
                                                   # T79: POST /refresh-policy makes the
                                                   # next sync tick pull the policy.
                                                   refresh_now=lambda: agent.sync.refresh_now())
            except OSError as exc:  # port 8897 taken, for instance
                # T15 review: don't leave the PAC server running behind a failed
                # start; the finally below shuts it down.
                logger.error("local scan API not started (%s); stopping", type(exc).__name__)
                return 1
            logger.info("local scan API on http://%s:%d for %d extension id(s)%s",
                        localscan.LOCALSCAN_HOST, localscan.LOCALSCAN_PORT,
                        len(config.extension_ids),
                        " and local clients" if config.local_clients else "")

        def status() -> str:
            return STATUS_REGISTERED if agent.sync.agent_id is not None else STATUS_WAITING

        def stop_all() -> None:
            """Quit, SIGINT, SIGTERM, proxy ended: from any thread, any number of times."""
            tray_icon.stop()
            agent.request_proxy_stop()

        tray_icon = make_tray(on_quit=stop_all, status=status)
        # T31 (A118): feed the tray's last-action line. Set here, before the proxy
        # thread starts (see Agent.__init__). B64: read directly; every tray has
        # record() (a no-op where there is nothing to show), so a tray without it
        # fails here, loudly, instead of silently showing no last action.
        agent.record_action = tray_icon.record
        old_handlers = _install_signal_handlers(stop_all)

        sync_thread = threading.Thread(target=run_sync_loop, args=(agent.sync, stop),
                                       kwargs={"set_allow_hosts": agent.request_allow_hosts},
                                       name="panopticon-sync", daemon=True)
        sync_thread.start()

        local_watch, mcp_watch = LocalAIWatch(), McpWatch()
        global_mcp_paths = mcp_scan.config_paths(platform.system(), Path.home(), os.environ)
        code_dirs = list(config.code_dirs)

        def tick() -> None:
            # Project files are looked for on every round (A83), so a new project shows up.
            try:
                mcp_paths = global_mcp_paths + mcp_scan.project_config_paths(code_dirs)
            except Exception as exc:  # noqa: BLE001 - the scanner loop must go on
                logger.warning("MCP project walk failed: %s", type(exc).__name__)
                mcp_paths = list(global_mcp_paths)
            scanner_tick(sync=agent.sync, outbox=agent.outbox, local_watch=local_watch,
                         mcp_watch=mcp_watch, list_listeners=local_ai.list_listeners,
                         mcp_paths=mcp_paths, send_mcp_events=config.send_mcp_events)

        scanner_thread = threading.Thread(target=run_scanner_loop, args=(tick, stop),
                                          name="panopticon-scanner", daemon=True)
        scanner_thread.start()

        exit_code = 0

        def proxy_main() -> None:
            nonlocal exit_code
            try:
                run_proxy(agent)
            except KeyboardInterrupt:
                pass
            except SystemExit as exc:  # mitmproxy's errorcheck on a startup error
                exit_code = exc.code if isinstance(exc.code, int) else 1
            except Exception as exc:  # noqa: BLE001 - logged, then the agent stops
                logger.error("proxy failed: %s", type(exc).__name__)
                exit_code = 1
            finally:
                # No proxy, no agent: take the tray (and so main()) down too.
                stop_all()

        # A daemon like the others: if it is still busy after JOIN_SECONDS the process
        # exits anyway (the warning below).
        proxy_thread = threading.Thread(target=proxy_main, name="panopticon-proxy",
                                        daemon=True)
        proxy_thread.start()

        try:
            if not tray_icon.run():
                # A82: no tray (no GUI): wait for the proxy, as before T22b.
                # T31 (A118): say so, so a smoke run's log shows whether the icon was up.
                logger.info("no tray icon: running headless")
                while proxy_thread.is_alive():
                    proxy_thread.join(HEADLESS_POLL)
        except KeyboardInterrupt:
            pass  # Ctrl+C before our handler was in place; still clean up below
        finally:
            logger.info("stopping")
            stop_all()
            proxy_thread.join(JOIN_SECONDS)
            if proxy_thread.is_alive():
                logger.warning("%s still busy after %.0f s; exiting anyway",
                               proxy_thread.name, JOIN_SECONDS)
            stop.set()
            for thread in (sync_thread, scanner_thread):
                thread.join(JOIN_SECONDS)
                if thread.is_alive():
                    logger.warning("%s still busy after %.0f s; exiting anyway",
                                   thread.name, JOIN_SECONDS)
        return exit_code
    finally:
        # Also reached when start-up failed before the tray ran: wake any sync or
        # scanner thread already started (both are daemons and stop on this event).
        stop.set()
        try:
            _stop_server(pac_server)
        finally:
            # Even when the PAC server's stop raised: close the local scan API too,
            # and put the signal handlers back even when that raised (T74, B83).
            try:
                if localscan_server is not None:
                    _stop_server(localscan_server)
            finally:
                _restore_signal_handlers(old_handlers)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    sys.exit(main())
