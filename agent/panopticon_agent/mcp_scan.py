"""Lists MCP servers from the config files of AI clients (T11c, A64).

What it does:
- config_paths() says where each client (Claude Desktop, Claude Code, Cursor,
  VS Code, Windsurf) keeps its MCP settings on this OS.
- parse_config() turns one loaded config file into McpServer records.
- scan() reads the files, skipping any that are missing or broken.
- McpWatch.changes() keeps only servers that are new or changed since the last scan,
  so the caller sends one event per change, not one per server every 5 minutes.
- default_code_dirs() and project_config_paths() find the per-project config files
  (.mcp.json, .cursor/mcp.json, .vscode/mcp.json) under the user's code folders (A83).
- mcp_event() builds the event for one server.

Why it is built this way:
- Config files hold secrets: tokens in "env", API keys in "headers", URL queries and
  file paths in "args". So an McpServer keeps four fields only: the client, the
  server's name, the transport and a target (the command's file name, or the URL
  host). Everything else is dropped while parsing and never stored, logged or sent.
- A command with whitespace in it ("uvx --token=s3cret", "npx\n--secret") gets an
  empty target (A73, from the T11c review): splitting it would mean guessing where the
  program name ends, and a wrong guess could keep a scrap of an argument or a path.
  The server is still reported, just without a target.
- McpWatch keys on (client, name, target), not (client, name) (A73): Claude Code can
  have a global "fs" and a project "fs" with different targets, and with the old key
  they overwrote each other and showed up as "changed" on every scan.
- Pure functions around one thin I/O layer (scan), like pac.py and policy.py.
- The event shape is the contract draft on branch contract/mcp-and-pii (A84):
  event_type "mcp_server" plus an "mcp" object. Tests validate it against
  agent-event.schema.json. It is sent only with --send-mcp-events (wired in T22) until
  the server accepts it (A84).
- mcp_event() cuts the name to 128 characters and the target to 253 (A88, from the
  T19 review): those are the contract's maxLength values, and one over-long value
  would make the server reject the whole batch (A31). Only the event is cut;
  McpServer and McpWatch keep the full values, so two long names that share their
  first 128 characters are still two servers to McpWatch.
- The project-folder walk is bounded on purpose (A83): a few known code folders, depth
  3, junk and hidden folders skipped, at most 2,000 folders in total, so a scan every
  few minutes stays cheap even in a home folder full of repositories. It never follows
  a symlink below a root, so a link cannot pull the walk outside those folders or
  into a loop. A root that is itself a symlink (~/code -> /Volumes/dev) is walked as
  given (A88): the user or the defaults chose that folder.
  It only looks at folder names and checks whether three file names exist; file
  content is read later by scan(), which keeps only the four McpServer fields.
"""

import json
import logging
import os
import re
import stat
from collections import deque
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

# Same id and timestamp rules as every other event (A12)
from .events import _event_id, _occurred_at

log = logging.getLogger(__name__)

# The transports we report. Source: T11c card ("stdio", "http" or "sse"). The MCP
# spec names stdio and Streamable HTTP, with SSE as the older HTTP transport; the
# exact "type" strings clients write are unverified.
TRANSPORTS = ("stdio", "http", "sse")

# Project folders (A83, closes B48). All values below are Evgenii's decision A83.
# Folders under home that usually hold code. Only those that exist are walked.
DEFAULT_CODE_DIRS = ("code", "workspace", "projects", "src", "dev", "Developer")
# (path relative to a project folder, client). Claude Code reads .mcp.json at the
# project root, Cursor .cursor/mcp.json, VS Code .vscode/mcp.json: from A83 and the
# architecture doc; unverified against real installs.
PROJECT_FILES = ((".mcp.json", "Claude Code"),
                 (".cursor/mcp.json", "Cursor"),
                 (".vscode/mcp.json", "VS Code"))
MAX_DEPTH = 3         # a root is depth 0; folders deeper than 3 are not walked (A83)
MAX_FOLDERS = 2000    # folders listed per call, counted across all roots (A83)
SKIP = {".git", "node_modules", ".venv"}  # never walked; nor is any name starting with "." (A83)

# Longest name and target an mcp_server event may carry: the "maxLength" of mcp.name
# and mcp.target in contract/schemas/agent-event.schema.json (branch contract/mcp-and-pii,
# A84). Values cut to these by mcp_event() (A88). Sure: read from the schema, and the
# fix-round tests validate an over-long value against it. 253 is also the longest DNS
# host name (RFC 1035), which is what an http/sse target holds.
MAX_NAME = 128
MAX_TARGET = 253


@dataclass(frozen=True)
class McpServer:
    """One MCP server a client is set up to use. Only these four fields are ever kept."""

    client: str     # "Claude Desktop", "Claude Code", "Cursor", "VS Code", "Windsurf"
    name: str       # the server's key in the config file
    transport: str  # "stdio", "http" or "sse"
    target: str     # stdio: file name of the command ("npx"), "" if the command has
                    # whitespace in it (A73); http/sse: URL host only


def config_paths(system: str, home: Path, env: Mapping[str, str]) -> list[tuple[str, Path]]:
    """(client, path) for each known config file on this OS. Files may not exist.

    system is platform.system() ("Darwin", "Linux", "Windows"). home and env are
    passed in so tests never touch the real home folder.

    Every path is from the architecture doc ("Discovery from config files") or the
    T11c card, and is **unverified**: none has been checked against a real install.
    """
    paths: list[tuple[str, Path]] = []

    # Windows keeps per-user app settings in %APPDATA%. If it is unset we fall back
    # to its usual value, home\AppData\Roaming (Windows default; unverified here).
    appdata = Path(env["APPDATA"]) if env.get("APPDATA") else home / "AppData" / "Roaming"

    # Claude Desktop. Architecture doc: macOS and Windows only (there is no Linux app).
    # Unverified.
    if system == "Darwin":
        paths.append(("Claude Desktop",
                      home / "Library" / "Application Support" / "Claude"
                      / "claude_desktop_config.json"))
    elif system == "Windows":
        paths.append(("Claude Desktop", appdata / "Claude" / "claude_desktop_config.json"))

    # Claude Code: ~/.claude.json on every OS. Architecture doc; unverified.
    paths.append(("Claude Code", home / ".claude.json"))

    # Cursor: ~/.cursor/mcp.json on every OS. Architecture doc; unverified.
    paths.append(("Cursor", home / ".cursor" / "mcp.json"))

    # VS Code user mcp.json, in VS Code's user settings folder. Folders from the T11c
    # card (the architecture doc only says "user settings"). Unverified.
    if system == "Darwin":
        paths.append(("VS Code", home / "Library" / "Application Support" / "Code"
                      / "User" / "mcp.json"))
    elif system == "Linux":
        # XDG base directory spec: $XDG_CONFIG_HOME, else ~/.config
        config_home = Path(env["XDG_CONFIG_HOME"]) if env.get("XDG_CONFIG_HOME") \
            else home / ".config"
        paths.append(("VS Code", config_home / "Code" / "User" / "mcp.json"))
    elif system == "Windows":
        paths.append(("VS Code", appdata / "Code" / "User" / "mcp.json"))

    # Windsurf: ~/.codeium/windsurf/mcp_config.json on every OS. Architecture doc;
    # unverified.
    paths.append(("Windsurf", home / ".codeium" / "windsurf" / "mcp_config.json"))

    return paths


def _command_name(command: str) -> str | None:
    """The file name of a command: "/usr/local/bin/npx" -> "npx".

    A command with any whitespace left after trimming the ends (space, tab, newline)
    gives "" (A73). It may be a program plus arguments ("uvx --token=s3cret") or a
    path with a space in it ("/Users/Jane Doe/bin/x"); we can't tell which, so we
    keep nothing rather than a piece that might be an argument or part of a path.

    None if there is no file name at all ("/usr/bin/"): not a usable command.

    Splits on both / and \\ so a Windows path works on any OS (Path would only
    split on this OS's separator).
    """
    command = command.strip()
    if any(ch.isspace() for ch in command):
        return ""
    return re.split(r"[\\/]", command)[-1] or None


def _url_host(url: str) -> str | None:
    """The host of a URL, lower-cased; None if there is none. Path, query and any
    user:password@ part are dropped."""
    try:
        return urlsplit(url).hostname
    except ValueError:  # e.g. a malformed IPv6 address in brackets
        return None


def _server(client: str, name: Any, entry: Any) -> McpServer | None:
    """One config entry -> McpServer, or None if it isn't a usable server.

    Reads only "type", "command" and "url". args, env, headers and the rest of the
    URL are never looked at.
    """
    # An empty name is skipped (T11c review): it can't be shown or told apart.
    if not isinstance(name, str) or not name or not isinstance(entry, dict):
        return None

    # An empty or blank "command" or "url" counts as not given (T11c review), so
    # {"command": "", "url": ...} is an http server, not a broken stdio one.
    command = entry.get("command")
    if not isinstance(command, str) or not command.strip():
        command = None
    url = entry.get("url")
    if not isinstance(url, str) or not url.strip():
        url = None
    given = entry.get("type")

    # "type" if given and one we know; else stdio for a command, http for a url (card)
    if given in TRANSPORTS:
        transport = given
    elif command is not None:
        transport = "stdio"
    elif url is not None:
        transport = "http"
    else:
        return None

    if transport == "stdio":
        if command is None:
            return None
        # "" when the command has whitespace in it (A73): the server is still kept
        target = _command_name(command)
        if target is None:
            return None
    else:
        if url is None:
            return None
        target = _url_host(url)
        if not target:
            return None

    return McpServer(client, name, transport, target)


def _servers_in(client: str, block: Any) -> list[McpServer]:
    """All servers in one {name: entry} block. Not a dict: nothing."""
    if not isinstance(block, dict):
        return []
    found = []
    for name, entry in block.items():
        server = _server(client, name, entry)
        if server is not None:
            found.append(server)
    return found


def parse_config(client: str, data: Any) -> list[McpServer]:
    """Servers in one loaded config file. Anything not shaped as expected is skipped."""
    if not isinstance(data, dict):
        return []

    # VS Code calls the block "servers"; the other clients call it "mcpServers" (card)
    key = "servers" if client == "VS Code" else "mcpServers"
    servers = _servers_in(client, data.get(key))

    # Claude Code also keeps servers per project: "projects" -> {path: {"mcpServers": ...}}
    # (card). The project path is only walked past, never kept.
    if client == "Claude Code":
        projects = data.get("projects")
        if isinstance(projects, dict):
            for project in projects.values():
                if isinstance(project, dict):
                    servers += _servers_in(client, project.get("mcpServers"))

    return servers


def scan(paths: list[tuple[str, Path]]) -> list[McpServer]:
    """Read each file and list its servers. Duplicates dropped; sorted by (client, name).

    A missing, unreadable or invalid file is skipped. The log line names the client
    and the exception class only: the message could hold the path or file content.
    """
    found: set[McpServer] = set()
    for client, path in paths:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        # OSError: missing or unreadable. ValueError: bad JSON or not UTF-8
        # (JSONDecodeError and UnicodeDecodeError are both ValueErrors).
        except (OSError, ValueError) as exc:
            log.debug("MCP config skipped for %s: %s", client, type(exc).__name__)
            continue
        found.update(parse_config(client, data))

    # Sort on all four fields so the order is the same every run
    return sorted(found, key=lambda s: (s.client, s.name, s.transport, s.target))


def default_code_dirs(home: Path) -> list[Path]:
    """The folders of DEFAULT_CODE_DIRS that exist under home, in that order (A83).

    home is passed in so tests never touch the real home folder.
    """
    return [home / name for name in DEFAULT_CODE_DIRS if (home / name).is_dir()]


def _is_real_file(folder: Path, relative: str) -> bool:
    """True if folder/relative is a regular file and no part of it is a symlink.

    os.lstat does not follow symlinks (Python docs), so a linked ".cursor" folder or
    a linked ".mcp.json" is not counted: the walk never follows a link (A83, card).
    Any OSError (missing, no permission) means "not there".
    """
    path = folder
    parts = relative.split("/")
    try:
        for part in parts[:-1]:
            path = path / part
            if not stat.S_ISDIR(os.lstat(path).st_mode):
                return False
        return stat.S_ISREG(os.lstat(path / parts[-1]).st_mode)
    except OSError:
        return False


def project_config_paths(roots: list[Path]) -> list[tuple[str, Path]]:
    """(client, file) for every PROJECT_FILES entry found under the roots (A83).

    Breadth first over all roots together, so when the cap is hit the shallow
    folders of every root have been seen first. Each root is depth 0; folders down
    to MAX_DEPTH are listed. SKIP and hidden folders are never entered, symlinks are
    never followed (os.scandir entries checked with follow_symlinks=False), and at
    most MAX_FOLDERS folders are listed in total. A folder that can't be listed is
    skipped. The root itself is used as given, even if it is a symlink (A88).

    Results are in walk order. Nothing is logged except counts: folder names can
    hold a person's or a client's name.
    """
    found: list[tuple[str, Path]] = []
    queue: deque[tuple[Path, int]] = deque((root, 0) for root in roots)
    visited = 0

    while queue:
        if visited >= MAX_FOLDERS:
            log.debug("MCP project walk stopped at %d folders", MAX_FOLDERS)
            break
        folder, depth = queue.popleft()

        visited += 1  # counted before listing, so a folder we can't read still counts
        try:
            # os.scandir looked up on the module (not imported by name) so tests can count calls
            with os.scandir(folder) as it:
                entries = sorted(it, key=lambda e: e.name)  # same order every run
        except OSError as exc:
            log.debug("MCP project folder skipped: %s", type(exc).__name__)
            continue

        for relative, client in PROJECT_FILES:
            if _is_real_file(folder, relative):
                found.append((client, folder / relative))

        if depth >= MAX_DEPTH:
            continue
        for entry in entries:
            if entry.name in SKIP or entry.name.startswith("."):
                continue
            try:
                # follow_symlinks=False: a symlink to a folder is not a folder here
                is_folder = entry.is_dir(follow_symlinks=False)
            except OSError:
                continue
            if is_folder:
                queue.append((Path(entry.path), depth + 1))

    return found


class McpWatch:
    """Remembers the last scan, to report only what is new or changed."""

    def __init__(self) -> None:
        self._last: dict[tuple[str, str, str], McpServer] = {}

    def changes(self, servers: list[McpServer]) -> list[McpServer]:
        """Servers new or changed since the previous call, keyed by (client, name, target).

        The key has the target in it (A73) so a global and a project server with the
        same name are two servers, not one that flips every scan. A new target shows
        up as a new key, so it is still reported; a changed transport is a change of
        the same key.

        The previous call's list is replaced by this one, so a server that is removed
        and later added back is reported again.
        """
        new = [s for s in servers if self._last.get((s.client, s.name, s.target)) != s]
        self._last = {(s.client, s.name, s.target): s for s in servers}
        return new


def mcp_event(*, agent_id: str, policy_version: int, server: McpServer,
              event_id: str | None = None, occurred_at: datetime | None = None) -> dict:
    """The event for one MCP server.

    Shape from the contract draft on branch contract/mcp-and-pii (A84): event_type
    "mcp_server" and an "mcp" object with exactly client, name, transport and target.
    Validated against agent-event.schema.json in the tests. The other fields follow
    ai_access_event in events.py. Sent only with --send-mcp-events (A84, wired in T22).

    name and target are cut to MAX_NAME and MAX_TARGET characters (A88) so the event
    always passes the contract's maxLength; a plain cut, no "..." added, so the kept
    part is exactly the start of the real value. Python's len() and JSON Schema's
    maxLength both count characters (code points), so the two agree.
    """
    return {
        "event_id": _event_id(event_id),
        "agent_id": agent_id,
        "occurred_at": _occurred_at(occurred_at),
        "event_type": "mcp_server",
        "ai_tool": server.client,
        "domain": None,
        "process": None,
        "action_taken": "logged",
        "dlp_matches": [],
        "redacted_snippet": None,
        "content_hash": None,
        "policy_version": policy_version,
        "mcp": {
            "client": server.client,
            "name": server.name[:MAX_NAME],
            "transport": server.transport,
            "target": server.target[:MAX_TARGET],
        },
    }
