"""Firefox trusts the CA (T51): one line in each Firefox profile's `user.js`.

Firefox keeps its own certificate store and by default ignores the CA that
`trust_ca` put in the OS store. The preference `security.enterprise_roots.enabled
= true` tells it to also trust CAs from the OS store. Firefox reads `user.js` in
the profile folder at every start and copies its prefs over `prefs.js`, so a line
there survives Firefox rewriting `prefs.js`. Source: Mozilla's support article
"Setting up Certificate Authorities (CAs) in Firefox" and the `user.js` page of
the Mozilla wiki. Fairly sure; not run against a real Firefox (AGENTS.md).

Why it is built this way:
- Plain file edits, no command and no admin rights: this is the card's user-level
  fallback. The `ImportEnterpriseRoots` policy in `policies.json` is not written
  (see the T51 report's questions).
- We append one exact line (`OUR_LINE`, with a marker comment) and uninstall
  removes only lines equal to it, so the user's own prefs are never touched.
  A profile that already enables the pref is left alone and not recorded.
- Which `user.js` files we changed, and whether we created them, goes into
  osconf.json (A58); uninstall deletes a file only if we created it and nothing
  but our line was in it.
- No Firefox profiles (Firefox not installed or never started) is not a problem:
  nothing is created.
"""
import logging
import re
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# The line we add. `user_pref(name, value);` is the user.js syntax (Mozilla wiki,
# "user.js"); `//` starts a comment there. Sure.
OUR_LINE = 'user_pref("security.enterprise_roots.enabled", true); // added by Panopticon'

# Any line that already sets the pref to true, ours or the user's.
_ENABLED = re.compile(
    r"""^\s*user_pref\(\s*["']security\.enterprise_roots\.enabled["']\s*,\s*true\s*\)\s*;"""
)

# Key in osconf.json: list of {"path": <user.js>, "created": <bool>}.
STATE_KEY = "firefox_user_js"

# A profile is a folder holding `prefs.js`, which Firefox writes on first start.
# Standard profile roots (Mozilla support, "Profiles - Where Firefox stores your
# bookmarks, passwords and other user data"). macOS: sure. Linux: the classic
# path only; Snap (~/snap/firefox/common/.mozilla/firefox) and Flatpak
# (~/.var/app/org.mozilla.firefox/.mozilla/firefox) installs are not covered.
_PROFILE_ROOTS = {
    "Darwin": ("Library", "Application Support", "Firefox", "Profiles"),
    "Linux": (".mozilla", "firefox"),
}


def find_profiles(home: Path, system: str) -> list[Path]:
    """Firefox profile folders under `home`, sorted; [] if Firefox has none."""
    parts = _PROFILE_ROOTS.get(system)
    if parts is None:
        return []
    root = home.joinpath(*parts)
    if not root.is_dir():
        return []
    return sorted(p for p in root.iterdir() if (p / "prefs.js").is_file())


def enable_enterprise_roots(state: dict[str, Any], home: Path, system: str) -> list[str]:
    """Add OUR_LINE to user.js in every profile that doesn't enable the pref yet."""
    problems: list[str] = []
    done = state.setdefault(STATE_KEY, [])
    for profile in find_profiles(home, system):
        user_js = profile / "user.js"
        try:
            created = not user_js.exists()
            text = "" if created else user_js.read_text(encoding="utf-8")
            if any(_ENABLED.match(line) for line in text.splitlines()):
                continue  # already on (ours from an earlier install, or the user's)
            if text and not text.endswith("\n"):
                text += "\n"
            user_js.write_text(text + OUR_LINE + "\n", encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            # The profile path holds the user's name; it stays out of the message.
            logger.warning("Firefox user.js not updated (%s)", type(exc).__name__)
            problems.append("could not update user.js in a Firefox profile")
            continue
        done.append({"path": str(user_js), "created": created})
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
