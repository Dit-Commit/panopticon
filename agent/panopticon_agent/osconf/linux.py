"""Linux (GNOME) commands for T10 and T49: GNOME's proxy settings, the CA in Chrome's
NSS store, and the proxy / CA variables for command-line tools.

Everything in this file is UNVERIFIED until it runs on a GNOME machine (A56):
Evgenii's Mac has neither `gsettings` nor `certutil`, and AGENTS.md forbids
running them anyway. The commands come from the architecture doc's Linux row and
the T10 card.

What `install` does on Linux:
0. T67: `certutil -H` once. If certutil is missing (exit 127 from the runner),
   install changes nothing and returns CERTUTIL_MISSING, so Chrome is never sent
   to a proxy it doesn't trust (`install` in __init__.py).
1. `gsettings get org.gnome.system.proxy mode` / `autoconfig-url`: the current
   settings go into osconf.json; then `autoconfig-url` is set to our PAC URL and
   `mode` to `auto` (URL first, so the mode never points at an old URL).
2. The CA is added to the user's NSS database `~/.pki/nssdb`, which Chrome and
   Chromium on Linux use, under the nickname "Panopticon" (trust `C,,`: a CA
   trusted for TLS servers). If the database file `cert9.db` isn't a file it is
   created empty first (T39, T63): a folder alone isn't a database, e.g. after an
   earlier `certutil -N` failed.
   T67: the Chromium snap keeps its store in the snap's own home,
   `~/snap/chromium/current/.pki/nssdb`; it gets the same treatment when
   `~/snap/chromium/current` exists (snapd makes that link to the active
   revision; we never create it ourselves). Unverified (the snap's documented $HOME remap; no
   Chromium snap was run).
3. T49: the variables go into `~/.config/environment.d/panopticon.conf` (read by
   the systemd user manager at login, so the GNOME session and user services see
   them; environment.d(5)) and into a marked block in `~/.profile` (login shells).
   The names go into osconf.json. Unverified until run on Linux (A56).

Only GNOME (A56): KDE and other desktops keep their proxy settings elsewhere.
Not here: the system-wide CA store (needs root). Firefox's own stores are in
firefox.py (T67).
"""
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.osconf import (NOT_FOUND, CommandFailed, Runner, remove_profile_block,
                                     write_profile_block)

# The certificate's name in the NSS store, used to delete it again. T10 card.
NSS_NICKNAME = "Panopticon"

# GNOME's proxy schema (architecture doc, Linux row). Unverified until run on GNOME.
SCHEMA = "org.gnome.system.proxy"

# T49: our own file in the user's environment.d folder (environment.d(5): files
# `~/.config/environment.d/*.conf`, lines `NAME=VALUE`). Unverified until run.
ENV_CONF = Path(".config") / "environment.d" / "panopticon.conf"
# The POSIX login-shell profile (bash reads it when there is no ~/.bash_profile,
# dash/sh always). Fairly sure (bash(1), INVOCATION); not run.
PROFILE = ".profile"

GNOME_MISSING = "GNOME settings not found (only GNOME is supported)"
# T67: stock Ubuntu has no certutil; the package is libnss3-tools (checked on the
# Ubuntu 24.04 VM). Debian/Ubuntu wording; other distributions name it otherwise.
CERTUTIL_MISSING = "certutil not found: sudo apt install libnss3-tools, then run install again"


def _unquote(value: str) -> str:
    """gsettings prints strings in single quotes: 'auto' -> auto, '' -> "".

    Unverified: GVariant text format would escape a quote inside the value; PAC
    URLs and mode names don't contain one.
    """
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] == "'":
        return value[1:-1]
    return value


def read_gnome_proxy(run: Runner) -> tuple[str, str | None]:
    """(mode, autoconfig URL or None). Raises CommandFailed (127: gsettings missing)."""
    code, out = run(["gsettings", "get", SCHEMA, "mode"])
    if code != 0:
        raise CommandFailed(code)
    mode = _unquote(out)
    code, out = run(["gsettings", "get", SCHEMA, "autoconfig-url"])
    if code != 0:
        raise CommandFailed(code)
    url = _unquote(out)
    return mode, (url or None)


def _gsettings_set(run: Runner, key: str, value: str) -> str | None:
    """Set one key; a problem line or None. Argv, so no extra quotes around value."""
    code, _ = run(["gsettings", "set", SCHEMA, key, value])
    if code == NOT_FOUND:
        return GNOME_MISSING
    if code != 0:
        return f"gsettings set failed for {key}"
    return None


def _nss_db(home: Path) -> Path:
    # Chrome/Chromium's per-user NSS store on Linux (architecture doc). Unverified.
    return home / ".pki" / "nssdb"


def _snap_chromium_db(home: Path) -> Path:
    # T67: the Chromium snap sees $HOME as ~/snap/chromium/current (snap docs, the
    # $HOME remap), so its store is there. Unverified: no Chromium snap was run.
    return home / "snap" / "chromium" / "current" / ".pki" / "nssdb"


def certutil_missing(run: Runner) -> bool:
    """True if certutil is not installed (T67). One `certutil -H` (prints help);
    only 127 counts as missing, since -H may exit non-zero (unverified)."""
    code, _ = run(["certutil", "-H"])
    return code == NOT_FOUND


# The file that marks an initialised NSS database in the "sql:" (SQLite) format:
# cert9.db (with key4.db and pkcs11.txt); the old "dbm:" format used cert8.db.
# Source: the NSS certutil(1) manual's description of the sql: database files,
# cited from memory. Unverified until run on Linux (A56).
NSS_DB_FILE = "cert9.db"


def _certutil_problem(code: int, step: str) -> str:
    return CERTUTIL_MISSING if code == NOT_FOUND else f"certutil {step} failed for the NSS store"


# --- install ---


def set_proxy(run: Runner, state: dict[str, Any], pac_url: str,
              save: Callable[[], None]) -> list[str]:
    """Save GNOME's current mode and URL into state, save(), then set ours."""
    if "gnome" not in state:  # a second install keeps the first original (A58)
        try:
            mode, url = read_gnome_proxy(run)
        except CommandFailed as exc:
            # Without the original we could not put it back, so change nothing.
            return [GNOME_MISSING if exc.code == NOT_FOUND else "gsettings get failed"]
        if url == pac_url:
            # Only install sets our URL, so the real original is lost; "none" is the
            # safe guess. Never save our own URL as an original.
            mode, url = "none", None
        state["gnome"] = {"mode": mode, "autoconfig_url": url}
    save()

    for key, value in (("autoconfig-url", pac_url), ("mode", "auto")):
        problem = _gsettings_set(run, key, value)
        if problem:
            return [problem]
    return []


def trust_ca(run: Runner, state: dict[str, Any], ca_cert: Path, home: Path) -> list[str]:
    """Add the CA to ~/.pki/nssdb as "Panopticon", creating the database if needed;
    also to the Chromium snap's store when ~/snap/chromium/current exists (T67).
    An identical problem line from both stores is reported once."""
    problems: list[str] = []
    problem = _add_to_db(run, _nss_db(home), ca_cert)
    if problem:
        problems.append(problem)
    else:
        state["nss_added"] = True
    # Check `current`, not ~/snap/chromium: snapd owns `current` (a link to the
    # active revision), and creating the store's folders would make it a real
    # folder (T67 fix round).
    if (home / "snap" / "chromium" / "current").is_dir():
        problem = _add_to_db(run, _snap_chromium_db(home), ca_cert)
        if problem:
            if problem not in problems:
                problems.append(problem)
        else:
            state["snap_chromium_nss_added"] = True
    return problems


def _add_to_db(run: Runner, db: Path, ca_cert: Path) -> str | None:
    """Add the CA to one NSS store, creating it if needed; a problem line or None."""
    db_arg = f"sql:{db}"  # "sql:" = the SQLite format Chrome uses (architecture doc)
    # Check the database file, not the folder (T39, B40): if an earlier -N failed,
    # the folder exists but is empty, and -A against it would fail. is_file(), not
    # exists(): a folder named cert9.db is no database either (T63, B70).
    if not (db / NSS_DB_FILE).is_file():
        # certutil does not create the folder itself (Chromium's Linux cert docs do
        # `mkdir -p` first). Unverified until run on Linux.
        db.mkdir(mode=0o700, parents=True, exist_ok=True)
        code, _ = run(["certutil", "-d", db_arg, "-N", "--empty-password"])
        if code != 0:
            # Stop before -A; cert9.db is still missing, so the next install
            # tries -N again.
            return _certutil_problem(code, "-N")
    code, _ = run(["certutil", "-d", db_arg, "-A", "-t", "C,,", "-n", NSS_NICKNAME,
                   "-i", str(ca_cert)])
    if code != 0:
        return _certutil_problem(code, "-A")
    return None


# --- uninstall ---


def restore_proxy(run: Runner, state: dict[str, Any]) -> list[str]:
    """Put GNOME's saved URL and mode back (URL first, then mode)."""
    original = state.get("gnome")
    if original is None:
        return []
    for key, value in (("autoconfig-url", original.get("autoconfig_url") or ""),
                       ("mode", original.get("mode") or "none")):
        problem = _gsettings_set(run, key, value)
        if problem:
            return [problem]
    del state["gnome"]
    return []


def untrust_ca(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """Remove "Panopticon" from each NSS store install added it to (Chrome's, and
    the Chromium snap's, T67). A store that fails stays in state for the next run."""
    problems: list[str] = []
    for key, db in (("nss_added", _nss_db(home)),
                    ("snap_chromium_nss_added", _snap_chromium_db(home))):
        if not state.get(key):
            continue
        code, _ = run(["certutil", "-d", f"sql:{db}", "-D", "-n", NSS_NICKNAME])
        if code != 0:
            problems.append(_certutil_problem(code, "-D"))
        else:
            del state[key]
    return problems


# --- command-line tools (T49) ---


def set_env(run: Runner, state: dict[str, Any], env: dict[str, str], home: Path,
            save: Callable[[], None]) -> list[str]:
    """Save the names in state, save(), then write panopticon.conf and the ~/.profile block.

    `run` is unused: on Linux this is files only. Kept so both OS modules match.
    """
    state["env"] = dict(env)
    save()
    problems: list[str] = []
    conf = home / ENV_CONF
    try:
        conf.parent.mkdir(parents=True, exist_ok=True)
        # Our own file, rewritten whole, so a second install leaves one line each.
        # Values unquoted: ours have no spaces on Linux (data folder under
        # ~/.local/share); environment.d(5) quoting is unverified.
        conf.write_text("# Added by panopticon install; removed by uninstall.\n"
                        + "".join(f"{k}={v}\n" for k, v in env.items()), encoding="utf-8")
    except OSError:
        problems.append("could not write ~/.config/environment.d/panopticon.conf")
    try:
        write_profile_block(home / PROFILE, env)
    except OSError:
        problems.append("could not write the block in ~/.profile")
    return problems


def unset_env(run: Runner, state: dict[str, Any], home: Path) -> list[str]:
    """Delete panopticon.conf and take our block out of ~/.profile."""
    if not state.get("env"):
        return []
    problems: list[str] = []
    try:
        (home / ENV_CONF).unlink(missing_ok=True)
    except OSError:
        problems.append("could not delete ~/.config/environment.d/panopticon.conf")
    try:
        remove_profile_block(home / PROFILE)
    except OSError:
        problems.append("could not remove the block from ~/.profile")
    if not problems:
        del state["env"]
    return problems
