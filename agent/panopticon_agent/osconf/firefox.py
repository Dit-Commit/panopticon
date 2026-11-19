"""Firefox trusts the CA: on macOS one line in each profile's `user.js` (T51); on
Linux the CA itself in each profile's own NSS store (T67).

Firefox keeps its own certificate store and by default ignores the CA that
`trust_ca` put in the OS store. The preference `security.enterprise_roots.enabled
= true` tells it to also trust CAs from the OS store. Firefox reads `user.js` in
the profile folder at every start and copies its prefs over `prefs.js`, so a line
there survives Firefox rewriting `prefs.js`. Source: Mozilla's support article
"Setting up Certificate Authorities (CAs) in Firefox" and the `user.js` page of
the Mozilla wiki. Fairly sure on macOS; not run against a real Firefox (AGENTS.md).
On Linux Mozilla documents no enterprise roots, so the line does nothing there
(T67: checked on an Ubuntu 24.04 VM, snap Firefox: `unknown ca` with the line).
Instead `add_ca_to_profiles` runs `certutil -d sql:<profile> -A -t C,, -n
Panopticon -i <CA>` on each profile, the command checked by hand on that VM (the
prompt was then scanned). The manual-import problem line (A140) is returned only
when that fails for a profile.

Why it is built this way:
- Plain file edits, no command and no admin rights. The `ImportEnterpriseRoots`
  policy in the app bundle's `policies.json` is not written (A139, B87).
- Profiles come from Firefox's own list, `profiles.ini`, so profiles in other
  folders are found too. Profile folders with `prefs.js` directly under the
  standard folder are also taken, in case `profiles.ini` is missing or broken.
- We append one exact line (`OUR_LINE`, with a marker comment) and uninstall
  removes only lines equal to it, so the user's own prefs are never touched.
  A profile whose `user.js` already turns the pref on is left alone and not
  recorded. "On" means: the last `user_pref` for it outside comments says `true`
  (Firefox applies the lines in order, so the last one wins).
- Which `user.js` files we changed, and whether we created them, goes into
  osconf.json (A58), one entry per file even after several installs; uninstall
  deletes a file only if we created it and nothing but our line was in it.
- Linux (T67): the profiles that got the CA go into osconf.json, each once;
  uninstall runs `certutil -D` on exactly those, and just forgets one whose
  `cert9.db` is gone (the user deleted the profile). A profile without `cert9.db`
  (Firefox never started with it) is skipped with a problem line: we don't create
  Firefox's database ourselves, Firefox should own a database it made.
- No Firefox profiles (Firefox not installed or never started) is not a problem:
  nothing is created and nothing is reported.
"""
import configparser
import logging
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # only for the type hint; osconf/__init__ imports this module
    from panopticon_agent.osconf import Runner

logger = logging.getLogger(__name__)

# The line we add. `user_pref(name, value);` is the user.js syntax (Mozilla wiki,
# "user.js"); `//` and `/* */` start comments there (it is read as JavaScript). Sure.
OUR_LINE = 'user_pref("security.enterprise_roots.enabled", true); // added by Panopticon'

# Strings, `//` comments and `/* */` comments, matched together so that `//`
# inside a string (a URL) is not taken for a comment. An unclosed `/*` runs to
# the end of the file.
_STRING_OR_COMMENT = re.compile(
    r"""("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|//[^\n]*|/\*.*?(?:\*/|\Z)""",
    re.DOTALL,
)

# A `user_pref` call for our pref; group 1 is the value.
_OUR_PREF = re.compile(
    r"""\buser_pref\(\s*["']security\.enterprise_roots\.enabled["']\s*,\s*([^)]*?)\s*\)"""
)

# Key in osconf.json: list of {"path": <user.js>, "created": <bool>}.
STATE_KEY = "firefox_user_js"

# Key in osconf.json (T67, Linux): list of profile folders that got the CA.
NSS_STATE_KEY = "firefox_nss_profiles"

# The certificate's name in each profile's store; the same as in Chrome's store
# (linux.NSS_NICKNAME, not imported: linux.py imports osconf/__init__, which
# imports this module). T10 card / T67 card.
NSS_NICKNAME = "Panopticon"

# The file of an initialised NSS database in the sql: format, as linux.NSS_DB_FILE
# (NSS certutil(1); Firefox profiles on the T67 VM had it). Fairly sure.
NSS_DB_FILE = "cert9.db"

# Problem line for a Linux profile without cert9.db (T67 card). No path in it.
LINUX_START_FIREFOX_ONCE = (
    "a Firefox profile has no certificate store yet: start Firefox once, "
    "then run install again"
)

# Problem line on Linux when certutil -A failed for a profile (A140). No path or
# user name in it.
LINUX_MANUAL_STEP = (
    "Firefox on Linux may not trust the CA: import the CA by hand in Firefox "
    "(Settings, Privacy & Security, Certificates)"
)

# Per OS: (folder holding `profiles.ini`, folder where profiles normally sit),
# one pair per kind of install (Mozilla support, "Profiles - Where Firefox stores
# your bookmarks, passwords and other user data"). macOS: sure. Linux (T67):
# classic, snap (seen on the Ubuntu 24.04 VM: sure) and Flatpak (the Flatpak
# app's home remap ~/.var/app/<id>: fairly sure, not run).
_FIREFOX_DIRS = {
    "Darwin": [(("Library", "Application Support", "Firefox"), "Profiles")],
    "Linux": [
        ((".mozilla", "firefox"), ""),
        (("snap", "firefox", "common", ".mozilla", "firefox"), ""),
        ((".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"), ""),
    ],
}


def _profiles_from_ini(firefox_dir: Path) -> list[Path]:
    """Profile folders listed in `profiles.ini` that exist; [] if there is no usable file.

    Format (Mozilla, profiles.ini): one `[ProfileN]` section per profile with
    `Path=` and `IsRelative=` (1: Path is relative to the folder holding
    profiles.ini; 0: absolute). Sure.
    """
    ini = firefox_dir / "profiles.ini"
    if not ini.is_file():
        return []
    parser = configparser.ConfigParser(interpolation=None, strict=False)
    try:
        parser.read_string(ini.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, configparser.Error) as exc:
        logger.warning("Firefox profiles.ini not readable (%s)", type(exc).__name__)
        return []
    found = []
    for section in parser.sections():
        path = parser.get(section, "Path", fallback="")
        if not section.startswith("Profile") or not path:
            continue
        relative = parser.get(section, "IsRelative", fallback="1").strip() != "0"
        profile = firefox_dir / path if relative else Path(path)
        if profile.is_dir():
            found.append(profile)
    return found


def find_profiles(home: Path, system: str) -> list[Path]:
    """Firefox profile folders: from profiles.ini, plus folders with `prefs.js`
    in the standard profile folder. Each once, sorted; [] if Firefox has none."""
    found: list[Path] = []
    for ini_parts, sub in _FIREFOX_DIRS.get(system, []):
        firefox_dir = home.joinpath(*ini_parts)
        found += _profiles_from_ini(firefox_dir)
        # Fallback: a profile is a folder holding `prefs.js`, which Firefox writes
        # on first start. Fairly sure.
        root = firefox_dir / sub if sub else firefox_dir
        if root.is_dir():
            found += [p for p in root.iterdir() if (p / "prefs.js").is_file()]
    unique = {p.resolve(): p for p in found}  # the same folder reached two ways counts once
    return sorted(unique.values())


def _already_enabled(text: str) -> bool:
    """True if the last `user_pref` for our pref outside comments sets it to true."""
    # Keep strings, blank out comments (a space, so the code on both sides stays apart).
    code = _STRING_OR_COMMENT.sub(lambda m: m.group(1) or " ", text)
    values = _OUR_PREF.findall(code)
    return bool(values) and values[-1] == "true"


def enable_enterprise_roots(state: dict[str, Any], home: Path, system: str) -> list[str]:
    """Add OUR_LINE to user.js in every profile that doesn't enable the pref yet.

    Not called on Linux, where the line does nothing (T67: add_ca_to_profiles).
    """
    problems: list[str] = []
    done = state.setdefault(STATE_KEY, [])
    recorded = {entry.get("path") for entry in done}
    profiles = find_profiles(home, system)
    for profile in profiles:
        user_js = profile / "user.js"
        try:
            created = not user_js.exists()
            text = "" if created else user_js.read_text(encoding="utf-8")
            if _already_enabled(text):
                continue  # already on (ours from an earlier install, or the user's)
            if text and not text.endswith("\n"):
                text += "\n"
            user_js.write_text(text + OUR_LINE + "\n", encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            # The profile path holds the user's name; it stays out of the message.
            logger.warning("Firefox user.js not updated (%s)", type(exc).__name__)
            problems.append("could not update user.js in a Firefox profile")
            continue
        # Already recorded by an earlier install (the user removed our line since):
        # keep that entry, which knows whether we created the file.
        if str(user_js) not in recorded:
            done.append({"path": str(user_js), "created": created})
            recorded.add(str(user_js))
    if not done:
        del state[STATE_KEY]  # nothing to undo: keep osconf.json as it was
    return problems


def disable_enterprise_roots(state: dict[str, Any]) -> list[str]:
    """Remove OUR_LINE from each user.js install changed. Failed ones stay in state."""
    problems: list[str] = []
    left: list[dict[str, Any]] = []
    for entry in state.get(STATE_KEY, []):
        user_js = Path(entry["path"])
        try:
            if user_js.is_file():  # gone already (profile deleted): nothing to do
                lines = user_js.read_text(encoding="utf-8").splitlines(keepends=True)
                kept = [line for line in lines if line.rstrip("\r\n") != OUR_LINE]
                if entry.get("created") and not "".join(kept).strip():
                    user_js.unlink()
                else:
                    user_js.write_text("".join(kept), encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            logger.warning("Firefox user.js not restored (%s)", type(exc).__name__)
            problems.append("could not restore user.js in a Firefox profile")
            left.append(entry)
    if left:
        state[STATE_KEY] = left
    else:
        state.pop(STATE_KEY, None)
    return problems


# --- Linux: the CA in each profile's own NSS store (T67) ---


def add_ca_to_profiles(run: "Runner", state: dict[str, Any], ca_cert: Path,
                       home: Path) -> list[str]:
    """certutil -A the CA into every Linux Firefox profile that has cert9.db.

    Each profile that took it is recorded once in state[NSS_STATE_KEY]. A profile
    already recorded gets -A again (it re-sets the trust if the user removed it)
    and stays recorded even if that fails: the CA from the first install may
    still be there. Problem lines are given once each, without paths.
    """
    problems: list[str] = []
    done: list[str] = state.setdefault(NSS_STATE_KEY, [])
    for profile in find_profiles(home, "Linux"):
        if not (profile / NSS_DB_FILE).is_file():
            if LINUX_START_FIREFOX_ONCE not in problems:
                problems.append(LINUX_START_FIREFOX_ONCE)
            continue
        code, _ = run(["certutil", "-d", f"sql:{profile}", "-A", "-t", "C,,",
                       "-n", NSS_NICKNAME, "-i", str(ca_cert)])
        if code != 0:
            logger.warning("certutil -A failed for a Firefox profile (exit %d)", code)
            if LINUX_MANUAL_STEP not in problems:
                problems.append(LINUX_MANUAL_STEP)
            continue
        if str(profile) not in done:
            done.append(str(profile))
    if not done:
        del state[NSS_STATE_KEY]  # nothing to undo
    return problems


def remove_ca_from_profiles(run: "Runner", state: dict[str, Any]) -> list[str]:
    """certutil -D the CA from each profile install recorded. Failed ones stay in state.

    A recorded profile whose cert9.db is gone (profile deleted by the user) has
    nothing to remove the CA from, so it is dropped without a certutil call."""
    left: list[str] = []
    for profile in state.get(NSS_STATE_KEY, []):
        if not (Path(profile) / NSS_DB_FILE).is_file():
            continue
        code, _ = run(["certutil", "-d", f"sql:{profile}", "-D", "-n", NSS_NICKNAME])
        if code != 0:
            logger.warning("certutil -D failed for a Firefox profile (exit %d)", code)
            left.append(profile)
    if left:
        state[NSS_STATE_KEY] = left
        return ["could not remove the CA from a Firefox profile; run uninstall again"]
    state.pop(NSS_STATE_KEY, None)
    return []
