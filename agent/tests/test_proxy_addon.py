"""T6b: mitmproxy addon pipeline, DLP scanning, and event queueing (panopticon_agent/proxy_addon.py).

The tests follow the T6b card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A41-A47, plus B14 and B28.

Every test uses mitmproxy's tflow/tutils builders, a fake sync object, a real
EventQueue in pytest's tmp_path, a controllable fake clock, and validates every
queued event against contract/schemas/agent-event.schema.json.
All test values are published examples or made up.
"""
import copy
import json
import logging
import sys
from pathlib import Path

from mitmproxy.test import tflow, tutils

REPO = Path(__file__).resolve().parents[2]

# contract/ is outside the package; add it to sys.path to load the schema validator
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

import panopticon_agent.proxy_addon as proxy_addon  # noqa: E402
from panopticon_agent.outbox import BATCH_WAIT, EventQueue  # noqa: E402
from panopticon_agent.proxy_addon import (  # noqa: E402
    AI_ACCESS_EVERY,
    MAX_SCAN_BYTES,
    PanopticonAddon,
    tool_for_host,
)

EVENT_VALIDATOR = validator_for("agent-event.schema.json")

REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text())
AGENT_ID = REGISTER["agent_id"]
HASH_KEY = REGISTER["hash_key"]

BASE_POLICY = json.loads((REPO / "contract/examples/policy-effective.json").read_text())

# Published test values from docs/TASKS.md
CARD_RAW = "4111 1111 1111 1111"
CARD_DIGITS = "4111111111111111"
IBAN_RAW = "GR16 0110 1250 0000 0001 2300 695"
IBAN_NORM = "GR1601101250000000012300695"
API_KEY = "sk-proj-TEST0123456789abcdefXYZ"
EMAIL = "jane@example.com"


class Clock:
    """Controllable wall clock for PanopticonAddon and EventQueue."""

    def __init__(self, t: float = 0.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


class FakeSync:
    """Minimal stand-in for Sync exposing .policy, .agent_id, and .hash_key."""

    def __init__(
        self,
        *,
        policy: dict | None = None,
        agent_id: str | None = AGENT_ID,
        hash_key: str | None = HASH_KEY,
    ) -> None:
        self.policy = policy
        self.agent_id = agent_id
        self.hash_key = hash_key


def make_policy(**overrides) -> dict:
    """Return a deep copy of contract/examples/policy-effective.json with overrides."""
    policy = copy.deepcopy(BASE_POLICY)
    policy.update(overrides)
    return policy


def connect_flow(host: str, port: int = 443):
    """Build a mitmproxy HTTP CONNECT flow for host:port."""
    return tflow.tflow(
        req=tutils.treq(
            method=b"CONNECT",
            host=host,
            port=port,
            authority=f"{host}:{port}".encode(),
            headers=(),
            content=b"",
        )
    )


def request_flow(
    host: str = "chatgpt.com",
    *,
    method: str = "POST",
    path: str = "/v1/chat",
    body: str | bytes = "",
    content_type: str = "application/json",
    extra_headers: dict[str, str] | None = None,
):
    """Build a mitmproxy HTTP request flow with body and headers."""
    raw = body.encode("utf-8") if isinstance(body, str) else body
    hdrs: list[tuple[bytes, bytes]] = []
    if content_type:
        hdrs.append((b"content-type", content_type.encode("latin-1")))
    if extra_headers:
        for k, v in extra_headers.items():
            hdrs.append((k.encode("latin-1"), v.encode("latin-1")))
    return tflow.tflow(
        req=tutils.treq(
            method=method.encode("ascii"),
            host=host,
            port=443,
            path=path.encode("ascii"),
            headers=hdrs,
            content=raw,
        )
    )


def drain_events(outbox: EventQueue, clock: Clock) -> list[dict]:
    """Flush all queued events from outbox and validate each against agent-event.schema.json."""
    if outbox.pending_count() == 0:
        return []
    clock.t += BATCH_WAIT
    collected: list[dict] = []

    def send(batch: list[dict]) -> dict:
        collected.extend(batch)
        return {
            "accepted": [ev["event_id"] for ev in batch],
            "duplicates": [],
            "rejected": [],
        }

    outbox.flush(send)
    for ev in collected:
        EVENT_VALIDATOR.validate(ev)
    return collected


# --- Host matching and CONNECT handling (A41, A43, A47, B28) -----------------


def test_connect_non_ai_host_untouched(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = connect_flow("example.org")
    addon.http_connect(flow)

    assert flow.response is None
    assert outbox.pending_count() == 0


def test_connect_blocked_tool_refused_with_event(tmp_path: Path):
    # DeepSeek (chat.deepseek.com) is in blocked_ai_tools in policy-effective.json
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = connect_flow("chat.deepseek.com")
    addon.http_connect(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "ai_access"
    assert ev["action_taken"] == "blocked"
    assert ev["ai_tool"] == "DeepSeek"
    assert ev["domain"] == "chat.deepseek.com"


def test_connect_allowed_tool_logged_once_per_five_minutes(tmp_path: Path):
    # A43: allowed AI tool CONNECT logs ai_access at most once per AI_ACCESS_EVERY (300 s)
    assert AI_ACCESS_EVERY == 300.0
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    for t, expected_count in ((0.0, 1), (100.0, 1), (299.0, 1), (300.0, 2)):
        clock.t = t
        flow = connect_flow("chatgpt.com")
        addon.http_connect(flow)
        assert flow.response is None
        assert outbox.pending_count() == expected_count

    events = drain_events(outbox, clock)
    assert len(events) == 2
    assert [e["action_taken"] for e in events] == ["logged", "logged"]
    assert all(e["event_type"] == "ai_access" for e in events)
    assert all(e["ai_tool"] == "ChatGPT" and e["domain"] == "chatgpt.com" for e in events)


def test_host_is_normalised():
    # A47: uppercase letters, trailing dot, and :port suffix all match chatgpt.com -> ChatGPT
    policy = make_policy()
    for raw_host in ("ChatGPT.com", "chatgpt.com.", "chatgpt.com:443"):
        assert tool_for_host(raw_host, policy) == "ChatGPT"


def test_empty_domain_in_policy_never_matches():
    # B28: an empty string in ai_tool_domains must never match any host
    policy = make_policy(ai_tool_domains={"X": [""]})
    assert tool_for_host("evil.", policy) is None
    assert tool_for_host("evil.com", policy) is None
    assert tool_for_host("", policy) is None


# --- Request scanning, modes, and category filtering (A42, A44, A45, A46) ----


def test_get_is_not_scanned(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        method="GET",
        path="/?q=4111+1111+1111+1111",
        body="",
        content_type="",
    )
    addon.request(flow)

    assert flow.response is None
    assert outbox.pending_count() == 0


def test_monitor_mode_passes_and_reports(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="monitor"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"send to {IBAN_RAW}"}),
        content_type="application/json",
    )
    addon.request(flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "logged"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["dlp_matches"] == [{"category": "iban", "count": 1}]
    assert IBAN_RAW not in ev["redacted_snippet"]
    assert IBAN_NORM not in ev["redacted_snippet"]
    assert ev["content_hash"].startswith("hmac:")


def test_block_mode_refuses_and_reports(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    addon.request(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "blocked"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_warn_mode_passes_and_reports_warned(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    addon.request(flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "warned"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_redact_mode_blocks_until_t7(tmp_path: Path):
    # A44: until T7 exists, mode="redact" blocks with 403 and reports action_taken="blocked"
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    addon.request(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "blocked"


def test_category_not_in_policy_is_not_reported(tmp_path: Path):
    # A46: policy-effective.json does not include "email" in dlp_categories
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="block", dlp_categories=["credit_card", "iban", "afm", "amka", "api_key"])
    sync = FakeSync(policy=policy)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"contact {EMAIL}"}),
        content_type="application/json",
    )
    addon.request(flow)

    assert flow.response is None
    assert outbox.pending_count() == 0


def test_only_policy_categories_are_counted(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="warn", dlp_categories=["credit_card"])
    sync = FakeSync(policy=policy)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW} and email {EMAIL}"}),
        content_type="application/json",
    )
    addon.request(flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_json_body_is_walked(tmp_path: Path):
    # T6a + B14: ChatGPT-shaped JSON with an sk- key after a JSON \n escape
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    raw_json = '{"messages": [{"content": {"parts": ["key:\\n' + API_KEY + '"]}}]}'
    flow = request_flow(
        "chatgpt.com",
        body=raw_json,
        content_type="application/json",
    )
    addon.request(flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "api_key", "count": 1}]


def test_form_body_is_decoded(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body="prompt=4111+1111+1111+1111",
        content_type="application/x-www-form-urlencoded",
    )
    addon.request(flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_extension_header_skips_scan(tmp_path: Path):
    # A45: X-Panopticon-Ext: 1 is stripped and the request is neither scanned nor blocked
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    addon.request(flow)

    assert flow.response is None
    assert "X-Panopticon-Ext" not in flow.request.headers
    assert outbox.pending_count() == 0


def test_oversized_body_follows_fail_mode(tmp_path: Path, monkeypatch):
    assert MAX_SCAN_BYTES == 10 * 1024 * 1024
    monkeypatch.setattr(proxy_addon, "MAX_SCAN_BYTES", 100)
    oversized = b"x" * 200

    # fail_mode="closed" -> 403 + ai_access blocked
    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow("chatgpt.com", body=oversized, content_type="text/plain")
    addon_closed.request(flow_closed)

    assert flow_closed.response is not None
    assert flow_closed.response.status_code == 403
    events_closed = drain_events(outbox_closed, clock_closed)
    assert len(events_closed) == 1
    assert events_closed[0]["event_type"] == "ai_access"
    assert events_closed[0]["action_taken"] == "blocked"

    # fail_mode="open" -> passes + ai_access logged
    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow("chatgpt.com", body=oversized, content_type="text/plain")
    addon_open.request(flow_open)

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_no_events_before_register_but_block_still_works(tmp_path: Path, caplog):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"), agent_id=None, hash_key=None)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    with caplog.at_level(logging.WARNING):
        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"card {CARD_RAW}"}),
            content_type="application/json",
        )
        addon.request(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    assert outbox.pending_count() == 0
    assert any(r.levelname == "WARNING" for r in caplog.records)
    assert "4111" not in caplog.text


# --- Synced vs fallback policy and event metadata (A41) ----------------------


def test_synced_policy_wins_over_fallback(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    synced = make_policy(blocked_ai_tools=["ChatGPT"])
    fallback = make_policy(blocked_ai_tools=[])
    addon = PanopticonAddon(
        sync=FakeSync(policy=synced),
        outbox=outbox,
        now=clock,
        fallback_policy=fallback,
    )

    flow = connect_flow("chatgpt.com")
    addon.http_connect(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403


def test_fallback_policy_used_before_sync_has_one(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    fallback = make_policy(blocked_ai_tools=["ChatGPT"])
    addon = PanopticonAddon(
        sync=FakeSync(policy=None),
        outbox=outbox,
        now=clock,
        fallback_policy=fallback,
    )

    flow = connect_flow("chatgpt.com")
    addon.http_connect(flow)

    assert flow.response is not None
    assert flow.response.status_code == 403


def test_event_carries_policy_version_and_agent(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    custom_agent = "11111111-2222-4333-8444-555555555555"
    sync = FakeSync(policy=make_policy(policy_version=7, mode="warn"), agent_id=custom_agent)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    addon.request(flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["policy_version"] == 7
    assert events[0]["agent_id"] == custom_agent


def test_nothing_sensitive_in_logs(tmp_path: Path, caplog):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    payload = json.dumps(
        {
            "messages": [
                {
                    "content": {
                        "parts": [
                            f"card {CARD_RAW} iban {IBAN_RAW}\n{API_KEY}"
                        ]
                    }
                }
            ]
        }
    )

    with caplog.at_level(logging.DEBUG):
        for mode in ("block", "warn", "monitor"):
            sync.policy = make_policy(mode=mode)
            flow = request_flow(
                "chatgpt.com",
                path="/v1/chat?prompt=SECRET_QUERY_PROMPT",
                body=payload,
                content_type="application/json",
            )
            addon.request(flow)

    events = drain_events(outbox, clock)
    assert len(events) == 3

    forbidden = (
        CARD_RAW,
        CARD_DIGITS,
        "**** **** **** 1111",
        IBAN_RAW,
        IBAN_NORM,
        "GR16****0695",
        API_KEY,
        "sk-p****fXYZ",
        "SECRET_QUERY_PROMPT",
        payload,
    )
    for secret in forbidden:
        assert secret not in caplog.text
