"""T11b: local AI servers open to the network (panopticon_agent/local_ai.py, events.local_ai_event).

The tests follow the T11b card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A11, A12, A65, and contract local_ai_exposed.

All values here are synthetic; list_listeners is tested with psutil monkeypatched so
nothing depends on what is actually listening on this machine.
"""
import json
import sys
from pathlib import Path

import psutil

REPO = Path(__file__).resolve().parents[2]

# contract/ is not a Python package, so its folder goes on the path to import validate.py
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

from panopticon_agent.events import local_ai_event  # noqa: E402
from panopticon_agent.local_ai import (  # noqa: E402
    Exposure,
    Listener,
    LocalAIWatch,
    find_exposed,
    list_listeners,
)

VALIDATOR = validator_for("agent-event.schema.json")

REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text())
AGENT_ID = REGISTER["agent_id"]
POLICY_VERSION = REGISTER["policy_version"]


def test_ollama_on_all_interfaces():
    listeners = [Listener("0.0.0.0", 11434, "ollama", "ollama serve")]
    assert find_exposed(listeners) == [
        Exposure(11434, "0.0.0.0", "Ollama", "ollama"),
    ]


def test_ipv6_any():
    listeners = [Listener("::", 11434, "ollama", "ollama serve")]
    assert find_exposed(listeners) == [
        Exposure(11434, "::", "Ollama", "ollama"),
    ]


def test_lan_address():
    listeners = [Listener("192.168.1.5", 1234, "LM Studio", "lm studio")]
    assert find_exposed(listeners) == [
        Exposure(1234, "192.168.1.5", "LM Studio", "LM Studio"),
    ]


def test_loopback_not_reported():
    listeners = [
        Listener("127.0.0.1", 11434, "ollama", "ollama serve"),
        Listener("::1", 11434, "ollama", "ollama serve"),
    ]
    assert find_exposed(listeners) == []


def test_django_on_8000_not_reported():
    listeners = [Listener("0.0.0.0", 8000, "python", "python manage.py runserver")]
    assert find_exposed(listeners) == []


def test_vllm_on_8000_reported():
    listeners = [
        Listener("0.0.0.0", 8000, "python", "python -m vllm.entrypoints.openai.api_server"),
    ]
    exposures = find_exposed(listeners)
    assert len(exposures) == 1
    assert exposures[0].server == "vLLM"
    assert exposures[0].port == 8000
    assert exposures[0].bind_address == "0.0.0.0"
    assert exposures[0].process == "python"


def test_other_process_on_known_port():
    listeners = [Listener("0.0.0.0", 11434, "nc", "nc -l 11434")]
    assert find_exposed(listeners) == []


def test_unknown_port_ignored():
    listeners = [Listener("0.0.0.0", 5000, "ollama", "ollama")]
    assert find_exposed(listeners) == []


def test_watch_reports_once():
    watch = LocalAIWatch()
    listeners = [Listener("0.0.0.0", 11434, "ollama", "ollama serve")]
    assert watch.new_exposures(listeners) == [
        Exposure(11434, "0.0.0.0", "Ollama", "ollama"),
    ]
    assert watch.new_exposures(listeners) == []


def test_watch_reports_again_after_gone():
    watch = LocalAIWatch()
    listeners = [Listener("0.0.0.0", 11434, "ollama", "ollama serve")]
    expected = [Exposure(11434, "0.0.0.0", "Ollama", "ollama")]
    assert watch.new_exposures(listeners) == expected
    assert watch.new_exposures([]) == []
    assert watch.new_exposures(listeners) == expected


def test_list_listeners_access_denied(monkeypatch):
    def deny(*args, **kwargs):
        raise psutil.AccessDenied()

    monkeypatch.setattr(psutil, "net_connections", deny)
    assert list_listeners() == []


def test_local_ai_event_validates():
    exposure = Exposure(11434, "0.0.0.0", "Ollama", "ollama")
    event = local_ai_event(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        exposure=exposure,
    )
    errors = [e.message for e in VALIDATOR.iter_errors(event)]
    assert errors == []
    assert event["event_type"] == "local_ai_exposed"
    assert event["ai_tool"] == "Ollama"
    assert event["domain"] is None
    assert event["process"] == "ollama"
    assert event["action_taken"] == "logged"
    assert event["dlp_matches"] == []
    assert event["redacted_snippet"] is None
    assert event["content_hash"] is None
    assert event["local_ai"] == {
        "port": 11434,
        "bind_address": "0.0.0.0",
        "server": "Ollama",
    }


def test_local_ai_event_has_no_identity():
    listeners = [
        Listener("0.0.0.0", 11434, "ollama", "ollama serve --api-key=sk-test"),
    ]
    exposures = find_exposed(listeners)
    assert len(exposures) == 1
    event = local_ai_event(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        exposure=exposures[0],
    )
    assert [e.message for e in VALIDATOR.iter_errors(event)] == []
    assert "sk-test" not in json.dumps(event)
