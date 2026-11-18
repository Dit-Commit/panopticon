"""OS setup (T10): point the system at our PAC file and trust mitmproxy's CA, and undo it.

`python -m panopticon_agent install` / `uninstall` call `install()` / `uninstall()`
here, once; running the agent never touches OS settings (A57).

Why it is built this way:
- Every command goes through a `Runner` (argv list in, exit code and stdout out),
  never a shell string. Tests pass a fake runner, so no test changes the machine
  (AGENTS.md: only Evgenii runs this for real).
- What install changed is written to `osconf.json` in the data folder *before*
  anything is changed, so uninstall restores exactly the previous settings (A58),
  even after a crash halfway through install.
- One failed step never stops the others; each one becomes a short problem line.
  Command output never goes into a problem or a log line: it can hold paths and names.
- The per-OS commands live in `macos.py` and `linux.py`; Firefox's `user.js` line
  (T51) lives in `firefox.py`. This file only checks the OS, makes sure the CA file
  exists (A60), calls them and loads / saves the state file.

Not here (A56, A59): Windows, KDE and other Linux desktops, the Linux system-wide
CA store, proxy environment variables and the CA bundle for command-line tools,
Firefox's `policies.json` (T51 writes only the per-profile `user.js`; A139),
and importing the CA into Firefox's own store on Linux (asked of the user
as a problem line instead; A140).
"""
import json
import logging
import platform
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.osconf import firefox

logger = logging.getLogger(__name__)

# argv -> (exit code, stdout). Never a shell string. (T10 card interface.)
Runner = Callable[[list[str]], tuple[int, str]]

# File in the data folder that records what install changed (A58). T10 card.
OSCONF_STATE = "osconf.json"

# Exit code for "program not found", as shells use it (POSIX: 127). T10 card.
NOT_FOUND = 127
# Exit code we return when a command runs past COMMAND_TIMEOUT; 124 is what
# GNU `timeout` uses. Ours: the card only fixes the 127 case.
TIMED_OUT = 124
# Seconds before a command is given up (T10 card). The macOS password dialog for
# `security add-trusted-cert` counts towards this: answer it within a minute.
COMMAND_TIMEOUT = 60

UNSUPPORTED = "only macOS and Linux (GNOME) are supported for now"


class CommandFailed(Exception):
    """A read command exited non-zero. Carries only the exit code, never the output."""

    def __init__(self, code: int) -> None:
        super().__init__(f"exit code {code}")
        self.code = code


def run_command(argv: list[str]) -> tuple[int, str]:
    """Run argv without a shell and return (exit code, stdout).

    A missing program gives (127, "") instead of an exception, so the caller can
    report "tool not found". A timeout gives (124, ""). stderr is captured and
    dropped: it is never logged.
    """
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=COMMAND_TIMEOUT)
    except FileNotFoundError:
        return NOT_FOUND, ""
    except subprocess.TimeoutExpired:
        return TIMED_OUT, ""
    return done.returncode, done.stdout


# --- the state file (A58) ---


def _load_state(data_dir: Path) -> dict[str, Any] | None:
    """osconf.json as a dict, or None if there is none (or it can't be read).

    JSON that isn't an object (e.g. `[]`, after a hand edit) counts as unreadable
    (B41): every caller expects a dict.
    """
    path = data_dir / OSCONF_STATE
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        logger.warning("%s not readable (%s)", OSCONF_STATE, type(exc).__name__)
        return None
    if not isinstance(state, dict):
        logger.warning("%s not readable (not a JSON object)", OSCONF_STATE)
        return None
    return state


def _save_state(data_dir: Path, state: dict[str, Any]) -> None:
    # Same folder rules as the rest of the agent's data (A53, B22): private, 0700.
    data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    (data_dir / OSCONF_STATE).write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


# --- the CA file (A60) ---


def ensure_ca(ca_cert: Path) -> str | None:
    """Make sure the CA certificate file exists; return a problem line or None.

    The CA is created with mitmproxy's own code, so the proxy later loads exactly
    this CA. Checked in the venv's source (mitmproxy 12.3.1):
    - certs.py, `CertStore.create_store(path, basename, key_size)` writes
      `<basename>-ca.pem` (private key + cert, under a 0o77 umask),
      `<basename>-ca-cert.pem` (cert only, the file we trust), and the .cer /
      .p12 / dhparam files. It does not read anything. Sure (source).
    - `CertStore.from_store()` is what the proxy itself calls (addons/tlsconfig.py,
      configure) and creates the store only if `<basename>-ca.pem` is missing; we
      don't call it because it then reads the private key, which we never do.
    - Basename "mitmproxy" and key size 2048 are mitmproxy's defaults
      (options.py: CONF_BASENAME, KEY_SIZE). Sure (source).

    `create_store` overwrites whatever is there, so if the private key file already
    exists without its certificate file we stop: a new key would break a CA that
    may already be trusted. Only the files' existence is checked, never their content.
    """
    if ca_cert.is_file():
        return None
    suffix = "-ca-cert.pem"
    if not ca_cert.name.endswith(suffix):
        return "CA file not found and its name is not <name>-ca-cert.pem"
    basename = ca_cert.name[: -len(suffix)]
    if (ca_cert.parent / f"{basename}-ca.pem").exists():
        return "CA key exists but its certificate file is missing; not replacing it"

    from mitmproxy.certs import CertStore
    from mitmproxy.options import KEY_SIZE

    try:
        CertStore.create_store(ca_cert.parent, basename, KEY_SIZE)
    except OSError as exc:
        logger.warning("CA not created (%s)", type(exc).__name__)
        return "could not create the mitmproxy CA"
    logger.info("created the mitmproxy CA")
    return None


# --- install / uninstall ---


def install(*, data_dir: Path, ca_cert: Path, pac_url: str, home: Path,
            run: Runner = run_command, system: str = platform.system()) -> list[str]:
    """Set the system proxy to `pac_url` and trust the CA. Returns problems; [] = all done.

    Order: save the current settings to osconf.json, then change them, then make
    sure the CA exists and trust it, then tell Firefox to trust the OS store (T51),
    then save again (with what was trusted and which user.js files changed).
    """
    if system == "Darwin":
        from panopticon_agent.osconf import macos as osmod
    elif system == "Linux":
        from panopticon_agent.osconf import linux as osmod
    else:
        return [UNSUPPORTED]

    # A second install keeps the originals saved by the first one (A58).
    state = _load_state(data_dir) or {}
    state["system"] = system

    # The OS module records the current settings in `state`, calls save() so they
    # are on disk before anything changes, then sets ours.
    problems = osmod.set_proxy(run, state, pac_url, lambda: _save_state(data_dir, state))

    ca_problem = ensure_ca(ca_cert)
    if ca_problem:
        problems.append(ca_problem)
    else:
        problems += osmod.trust_ca(run, state, ca_cert, home)
    # Firefox ignores the OS store unless told otherwise (T51). Plain file edits
    # under `home`, no command, so it runs even if the CA step had a problem.
    # On Linux it also returns the manual Firefox step (A140).
    problems += firefox.enable_enterprise_roots(state, home, system)
    _save_state(data_dir, state)  # again: now with what trust_ca and firefox added

    for problem in problems:
        logger.warning("install: %s", problem)
    return problems


def uninstall(*, data_dir: Path, home: Path,
              run: Runner = run_command, system: str = platform.system()) -> list[str]:
    """Put back what install changed (A58). Returns problems; [] = all done.

    Each step that succeeds is taken out of osconf.json; the file is deleted only
    when nothing is left, so running uninstall again retries just the failed steps.
    """
    if system == "Darwin":
        from panopticon_agent.osconf import macos as osmod
    elif system == "Linux":
        from panopticon_agent.osconf import linux as osmod
    else:
        return [UNSUPPORTED]

    state = _load_state(data_dir)
    if state is None:
        return [f"nothing to undo: no {OSCONF_STATE} in the data folder"]

    problems = (osmod.restore_proxy(run, state) + osmod.untrust_ca(run, state, home)
                + firefox.disable_enterprise_roots(state))

    if problems:
        _save_state(data_dir, state)
    else:
        (data_dir / OSCONF_STATE).unlink()
    for problem in problems:
        logger.warning("uninstall: %s", problem)
    return problems
