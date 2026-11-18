"""Windows commands for T50: the PAC URL (AutoConfigURL), the CA in the user's Root
store, and the proxy / CA variables for command-line tools (T49's set).

What `install` does on Windows, all per user (HKCU, `-user`): no admin rights needed:
1. `reg query <Internet Settings> /v AutoConfigURL` reads the current PAC URL (or
   that there is none) and it goes into osconf.json; then `reg add ... /f` sets
   ours, then `refresh()` tells running programs that the setting changed.
2. `certutil -user -addstore Root <ca file>` trusts the CA in the current user's
   Root store; its SHA-1 goes into osconf.json, so uninstall deletes exactly it.
3. T49: `setx NAME value` for each variable (stored in HKCU\\Environment; new
   programs see it, already running ones don't). The names go into osconf.json.

`uninstall` puts the old AutoConfigURL back, or deletes the value if there was
none before install (never sets it to empty), refreshes, removes the CA with
`certutil -user -delstore Root <sha1>` and deletes each variable with
`reg delete HKCU\\Environment /v <name> /f` (T50 card).

Why the refresh is injected: `InternetSetOption` lives in wininet.dll and is
reached through `ctypes.windll`, which exists only on Windows. `install()` /
`uninstall()` take a `refresh` function; tests pass a fake, so no test loads
wininet. The default, `refresh_internet_settings`, does nothing off Windows.

How each command was checked (Wed 18 Nov, on macOS, without running them; AGENTS.md
forbids running them, and this is not a Windows machine). All from Microsoft's
command-line reference pages (learn.microsoft.com, "reg query", "reg add", "reg
delete", "setx", "certutil"), from memory:
- `reg query <key> /v <name>`: exit 0 and a line `    <name>    REG_SZ    <value>`
  when the value exists, exit 1 when it doesn't. Fairly sure; not run.
- `reg add <key> /v <name> /t REG_SZ /d <data> /f` (/f: overwrite without asking),
  `reg delete <key> /v <name> /f`. Sure (reference page).
- `certutil -user -addstore Root <file>` / `-user -delstore Root <CertId>`, where
  CertId may be the SHA-1 hash. Fairly sure; whether Windows shows a confirmation
  dialog for a user Root store add: unverified until Evgenii's run.
- `setx <name> <value>` writes to HKCU\\Environment and broadcasts the change; values
  over 1024 characters are cut (reference page). Our longest value is the bundle
  path. `reg delete` does not broadcast, so a removed variable may stay visible to
  programs started from Explorer until the next sign-in. Fairly sure; not run.
"""
import logging
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.osconf import NOT_FOUND, Runner
# The same SHA-1 of the DER bytes; certutil takes it as a CertId (hex). Plain function.
from panopticon_agent.osconf.macos import cert_sha1

logger = logging.getLogger(__name__)

# The per-user Internet Settings key that holds AutoConfigURL (the "Use setup
# script" field of the Windows proxy settings). Sure (well-known key).
INET_KEY = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"
AUTOCONFIG_VALUE = "AutoConfigURL"
# Where setx stores per-user variables (setx reference page). T50 fix-round card.
ENV_KEY = r"HKCU\Environment"

# `reg query` exit code when the value does not exist. Fairly sure; not run.
REG_VALUE_MISSING = 1

# wininet.h: INTERNET_OPTION_SETTINGS_CHANGED = 39, INTERNET_OPTION_REFRESH = 37.
# Microsoft's "Option flags" page; the pair is the documented way to make running
# programs re-read the proxy settings. Sure (docs); not run.
INTERNET_OPTION_SETTINGS_CHANGED = 39
INTERNET_OPTION_REFRESH = 37

# Key in osconf.json for the saved AutoConfigURL: {"url": <old url or null>}. Ours.
STATE_KEY = "internet_settings"


def refresh_internet_settings() -> None:
    """Tell running programs the proxy settings changed (InternetSetOption via ctypes).

    Does nothing off Windows. A failure is only logged: the setting itself is
    already written, programs read it at their next start anyway.
    """
    if sys.platform != "win32":
        logger.debug("not Windows: no InternetSetOption refresh")
        return
    import ctypes

    wininet = ctypes.windll.wininet  # type: ignore[attr-defined]
    for option in (INTERNET_OPTION_SETTINGS_CHANGED, INTERNET_OPTION_REFRESH):
        # InternetSetOptionW(hInternet=NULL, option, buffer=NULL, length=0) -> BOOL.
        if not wininet.InternetSetOptionW(None, option, None, 0):
            logger.warning("InternetSetOption %d failed", option)


def _read_autoconfig(run: Runner) -> tuple[str | None, str | None]:
    """(current AutoConfigURL or None, problem or None)."""
    code, out = run(["reg", "query", INET_KEY, "/v", AUTOCONFIG_VALUE])
    if code == NOT_FOUND:
        return None, "reg not found; the system proxy was not changed"
    if code == REG_VALUE_MISSING:
        return None, None
    if code != 0:
        return None, "reg query failed for the system proxy; not changed"
    for line in out.splitlines():
        # "    AutoConfigURL    REG_SZ    http://..." -> name, type, value (may hold spaces).
        parts = line.strip().split(None, 2)
        if len(parts) == 3 and parts[0] == AUTOCONFIG_VALUE:
            return parts[2].strip(), None
    # Exit 0 but no line we understand: without the original we could not put it back.
    return None, "could not read the current system proxy; not changed"


# --- install ---


def set_proxy(run: Runner, state: dict[str, Any], pac_url: str, save: Callable[[], None],
              refresh: Callable[[], None] = refresh_internet_settings) -> list[str]:
    """Save the current AutoConfigURL into state, save(), set ours, then refresh()."""
    if STATE_KEY not in state:  # a second install keeps the first original (A58)
        url, problem = _read_autoconfig(run)
        if problem:
            return [problem]
        if url == pac_url:
            # Only install sets our URL, so the real original is lost (osconf.json was
            # deleted); "none" is the safe guess. Never save our own URL as an original.
            url = None
        state[STATE_KEY] = {"url": url}
    save()

    code, _ = run(["reg", "add", INET_KEY, "/v", AUTOCONFIG_VALUE, "/t", "REG_SZ",
                   "/d", pac_url, "/f"])
    if code == NOT_FOUND:
        return ["reg not found; the system proxy was not changed"]
    if code != 0:
        return ["reg add failed for the system proxy"]
    refresh()
    return []


def trust_ca(run: Runner, state: dict[str, Any], ca_cert: Path, home: Path) -> list[str]:
    """Trust the CA in the current user's Root store and save its SHA-1. `home` unused."""
    try:
        sha1 = cert_sha1(ca_cert)
    except (OSError, ValueError):
        return ["could not read the CA certificate"]
    code, _ = run(["certutil", "-user", "-addstore", "Root", str(ca_cert)])
    if code == NOT_FOUND:
        return ["certutil not found; the CA was not trusted"]
    if code != 0:
        return ["certutil -addstore failed for the CA"]
    # A list, so a CA that changed between two installs is still removed by uninstall.
    hashes: list[str] = state.setdefault("ca_sha1", [])
    if sha1 not in hashes:
        hashes.append(sha1)
    return []


def set_env(run: Runner, state: dict[str, Any], env: dict[str, str], home: Path,
            save: Callable[[], None]) -> list[str]:
    """Save the names in state, save(), then `setx` each. `home` unused (no profile file)."""
    # Values go in too so osconf.json shows what was set. Our own values only.
    state["env"] = dict(env)
    save()
    problems: list[str] = []
    for name, value in env.items():
        code, _ = run(["setx", name, value])
        if code == NOT_FOUND:
            return ["setx not found; proxy variables not set"]
        if code != 0:
            problems.append(f"setx failed for {name}")
    return problems


# --- uninstall ---


def restore_proxy(run: Runner, state: dict[str, Any],
                  refresh: Callable[[], None] = refresh_internet_settings) -> list[str]:
    """Put the saved AutoConfigURL back, or delete it if there was none; then refresh()."""
    saved = state.get(STATE_KEY)
    if saved is None:
        return []
    url = saved.get("url")
    if url:
        argv = ["reg", "add", INET_KEY, "/v", AUTOCONFIG_VALUE, "/t", "REG_SZ", "/d", url, "/f"]
    else:
        argv = ["reg", "delete", INET_KEY, "/v", AUTOCONFIG_VALUE, "/f"]
    code, _ = run(argv)
    if code != 0:
        return [f"reg {argv[1]} failed when restoring the system proxy"]
    refresh()
    del state[STATE_KEY]
    return []


def untrust_ca(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """Delete each trusted CA from the user's Root store by its saved SHA-1."""
    problems: list[str] = []
    hashes: list[str] = state.get("ca_sha1", [])
    for sha1 in list(hashes):
        code, _ = run(["certutil", "-user", "-delstore", "Root", sha1])
        if code != 0:
            problems.append("certutil -delstore failed for the CA")
        else:
            hashes.remove(sha1)
    if not hashes:
        state.pop("ca_sha1", None)
    return problems


def unset_env(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """Delete each saved variable from HKCU\\Environment; a name done leaves state.

    A name that is already gone also fails (reg delete exits non-zero), so it is
    reported and kept for the next uninstall. Unverified until Evgenii's run.
    """
    saved: dict[str, str] = state.get("env", {})
    problems: list[str] = []
    for name in list(saved):
        code, _ = run(["reg", "delete", ENV_KEY, "/v", name, "/f"])
        if code != 0:
            problems.append(f"reg delete failed for {name}")
        else:
            del saved[name]
    if not saved:
        state.pop("env", None)
    return problems
