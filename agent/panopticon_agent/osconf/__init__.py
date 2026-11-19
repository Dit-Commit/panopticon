"""OS setup (T10, T50): point the system at our PAC file and trust mitmproxy's CA, and undo it.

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
- The per-OS commands live in `macos.py`, `linux.py` and `windows.py` (T50);
  Firefox (T51 `user.js` line on macOS, T67 CA in each profile's store on Linux)
  lives in `firefox.py`. This file only checks the OS, makes sure the CA file
  exists (A60), calls them, loads / saves the state file and edits the marked block
  in a shell profile (shared by macOS and Linux; Windows uses `setx`).

T49 (B1): command-line tools ignore the PAC file, so install also sets
`HTTPS_PROXY` / `HTTP_PROXY` to the proxy, `NO_PROXY` to the local addresses and
four CA variables to a combined CA bundle (`bundle.py`). Only AI hosts are decrypted (A116); the rest passes through.
T52: `install --service` also runs the agent as a per-user service (`service.py`),
because those tools cannot connect while the agent is down.

T50: on Windows the PAC URL change is followed by a refresh (InternetSetOption);
`install` / `uninstall` take it as `refresh`, so tests pass a fake. `--service`
is not supported on Windows yet (A142): one problem line, the rest installed.

T67: on Linux, install first checks that `certutil` exists; without it nothing is
changed (GNOME would otherwise send Chrome to a proxy it can't trust).

Not here (A56): KDE and other Linux desktops, the Linux system-wide CA
store, Firefox's `policies.json` (T51 writes only the per-profile `user.js`; A139),
Firefox profiles on Windows (firefox.py knows only
the macOS and Linux folders, so none are found) and a Windows service (B90).
"""
import json
import logging
import platform
import shlex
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

UNSUPPORTED = "only macOS, Linux (GNOME) and Windows are supported for now"  # A141

# T49: the proxy that command-line tools are pointed at (A2: mitmproxy on
# 127.0.0.1:8899; plain http://, the tools then send CONNECT for HTTPS).
PROXY_URL = "http://127.0.0.1:8899"
PROXY_VARS = ("HTTPS_PROXY", "HTTP_PROXY")
# T49 card: the variables that point a tool at a CA file. NODE_EXTRA_CA_CERTS adds
# to Node's list; REQUESTS_CA_BUNDLE (requests), SSL_CERT_FILE (OpenSSL-based tools,
# Python's ssl), CURL_CA_BUNDLE (curl) replace the list, hence roots + our CA.
# Which tool reads which: their docs, from memory. Fairly sure; not run.
CA_VARS = ("NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "SSL_CERT_FILE", "CURL_CA_BUNDLE")
# T49 fix round: local addresses skip the proxy (the local scan API on :8897, local
# dev servers). Comma list of host names / IPs, as curl, requests and Node read it.
NO_PROXY_VAR = "NO_PROXY"
NO_PROXY_VALUE = "localhost,127.0.0.1,::1"

# The lines around our block in ~/.zprofile / ~/.profile. Ours. They name no
# variable, so a profile holds each variable name exactly once.
BLOCK_START = "# >>> panopticon agent (added by install; removed by uninstall) >>>"
BLOCK_END = "# <<< panopticon agent <<<"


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


# --- the environment variables for command-line tools (T49) ---


def cli_env(bundle: Path) -> dict[str, str]:
    """The seven variables: the two proxy ones, NO_PROXY, and the four CA ones -> the bundle."""
    env = {var: PROXY_URL for var in PROXY_VARS}
    env[NO_PROXY_VAR] = NO_PROXY_VALUE
    # absolute(): a relative --data-dir would mean a different file in each folder.
    env.update({var: str(bundle.absolute()) for var in CA_VARS})
    return env


def _without_block(lines: list[str]) -> list[str]:
    """The lines with our block (start marker to end marker, both included) taken out."""
    out: list[str] = []
    inside = False
    for line in lines:
        if line.strip() == BLOCK_START:
            inside = True
        elif inside and line.strip() == BLOCK_END:
            inside = False
        elif not inside:
            out.append(line)
    return out


def write_profile_block(profile: Path, env: dict[str, str]) -> None:
    """Put `export NAME=value` lines between our markers at the end of a shell profile.

    An old block is taken out first, so a second install leaves one block. Every
    other line stays as it was. Values are quoted with shlex.quote (POSIX sh
    quoting, which zsh and sh both read), e.g. a data folder with a space.
    Raises OSError; the caller turns it into a problem line.
    """
    try:
        lines = profile.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        lines = []
    lines = _without_block(lines)
    block = [BLOCK_START] + [f"export {k}={shlex.quote(v)}" for k, v in env.items()] + [BLOCK_END]
    profile.parent.mkdir(parents=True, exist_ok=True)
    profile.write_text("\n".join(lines + block) + "\n", encoding="utf-8")


def remove_profile_block(profile: Path) -> None:
    """Take our block out of a shell profile; every other line stays. Raises OSError."""
    try:
        text = profile.read_text(encoding="utf-8")
    except FileNotFoundError:
        return
    lines = text.splitlines()
    kept = _without_block(lines)
    if kept == lines:
        return  # no block: leave the file untouched
    profile.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")


# --- install / uninstall ---


def _os_module(system: str) -> Any:
    """The module with the commands for `system`, or None if it isn't supported."""
    if system == "Darwin":
        from panopticon_agent.osconf import macos as osmod
    elif system == "Linux":
        from panopticon_agent.osconf import linux as osmod
    elif system == "Windows":
        from panopticon_agent.osconf import windows as osmod
    else:
        return None
    return osmod


def _refresh_arg(system: str, refresh: Callable[[], None] | None) -> dict[str, Any]:
    """`refresh=` for windows.set_proxy / restore_proxy; nothing for the other OSes,
    whose proxy commands need no refresh. None keeps windows.py's real refresh."""
    if system == "Windows" and refresh is not None:
        return {"refresh": refresh}
    return {}


def install(*, data_dir: Path, ca_cert: Path, pac_url: str, home: Path,
            run: Runner = run_command, system: str = platform.system(),
            service: bool = False, service_flags: list[str] | None = None,
            refresh: Callable[[], None] | None = None) -> list[str]:
    """Set the system proxy to `pac_url`, trust the CA, point command-line tools at
    the proxy (T49) and, with `service`, run the agent as a service (T52) with
    `service_flags` (run flags such as --server) after its --data-dir.
    `refresh` (Windows only, T50): called after the PAC URL changes; None = the real
    InternetSetOption refresh. Returns problems; [] = all done.

    Order: on Linux check certutil (T67), save the current settings to
    osconf.json, then change them, then make sure the CA exists and trust it, then
    build the CA bundle and set the variables, then Firefox (T51 / T67), then the service,
    then save again. The variables and the service need the CA (the bundle holds
    it; the proxy serves it), so both are skipped when the CA is missing. The
    service comes last, so it starts with everything else already in place.
    """
    osmod = _os_module(system)
    if osmod is None:
        return [UNSUPPORTED]
    # T67: on Linux every CA step needs certutil. Check before anything changes,
    # so a missing tool leaves no half install and no osconf.json.
    if system == "Linux" and osmod.certutil_missing(run):
        logger.warning("install: %s", osmod.CERTUTIL_MISSING)
        return [osmod.CERTUTIL_MISSING]

    # A second install keeps the originals saved by the first one (A58).
    state = _load_state(data_dir) or {}
    state["system"] = system

    # The OS module records the current settings in `state`, calls save() so they
    # are on disk before anything changes, then sets ours.
    problems = osmod.set_proxy(run, state, pac_url, lambda: _save_state(data_dir, state),
                               **_refresh_arg(system, refresh))

    def save() -> None:
        _save_state(data_dir, state)

    ca_problem = ensure_ca(ca_cert)
    if ca_problem:
        problems.append(ca_problem)
    else:
        problems += osmod.trust_ca(run, state, ca_cert, home)
        problems += _set_cli_env(osmod, run, state, data_dir, ca_cert, home, save)
    problems += _firefox_step(run, state, ca_cert, home, system, ca_problem)
    if service and not ca_problem:
        from panopticon_agent.osconf.service import install_service

        problems += install_service(run, state, system, home, data_dir, save,
                                    service_flags or [])
    save()  # again: now with what trust_ca and the later steps added

    for problem in problems:
        logger.warning("install: %s", problem)
    return problems


def _firefox_step(run: Runner, state: dict[str, Any], ca_cert: Path, home: Path,
                  system: str, ca_problem: str | None) -> list[str]:
    """The Firefox part of install (T51 / T67). T68: an OSError that still escapes
    it (firefox.py catches the ones it knows) becomes FIREFOX_UNREADABLE, so
    install goes on to the service and the final save instead of a traceback."""
    try:
        if system == "Linux":
            if ca_problem:
                return []
            # T67: the user.js line does nothing on Linux; the CA goes into each
            # profile's own store instead, so it needs the CA file.
            return firefox.add_ca_to_profiles(run, state, ca_cert, home)
        # Firefox ignores the OS store unless told otherwise (T51). Plain file
        # edits under `home`, no command, so it runs even if the CA step had a problem.
        return firefox.enable_enterprise_roots(state, home, system)
    except OSError as exc:
        logger.warning("Firefox step failed (%s)", type(exc).__name__)
        return [firefox.FIREFOX_UNREADABLE]


def _set_cli_env(osmod: Any, run: Runner, state: dict[str, Any], data_dir: Path,
                 ca_cert: Path, home: Path, save: Callable[[], None]) -> list[str]:
    """T49: build the CA bundle, then let the OS module set the seven variables."""
    from panopticon_agent.osconf.bundle import build_bundle

    try:
        bundle = build_bundle(data_dir=data_dir, ca_cert=ca_cert)
    except OSError as exc:
        logger.warning("CA bundle not written (%s)", type(exc).__name__)
        return ["could not write the CA bundle; proxy variables not set"]
    return osmod.set_env(run, state, cli_env(bundle), home, save)


def uninstall(*, data_dir: Path, home: Path,
              run: Runner = run_command, system: str = platform.system(),
              refresh: Callable[[], None] | None = None) -> list[str]:
    """Put back what install changed (A58). Returns problems; [] = all done.
    `refresh` as in install (Windows only).

    Each step that succeeds is taken out of osconf.json; the file is deleted only
    when nothing is left, so running uninstall again retries just the failed steps.
    """
    osmod = _os_module(system)
    if osmod is None:
        return [UNSUPPORTED]

    state = _load_state(data_dir)
    if state is None:
        return [f"nothing to undo: no {OSCONF_STATE} in the data folder"]

    from panopticon_agent.osconf.service import uninstall_service

    # The service first: stopped, it can't be restarted by launchd / systemd while
    # the rest is undone. Then the variables, the proxy, the CA and Firefox.
    problems = uninstall_service(run, state, system)
    problems += osmod.unset_env(run, state, home)
    problems += (osmod.restore_proxy(run, state, **_refresh_arg(system, refresh))
                 + osmod.untrust_ca(run, state, home)
                 + firefox.disable_enterprise_roots(state)
                 + firefox.remove_ca_from_profiles(run, state))

    if problems:
        _save_state(data_dir, state)
    else:
        (data_dir / OSCONF_STATE).unlink()
    for problem in problems:
        logger.warning("uninstall: %s", problem)
    return problems
