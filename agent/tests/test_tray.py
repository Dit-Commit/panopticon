"""T8: OS notifications for warn, redact and block (panopticon_agent.tray).

The tests follow the T8 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A61, A63.

Every Notifier test passes a fake `run` and a fake `now` clock so no real OS
notification command is ever executed.
"""

import json
import logging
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
    title = "Panopticon: ChatGPT warning"
    body = "credit_card, iban"
    assert command_for("Linux", title, body) == [
        "notify-send",
        "--app-name=Panopticon",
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
