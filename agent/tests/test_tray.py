"""T8: OS notifications for warn, redact and block (panopticon_agent.tray).

The tests follow the T8 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A61, A63.

Every Notifier test passes a fake `run` and a fake `now` clock so no real OS
notification command is ever executed.
"""

import json
import logging
import threading
import time
from pathlib import Path

import pytest

from panopticon_agent.tray import Notifier, command_for, message

POLICY = json.loads(
    (Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json").read_text()
)


def test_message_warn_names_tool_and_categories() -> None:
    title, body = message("ChatGPT", "warned", ["iban", "credit_card"], None)
    assert title == "Panopticon: ChatGPT warning"
    assert body.startswith("credit_card, iban")


def test_message_block_without_categories() -> None:
    title, body = message("DeepSeek", "blocked", [], None)
    assert title == "Panopticon: DeepSeek blocked"
    assert body.startswith("DeepSeek is not allowed by company policy.")


def test_message_adds_coach_message() -> None:
    _, body = message("ChatGPT", "warned", ["iban"], POLICY)
    assert body.endswith(POLICY["coach_message"])


def test_message_coach_message_is_cut() -> None:
    policy = dict(POLICY)
    policy["coach_message"] = "Z" * 500
    _, body = message("ChatGPT", "warned", ["iban"], policy)
    assert body.startswith("iban")
    assert "Z" in body
    coach_part = body[body.index("Z"):]
    assert len(coach_part) <= 200
    assert "Z" * 201 not in body


def test_command_macos_passes_text_as_arguments() -> None:
    title = 'Panopticon: "ChatGPT" \\ warning'
    body = 'credit_card, iban "detail" \\'
    cmd = command_for("Darwin", title, body)
    assert cmd == [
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
    assert cmd[-2:] == [title, body]


def test_command_linux() -> None:
    # B51: Linux notify-send always passes "--" before title and body.
    title = "Panopticon: ChatGPT warning"
    body = "credit_card, iban"
    assert command_for("Linux", title, body) == [
        "notify-send",
        "--app-name=Panopticon",
        "--",
        title,
        body,
    ]


def test_command_other_os_is_none() -> None:
    assert command_for("Windows", "Panopticon: ChatGPT warning", "iban") is None


def test_notifier_runs_command() -> None:
    calls: list[list[str]] = []
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: 0.0)

    notifier("ChatGPT", "warned", ["iban"])

    title, body = message("ChatGPT", "warned", ["iban"], None)
    assert calls == [command_for("Darwin", title, body)]


def test_notifier_limits_same_tool_and_action() -> None:
    calls: list[list[str]] = []
    t = 0.0
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: t)

    notifier("ChatGPT", "warned", ["iban"])
    t = 10.0
    notifier("ChatGPT", "warned", ["iban"])
    t = 31.0
    notifier("ChatGPT", "warned", ["iban"])

    assert len(calls) == 2


def test_notifier_other_action_not_limited() -> None:
    calls: list[list[str]] = []
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: 0.0)

    notifier("ChatGPT", "warned", ["iban"])
    notifier("ChatGPT", "blocked", [])

    assert len(calls) == 2


def test_notifier_ignores_logged() -> None:
    calls: list[list[str]] = []
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: 0.0)

    notifier("ChatGPT", "logged", ["iban"])

    assert calls == []


def test_notifier_unsupported_os_does_nothing() -> None:
    calls: list[list[str]] = []
    notifier = Notifier(system="Windows", run=calls.append, now=lambda: 0.0)

    notifier("ChatGPT", "warned", ["iban"])

    assert calls == []


def test_notifier_missing_command_warns_once(caplog: pytest.LogCaptureFixture) -> None:
    def fail(_cmd: list[str]) -> None:
        raise FileNotFoundError("osascript not found")

    t = 0.0
    notifier = Notifier(system="Darwin", run=fail, now=lambda: t)

    with caplog.at_level(logging.WARNING):
        notifier("ChatGPT", "warned", ["iban"])
        t = 60.0
        notifier("ChatGPT", "warned", ["iban"])

    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "FileNotFoundError" in warnings[0].getMessage()
    assert "osascript not found" not in warnings[0].getMessage()


# --- T20: tray icon (pystray) and the scan-failed message (A63, A77, A82) ---

import builtins  # noqa: E402
import inspect  # noqa: E402


class _FakeMenuItem:
    """Minimal pystray.MenuItem stand-in supporting callable text/enabled and 0-2 arg actions."""

    def __init__(
        self,
        text,
        action=None,
        checked=None,
        radio: bool = False,
        default: bool = False,
        visible=True,
        enabled=True,
    ) -> None:
        self._text = text if callable(text) else (lambda _item: text)
        self._action = action
        self._enabled = enabled if callable(enabled) else (lambda _item: bool(enabled))
        self._visible = visible if callable(visible) else (lambda _item: bool(visible))

    @property
    def text(self) -> str:
        return self._text(self)

    @property
    def enabled(self) -> bool:
        return bool(self._enabled(self))

    @property
    def visible(self) -> bool:
        return bool(self._visible(self))

    def __call__(self, icon: "_FakeIcon") -> None:
        if self._action is None:
            return
        sig = inspect.signature(self._action)
        params = [
            p
            for p in sig.parameters.values()
            if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)
        ]
        has_varargs = any(p.kind == p.VAR_POSITIONAL for p in sig.parameters.values())
        if has_varargs or len(params) >= 2:
            self._action(icon, self)
        elif len(params) == 1:
            self._action(icon)
        else:
            self._action()


class _FakeMenu:
    """Minimal pystray.Menu stand-in supporting static items or a generator callable."""

    SEPARATOR = _FakeMenuItem("- - - -", None)

    def __init__(self, *items) -> None:
        self._items = items

    @property
    def items(self) -> tuple[_FakeMenuItem, ...]:
        if (
            len(self._items) == 1
            and not isinstance(self._items[0], _FakeMenuItem)
            and callable(self._items[0])
        ):
            return tuple(self._items[0]())
        return tuple(self._items)

    def __iter__(self):
        return iter(item for item in self.items if item.visible)


class _FakeIcon:
    """Minimal pystray.Icon stand-in; run() returns immediately after optional on_run hook."""

    def __init__(
        self,
        name: str,
        icon=None,
        title: str | None = None,
        menu=None,
        *,
        _on_run=None,
        **kwargs,
    ) -> None:
        self.name = name
        self.icon = icon
        self.title = title or ""
        self._menu = (
            menu
            if isinstance(menu, _FakeMenu)
            else _FakeMenu(*menu)
            if menu is not None
            else None
        )
        self._on_run = _on_run
        self.kwargs = kwargs
        self.run_called = False
        self.stopped = False
        self.update_menu_count = 0

    @property
    def menu(self):
        return self._menu

    @menu.setter
    def menu(self, value) -> None:
        self._menu = (
            value
            if isinstance(value, _FakeMenu)
            else _FakeMenu(*value)
            if value is not None
            else None
        )
        self.update_menu()

    def run(self, setup=None) -> None:
        self.run_called = True
        if setup is not None:
            setup(self)
        if self._on_run is not None:
            self._on_run(self)

    def stop(self) -> None:
        self.stopped = True

    def update_menu(self) -> None:
        self.update_menu_count += 1


class _FakePystray:
    """Fake pystray module exposing Icon, Menu, and MenuItem without GUI/OS calls."""

    Menu = _FakeMenu
    MenuItem = _FakeMenuItem

    def __init__(self, on_run=None) -> None:
        self._on_run = on_run
        self.icons: list[_FakeIcon] = []

    def Icon(
        self, name: str, icon=None, title: str | None = None, menu=None, **kwargs
    ) -> _FakeIcon:
        created = _FakeIcon(
            name,
            icon=icon,
            title=title,
            menu=menu,
            _on_run=self._on_run,
            **kwargs,
        )
        self.icons.append(created)
        return created


def test_message_unscanned_reason() -> None:
    _, body = message("Claude", "blocked", [], None, reason="unscanned")
    assert body.startswith("Claude: the request could not be scanned.")
    assert "not allowed" not in body


def test_notifier_passes_reason() -> None:
    calls: list[list[str]] = []
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: 0.0)

    notifier("Claude", "blocked", [], reason="unscanned")

    assert len(calls) == 1
    assert "could not be scanned" in calls[0][-1]


def test_tray_menu_has_status_last_and_quit() -> None:
    from panopticon_agent.tray import TrayIcon

    fake = _FakePystray()
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    icon = fake.icons[-1]
    items = list(icon.menu)
    assert [item.text for item in items] == [
        "Panopticon: registered",
        "No action yet",
        "Quit",
    ]
    assert items[0].enabled is False
    assert items[1].enabled is False
    assert items[2].enabled is True


def test_tray_record_updates_last_action() -> None:
    from panopticon_agent.tray import TrayIcon

    observed_texts: list[str] = []

    def while_running(icon: _FakeIcon) -> None:
        tray.record("Claude", "blocked", ["credit_card"])
        observed_texts.extend(item.text for item in icon.menu)

    fake = _FakePystray(on_run=while_running)
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    assert "Claude: blocked, credit_card" in observed_texts
    assert fake.icons[-1].update_menu_count >= 1


def test_tray_quit_calls_on_quit() -> None:
    from panopticon_agent.tray import TrayIcon

    quit_calls = 0

    def on_quit() -> None:
        nonlocal quit_calls
        quit_calls += 1

    def while_running(icon: _FakeIcon) -> None:
        quit_item = next(item for item in icon.menu if item.text == "Quit")
        quit_item(icon)

    fake = _FakePystray(on_run=while_running)
    tray = TrayIcon(
        on_quit=on_quit,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    assert quit_calls == 1
    assert fake.icons[-1].stopped is True


def test_tray_run_without_backend_returns_false() -> None:
    from panopticon_agent.tray import TrayIcon

    def missing_backend():
        raise ImportError("no display")

    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: waiting for server",
        backend=missing_backend,
    )

    assert tray.run() is False


def test_tray_icon_image_is_drawn(monkeypatch: pytest.MonkeyPatch) -> None:
    from PIL import Image, ImageDraw  # noqa: F401
    from panopticon_agent.tray import TrayIcon

    def no_file_read(*args, **kwargs):
        raise AssertionError("TrayIcon must draw its icon in memory without reading files")

    fake = _FakePystray()
    with monkeypatch.context() as m:
        m.setattr(builtins, "open", no_file_read)
        m.setattr(Image, "open", no_file_read)
        m.setattr(Path, "open", no_file_read)
        m.setattr(Path, "read_bytes", no_file_read)
        m.setattr(Path, "read_text", no_file_read)
        tray = TrayIcon(
            on_quit=lambda: None,
            status=lambda: "Panopticon: registered",
            backend=lambda: fake,
        )
        assert tray.run() is True

    img = fake.icons[-1].icon
    assert isinstance(img, Image.Image)
    assert img.size == (64, 64)


# --- T20 fix round (A90) ---


def test_tray_quit_twice_calls_on_quit_once() -> None:
    from panopticon_agent.tray import TrayIcon

    quit_calls = 0

    def on_quit() -> None:
        nonlocal quit_calls
        quit_calls += 1

    def while_running(icon: _FakeIcon) -> None:
        quit_item = next(item for item in icon.menu if item.text == "Quit")
        quit_item(icon)
        quit_item(icon)

    fake = _FakePystray(on_run=while_running)
    tray = TrayIcon(
        on_quit=on_quit,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    assert quit_calls == 1


def test_tray_stop_before_run_builds_no_icon() -> None:
    from panopticon_agent.tray import TrayIcon

    fake = _FakePystray()
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    tray.stop()

    assert tray.run() is True
    assert fake.icons == []


def test_tray_icon_dropped_after_run() -> None:
    from panopticon_agent.tray import TrayIcon

    fake = _FakePystray()
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    icon = fake.icons[-1]
    assert icon.update_menu_count == 0

    tray.record("Claude", "blocked", ["credit_card"])

    assert icon.update_menu_count == 0


def test_unscanned_notice_has_no_coach_message() -> None:
    _, body = message("Claude", "blocked", [], POLICY, reason="unscanned")
    assert body == "Claude: the request could not be scanned."


def test_rate_limit_keys_on_reason() -> None:
    calls: list[list[str]] = []
    t = 0.0
    notifier = Notifier(system="Darwin", run=calls.append, now=lambda: t)

    notifier("Claude", "blocked", [])
    t = 5.0
    notifier("Claude", "blocked", [], reason="unscanned")

    assert len(calls) == 2


# --- T22b: tray start race (T20 review) ---


def test_tray_stop_during_start_not_lost() -> None:
    # T20 review / T22b: stop() called while icon.run() is starting (before setup ran) is not lost.
    from panopticon_agent.tray import TrayIcon

    run_started = threading.Event()
    stop_called = threading.Event()
    stopped_after_setup = threading.Event()

    class _RaceIcon(_FakeIcon):
        def __init__(self, *args, **kwargs) -> None:
            super().__init__(*args, **kwargs)
            self._setup_ran = False

        def run(self, setup=None) -> None:
            self.run_called = True
            run_started.set()
            stop_called.wait(timeout=1.0)
            self._setup_ran = True
            if setup is not None:
                setup(self)
            stopped_after_setup.wait(timeout=2.5)

        def stop(self) -> None:
            if not self._setup_ran:
                return
            self.stopped = True
            stopped_after_setup.set()

    class _RacePystray(_FakePystray):
        def Icon(self, name: str, icon=None, title: str | None = None, menu=None, **kwargs):
            created = _RaceIcon(name, icon=icon, title=title, menu=menu, **kwargs)
            self.icons.append(created)
            return created

    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: _RacePystray(),
    )

    def stopper() -> None:
        if run_started.wait(timeout=1.0):
            tray.stop()
            stop_called.set()

    t = threading.Thread(target=stopper, daemon=True)
    t.start()
    t0 = time.monotonic()
    result = tray.run()
    elapsed = time.monotonic() - t0
    t.join(timeout=1.0)

    assert result is True
    assert stopped_after_setup.is_set()
    assert elapsed < 2.0


# --- T31: log once tray icon is running (A118) ---


def test_tray_logs_when_running(caplog: pytest.LogCaptureFixture) -> None:
    # A118 / T31: TrayIcon logs one INFO line "tray icon running" once setup runs.
    from panopticon_agent.tray import TrayIcon

    fake = _FakePystray()
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    with caplog.at_level(logging.INFO, logger="panopticon_agent.tray"):
        assert tray.run() is True

    infos = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert infos == ["tray icon running"]


# --- T31 fix round: no menu update off the main thread, logger propagation ---


def test_record_from_another_thread_never_touches_the_menu_directly() -> None:
    # T31 fix round: record() from a worker thread never calls icon.update_menu() on that thread.
    from panopticon_agent.tray import TrayIcon

    run_thread = threading.current_thread()
    update_threads: list[threading.Thread] = []
    worker_threads: list[threading.Thread] = []
    observed_texts: list[str] = []

    class _ThreadTrackingIcon(_FakeIcon):
        def update_menu(self) -> None:
            update_threads.append(threading.current_thread())
            super().update_menu()

    class _ThreadTrackingPystray(_FakePystray):
        def Icon(self, name: str, icon=None, title: str | None = None, menu=None, **kwargs):
            created = _ThreadTrackingIcon(
                name, icon=icon, title=title, menu=menu, _on_run=self._on_run, **kwargs
            )
            self.icons.append(created)
            return created

    def while_running(icon: _FakeIcon) -> None:
        def call_record() -> None:
            worker_threads.append(threading.current_thread())
            tray.record("Claude", "warned", ["credit_card"])

        worker = threading.Thread(target=call_record, name="panopticon-proxy-test")
        worker.start()
        worker.join(timeout=2.0)
        assert not worker.is_alive()
        observed_texts.extend(item.text for item in icon.menu)

    fake = _ThreadTrackingPystray(on_run=while_running)
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    assert len(worker_threads) == 1
    assert worker_threads[0] not in update_threads
    assert all(t is run_thread for t in update_threads)
    assert "Claude: warned, credit_card" in observed_texts


def test_record_on_the_main_thread_still_refreshes() -> None:
    # T31 fix round: record() called on the thread running the icon still refreshes the menu.
    from panopticon_agent.tray import TrayIcon

    run_thread = threading.current_thread()
    update_threads: list[threading.Thread] = []
    observed_texts: list[str] = []

    class _ThreadTrackingIcon(_FakeIcon):
        def update_menu(self) -> None:
            update_threads.append(threading.current_thread())
            super().update_menu()

    class _ThreadTrackingPystray(_FakePystray):
        def Icon(self, name: str, icon=None, title: str | None = None, menu=None, **kwargs):
            created = _ThreadTrackingIcon(
                name, icon=icon, title=title, menu=menu, _on_run=self._on_run, **kwargs
            )
            self.icons.append(created)
            return created

    def while_running(icon: _FakeIcon) -> None:
        assert threading.current_thread() is run_thread
        tray.record("Claude", "warned", ["credit_card"])
        observed_texts.extend(item.text for item in icon.menu)

    fake = _ThreadTrackingPystray(on_run=while_running)
    tray = TrayIcon(
        on_quit=lambda: None,
        status=lambda: "Panopticon: registered",
        backend=lambda: fake,
    )

    assert tray.run() is True
    assert "Claude: warned, credit_card" in observed_texts
    assert fake.icons[-1].update_menu_count >= 1
    assert run_thread in update_threads


def test_tray_running_line_really_logged(caplog: pytest.LogCaptureFixture) -> None:
    # T31 fix round: "tray icon running" reaches root INFO logging (as __main__ sets it up) under panopticon_agent.
    import io
    from panopticon_agent.tray import TrayIcon

    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.addHandler(handler)
    try:
        fake = _FakePystray()
        tray = TrayIcon(
            on_quit=lambda: None,
            status=lambda: "Panopticon: registered",
            backend=lambda: fake,
        )

        # Level on root only (like logging.basicConfig(level=logging.INFO) in __main__), not tray's logger directly.
        with caplog.at_level(logging.INFO):
            assert tray.run() is True
    finally:
        root.removeHandler(handler)

    matching = [r for r in caplog.records if r.getMessage() == "tray icon running"]
    assert len(matching) == 1
    assert matching[0].levelno == logging.INFO
    assert (
        matching[0].name == "panopticon_agent"
        or matching[0].name.startswith("panopticon_agent.")
    )
    assert f"INFO {matching[0].name}: tray icon running" in buf.getvalue()


# --- T62 ---


def test_notify_send_body_starting_with_dash() -> None:
    # B51: command_for on Linux places "--" before title and body so a body starting with "-" is not parsed as a flag.
    title = "Panopticon: ChatGPT warning"
    body = "-x"
    assert command_for("Linux", title, body) == [
        "notify-send",
        "--app-name=Panopticon",
        "--",
        title,
        body,
    ]

