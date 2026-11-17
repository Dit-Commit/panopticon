"""Lists MCP servers from the config files of AI clients (T11c, A64), and flags each
one as allowed or not and as holding a secret or not (T24, A94-A98).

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
- _is_allowed() and _has_secret() (T24) give the two flags the server scores on.

Why it is built this way:
- Config files hold secrets: tokens in "env", API keys in "headers", URL queries and
  file paths in "args". So an McpServer keeps four strings only: the client, the
  server's name, the transport and a target (the command's file name, or the URL
  host), plus two booleans (T24): allowed and has_secret. Everything else is dropped
  while parsing and never stored, logged or sent.
- args, env, headers and the whole URL are read in exactly two functions, and both
  return only a boolean (T24; until T24 they were never read at all, A73):
  _is_allowed() reads the package name from args to compare it with the policy's
  allowed_mcp_servers (A96), _has_secret() looks for a secret (A97). Nothing they read
  leaves them: the package and any secret are compared and dropped, never kept on
  McpServer, logged or sent. The agent decides both flags because the package name
  is in args, which never leaves the laptop (A94); the server only adds points.
- A command with whitespace in it ("uvx --token=s3cret", "npx\n--secret") gets an
  empty target (A73, from the T11c review): splitting it would mean guessing where the
  program name ends, and a wrong guess could keep a scrap of an argument or a path.
  The server is still reported, just without a target. One exception (T65, B52): a
  Windows drive path (C:\\Program Files\\node\\npx.cmd, quoted or not, with \\ or /)
  keeps the executable's file name, never anything from an argument after it; when
  an unquoted one can't be split safely it stays "" (fix round 2), and an unquoted
  one with a space inside the path keeps a name only under Program Files or
  Program Files (x86) (fix round 3; see _command_name).
- McpWatch keys on every McpServer field (A110, extends A73): Claude Code can have a
  global "fs" and a project "fs" that differ only in target or only in a flag. With
  a shorter key they overwrote each other and showed up as "changed" on every scan.
- Pure functions around one thin I/O layer (scan), like pac.py and policy.py.
- The event shape is the contract draft on branch contract/mcp-and-pii (A84):
  event_type "mcp_server" plus an "mcp" object. Tests validate it against
  agent-event.schema.json. T24 (A95) adds "has_secret" (always) and "allowed" (left
  out when the policy has no list). Sent by default since the server accepts it
  (A98, was opt-in under A84); --no-mcp-events turns it off.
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
# Tier 1 detectors, used only to ask "is there an api_key in this value?" (A97)
from .dlp import scan as dlp_scan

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

# T24 (A96): the commands whose first non-option argument is a package name. Only for
# these is a package read from args. Names from the T24 card; the claim that each one
# takes the package as its first non-option argument is from their usual use
# ("npx -y pkg", "uvx pkg"), unverified for every option they accept. Compared in any
# case since T65 (B60), so "NPX" counts.
PACKAGE_RUNNERS = ("npx", "bunx", "uvx", "pipx")

# T65 (B60): runner options that take a value as the next argument ("npx -p other pkg",
# "uvx --from x y", "pipx run --spec x y"). That value is skipped, so it is not read as
# the package. One set for all runners: "-p" is --package for npx and bunx and --python
# for uvx, and takes a value in both. Taken from each tool's --help as remembered, not
# re-checked here: unverified. A "--flag=value" argument is one argument and needs no entry.
RUNNER_VALUE_FLAGS = frozenset({
    "-p", "--package", "-c", "--call",               # npx, bunx
    "--from", "--with", "-w", "--python",            # uvx
    "--index-url", "--extra-index-url",              # uvx, pipx
    "--spec", "--pip-args",                          # pipx run
})

# T24 (A97), changed by the T65 fix round (B60): an env or headers key counts as a
# secret, when it holds a literal value, if ANY of its words is one of these (any case).
# Whole words only, so "MONKEY" is not a secret. Words are split on any
# non-letter-or-digit ("_", "-", "."), on a lower-to-upper case change ("apiKey" ->
# api, Key) and where an acronym meets a TitleCase word ("APIKey" -> API, Key). Words
# from the card. Sure (decision). The fix-round rule replaces A97's "contains".
SECRET_KEY_WORDS = ("TOKEN", "KEY", "SECRET", "PASSWORD", "PASSWD", "AUTHORIZATION")

# T65 fix round (B60): a key that names a secret's metadata rather than the secret
# ("KEY_FILE", "TOKEN_EXPIRY", "TOKEN_URL") is not a secret: its last word is one of
# these. Words from the card. Sure (decision).
NOT_SECRET_LAST_WORDS = frozenset({"FILE", "PATH", "EXPIRY", "URL", "ID", "NAME", "TYPE"})

# T65 (B60): a key ending in PUBLIC_KEY names a public key, which is meant to be shared.
# From the T65 test list. Sure that a public key is not secret; the list of such names
# is ours.
NOT_SECRET_ENDINGS = (("PUBLIC", "KEY"),)

# T65 fix round (B52): a Windows drive path, "C:\\" or "C:/", after an optional
# opening quote.
_DRIVE_PATH = re.compile(r'"?[A-Za-z]:[\\/]')

# T65 fix round 3 (A73, Evgenii's option B): the known install folders an unquoted
# Windows executable path with a space in it may start with: <drive>:\\Program Files\\
# or <drive>:\\Program Files (x86)\\, any drive letter, any case, \\ or /. These are
# the folder names Windows uses by default; sure. Any other spaced path gives "".
_INSTALL_FOLDER = re.compile(r"[A-Za-z]:[\\/]Program Files(?: \(x86\))?[\\/]", re.IGNORECASE)

# T65 fix round (B52): where an unquoted Windows executable path ends: a Windows
# executable extension followed by whitespace or the end of the command. The
# extensions are the usual PATHEXT ones; sure for .exe/.cmd/.bat/.com. Used only
# when it matches exactly once (fix round 2, see _command_name).
_WINDOWS_EXE_END = re.compile(r"\.(?:exe|cmd|bat|com)(?=\s|$)", re.IGNORECASE)

# T24 (A97, A112): a value that is only a reference to a variable holds no secret.
# The forms: ${VAR}, $VAR (shell style), %VAR% (Windows style), and VS Code's
# ${env:VAR} and ${input:name}. Each may stand alone or after one scheme word
# (Bearer, Basic or Token) and spaces, as in "Bearer ${env:TOKEN}" (A112). The whole
# value must match: "Bearer abc" or "Bearer ${X}abc" is a literal, so a secret.
# Forms and scheme words from A97/A112. VAR is a usual variable name (a letter or "_",
# then letters, digits or "_"; the POSIX shell's rule). An input id may also hold "."
# and "-": unverified, VS Code's docs give no grammar for it. The scheme word is
# matched in any case because HTTP auth schemes are case-insensitive (RFC 9110,
# section 11.1). Sure of the RFC; the rest is unverified against every client.
_VAR = r"[A-Za-z_][A-Za-z0-9_]*"
_REFERENCE = re.compile(
    r"(?:(?i:Bearer|Basic|Token) +)?"   # optional scheme word, then spaces
    r"(?:"
    rf"\$\{{{_VAR}\}}"                   # ${VAR}
    rf"|\$\{{env:{_VAR}\}}"              # ${env:VAR} (VS Code)
    r"|\$\{input:[A-Za-z0-9_.-]+\}"      # ${input:name} (VS Code)
    rf"|\${_VAR}"                        # $VAR
    rf"|%{_VAR}%"                        # %VAR%
    r")"
)


@dataclass(frozen=True)
class McpServer:
    """One MCP server a client is set up to use. Only these six fields are ever kept.

    All six are part of equality (dataclass default), so McpWatch reports a server
    again when allowed or has_secret flips (T24).
    """

    client: str     # "Claude Desktop", "Claude Code", "Cursor", "VS Code", "Windsurf"
    name: str       # the server's key in the config file
    transport: str  # "stdio", "http" or "sse"
    target: str     # stdio: file name of the command ("npx"), "" if the command has
                    # whitespace in it (A73) other than in a Windows folder (T65);
                    # http/sse: URL host only
    allowed: bool | None = None  # T24 (A96): in the policy's list? None: no list
    has_secret: bool = False     # T24 (A97): the config entry holds a secret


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

    Exception (T65, B52 and its fix round): a Windows drive path ("C:\\..." or
    "C:/...") keeps the executable's file name, and never anything after it, so an
    argument can't become the target (A73):
    - quoted ('"C:\\Program Files\\nodejs\\node.exe" server.js'): the file name of
      the quoted path; "" if the quote is never closed;
    - unquoted: the path ends at the .exe, .cmd, .bat or .com followed by
      whitespace or the end ("C:\\node\\python.exe C:\\Users\\a\\x.py" ->
      "python.exe"). Only when that split is safe (fix round 2); otherwise "", as
      before T65: no such end, more than one ("C:\\my.exe dir\\python.exe"), a "://"
      anywhere ("C:\\node\\curl https://x.example.com"), or a second drive path
      before the end ("C:\\node\\python C:\\Users\\a\\evil.exe"). And when the
      executable path itself has a space in it, only if it starts with
      <drive>:\\Program Files\\ or <drive>:\\Program Files (x86)\\, any case (fix
      round 3): "C:\\Users\\Jane Doe\\npx.cmd -y pkg" and
      "C:\\node\\python foo\\evil.exe" give "". A path without a space
      ("C:\\node\\python.exe C:\\Users\\a\\x.py") is unchanged.
    A file name with whitespace in it gives "". Only Windows drive paths: on macOS
    and Linux a spaced path stays "" (A73), as nothing in T65 asks otherwise.

    None if there is no file name at all ("/usr/bin/"): not a usable command.

    Splits on both / and \\ so a Windows path works on any OS (Path would only
    split on this OS's separator).
    """
    command = command.strip()
    if _DRIVE_PATH.match(command):
        if command.startswith('"'):
            end = command.find('"', 1)
            if end < 0:
                return ""  # never closed: can't tell the path from the rest
            command = command[1:end]
        elif any(ch.isspace() for ch in command):
            # Only split when it is safe (T65 fix round 2, A73); any doubt gives "".
            matches = list(_WINDOWS_EXE_END.finditer(command))
            if len(matches) != 1:
                return ""  # no end (extensionless program) or more than one candidate
            if "://" in command:
                return ""  # a URL: its host could end in .com
            command = command[:matches[0].end()]  # the executable path; arguments dropped
            if _DRIVE_PATH.search(command, 1):
                return ""  # a second drive path before the end: the program was earlier
            if any(ch.isspace() for ch in command) and not _INSTALL_FOLDER.match(command):
                # fix round 3: a space inside the path is trusted only under a known
                # install folder; "C:\\node\\python foo\\evil.exe" could be a program
                # plus an argument
                return ""
        name = re.split(r"[\\/]", command)[-1]
        if any(ch.isspace() for ch in name):
            return ""  # "C:\\a\\b c.exe": maybe a program plus an argument
        return name or None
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


def _normal(value: str) -> str:
    """Lower case and trimmed: how names, hosts, packages and list entries are compared (A96)."""
    return value.strip().lower()


def _is_allowed(name: str, transport: str, target: str, entry: dict,
                allowed: list[str] | None) -> bool | None:
    """True if the server is in the policy's allowed_mcp_servers, False if not, None
    if the policy has no list (A96). Only the boolean leaves this function.

    An entry matches when it equals, in lower case and trimmed, the server's name,
    or its URL host (http/sse), or its package (stdio). The package is the first
    argument that doesn't start with "-" and isn't the value of one of
    RUNNER_VALUE_FLAGS (T65), with a trailing "@version" removed
    ("@scope/pkg@1.2" -> "@scope/pkg"), read only when the command is one of
    PACKAGE_RUNNERS (any case, T65). With pipx, a first such argument "run" is
    skipped, since "pipx run pkg" names the package after it (A111); other runners
    don't skip it. A list entry with "@version" ("pkg@1.2") also matches without it
    (T65). Exact match only, so "acme.gr" does not allow "mcp.acme.gr".
    """
    if allowed is None:
        return None
    # Each entry as written and without a trailing "@version" (T65, B60)
    entries = {_normal(form) for e in allowed if isinstance(e, str)
               for form in (e, _without_version(e.strip()))}

    candidates = [name]
    if transport == "stdio":
        # target is the command's file name ("" when it had whitespace, A73)
        runner = target.lower()  # T65: "NPX" is npx
        args = entry.get("args")
        if runner in PACKAGE_RUNNERS and isinstance(args, list):
            skip_run = runner == "pipx"  # A111: only pipx, only the first argument
            skip_value = False           # T65: the previous argument takes a value
            for arg in args:
                if not isinstance(arg, str):
                    break  # not a usable argument list: no package
                if skip_value:
                    skip_value = False
                    continue  # the value of "-p", "--from", "--spec", ...
                if arg.startswith("-"):
                    skip_value = arg in RUNNER_VALUE_FLAGS
                    continue  # an option such as "-y"
                if skip_run and arg == "run":
                    skip_run = False
                    continue  # "pipx run pkg": the package comes next
                candidates.append(_without_version(arg))
                break
    else:
        candidates.append(target)  # the URL host

    # A blank candidate (an empty package) never matches anything
    return any(_normal(c) and _normal(c) in entries for c in candidates)


def _without_version(value: str) -> str:
    """"pkg@1.2" -> "pkg", "@scope/pkg@1.2" -> "@scope/pkg". "@" after the first
    character starts a version; a leading "@" is an npm scope (A96)."""
    at = value.rfind("@")
    return value[:at] if at > 0 else value


def _secret_key_name(key: str) -> bool:
    """True if an env or headers key names a secret (A97, T65 fix round): any of its
    words is one of SECRET_KEY_WORDS ("AUTH_TOKEN_V2", "KEY_1", "APIKey"), unless its
    last word is one of NOT_SECRET_LAST_WORDS ("KEY_FILE") or it ends in one of
    NOT_SECRET_ENDINGS ("PUBLIC_KEY")."""
    # "apiKey" -> "api_Key" and "APIKey" -> "API_Key": a case change is a word break
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", key)
    spaced = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1_\2", spaced)
    words = [w for w in re.split(r"[^A-Za-z0-9]+", spaced.upper()) if w]
    if not any(w in SECRET_KEY_WORDS for w in words):
        return False
    if words[-1] in NOT_SECRET_LAST_WORDS:
        return False
    return not any(tuple(words[-len(end):]) == end for end in NOT_SECRET_ENDINGS)


def _has_secret(entry: dict) -> bool:
    """True if the config entry holds a secret (A97). Only the boolean leaves this
    function: no value, key name or match is kept, returned or logged.

    A secret is:
    (a) a value tier 1 dlp.scan() reports as "api_key", in any env value, headers
        value, argument or the URL;
    (b) an env or headers key that names a secret (_secret_key_name: any word is one
        of SECRET_KEY_WORDS, any case; not KEY_FILE, TOKEN_EXPIRY, PUBLIC_KEY and the
        like, T65 fix round) and whose
        value is a non-blank string that is not just a reference (_REFERENCE: a
        variable, maybe after one scheme word such as "Bearer", A112);
    (c) a password in the URL (https://user:pass@host).
    """
    texts: list[str] = []  # every string value scanned for (a)

    for block_key in ("env", "headers"):
        block = entry.get(block_key)
        if not isinstance(block, dict):
            continue
        for key, value in block.items():
            if not isinstance(value, str):
                continue
            texts.append(value)
            # (b) secret-named key with a literal value
            if (isinstance(key, str)
                    and _secret_key_name(key)
                    and value.strip()
                    and not _REFERENCE.fullmatch(value.strip())):
                return True

    args = entry.get("args")
    if isinstance(args, list):
        texts += [arg for arg in args if isinstance(arg, str)]

    url = entry.get("url")
    if isinstance(url, str):
        texts.append(url)
        # (c) a password in the URL; an empty one ("user:@host") holds nothing
        try:
            if urlsplit(url).password:
                return True
        except ValueError:  # malformed URL: no password can be read from it
            pass

    # (a) a known key format anywhere
    return any(m.category == "api_key" for text in texts for m in dlp_scan(text))


def _server(client: str, name: Any, entry: Any,
            allowed: list[str] | None = None) -> McpServer | None:
    """One config entry -> McpServer, or None if it isn't a usable server.

    Reads "type", "command" and "url" for the four fields. args, env, headers and the
    whole URL are read only inside _is_allowed() and _has_secret() (T24), which return
    booleans.
    """
    # An empty or blank name is skipped (T11c review, T65/B57): it can't be shown or
    # told apart.
    if not isinstance(name, str) or not name.strip() or not isinstance(entry, dict):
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

    return McpServer(client, name, transport, target,
                     allowed=_is_allowed(name, transport, target, entry, allowed),
                     has_secret=_has_secret(entry))


def _servers_in(client: str, block: Any, allowed: list[str] | None = None) -> list[McpServer]:
    """All servers in one {name: entry} block. Not a dict: nothing."""
    if not isinstance(block, dict):
        return []
    found = []
    for name, entry in block.items():
        server = _server(client, name, entry, allowed)
        if server is not None:
            found.append(server)
    return found


def parse_config(client: str, data: Any, allowed: list[str] | None = None) -> list[McpServer]:
    """Servers in one loaded config file. Anything not shaped as expected is skipped.

    allowed is the policy's allowed_mcp_servers (A96); None when it has no list.
    """
    if not isinstance(data, dict):
        return []

    # VS Code calls the block "servers"; the other clients call it "mcpServers" (card)
    key = "servers" if client == "VS Code" else "mcpServers"
    servers = _servers_in(client, data.get(key), allowed)

    # Claude Code also keeps servers per project: "projects" -> {path: {"mcpServers": ...}}
    # (card). The project path is only walked past, never kept.
    if client == "Claude Code":
        projects = data.get("projects")
        if isinstance(projects, dict):
            for project in projects.values():
                if isinstance(project, dict):
                    servers += _servers_in(client, project.get("mcpServers"), allowed)

    return servers


def scan(paths: list[tuple[str, Path]], allowed: list[str] | None = None) -> list[McpServer]:
    """Read each file and list its servers. Duplicates dropped; sorted by (client, name).

    allowed is the policy's allowed_mcp_servers (A96); None when it has no list.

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
        found.update(parse_config(client, data, allowed))

    # Sort on all six fields so the order is the same every run. allowed can be None,
    # which doesn't compare with a bool, so it is sorted by its text ("False", "None", "True").
    return sorted(found, key=lambda s: (s.client, s.name, s.transport, s.target,
                                        str(s.allowed), s.has_secret))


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
        self._last: set[McpServer] = set()

    def changes(self, servers: list[McpServer]) -> list[McpServer]:
        """Servers new or changed since the previous call, in the order given.

        The key is the whole McpServer, all six fields (A110, extends A73). A global
        and a project server with the same name are then two entries even when they
        differ only in target or in a flag, so neither is reported again on every
        scan. A server whose target, transport, allowed or has_secret changes has a
        new key, so it is still reported.

        The previous call's list is replaced by this one, so a server that is removed
        and later added back is reported again.
        """
        new = [s for s in servers if s not in self._last]
        self._last = set(servers)
        return new


def mcp_event(*, agent_id: str, policy_version: int, server: McpServer,
              event_id: str | None = None, occurred_at: datetime | None = None) -> dict:
    """The event for one MCP server.

    Shape from the contract draft on branch contract/mcp-and-pii (A84): event_type
    "mcp_server" and an "mcp" object with client, name, transport and target, plus
    (T24, A95) "has_secret" always and "allowed" unless the policy has no list (None).
    Validated against agent-event.schema.json in the tests. The other fields follow
    ai_access_event in events.py. Sent by default; --no-mcp-events turns it off (A98).

    name and target are cut to MAX_NAME and MAX_TARGET characters (A88) so the event
    always passes the contract's maxLength; a plain cut, no "..." added, so the kept
    part is exactly the start of the real value. Python's len() and JSON Schema's
    maxLength both count characters (code points), so the two agree.
    """
    mcp: dict[str, Any] = {
        "client": server.client,
        "name": server.name[:MAX_NAME],
        "transport": server.transport,
        "target": server.target[:MAX_TARGET],
        "has_secret": server.has_secret,
    }
    if server.allowed is not None:
        mcp["allowed"] = server.allowed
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
        "mcp": mcp,
    }
