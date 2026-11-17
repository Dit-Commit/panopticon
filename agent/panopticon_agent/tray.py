"""OS notifications for warn, redact and block, and the tray icon (A61, A63, A82, A90).

When the proxy warns about, redacts or blocks a request, the employee gets a
desktop notification that names the AI tool, what happened and which kinds of
data were found. It never names a value: only category names such as `iban`.

Why notices are an OS command (A63, kept by A82): `osascript` (macOS) and
`notify-send` (Linux) are already there, so nothing new is installed.

The tray icon (A82) is separate: `TrayIcon` shows a small menu with the agent's
status, the last action and Quit. It runs `pystray` on the main thread
(mitmproxy runs in its own thread since T22b). pystray is imported only inside
`TrayIcon.run()`, so a machine without it, or without a display, still runs
the agent headless: `run()` then returns False instead of raising.

The T20 fix round (A90, from the T20 review) tightened the edges: Quit calls
`on_quit` once, `stop()` before `run()` builds no icon, the icon reference is
dropped when `run()` ends, a "could not be scanned" notice carries no coach
message, and the 30 s limit keys on (tool, action, reason). T22b closed the
start race: a stop() that lands while pystray is starting is applied by the
setup callback, once the icon can really be stopped.

T31 (A118): the setup callback also logs one INFO line, "tray icon running", so a
smoke run's log shows that the icon really came up (main() logs the headless case).
`record()` is now called for every warned, redacted and blocked decision, from
the proxy thread, through `__main__.decide_notify`.

T31 fix round (macOS crash): pystray calls into AppKit (the menu, `visible`) from
whatever thread calls it, and AppKit kills the process (SIGTRAP) when a status
item's menu is set off the main thread. So every pystray call that changes the
icon goes through `_call_on_icon_thread`: run directly on the thread that runs the
icon, otherwise handed to it: on macOS with PyObjCTools.AppHelper.callAfter, on
the other real backends as before (they do their own hand-off, or need none).
`_setup`, which pystray runs on a thread of its own, logs first and never raises.

Layout: two pure functions, `message()` (the text) and `command_for()` (the
command line), a thin `Notifier` that adds the 30 s limit and starts the
command, and `TrayIcon`. Tests pass a fake `run`, a fake clock and a fake
pystray, so no real command is started and no real icon is shown.
"""

from __future__ import annotations

import logging
import platform
import subprocess
import threading
import time
from typing import Any, Callable

log = logging.getLogger(__name__)

# A63: at most one notice per (tool, action, reason) every 30 seconds, so a chat
# that retries or streams many requests doesn't flood the screen. The reason is
# part of the key since A90 (T20 review): a "could not be scanned" block and a
# policy block of the same tool say different things, so one must not hide the
# other.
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


# A77/A82: the reason a request was blocked when it could not be scanned or
# redacted (`fail_mode: closed`). The body then says so instead of "not allowed".
REASON_UNSCANNED = "unscanned"


def message(
    tool: str,
    action: str,
    categories: list[str],
    policy: dict | None,
    *,
    reason: str | None = None,
) -> tuple[str, str]:
    """Return (title, body) for a notice. Only names, never a matched value."""
    word = _TITLE_WORD.get(action, action)
    title = f"Panopticon: {tool} {word}"

    if reason == REASON_UNSCANNED:
        # A82 (T7b review): the tool is allowed, the scan failed. Saying "not
        # allowed" here would tell the employee something untrue.
        # A90 (T20 review): no coach message either. A90 records the rule, not
        # the reason; my reading: the coach text is advice about what was
        # typed, and here nothing was found. Returned early so the coach line
        # below is never added.
        return title, f"{tool}: the request could not be scanned."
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
        # B51: "--" ends the options, so a title or body starting with "-" is shown,
        # not read as an option (usual GLib option parsing; unverified on a Linux box).
        return ["notify-send", "--app-name=Panopticon", "--", title, body]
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
        # (tool, action, reason) -> time of the last notice, for the 30 s
        # limit (A63; reason added by A90). reason is None for a normal notice.
        self._last: dict[tuple[str, str, str | None], float] = {}
        # Set after the first failure, so the warning is logged only once.
        self._warned = False

    def __call__(
        self,
        tool: str,
        action: str,
        categories: list[str],
        reason: str | None = None,
    ) -> None:
        try:
            self._notify(tool, action, categories, reason)
        except Exception as exc:  # a notice must never break the proxy
            self._warn_once(exc)

    def _notify(
        self, tool: str, action: str, categories: list[str], reason: str | None
    ) -> None:
        if action not in _TITLE_WORD:  # "logged" and anything unknown
            return

        title, body = message(
            tool, action, categories, self._get_policy(), reason=reason
        )
        cmd = command_for(self._system, title, body)
        if cmd is None:  # unsupported OS: nothing at all
            return

        key = (tool, action, reason)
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


# --- Tray icon (A82) ---

# Card T20: the icon is a 64x64 circle drawn in memory, so no image file ships
# with the agent. 64 px is the card's size; pystray scales the image to the
# menu bar / tray. Source: card T20; scaling per pystray docs ("icon: the
# image for the icon"), not checked on a real menu bar (unverified).
ICON_SIZE = 64
# Fill colour of the circle: an arbitrary dark blue (RGBA), our own choice.
ICON_COLOR = (30, 60, 140, 255)

# Card T20: the "last action" line before anything has happened.
NO_ACTION_TEXT = "No action yet"

# T31 fix round: pystray backends (the module that defines the Icon class) whose
# icon calls are made directly from any thread, as before. Checked by reading
# pystray 0.19.5 in the venv:
# - _gtk, _appindicator: _show/_hide/_update_icon/_update_title/_update_menu are
#   wrapped in @mainloop (_gtk.py:38-58, _appindicator.py:56-82), which schedules
#   them on the GLib loop with GObject.idle_add (_util/gtk.py:38-56). Sure.
# - _xorg: _update_menu does nothing ("Menus are not supported on X",
#   _xorg.py:182-184); its other calls are rewritten to run "in the mainloop
#   thread" (_xorg.py:118-125 and the docstrings at :138-180). Sure (source).
# - _win32: _update_menu rebuilds a Win32 menu handle (_win32.py:99-111), with no
#   hand-off. Kept as before T31: whether that is safe off the icon's thread is
#   unverified (no Windows run).
_DIRECT_BACKENDS = frozenset({"pystray._gtk", "pystray._appindicator",
                              "pystray._xorg", "pystray._win32"})

# The macOS backend (pystray/__init__.py:30 imports _darwin on Darwin, and
# `Icon = backend().Icon` at :64). Sure (source).
_DARWIN_BACKEND = "pystray._darwin"


def _hand_off_for(icon: Any) -> Callable[[Callable[[], None]], None] | None:
    """How to run a call on the icon's thread from another thread, for this
    icon's pystray backend; None when we don't know (then the call is skipped).

    macOS: _darwin.py calls AppKit directly with no hand-off (_update_menu ->
    `self._status_item.setMenu_` at :85-93; _show -> `button().setHidden_` and
    `_assert_image` -> `setImage_` at :66-70, :158-183), and the crash report
    shows setMenu: off the main thread killing the process. PyObjCTools.AppHelper
    .callAfter posts the call to the main thread's run loop
    (performSelectorOnMainThread_withObject_waitUntilDone_, waitUntilDone False:
    AppHelper.py:64-70, :108-116), where NSApplication.run() (_darwin.py:108)
    runs it. PyObjCTools.AppHelper ships in pyobjc-framework-Cocoa (its RECORD),
    which pystray already pulls in on macOS (pystray METADATA: pyobjc-framework-
    Quartz on darwin, which requires pyobjc-framework-Cocoa): no new dependency.
    Sure (source); that the menu then updates live is for the smoke run.
    """
    module = type(icon).__module__
    if module == _DARWIN_BACKEND:
        from PyObjCTools.AppHelper import callAfter  # see the docstring

        return callAfter
    if module in _DIRECT_BACKENDS:
        return lambda fn: fn()
    return None


def _import_pystray() -> Any:
    """Import pystray on demand. pystray picks its OS backend at import time
    (darwin / appindicator / gtk / xorg), so on a box without a display the
    import itself can fail. Source: pystray 0.19.5 `pystray/__init__.py`
    (`backend()`); read in the installed package, sure."""
    import pystray  # imported here on purpose: optional at runtime (A82)

    return pystray


def _draw_icon() -> Any:
    """Return a 64x64 RGBA Pillow image with a filled circle; reads no file."""
    from PIL import Image, ImageDraw  # Pillow, approved in A79

    image = Image.new("RGBA", (ICON_SIZE, ICON_SIZE), (0, 0, 0, 0))
    # ellipse() takes the bounding box [x0, y0, x1, y1] (Pillow ImageDraw docs).
    ImageDraw.Draw(image).ellipse((4, 4, ICON_SIZE - 5, ICON_SIZE - 5), fill=ICON_COLOR)
    return image


def last_action_text(tool: str, action: str, categories: list[str]) -> str:
    """Menu line for the last action: "<tool>: <action>, <cats>".

    Only the tool name, the action and category names, never a value.
    """
    if categories:
        return f"{tool}: {action}, {', '.join(sorted(set(categories)))}"
    return f"{tool}: {action}"


class TrayIcon:
    """Menu-bar / tray icon: status, last action, Quit (A82).

    `backend` is a callable returning the pystray module (or a fake with the
    same `Icon`, `Menu`, `MenuItem`); None means the real pystray, imported
    only when `run()` is called.
    """

    def __init__(
        self,
        *,
        on_quit: Callable[[], None],
        status: Callable[[], str],
        backend: Callable[[], Any] | None = None,
    ) -> None:
        self._on_quit = on_quit
        self._status = status
        self._backend = backend if backend is not None else _import_pystray
        # record() is called from the proxy's thread, the menu is drawn on the
        # main thread: the lock keeps the two from mixing up the text.
        self._lock = threading.Lock()
        self._last = NO_ACTION_TEXT
        self._icon: Any = None
        self._stopped = False
        # T22b: True once pystray's loop is running (our setup callback ran).
        # Before that, pystray's Icon.stop() does nothing (pystray 0.19.5
        # `_base.py`, Icon.stop: `if self._running: ...`; read, sure), so a
        # stop() then must be left for _setup to apply.
        self._running = False
        # A90 (T20 review): set by the first Quit click, so a second click
        # (or a click that lands while the icon is going away) does not call
        # on_quit again and start a second shutdown.
        self._quit_done = False
        # T31 fix round: the thread that runs the icon (the one in run()), and
        # how to reach it from another thread (_hand_off_for). Set together with
        # _icon in run(), cleared when run() ends.
        self._icon_thread: threading.Thread | None = None
        self._hand_off: Callable[[Callable[[], None]], None] | None = None

    def record(self, tool: str, action: str, categories: list[str]) -> None:
        """Remember the last action and refresh the menu. Never raises."""
        text = last_action_text(tool, action, categories)
        with self._lock:
            self._last = text
            icon = self._icon
        if icon is None:  # not running (yet, or any more since A90): the
            return  # menu reads _last when it is built
        # pystray docs (Icon.update_menu, _base.py:261-275): needed when callable
        # menu texts change outside a menu click, since some platforms build the
        # menu ahead of time. record() runs on the proxy thread, and on macOS
        # update_menu off the main thread crashed the agent (T31 smoke run), so
        # it goes through the icon's thread.
        self._call_on_icon_thread(icon.update_menu, "menu update")

    def _call_on_icon_thread(self, fn: Callable[[], None], what: str) -> None:
        """Run fn on the thread that runs the icon (T31 fix round). Never raises.

        On that thread: at once. On another: through the backend's hand-off
        (_hand_off_for), which runs it later; with no known hand-off it is
        skipped, and the menu shows the new text at its next refresh (pystray
        refreshes after every menu click: _base.py:314-332, _handler). A failure
        is logged as "tray <what> failed: <class name>", here or, after a
        hand-off, on the icon's thread, where it must not reach AppKit's loop.
        """
        def guarded() -> None:
            try:
                fn()
            except Exception as exc:
                log.warning("tray %s failed: %s", what, type(exc).__name__)

        with self._lock:
            icon_thread = self._icon_thread
            hand_off = self._hand_off
        if threading.current_thread() is icon_thread:
            guarded()
            return
        if hand_off is None:
            return
        try:
            hand_off(guarded)
        except Exception as exc:
            log.warning("tray %s failed: %s", what, type(exc).__name__)

    def _last_text(self) -> str:
        with self._lock:
            return self._last

    def _build_menu(self, pystray: Any) -> Any:
        # Texts are callables so the menu reads the current values each time
        # it is drawn. pystray passes the MenuItem to text/enabled callables
        # and accepts actions with 0, 1 (icon) or 2 (icon, item) arguments.
        # Source: pystray 0.19.5 `_base.py` (MenuItem, `_assert_action`), read
        # in the installed package; sure.
        return pystray.Menu(
            pystray.MenuItem(lambda _item: self._status(), None, enabled=False),
            pystray.MenuItem(lambda _item: self._last_text(), None, enabled=False),
            pystray.MenuItem("Quit", self._quit),
        )

    def _quit(self) -> None:
        """Quit menu item: stop the icon, then let the caller stop the rest.

        on_quit runs at most once (A90): the flag is checked and set under the
        lock, so two clicks can't both get past it.
        """
        with self._lock:
            if self._quit_done:
                return
            self._quit_done = True
        self.stop()
        self._on_quit()

    def run(self) -> bool:
        """Show the icon and block until it is stopped (main thread).

        Returns True after a normal stop, and at once (building nothing) when
        stop() came first (A90). Returns False when pystray can't be imported
        or started (no GUI, Linux without AppIndicator), so the caller runs
        headless (A82). Never raises.
        """
        with self._lock:
            # A90 (T20 review): a SIGINT/SIGTERM before run() means the agent
            # is already shutting down, so don't import pystray or build an
            # icon that would only be torn down again.
            if self._stopped:
                return True
        try:
            pystray = self._backend()
            icon = pystray.Icon(
                "panopticon",
                icon=_draw_icon(),
                title="Panopticon",
                menu=self._build_menu(pystray),
            )
            hand_off = _hand_off_for(icon)
            with self._lock:
                # stop() can still land while the icon is being built (from a
                # signal handler); it then found no icon to stop, so check again.
                if self._stopped:
                    return True
                self._icon = icon
                # pystray runs the icon on the thread that calls icon.run(),
                # this one (_base.py:211-212: run() calls _run() directly).
                self._icon_thread = threading.current_thread()
                self._hand_off = hand_off
            # pystray docs (Icon.run): blocks until stop(); must be called on
            # the main thread on macOS. setup runs in a pystray thread once
            # the loop has started (`_base.py`, _start_setup; read, sure).
            icon.run(setup=self._setup)
            return True
        except Exception as exc:  # ImportError, no display, backend errors
            # Class name only, like Notifier: the text could hold anything.
            log.warning("tray icon unavailable, running headless: %s", type(exc).__name__)
            return False
        finally:
            # A90 (T20 review): once run() is over the icon is gone, so drop
            # the reference. record() then skips update_menu() and stop()
            # skips icon.stop() instead of calling into a dead icon.
            with self._lock:
                self._icon = None
                self._running = False
                self._icon_thread = None
                self._hand_off = None

    def _setup(self, icon: Any) -> None:
        """pystray's setup callback: log, mark it running, show the icon, and
        apply a stop() that came while it was starting (T22b, T20 review).

        Which thread: pystray runs setup on a thread of its own, `_setup_thread`,
        once the loop is ready (_base.py:390-403 starts it; it waits for
        _mark_ready, _base.py:299-312, which _darwin.py:95-97 calls just before
        NSApplication.run()). Read in the venv, pystray 0.19.5; sure. So on
        macOS this is NOT the main thread, and `visible` (AppKit calls,
        _darwin.py:66-70) goes through _call_on_icon_thread like the menu.

        A custom setup must set `visible` itself (pystray docs, Icon.run).
        Nothing here may raise: pystray's setup thread has no try/except
        (_base.py:395-400), so an error would end it without a word.
        """
        try:
            # T31 (A118): logged first, before any call that could fail or block.
            # The loop has started (see above), so the icon is really up.
            log.info("tray icon running")
            with self._lock:
                self._running = True
                stop_now = self._stopped
            if stop_now:  # a stop() came while starting: no point showing it
                self._stop_icon(icon)
                return
            self._call_on_icon_thread(lambda: setattr(icon, "visible", True), "show")
        except Exception as exc:
            log.warning("tray setup failed: %s", type(exc).__name__)

    def stop(self) -> None:
        """Remove the icon and make run() return. Safe to call more than once,
        from any thread, before run() has started and while it is starting."""
        with self._lock:
            self._stopped = True
            icon = self._icon if self._running else None
        if icon is None:  # not started yet: run() or _setup() sees _stopped
            return
        self._stop_icon(icon)

    @staticmethod
    def _stop_icon(icon: Any) -> None:
        try:
            icon.stop()
        except Exception as exc:
            log.warning("tray icon stop failed: %s", type(exc).__name__)
