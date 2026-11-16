"""OS notifications for warn, redact and block (A61, A63).

When the proxy warns about, redacts or blocks a request, the employee gets a
desktop notification that names the AI tool, what happened and which kinds of
data were found. It never names a value: only category names such as `iban`.

Why an OS command and no tray icon (A63): `osascript` (macOS) and `notify-send`
(Linux) are already there, so nothing new is installed. A tray icon library
(pystray) needs the main thread on macOS, and mitmproxy owns that thread (A55),
so the icon waits in the backlog.

Layout: two pure functions, `message()` (the text) and `command_for()` (the
command line), and a thin `Notifier` that adds the 30 s limit and starts the
command. Tests pass a fake `run` and clock, so no real command is started.
"""

from __future__ import annotations

import logging
import platform
import subprocess
import time
from typing import Callable

log = logging.getLogger(__name__)

# A63: at most one notice per (tool, action) every 30 seconds, so a chat that
# retries or streams many requests doesn't flood the screen.
NOTIFY_EVERY = 30.0

# The word in the title for each action that gets a notice. "logged" is absent
# on purpose: a logged request is not shown to the employee (A61 covers warned).
_TITLE_WORD = {
    "blocked": "blocked",
    "warned": "warning",
    "redacted": "redacted",
}

# Card T8: the coach message from the policy is cut to 200 characters so a long
# one can't fill the screen.
COACH_MAX = 200


def message(
    tool: str, action: str, categories: list[str], policy: dict | None
) -> tuple[str, str]:
    """Return (title, body) for a notice. Only names, never a matched value."""
    word = _TITLE_WORD.get(action, action)
    title = f"Panopticon: {tool} {word}"

    if categories:
        # sorted + unique so the same finding always reads the same way.
        body = ", ".join(sorted(set(categories)))
    else:
        # No categories means the tool itself is not allowed (a blocked domain).
        body = f"{tool} is not allowed by company policy."

    coach = policy.get("coach_message") if policy else None
    if coach:
        # New line between what was found and the company's advice.
        body = f"{body}\n{str(coach)[:COACH_MAX]}"
    return title, body


def command_for(system: str, title: str, body: str) -> list[str] | None:
    """Return the command that shows the notice on this OS, or None.

    `system` is a `platform.system()` value. The text is never put inside a
    script or a shell string: it goes in as separate arguments, so a `"` or a
    `\\` in the text needs no quoting and can't change the command.
    """
    if system == "Darwin":
        # `man osascript`: arguments after the script are passed as a list of
        # strings to the script's `run` handler (here `argv`). `display
        # notification ... with title ...` is from the AppleScript Standard
        # Additions dictionary. Source: man page and docs; not run here
        # (Evgenii does the live run).
        return [
            "osascript",
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            title,
            body,
        ]
    if system == "Linux":
        # `man notify-send` (libnotify): `notify-send [OPTIONS] SUMMARY [BODY]`,
        # `-a, --app-name=APP_NAME`. Source: man page; not run here. Without a
        # notification daemon (headless box) it exits with an error, which we
        # never see because the process is not waited on.
        return ["notify-send", "--app-name=Panopticon", title, body]
    # Windows and anything else: no notice in v1 (A63 names macOS and Linux).
    return None


def _popen(cmd: list[str]) -> object:
    """Start the command and return at once; never wait for it (A63).

    Output goes to DEVNULL so the command can't write into the agent's console.
    CPython's subprocess module reaps finished children it was not asked to
    wait for the next time a Popen is created (`subprocess._cleanup`), so no
    zombies pile up. Source: CPython `Lib/subprocess.py`; fairly sure.
    """
    return subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


class Notifier:
    """Callable that shows a notice for one decision. Never raises."""

    def __init__(
        self,
        *,
        system: str | None = None,
        run: Callable[[list[str]], object] | None = None,
        now: Callable[[], float] = time.monotonic,
        get_policy: Callable[[], dict | None] = lambda: None,
    ) -> None:
        self._system = system if system is not None else platform.system()
        self._run = run if run is not None else _popen
        self._now = now
        self._get_policy = get_policy
        # (tool, action) -> time of the last notice, for the 30 s limit.
        self._last: dict[tuple[str, str], float] = {}
        # Set after the first failure, so the warning is logged only once.
        self._warned = False

    def __call__(self, tool: str, action: str, categories: list[str]) -> None:
        try:
            self._notify(tool, action, categories)
        except Exception as exc:  # a notice must never break the proxy
            self._warn_once(exc)

    def _notify(self, tool: str, action: str, categories: list[str]) -> None:
        if action not in _TITLE_WORD:  # "logged" and anything unknown
            return

        title, body = message(tool, action, categories, self._get_policy())
        cmd = command_for(self._system, title, body)
        if cmd is None:  # unsupported OS: nothing at all
            return

        key = (tool, action)
        t = self._now()
        last = self._last.get(key)
        if last is not None and t - last < NOTIFY_EVERY:
            return
        # Counted as shown even if the command then fails: no retry storm.
        self._last[key] = t
        self._run(cmd)

    def _warn_once(self, exc: Exception) -> None:
        if self._warned:
            return
        self._warned = True
        # Class name only: an exception's text could carry the command line,
        # which holds the notice text.
        log.warning("notifications disabled: %s", type(exc).__name__)
