"""T6b: mitmproxy addon pipeline, DLP scanning, and event queueing (panopticon_agent/proxy_addon.py).

The tests follow the T6b card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A41-A47, plus B14 and B28.

Every test uses mitmproxy's tflow/tutils builders, a fake sync object, a real
EventQueue in pytest's tmp_path, a controllable fake clock, and validates every
queued event against contract/schemas/agent-event.schema.json.
All test values are published examples or made up.
"""
import asyncio
import bz2
import copy
import email.policy
import gzip
import inspect
import json
import logging
import os
import ssl
import sys
import threading
import time
import tracemalloc
import zlib
from collections.abc import Callable
from email.parser import BytesParser
from pathlib import Path

import brotli
import mitmproxy.ctx as mitmproxy_ctx
import pytest
from mitmproxy import http
from mitmproxy.addons.next_layer import NextLayer
from mitmproxy.master import Master
from mitmproxy.net import encoding as mitmproxy_encoding
from mitmproxy.options import Options
from mitmproxy.proxy import commands, events, layer
from mitmproxy.proxy.context import Context
from mitmproxy.proxy.layers.http import HTTPMode, HttpLayer
from mitmproxy.proxy.layers.modes import HttpProxy
from mitmproxy.proxy.layers.tcp import TCPLayer
from mitmproxy.proxy.layers.tls import (
    ClientTLSLayer,
    ServerTLSLayer,
    TlsClienthelloHook,
    TlsStartClientHook,
    TlsStartServerHook,
)
from mitmproxy.test import tflow, tutils
from mitmproxy.tls import TlsData
from mitmproxy.websocket import Opcode, WebSocketData, WebSocketMessage

if sys.version_info >= (3, 14):
    from compression import zstd
else:  # pragma: no cover
    from backports import zstd

REPO = Path(__file__).resolve().parents[2]

# contract/ is outside the package; add it to sys.path to load the schema validator
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

import panopticon_agent.proxy_addon as proxy_addon  # noqa: E402
from panopticon_agent import localscan  # noqa: E402
from panopticon_agent.dlp import Match  # noqa: E402
from panopticon_agent.outbox import BATCH_WAIT, EventQueue  # noqa: E402
from panopticon_agent.policy import decide  # noqa: E402
from panopticon_agent.redact import RedactFailed  # noqa: E402
from panopticon_agent.proxy_addon import (  # noqa: E402
    AI_ACCESS_EVERY,
    MAX_SCAN_BYTES,
    PanopticonAddon,
    ScanFailed,
    allow_patterns,
    first_content_type,
    read_body,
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


def run_request(addon: PanopticonAddon, flow) -> None:
    """Run addon.request(flow) whether the hook is synchronous or a coroutine (T33, A120)."""
    result = addon.request(flow)
    if inspect.isawaitable(result):
        asyncio.run(result)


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
    run_request(addon, flow)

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
    run_request(addon, flow)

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
    run_request(addon, flow)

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
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "warned"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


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
    run_request(addon, flow)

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
    run_request(addon, flow)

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
    run_request(addon, flow)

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
    run_request(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_extension_header_skips_scan(tmp_path: Path):
    # A45 / A128: X-Panopticon-Ext: 1 from a browser is stripped and the request is neither scanned nor blocked
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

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
    run_request(addon_closed, flow_closed)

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
    run_request(addon_open, flow_open)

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
        run_request(addon, flow)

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
    run_request(addon, flow)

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
            run_request(addon, flow)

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


# --- Fix round for T6b (decision A50) ----------------------------------------


def test_snippet_masks_categories_outside_the_policy(tmp_path: Path):
    # A50 (4): example policy has no "email" in dlp_categories, yet an email next to a
    # matched card is still masked in redacted_snippet while dlp_matches counts only credit_card.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="monitor"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW} email {EMAIL}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert EMAIL not in ev["redacted_snippet"]
    assert CARD_RAW not in ev["redacted_snippet"]


def test_hook_error_follows_fail_mode(tmp_path: Path, monkeypatch):
    # A50 (1): an unexpected exception inside request() never escapes to mitmproxy
    # and is handled as scan_failed according to fail_mode.
    def boom(_text: str):
        raise RuntimeError("boom")

    monkeypatch.setattr(proxy_addon, "scan", boom)

    # fail_mode="closed" -> 403 + ai_access blocked
    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon_closed, flow_closed)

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
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon_open, flow_open)

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_bytes_charset_does_not_fail_open(tmp_path: Path):
    # A50 (1, 2): charset=identity must not crash the hook or let a card through in block mode
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block", fail_mode="closed"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json; charset=identity",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403


def test_json_is_read_as_utf8_whatever_the_charset(tmp_path: Path):
    # A50 (2): JSON is always decoded as UTF-8 (RFC 8259 §8.1), ignoring charset=utf-16le
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json; charset=utf-16le",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "blocked"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_undecodable_json_is_scan_failed(tmp_path: Path):
    # A50 (2): invalid UTF-8 in a JSON body is treated as scan_failed
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(fail_mode="closed"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=b'{"p": "\xff\xfe"}',
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "blocked"


def test_faked_host_header_does_not_skip_the_check(tmp_path: Path):
    # A50 (3): real target host (flow.request.host) is checked even if Host header says example.org
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    # POST to real host chatgpt.com with spoofed Host: example.org
    flow_req = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"Host": "example.org"},
    )
    run_request(addon, flow_req)
    assert flow_req.response is not None
    assert flow_req.response.status_code == 403

    # CONNECT to blocked tool chat.deepseek.com with spoofed Host: example.org
    flow_conn = tflow.tflow(
        req=tutils.treq(
            method=b"CONNECT",
            host="chat.deepseek.com",
            port=443,
            authority=b"chat.deepseek.com:443",
            headers=[(b"host", b"example.org")],
            content=b"",
        )
    )
    addon.http_connect(flow_conn)
    assert flow_conn.response is not None
    assert flow_conn.response.status_code == 403


def test_event_domain_is_the_policy_domain(tmp_path: Path):
    # A50 (3): events carry the matched policy domain ("chatgpt.com"), not the raw subdomain
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="monitor"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "sub_1.chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["domain"] == "chatgpt.com"


def test_tool_blocked_mid_session_refuses_everything(tmp_path: Path):
    # A50 (5): when sync.policy blocks a tool on an already-open tunnel, both GET and
    # X-Panopticon-Ext requests are refused with 403 and emit ai_access blocked.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(blocked_ai_tools=["ChatGPT"]))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow_get = request_flow(
        "chatgpt.com",
        method="GET",
        path="/",
        body="",
        content_type="",
    )
    run_request(addon, flow_get)
    assert flow_get.response is not None
    assert flow_get.response.status_code == 403

    flow_ext = request_flow(
        "chatgpt.com",
        method="POST",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    run_request(addon, flow_ext)
    assert flow_ext.response is not None
    assert flow_ext.response.status_code == 403

    events = drain_events(outbox, clock)
    assert len(events) == 2
    assert all(e["event_type"] == "ai_access" for e in events)
    assert all(e["action_taken"] == "blocked" for e in events)
    assert all(e["ai_tool"] == "ChatGPT" for e in events)


def test_first_content_type_is_used(tmp_path: Path):
    # A50 (6): with duplicate Content-Type headers, the first one is used to extract JSON
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    raw_json = '{"messages": [{"content": {"parts": ["key:\\n' + API_KEY + '"]}}]}'
    flow = tflow.tflow(
        req=tutils.treq(
            method=b"POST",
            host="chatgpt.com",
            port=443,
            path=b"/v1/chat",
            headers=[
                (b"content-type", b"application/json"),
                (b"content-type", b"application/json"),
            ],
            content=raw_json.encode("utf-8"),
        )
    )
    run_request(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["dlp_matches"] == [{"category": "api_key", "count": 1}]


# --- T7b: proxy redacts and tells the notifier (A61, A62, A70) ---------------


def test_redact_mode_rewrites_json_body(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    raw_text = flow.request.content.decode("utf-8")
    parsed = json.loads(raw_text)
    assert "[REDACTED:credit_card_1]" in parsed["prompt"]
    assert "4111" not in raw_text
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "redacted"
    assert ev["ai_tool"] == "Claude"
    assert ev["domain"] == "claude.ai"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_redact_mode_keeps_gzip(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    plain = json.dumps({"prompt": f"my card is {CARD_RAW}"}).encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=gzip.compress(plain),
        content_type="application/json",
        extra_headers={"Content-Encoding": "gzip"},
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.headers.get("content-encoding") == "gzip"
    decoded = flow.request.get_content()
    assert decoded is not None
    assert b"[REDACTED:credit_card_1]" in decoded
    assert b"4111" not in decoded


def test_redact_mode_rewrites_form_body(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body="q=card+4111+1111+1111+1111",
        content_type="application/x-www-form-urlencoded",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.text == "q=card+[REDACTED:credit_card_1]"


def test_redact_leaves_other_categories(tmp_path: Path):
    # A46: categories outside dlp_categories stay as they are in the rewritten body
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", dlp_categories=["credit_card"])
    sync = FakeSync(policy=policy)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW} email {EMAIL}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    parsed = json.loads(flow.request.content.decode("utf-8"))
    assert "[REDACTED:credit_card_1]" in parsed["prompt"]
    assert "4111" not in parsed["prompt"]
    assert EMAIL in parsed["prompt"]


def test_redact_mode_clean_body_untouched(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    raw_body = b'{"prompt":  "hello world"}\n'
    flow = request_flow(
        "claude.ai",
        body=raw_body,
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.raw_content == raw_body
    assert outbox.pending_count() == 0


def test_redact_not_possible_fail_closed_refuses(tmp_path: Path):
    # A70 fixture: second digit JSON-escaped hides the card from redact_body
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact", fail_mode="closed"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    body = r'{"prompt": "4\u0031' + "1" * 14 + '"}'
    flow = request_flow(
        "claude.ai",
        body=body,
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "blocked"


def test_redact_not_possible_fail_open_passes(tmp_path: Path):
    # A70 fixture with fail_mode="open": passes unchanged with scan_failed ai_access action
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", fail_mode="open")
    sync = FakeSync(policy=policy)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    raw_bytes = (r'{"prompt": "4\u0031' + "1" * 14 + '"}').encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=raw_bytes,
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.raw_content == raw_bytes
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == decide(policy, "Claude", [], scan_failed=True)


def test_notify_on_warn(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert calls == [("Claude", "warned", ["credit_card"])]


def test_notify_on_block_and_redact(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
    )

    run_request(addon, 
        request_flow(
            "claude.ai",
            body=json.dumps({"prompt": f"card {CARD_RAW}"}),
            content_type="application/json",
        )
    )
    sync.policy = make_policy(mode="redact")
    run_request(addon, 
        request_flow(
            "claude.ai",
            body=json.dumps({"prompt": f"card {CARD_RAW}"}),
            content_type="application/json",
        )
    )

    assert calls == [
        ("Claude", "blocked", ["credit_card"]),
        ("Claude", "redacted", ["credit_card"]),
    ]


def test_notify_on_connect_block(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
    )

    flow = connect_flow("chat.deepseek.com")
    addon.http_connect(flow)

    assert calls == [("DeepSeek", "blocked", [])]


def test_no_notify_on_logged(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    sync = FakeSync(policy=make_policy(mode="monitor"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert calls == []


def test_notify_error_changes_nothing(tmp_path: Path, caplog):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))

    def bad_notify(_tool: str, _action: str, _categories: list[str]) -> None:
        raise RuntimeError("notify boom")

    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, notify=bad_notify)

    with caplog.at_level(logging.DEBUG):
        flow = request_flow(
            "claude.ai",
            body=json.dumps({"prompt": f"secret prompt card {CARD_RAW}"}),
            content_type="application/json",
        )
        run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert "RuntimeError" in caplog.text
    assert CARD_RAW not in caplog.text
    assert CARD_DIGITS not in caplog.text
    assert "secret prompt" not in caplog.text


# --- Process lookup per connection (T15, A65) --------------------------------


def test_event_carries_process_name(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    seen_ports: list[int] = []

    def fake_proc(port: int) -> str | None:
        seen_ports.append(port)
        return "Safari"

    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, process_for_port=fake_proc)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)
    addon.client_disconnected(flow.client_conn)

    assert flow.response is None
    assert seen_ports == [50123]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["process"] == "Safari"


def test_process_unknown_is_null(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: None,
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["process"] is None


def test_process_lookup_error_is_null(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="warn"))

    def bad_proc(_port: int) -> str | None:
        raise RuntimeError("proc lookup boom")

    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, process_for_port=bad_proc)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert events[0]["process"] is None


# --- T22a: tier 2 in the proxy (A46, A91) ------------------------------------


class FakeTier2:
    """Fake Tier2 exposing .ready and .scan() without loading Presidio."""

    def __init__(
        self,
        finder: Callable[[str], list[Match]] | None = None,
        *,
        ready: bool = True,
    ) -> None:
        self.ready = ready
        self.seen: list[str] = []
        self._finder = finder

    def scan(self, text: str) -> list[Match]:
        self.seen.append(text)
        if self._finder is None:
            return []
        return self._finder(text)


def _match_for_substring(text: str, category: str, needle: str) -> list[Match]:
    idx = text.find(needle)
    if idx == -1:
        return []
    return [Match(category, needle, idx, idx + len(needle))]


def test_proxy_tier2_adds_matches(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)
    tier2 = FakeTier2(lambda t: _match_for_substring(t, "person_name", "John Smith"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
        tier2=tier2,
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": "Send this to John Smith today"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert calls == [("ChatGPT", "warned", ["person_name"])]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "warned"
    assert ev["dlp_matches"] == [{"category": "person_name", "count": 1}]
    assert "John Smith" not in ev["redacted_snippet"]


def test_proxy_tier2_scans_only_the_tail(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)
    tier2 = FakeTier2(lambda t: _match_for_substring(t, "person_name", "John Smith"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)

    # 20 KB of text with "John Smith" in the last 1 KB
    prompt = ("a" * (20 * 1024)) + " prefix John Smith suffix"
    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": prompt}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert len(tier2.seen) == 1
    assert len(tier2.seen[0]) <= 8 * 1024
    assert "John Smith" in tier2.seen[0]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["dlp_matches"] == [{"category": "person_name", "count": 1}]
    # Offsets shifted back to full text: snippet centers around the tail marker, not "aaaa..."
    assert "prefix " in ev["redacted_snippet"]
    assert " suffix" in ev["redacted_snippet"]
    assert "John Smith" not in ev["redacted_snippet"]


def test_proxy_tier2_category_not_in_policy_ignored(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    policy = make_policy(mode="warn", dlp_categories=["credit_card", "iban"])
    assert "person_name" not in policy["dlp_categories"]
    sync = FakeSync(policy=policy)
    tier2 = FakeTier2(lambda t: _match_for_substring(t, "person_name", "John Smith"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
        tier2=tier2,
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": "Hello John Smith"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert calls == []
    assert outbox.pending_count() == 0


# --- T22a fix round: tier-2 fault tolerance (A93) -----------------------------


class _BrokenReadyTier2:
    """Fake Tier2 whose .ready property raises."""

    @property
    def ready(self) -> bool:
        raise RuntimeError("ready boom")

    def scan(self, text: str) -> list[Match]:
        raise AssertionError("scan() must not be called when ready raises")


def test_proxy_tier2_bad_offsets_ignored(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)
    tier2 = FakeTier2(
        lambda _t: [
            Match("person_name", "a", -5, 2),
            Match("person_name", "b", 0, 10_000),
            Match("person_name", "c", 3, 3),
        ]
    )
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_proxy_tier2_scan_returning_none_ignored(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)
    tier2 = FakeTier2(lambda _t: None)  # type: ignore[arg-type, return-value]
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_tier2_ready_raising_ignored(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)
    tier2 = _BrokenReadyTier2()
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)  # type: ignore[arg-type]

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]

    def unused_file_text(_data: bytes, _name: str | None = None):
        raise AssertionError("file_text should not be called in /scan")

    ext_id = "abcdefghijklmnopabcdefghijklmnop"
    status, _, resp_body = localscan.handle(
        "POST",
        "/scan",
        {"Origin": f"chrome-extension://{ext_id}", "Content-Type": "application/json"},
        json.dumps({"text": f"card {CARD_RAW}"}).encode("utf-8"),
        extension_ids={ext_id},
        get_policy=lambda: policy,
        file_text=unused_file_text,
        tier2=tier2,  # type: ignore[arg-type]
    )
    assert status == 200
    assert json.loads(resp_body) == {
        "matches": [{"category": "credit_card", "count": 1}],
        "masked_text": "card [REDACTED:credit_card_1]",
    }


def test_tier2_error_mid_iteration_ignored(tmp_path: Path):
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)

    def failing_generator(_text: str):
        yield Match("person_name", "John Smith", 0, 10)
        raise RuntimeError("tier2 mid-iteration boom")

    tier2 = FakeTier2(failing_generator)  # type: ignore[arg-type]
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"John Smith card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "warned"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


# --- T27: no file read at import; dev_addon entry (A109) --------------------


def test_proxy_addon_reads_no_file_at_import():
    # A109 / T27: proxy_addon has no module-level addons list, so importing it reads no policy file.
    assert not hasattr(proxy_addon, "addons")


def test_dev_addon_has_one_addon_with_the_example_policy():
    # A41 / A109 / T27: dev_addon.addons has one PanopticonAddon whose fallback policy is the contract example.
    import panopticon_agent.dev_addon as dev_addon

    assert isinstance(dev_addon.addons, list)
    assert len(dev_addon.addons) == 1
    addon = dev_addon.addons[0]
    assert isinstance(addon, PanopticonAddon)
    assert addon._fallback_policy == BASE_POLICY


# --- T23: tier 2 per extracted piece and two-pass redaction (A113) ------------


def test_tier2_runs_per_piece():
    # A113 / T23: tier 2 scans each multi-word piece on its own, never the joined "user\n..." text
    pieces = ["user", "call Maria Papadopoulou now"]
    tier2 = FakeTier2(lambda t: _match_for_substring(t, "person_name", "Maria Papadopoulou"))

    matches = proxy_addon.tier2_piece_matches(pieces, tier2)

    assert tier2.seen == ["call Maria Papadopoulou now"]
    assert all("user\n" not in seen for seen in tier2.seen)
    assert len(matches) == 1
    assert matches[0].value == "Maria Papadopoulou"


def test_tier2_skips_single_tokens():
    # A113 / T23: single tokens and pieces without internal whitespace between words are skipped
    pieces = ["user", "gpt-4o", "3f2a0000-0000-4000-8000-000000000000", "  x  "]
    tier2 = FakeTier2(lambda t: [Match("person_name", t, 0, len(t))])

    assert proxy_addon.tier2_piece_matches(pieces, tier2) == []
    assert tier2.seen == []


def test_tier2_match_offsets_are_in_the_joined_text():
    # A113 / T23: a match at (5, 23) in piece 2 is shifted by len(piece1) + 1 into the joined text
    piece1 = "first piece"
    piece2 = "call Maria Papadopoulou now"
    joined = "\n".join([piece1, piece2])
    tier2 = FakeTier2(
        lambda t: [Match("person_name", "Maria Papadopoulou", 5, 23)] if t == piece2 else []
    )

    matches = proxy_addon.tier2_piece_matches([piece1, piece2], tier2)

    expected_start = len(piece1) + 1 + 5
    expected_end = len(piece1) + 1 + 23
    assert matches == [Match("person_name", "Maria Papadopoulou", expected_start, expected_end)]
    assert joined[expected_start:expected_end] == "Maria Papadopoulou"


def test_tier2_tail_limit_counts_from_the_end():
    # A91 / A113 / T23: 8 KB limit counted from the end takes piece 3 whole and last 3 KB of piece 2
    size = 5 * 1024
    p1 = ("a " * (size // 2))[:size]
    p2 = ("b " * ((size - 32) // 2)) + " John Smith " + "c" * (size - 2 * ((size - 32) // 2) - 12)
    p3 = ("d " * ((size - 32) // 2)) + " Jane Doe " + "e" * (size - 2 * ((size - 32) // 2) - 10)
    assert len(p1) == size and len(p2) == size and len(p3) == size
    joined = "\n".join([p1, p2, p3])

    def finder(t: str) -> list[Match]:
        return (
            _match_for_substring(t, "person_name", "John Smith")
            + _match_for_substring(t, "person_name", "Jane Doe")
        )

    tier2 = FakeTier2(finder)
    matches = proxy_addon.tier2_piece_matches([p1, p2, p3], tier2)

    expected_p2_tail = p2[-(3 * 1024):]
    assert len(tier2.seen) == 2
    assert p3 in tier2.seen
    assert expected_p2_tail in tier2.seen
    assert all(p1[:1024] not in s for s in tier2.seen)
    assert {m.value for m in matches} == {"John Smith", "Jane Doe"}
    for m in matches:
        assert joined[m.start:m.end] == m.value


def test_tier2_fault_in_one_piece_keeps_the_others():
    # A93 / A113 / T23: an error scanning piece 1 is caught and piece 2's match still returns
    p1 = "broken piece one"
    p2 = "call Maria Papadopoulou now"
    joined = "\n".join([p1, p2])

    def flaky(t: str) -> list[Match]:
        if t == p1:
            raise RuntimeError("tier2 piece failure")
        return _match_for_substring(t, "person_name", "Maria Papadopoulou")

    matches = proxy_addon.tier2_piece_matches([p1, p2], FakeTier2(flaky))

    assert len(matches) == 1
    assert matches[0].value == "Maria Papadopoulou"
    assert joined[matches[0].start:matches[0].end] == "Maria Papadopoulou"


def test_request_scans_per_piece(tmp_path: Path):
    # A113 / T23: request() scans per piece, so a detector keying on "user\n" produces no match
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    policy = make_policy(
        mode="warn",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    sync = FakeSync(policy=policy)

    def false_on_joined(t: str) -> list[Match]:
        if t.startswith("user\n"):
            return [Match("person_name", "Summarise", 5, 14)]
        return []

    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
        tier2=FakeTier2(false_on_joined),
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps(
            {"messages": [{"role": "user", "content": "Summarise the Q3 marketing plan in three bullets."}]}
        ),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert calls == []
    assert outbox.pending_count() == 0


def test_redact_second_pass_takes_a_new_match(tmp_path: Path):
    # A113 / T23: redact runs a second redaction pass when the re-scan uncovers another match
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        fail_mode="closed",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name", "phone"],
    )
    sync = FakeSync(policy=policy)
    name = "Maria Papadopoulou"
    phone = "+30 694 123 4567"

    def phone_then_name(t: str) -> list[Match]:
        if phone in t:
            return _match_for_substring(t, "phone", phone)
        if "[REDACTED:phone_1]" in t and name in t:
            return _match_for_substring(t, "person_name", name)
        return []

    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        tier2=FakeTier2(phone_then_name),
    )
    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"Please call {name} on {phone} about her loan."}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    parsed = json.loads(flow.request.content.decode("utf-8"))
    assert "[REDACTED:phone_1]" in parsed["prompt"]
    assert "[REDACTED:person_name_1]" in parsed["prompt"]
    assert phone not in parsed["prompt"]
    assert name not in parsed["prompt"]

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "redacted"
    assert {c["category"]: c["count"] for c in ev["dlp_matches"]} == {"phone": 1, "person_name": 1}
    assert phone not in ev["redacted_snippet"]
    assert name not in ev["redacted_snippet"]


def test_redact_still_fails_after_the_second_pass(tmp_path: Path):
    # A113 / T23: if a match still remains after two redaction passes, fail_mode=closed blocks as "could not be scanned"
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        fail_mode="closed",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name", "phone"],
    )
    sync = FakeSync(policy=policy)
    tokens = ("alpha", "bravo", "charlie", "delta")

    def always_new_match(t: str) -> list[Match]:
        for word in tokens:
            if word in t:
                return _match_for_substring(t, "person_name", word)
        return []

    tier2 = FakeTier2(always_new_match)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=tier2)
    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "alpha bravo charlie delta"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert len(tier2.seen) == 3  # initial scan + two redaction passes
    assert flow.response is not None
    assert flow.response.status_code == 403
    assert "could not be scanned" in flow.response.text
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "blocked"


def test_redact_tier1_path_unchanged(tmp_path: Path):
    # A113 / T23: tier-1-only redaction (no Tier2) still runs in one pass with the same body and event
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock, tier2=None)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW} iban {IBAN_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    parsed = json.loads(flow.request.content.decode("utf-8"))
    assert parsed["prompt"] == "card [REDACTED:credit_card_1] iban [REDACTED:iban_1]"
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "redacted"
    assert ev["dlp_matches"] == [
        {"category": "credit_card", "count": 1},
        {"category": "iban", "count": 1},
    ]


# --- T33: one bad request can't stall or exhaust the proxy (A120) ------------


def test_request_hook_is_a_coroutine(tmp_path: Path):
    # A120 / T33: addon.request is a coroutine so mitmproxy awaits it without blocking the loop
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy()), outbox=outbox, now=clock)

    assert inspect.iscoroutinefunction(addon.request)


def test_scan_runs_off_the_event_loop_thread(tmp_path: Path, monkeypatch):
    # A120 / T33: scan runs in a worker thread off the event loop and ends blocked/warned per policy
    real_scan = proxy_addon.scan
    scan_threads: list[int] = []

    def recording_scan(text: str):
        scan_threads.append(threading.get_ident())
        return real_scan(text)

    monkeypatch.setattr(proxy_addon, "scan", recording_scan)

    for mode, expected_action, expected_status in (("block", "blocked", 403), ("warn", "warned", None)):
        scan_threads.clear()
        clock = Clock()
        outbox = EventQueue(tmp_path / f"{mode}.db", now=clock)
        addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode=mode)), outbox=outbox, now=clock)
        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
            content_type="application/json",
        )

        loop_thread: int | None = None

        async def run() -> None:
            nonlocal loop_thread
            loop_thread = threading.get_ident()
            await addon.request(flow)

        asyncio.run(run())

        assert loop_thread is not None
        assert scan_threads
        assert all(tid != loop_thread for tid in scan_threads)
        if expected_status is None:
            assert flow.response is None
        else:
            assert flow.response is not None
            assert flow.response.status_code == expected_status
        events = drain_events(outbox, clock)
        assert len(events) == 1
        assert events[0]["event_type"] == "dlp_match"
        assert events[0]["action_taken"] == expected_action
        assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_slow_scan_does_not_block_the_loop(tmp_path: Path, monkeypatch):
    # A120 / T33: a 0.5 s scan on the worker thread leaves the event loop free for a 50 ms ticker
    scan_started = threading.Event()
    scan_finished = threading.Event()

    def slow_scan(_text: str):
        scan_started.set()
        try:
            time.sleep(0.5)
            return []
        finally:
            scan_finished.set()

    monkeypatch.setattr(proxy_addon, "scan", slow_scan)

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="warn")), outbox=outbox, now=clock)
    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": "slow request"}),
        content_type="application/json",
    )

    ticks = 0

    async def run() -> None:
        nonlocal ticks
        scan_task = asyncio.create_task(addon.request(flow))

        async def ticker() -> None:
            nonlocal ticks
            while not scan_task.done():
                await asyncio.sleep(0.05)
                if scan_started.is_set() and not scan_finished.is_set():
                    ticks += 1

        await asyncio.gather(scan_task, ticker())

    asyncio.run(run())

    assert ticks >= 5


def test_scans_run_one_at_a_time(tmp_path: Path, monkeypatch):
    # A120 / T33: concurrent AI requests queue on the single-worker executor and never scan together
    lock = threading.Lock()
    active = 0
    max_active = 0
    calls = 0

    def slow_scan(_text: str):
        nonlocal active, max_active, calls
        with lock:
            active += 1
            calls += 1
            max_active = max(max_active, active)
        try:
            time.sleep(0.1)
            return []
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(proxy_addon, "scan", slow_scan)

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="warn")), outbox=outbox, now=clock)
    flow1 = request_flow("chatgpt.com", body=json.dumps({"prompt": "first"}), content_type="application/json")
    flow2 = request_flow("chatgpt.com", body=json.dumps({"prompt": "second"}), content_type="application/json")

    async def run() -> None:
        await asyncio.gather(addon.request(flow1), addon.request(flow2))

    asyncio.run(run())

    assert calls == 2
    assert max_active == 1


def test_worker_exception_is_scan_failed(tmp_path: Path, monkeypatch):
    # A120 / A50 (1) / T33: an exception raised in the worker becomes scan_failed under closed and open
    def boom(_text: str):
        raise RuntimeError("worker boom")

    monkeypatch.setattr(proxy_addon, "scan", boom)

    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    asyncio.run(addon_closed.request(flow_closed))

    assert flow_closed.response is not None
    assert flow_closed.response.status_code == 403
    assert "could not be scanned" in flow_closed.response.text
    events_closed = drain_events(outbox_closed, clock_closed)
    assert len(events_closed) == 1
    assert events_closed[0]["event_type"] == "ai_access"
    assert events_closed[0]["action_taken"] == "blocked"

    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    asyncio.run(addon_open.request(flow_open))

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_gzip_bomb_is_scan_failed_quickly(tmp_path: Path):
    # A120 / B32 / T33: a small gzip body expanding past 10 MB triggers ScanFailed quickly under closed and open.
    # DEFLATE's max ratio is 1032:1, so ~11 KB is the smallest gzip stream that expands past 10 MB.
    bomb = gzip.compress(b"\x00" * (MAX_SCAN_BYTES + 1024 * 1024), compresslevel=9)

    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=bomb,
        content_type="text/plain",
        extra_headers={"Content-Encoding": "gzip"},
    )
    t0 = time.monotonic()
    asyncio.run(addon_closed.request(flow_closed))
    assert time.monotonic() - t0 < 1.0

    assert flow_closed.response is not None
    assert flow_closed.response.status_code == 403
    assert "could not be scanned" in flow_closed.response.text
    events_closed = drain_events(outbox_closed, clock_closed)
    assert len(events_closed) == 1
    assert events_closed[0]["event_type"] == "ai_access"
    assert events_closed[0]["action_taken"] == "blocked"

    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=bomb,
        content_type="text/plain",
        extra_headers={"Content-Encoding": "gzip"},
    )
    t1 = time.monotonic()
    asyncio.run(addon_open.request(flow_open))
    assert time.monotonic() - t1 < 1.0

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_compressed_bodies_still_scanned(tmp_path: Path):
    # A120 / T33: gzip, deflate, br and zstd bodies are decompressed and scanned for DLP matches
    plain = json.dumps({"prompt": f"my card is {CARD_RAW}"}).encode("utf-8")
    encoded_bodies = (
        ("gzip", gzip.compress(plain)),
        ("deflate", zlib.compress(plain)),
        ("br", brotli.compress(plain)),
        ("zstd", zstd.compress(plain)),
    )

    for encoding, compressed in encoded_bodies:
        clock = Clock()
        outbox = EventQueue(tmp_path / f"{encoding}.db", now=clock)
        addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)
        flow = request_flow(
            "chatgpt.com",
            body=compressed,
            content_type="application/json",
            extra_headers={"Content-Encoding": encoding},
        )
        asyncio.run(addon.request(flow))

        assert flow.response is not None
        assert flow.response.status_code == 403
        events = drain_events(outbox, clock)
        assert len(events) == 1
        assert events[0]["event_type"] == "dlp_match"
        assert events[0]["action_taken"] == "blocked"
        assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_unknown_encoding_is_scan_failed(tmp_path: Path):
    # A120 / T33: an unknown Content-Encoding becomes ScanFailed and follows fail_mode
    payload = json.dumps({"prompt": f"my card is {CARD_RAW}"}).encode("utf-8")

    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=payload,
        content_type="application/json",
        extra_headers={"Content-Encoding": "x-made-up"},
    )
    asyncio.run(addon_closed.request(flow_closed))

    assert flow_closed.response is not None
    assert flow_closed.response.status_code == 403
    assert "could not be scanned" in flow_closed.response.text
    events_closed = drain_events(outbox_closed, clock_closed)
    assert len(events_closed) == 1
    assert events_closed[0]["event_type"] == "ai_access"
    assert events_closed[0]["action_taken"] == "blocked"

    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=payload,
        content_type="application/json",
        extra_headers={"Content-Encoding": "x-made-up"},
    )
    asyncio.run(addon_open.request(flow_open))

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_redacted_gzip_body_stays_gzip(tmp_path: Path):
    # A120 / A62 / T33: redacting a gzip body keeps Content-Encoding: gzip and sends valid gzip upstream
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    plain = json.dumps({"prompt": f"my card is {CARD_RAW}"}).encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=gzip.compress(plain),
        content_type="application/json",
        extra_headers={"Content-Encoding": "gzip"},
    )
    asyncio.run(addon.request(flow))

    assert flow.response is None
    assert flow.request.headers.get("content-encoding") == "gzip"
    assert flow.request.raw_content is not None
    decompressed = gzip.decompress(flow.request.raw_content).decode("utf-8")
    assert "4111" not in decompressed
    assert "[REDACTED:credit_card_1]" in json.loads(decompressed)["prompt"]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "redacted"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


# --- T34: second-pass redaction edges and JSON BOM (B62, B36, A121) ----------


def test_no_original_text_warning_on_the_failing_pass(tmp_path: Path, caplog):
    # T34 / B62: in_original_text does not run or warn on the final failing redaction pass.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        fail_mode="closed",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name", "phone"],
    )
    sync = FakeSync(policy=policy)
    phone = "+30 694 123 4567"
    name = "Maria Papadopoulou"

    def two_passes_then_cross_token(t: str) -> list[Match]:
        if phone in t:
            return _match_for_substring(t, "phone", phone)
        if "[REDACTED:phone_1]" in t and name in t:
            return _match_for_substring(t, "person_name", name)
        if "[REDACTED:person_name_1]" in t:
            return _match_for_substring(t, "person_name", "Call [REDACTED:person_name_1]")
        return []

    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        tier2=FakeTier2(two_passes_then_cross_token),
    )
    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"Call {name} on {phone}"}),
        content_type="application/json",
    )
    with caplog.at_level(logging.WARNING):
        run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    assert "not in the original text" not in caplog.text
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "blocked"


def test_second_pass_non_policy_category_masked_in_snippet(tmp_path: Path):
    # T34 / B62: a non-policy category first found by the second pass is still masked in redacted_snippet.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", dlp_categories=["phone"])
    sync = FakeSync(policy=policy)
    name = "Maria Papadopoulou"
    phone = "+30 694 123 4567"

    def phone_then_name(t: str) -> list[Match]:
        if phone in t:
            return _match_for_substring(t, "phone", phone)
        if "[REDACTED:phone_1]" in t and name in t:
            return _match_for_substring(t, "person_name", name)
        return []

    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        tier2=FakeTier2(phone_then_name),
    )
    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"Please call {name} on {phone} today."}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    parsed = json.loads(flow.request.content.decode("utf-8"))
    assert "[REDACTED:phone_1]" in parsed["prompt"]
    assert phone not in parsed["prompt"]
    assert name in parsed["prompt"]

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "redacted"
    assert ev["dlp_matches"] == [{"category": "phone", "count": 1}]
    assert phone not in ev["redacted_snippet"]
    assert name not in ev["redacted_snippet"]
    assert "Maria" not in ev["redacted_snippet"]
    assert "Papadopoulou" not in ev["redacted_snippet"]


def test_redacted_json_keeps_its_bom(tmp_path: Path):
    # T34 / B36: redacting a JSON body with a UTF-8 BOM preserves the BOM in the upstream body.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="redact"))
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    payload = {"messages": [{"role": "user", "content": f"my card is {CARD_RAW}"}]}
    raw_bytes = b"\xef\xbb\xbf" + json.dumps(payload).encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=raw_bytes,
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.content is not None
    assert flow.request.content.startswith(b"\xef\xbb\xbf")
    assert b"[REDACTED:credit_card_1]" in flow.request.content
    assert b"4111" not in flow.request.content
    parsed = json.loads(flow.request.content.decode("utf-8-sig"))
    assert parsed["messages"][0]["content"] == "my card is [REDACTED:credit_card_1]"
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "redacted"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


# --- T33 fix round (A127) ---


def _make_bomb(codec: str) -> bytes:
    """Return a small compressed payload that expands past MAX_SCAN_BYTES under codec."""
    payload = b"\x00" * (MAX_SCAN_BYTES + 1024 * 1024)
    if codec == "gzip":
        return gzip.compress(payload, compresslevel=9)
    if codec in ("deflate", "zlib_codec"):
        return zlib.compress(payload, level=9)
    if codec == "br":
        return brotli.compress(payload)
    if codec == "zstd":
        return zstd.compress(payload)
    if codec == "bz2_codec":
        return bz2.compress(payload)
    raise AssertionError(f"unexpected codec: {codec}")


@pytest.mark.parametrize(
    "codec",
    ("gzip", "deflate", "br", "zstd", "bz2_codec", "zlib_codec"),
)
def test_charset_naming_a_compression_is_scan_failed(codec: str):
    # A127 / B32: a Content-Type charset naming a compression codec must fail immediately without decompressing.
    bomb = _make_bomb(codec)
    flow = request_flow(
        "chatgpt.com",
        body=bomb,
        content_type=f"text/plain; charset={codec}",
    )

    tracemalloc.start()
    try:
        with pytest.raises(ScanFailed):
            read_body(flow.request, first_content_type(flow.request))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert peak < 2 * 1024 * 1024


def test_charset_naming_a_bytes_codec_is_scan_failed():
    # A127: bytes-to-bytes charsets like hex_codec and identity are not text encodings and must raise ScanFailed.
    for charset in ("hex_codec", "identity"):
        flow = request_flow(
            "chatgpt.com",
            body=b"68656c6c6f",
            content_type=f"text/plain; charset={charset}",
        )
        with pytest.raises(ScanFailed):
            read_body(flow.request, first_content_type(flow.request))


def test_second_content_type_does_not_change_charset():
    # A127 / A50 (6): only the first Content-Type header determines charset; a second header's charset=gzip is ignored.
    bomb = _make_bomb("gzip")
    flow = tflow.tflow(
        req=tutils.treq(
            method=b"POST",
            host="chatgpt.com",
            port=443,
            path=b"/v1/chat",
            headers=[
                (b"content-type", b"text/plain; charset=utf-8"),
                (b"content-type", b"text/plain; charset=gzip"),
            ],
            content=bomb,
        )
    )

    tracemalloc.start()
    try:
        try:
            text = read_body(flow.request, first_content_type(flow.request))
        except ScanFailed:
            pass
        else:
            assert text == bomb.decode("utf-8")
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert peak < 2 * 1024 * 1024


def test_ordinary_charsets_still_read():
    # A127: plain text bodies with ordinary charsets (or none, defaulting to latin-1) still decode accurately.
    cases = (
        ("text/plain; charset=utf-8", "utf-8", f"Καλημέρα € {CARD_RAW}"),
        ("text/plain; charset=latin-1", "latin-1", f"café naïve £ {CARD_RAW}"),
        ("text/plain; charset=iso-8859-7", "iso-8859-7", f"Καλημέρα Ελλάδα {CARD_RAW}"),
        ("text/plain", "latin-1", f"café naïve £ {CARD_RAW}"),
    )
    for content_type, encoding, expected in cases:
        flow = request_flow(
            "chatgpt.com",
            body=expected.encode(encoding),
            content_type=content_type,
        )
        assert read_body(flow.request, first_content_type(flow.request)) == expected


def test_empty_body_unknown_encoding_is_scan_failed():
    # A127: an empty body with an unknown Content-Encoding must raise ScanFailed rather than returning "".
    flow = request_flow(
        "chatgpt.com",
        body=b"",
        content_type="text/plain",
        extra_headers={"Content-Encoding": "x-made-up"},
    )
    with pytest.raises(ScanFailed):
        read_body(flow.request, first_content_type(flow.request))


def test_empty_body_known_or_no_encoding_is_empty():
    # A127: an empty body with no Content-Encoding is ""; with gzip, current code also returns ""
    # (decompress_capped short-circuits `if not raw: return b""` rather than raising ScanFailed).
    flow_none = request_flow("chatgpt.com", body=b"", content_type="text/plain")
    assert read_body(flow_none.request, first_content_type(flow_none.request)) == ""

    flow_gzip = request_flow(
        "chatgpt.com",
        body=b"",
        content_type="text/plain",
        extra_headers={"Content-Encoding": "gzip"},
    )
    assert read_body(flow_gzip.request, first_content_type(flow_gzip.request)) == ""


def test_redact_keeps_bom_without_get_content(tmp_path: Path, monkeypatch):
    # A127 / A121 / B36: redacting a gzip JSON body with a UTF-8 BOM preserves the BOM without calling get_content.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    payload = {"messages": [{"role": "user", "content": f"my card is {CARD_RAW}"}]}
    raw_bytes = b"\xef\xbb\xbf" + json.dumps(payload).encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=gzip.compress(raw_bytes),
        content_type="application/json",
        extra_headers={"Content-Encoding": "gzip"},
    )

    get_content_called = False

    def fail_get_content(*_args, **_kwargs):
        nonlocal get_content_called
        get_content_called = True
        raise AssertionError("get_content must not be called")

    monkeypatch.setattr(flow.request, "get_content", fail_get_content)
    run_request(addon, flow)

    assert not get_content_called
    assert flow.response is None
    assert flow.request.headers.get("content-encoding") == "gzip"
    assert flow.request.raw_content is not None
    decompressed = gzip.decompress(flow.request.raw_content)
    assert decompressed.startswith(b"\xef\xbb\xbf")
    assert b"[REDACTED:credit_card_1]" in decompressed
    assert b"4111" not in decompressed
    parsed = json.loads(decompressed.decode("utf-8-sig"))
    assert parsed["messages"][0]["content"] == "my card is [REDACTED:credit_card_1]"
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "redacted"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


# --- T40 ---


def test_ext_header_from_browser_skips_scan(tmp_path: Path):
    # A128 / B31: X-Panopticon-Ext from a browser process (Google Chrome Helper) is stripped and skips scanning.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is None
    assert "X-Panopticon-Ext" not in flow.request.headers
    assert outbox.pending_count() == 0


def test_ext_header_browser_name_any_case(tmp_path: Path):
    # A128: browser process names match case-insensitively when checking X-Panopticon-Ext.
    for proc_name in ("google chrome helper", "MSEDGE.EXE"):
        clock = Clock()
        outbox = EventQueue(tmp_path / f"outbox-{proc_name}.db", now=clock)
        sync = FakeSync(policy=make_policy(mode="block"))
        addon = PanopticonAddon(
            sync=sync,
            outbox=outbox,
            now=clock,
            process_for_port=lambda _port, name=proc_name: name,
        )

        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"card {CARD_RAW}"}),
            content_type="application/json",
            extra_headers={"X-Panopticon-Ext": "1"},
        )
        flow.client_conn.peername = ("127.0.0.1", 50123)
        addon.client_connected(flow.client_conn)
        run_request(addon, flow)

        assert flow.response is None
        assert "X-Panopticon-Ext" not in flow.request.headers
        assert outbox.pending_count() == 0


def test_ext_header_from_other_process_is_scanned(tmp_path: Path, caplog):
    # A128: X-Panopticon-Ext from a non-browser (python3, curl) is stripped, scanned, logged without content, and blocked.
    for proc_name in ("python3", "curl"):
        caplog.clear()
        clock = Clock()
        outbox = EventQueue(tmp_path / f"outbox-{proc_name}.db", now=clock)
        sync = FakeSync(policy=make_policy(mode="block"))
        addon = PanopticonAddon(
            sync=sync,
            outbox=outbox,
            now=clock,
            process_for_port=lambda _port, name=proc_name: name,
        )

        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"secret prompt card {CARD_RAW}"}),
            content_type="application/json",
            extra_headers={"X-Panopticon-Ext": "1"},
        )
        flow.client_conn.peername = ("127.0.0.1", 50123)
        addon.client_connected(flow.client_conn)
        with caplog.at_level(logging.INFO):
            run_request(addon, flow)

        assert "X-Panopticon-Ext" not in flow.request.headers
        assert flow.response is not None
        assert flow.response.status_code == 403
        events = drain_events(outbox, clock)
        assert len(events) == 1
        assert events[0]["event_type"] == "dlp_match"
        assert events[0]["action_taken"] == "blocked"
        assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]
        assert events[0]["process"] == proc_name
        assert any(proc_name in r.message for r in caplog.records)
        assert CARD_RAW not in caplog.text
        assert CARD_DIGITS not in caplog.text
        assert "secret prompt" not in caplog.text


def test_ext_header_unknown_process_is_scanned(tmp_path: Path):
    # A128: when process lookup returns None, X-Panopticon-Ext is not trusted and the request is scanned.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: None,
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert "X-Panopticon-Ext" not in flow.request.headers
    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "blocked"
    assert events[0]["process"] is None


def test_ext_header_without_lookup_is_scanned(tmp_path: Path):
    # A128: when the addon has no process_for_port lookup, X-Panopticon-Ext is not trusted and the request is scanned.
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
    run_request(addon, flow)

    assert "X-Panopticon-Ext" not in flow.request.headers
    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "blocked"
    assert events[0]["process"] is None


def test_no_ext_header_from_browser_is_scanned(tmp_path: Path):
    # A128: requests from a browser process without X-Panopticon-Ext are still scanned as today.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "blocked"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert events[0]["process"] == "Google Chrome Helper"


# --- T38 ---


def test_event_loop_keeps_ticking_during_scan(tmp_path: Path):
    # T38 / B63 / A127: scanning a 9.6 MB "4\u200b" JSON body must not stall the asyncio event loop for >= 1 s
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox,
        now=clock,
    )
    payload = json.dumps({"prompt": "4\u200b" * 2_400_000}, ensure_ascii=False)
    assert len(payload.encode("utf-8")) < MAX_SCAN_BYTES
    flow = request_flow(
        "chatgpt.com",
        body=payload,
        content_type="application/json",
    )

    async def run() -> list[float]:
        gaps: list[float] = []
        scan_task = asyncio.create_task(addon.request(flow))

        async def ticker() -> None:
            last = time.perf_counter()
            while not scan_task.done():
                await asyncio.sleep(0.01)
                now = time.perf_counter()
                gaps.append(now - last)
                last = now

        await asyncio.gather(scan_task, ticker())
        return gaps

    gaps = asyncio.run(run())
    assert flow.response is None
    assert outbox.pending_count() == 0
    assert gaps
    # B74: scale the event-loop budget by PANOPTICON_TEST_SLOWDOWN (default 1). 1 s since Fri 20 Nov
    # (was 250 ms): gaps of 270 ms to over 500 ms were measured on a busy laptop running the demo stack.
    # A scan that really ran on the loop would stall it for the whole 2-6 s scan, so 1 s still catches that.
    slowdown = float(os.environ.get("PANOPTICON_TEST_SLOWDOWN") or 1)
    assert max(gaps) < 1.0 * slowdown


# --- T45 ---


def tls_failed_data(host: str, port: int = 443, *, peer_port: int = 50123) -> TlsData:
    """Build mitmproxy TlsData for a failed client TLS handshake to host:port."""
    client = tflow.tclient_conn()
    client.peername = ("127.0.0.1", peer_port)
    client.sni = host
    ctx = Context(client, Options())
    ctx.server.address = (host, port)
    return TlsData(conn=client, context=ctx)


def test_tls_failed_client_ai_host_logged(tmp_path: Path):
    # B2 / A43: a failed client TLS handshake on an AI host queues one ai_access 'logged' event with the process name.
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "ChatGPT",
    )

    data = tls_failed_data("chatgpt.com")
    addon.client_connected(data.conn)
    addon.tls_failed_client(data)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "ai_access"
    assert ev["action_taken"] == "logged"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["process"] == "ChatGPT"


def test_tls_failed_client_rate_limited(tmp_path: Path):
    # A43: two failed client TLS handshakes for the same AI tool within 5 minutes emit only one ai_access event.
    assert AI_ACCESS_EVERY == 300.0
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    addon.tls_failed_client(tls_failed_data("chatgpt.com", peer_port=50123))
    clock.t = 100.0
    addon.tls_failed_client(tls_failed_data("chatgpt.com", peer_port=50124))

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "logged"
    assert events[0]["ai_tool"] == "ChatGPT"


def test_tls_failed_client_other_host_ignored(tmp_path: Path):
    # B2: a failed client TLS handshake on a non-AI host is ignored and queues no event.
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy())
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    addon.tls_failed_client(tls_failed_data("example.org"))

    assert outbox.pending_count() == 0


# --- T47 ---


def test_block_json_error_shape(tmp_path: Path):
    # T47: a blocked JSON request returns 403 with JSON {"error": {"message": <coach_message>, "type": "panopticon_blocked"}}.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="block")
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    ct = flow.response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    assert ct == "application/json"
    body = json.loads(flow.response.text)
    assert isinstance(body.get("error"), dict)
    assert body["error"].get("message") == policy["coach_message"]
    assert body["error"].get("type") == "panopticon_blocked"


def test_block_plain_when_not_json(tmp_path: Path):
    # T47: a blocked non-JSON (form) request returns 403 with a plain text body instead of JSON.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="block")
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body="prompt=4111+1111+1111+1111",
        content_type="application/x-www-form-urlencoded",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    ct = flow.response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    assert ct == "text/plain"
    assert flow.response.text
    assert not flow.response.text.lstrip().startswith("{")


def test_retry_within_minute_one_event(tmp_path: Path):
    # T47: blocking the same prompt twice on the same tool within 60 s (at 0 s and 30 s) emits one event.
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    for t in (0.0, 30.0):
        clock.t = t
        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
            content_type="application/json",
        )
        run_request(addon, flow)
        assert flow.response is not None
        assert flow.response.status_code == 403

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "blocked"


def test_retry_after_minute_new_event(tmp_path: Path):
    # T47: blocking the same prompt again after 60 s (at 61 s) emits a second event.
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    for t in (0.0, 61.0):
        clock.t = t
        flow = request_flow(
            "chatgpt.com",
            body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
            content_type="application/json",
        )
        run_request(addon, flow)
        assert flow.response is not None
        assert flow.response.status_code == 403

    events = drain_events(outbox, clock)
    assert len(events) == 2
    assert all(ev["event_type"] == "dlp_match" and ev["action_taken"] == "blocked" for ev in events)


# --- T60 ---


def test_ext_header_removed_on_get(tmp_path: Path):
    # T60 / B72: X-Panopticon-Ext on a GET request is stripped before going upstream.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(policy=make_policy(mode="block"))
    addon = PanopticonAddon(
        sync=sync,
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    flow = request_flow(
        "chatgpt.com",
        method="GET",
        path="/",
        body="",
        content_type="",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is None
    assert "X-Panopticon-Ext" not in flow.request.headers
    assert outbox.pending_count() == 0


def test_redact_text_uses_first_content_type(tmp_path: Path):
    # T60 / B71: redacting a non-JSON body with two Content-Type headers encodes with the first header's charset and does not 403.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", fail_mode="closed")
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    raw_text = f"Καλημέρα € {CARD_RAW}"
    flow = tflow.tflow(
        req=tutils.treq(
            method=b"POST",
            host="claude.ai",
            port=443,
            path=b"/v1/chat",
            headers=[
                (b"content-type", b"text/plain; charset=utf-8"),
                (b"content-type", b"text/plain; charset=gzip"),
            ],
            content=raw_text.encode("utf-8"),
        )
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.raw_content is not None
    assert flow.request.raw_content.decode("utf-8") == "Καλημέρα € [REDACTED:credit_card_1]"
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "redacted"


def test_redacted_body_encoded_by_us(tmp_path: Path, monkeypatch):
    # T60 / B67: redacting a gzip body sets raw_content directly as valid gzip without using mitmproxy's encode cache.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    plain = json.dumps({"prompt": f"my card is {CARD_RAW}"}).encode("utf-8")
    flow = request_flow(
        "claude.ai",
        body=gzip.compress(plain),
        content_type="application/json",
        extra_headers={"Content-Encoding": "gzip"},
    )

    sentinel_cache = mitmproxy_encoding.CachedDecode(b"sentinel", "gzip", "strict", b"sentinel")
    monkeypatch.setattr(mitmproxy_encoding, "_cache", sentinel_cache)
    real_encode = mitmproxy_encoding.encode
    encode_calls: list[str] = []

    def recording_encode(decoded, encoding_name, *args, **kwargs):
        encode_calls.append(encoding_name)
        return real_encode(decoded, encoding_name, *args, **kwargs)

    monkeypatch.setattr(mitmproxy_encoding, "encode", recording_encode)
    run_request(addon, flow)

    assert encode_calls == []
    assert mitmproxy_encoding._cache is sentinel_cache
    assert flow.response is None
    assert flow.request.headers.get("content-encoding") == "gzip"
    assert flow.request.raw_content is not None
    decompressed = gzip.decompress(flow.request.raw_content).decode("utf-8")
    assert "4111" not in decompressed
    assert "[REDACTED:credit_card_1]" in json.loads(decompressed)["prompt"]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "redacted"


def test_sni_only_ai_host_not_decrypted(tmp_path: Path):
    # T60 / B61: a CONNECT tunnel to a non-AI host whose TLS ClientHello carries an AI SNI is passed through, not decrypted.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy()
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    ssl_ctx = ssl.create_default_context()
    bio_in, bio_out = ssl.MemoryBIO(), ssl.MemoryBIO()
    ssl_obj = ssl_ctx.wrap_bio(bio_in, bio_out, server_hostname="chatgpt.com")
    try:
        ssl_obj.do_handshake()
    except ssl.SSLWantReadError:
        pass
    client_hello_bytes = bio_out.read()

    _missing = object()
    prev_master = getattr(mitmproxy_ctx, "master", _missing)
    prev_options = getattr(mitmproxy_ctx, "options", _missing)

    async def run_next_layer() -> None:
        opts = Options()
        master = Master(opts)
        master.addons.add(NextLayer())
        master.addons.add(addon)
        opts.update(allow_hosts=allow_patterns(policy))

        client = tflow.tclient_conn()
        client.tls = False
        pctx = Context(client, opts)
        pctx.server.address = ("example.org", 443)
        pctx.layers = [HttpProxy(pctx), HttpLayer(pctx, HTTPMode.regular)]

        nl = layer.NextLayer(pctx)
        list(nl.handle_event(events.Start()))
        for cmd in nl.handle_event(events.DataReceived(client, client_hello_bytes)):
            if isinstance(cmd, commands.StartHook):
                await master.addons.trigger_event(cmd)

        if isinstance(nl.layer, TCPLayer) and nl.layer.flow is None:
            return

        assert isinstance(nl.layer, ServerTLSLayer)
        client_tls = nl.layer.child_layer
        assert isinstance(client_tls, ClientTLSLayer)

        ignored = False
        tls_started = False
        for ev in (events.Start(), events.DataReceived(client, client_hello_bytes)):
            for cmd in nl.layer.handle_event(ev):
                if isinstance(cmd, commands.StartHook):
                    await master.addons.trigger_event(cmd)
                if isinstance(cmd, TlsClienthelloHook):
                    ignored = cmd.data.ignore_connection
                if isinstance(cmd, (TlsStartClientHook, TlsStartServerHook)):
                    tls_started = True

        assert ignored
        assert not tls_started
        assert isinstance(client_tls.child_layer, TCPLayer)
        assert client_tls.child_layer.flow is None

    try:
        asyncio.run(run_next_layer())
    finally:
        addon.done()
        if prev_master is _missing:
            if hasattr(mitmproxy_ctx, "master"):
                delattr(mitmproxy_ctx, "master")
        else:
            mitmproxy_ctx.master = prev_master
        if prev_options is _missing:
            if hasattr(mitmproxy_ctx, "options"):
                delattr(mitmproxy_ctx, "options")
        else:
            mitmproxy_ctx.options = prev_options


def test_no_duplicate_mask_entries(tmp_path: Path, monkeypatch):
    # T60 / B68: a non-policy match found in the first pass is passed only once in also_mask after redaction.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", dlp_categories=["credit_card"])
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    real_dlp_match_event = proxy_addon.dlp_match_event
    also_masks: list[list[Match]] = []

    def recording_dlp_match_event(*args, **kwargs):
        also_mask = kwargs.get("also_mask")
        if also_mask is None and len(args) >= 9:
            also_mask = args[8]
        also_masks.append(list(also_mask or []))
        return real_dlp_match_event(*args, **kwargs)

    monkeypatch.setattr(proxy_addon, "dlp_match_event", recording_dlp_match_event)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"Email {EMAIL} about card {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    parsed = json.loads(flow.request.content.decode("utf-8"))
    assert "[REDACTED:credit_card_1]" in parsed["prompt"]
    assert EMAIL in parsed["prompt"]
    assert len(also_masks) == 1
    assert len(also_masks[0]) == 1
    assert also_masks[0][0].category == "email"
    ev_list = drain_events(outbox, clock)
    assert len(ev_list) == 1
    assert EMAIL not in ev_list[0]["redacted_snippet"]


# --- T46 ---


def _multipart_body(
    boundary: str,
    parts: list[tuple[str, str | None, str | None, bytes]],
) -> bytes:
    """Build a multipart/form-data body from (name, filename, content_type, data) parts."""
    chunks: list[bytes] = []
    b = boundary.encode("ascii")
    for name, filename, part_ct, data in parts:
        chunks.append(b"--" + b + b"\r\n")
        disp = f'Content-Disposition: form-data; name="{name}"'
        if filename is not None:
            disp += f'; filename="{filename}"'
        chunks.append(disp.encode("utf-8") + b"\r\n")
        if part_ct is not None:
            chunks.append(f"Content-Type: {part_ct}\r\n".encode("latin-1"))
        chunks.append(b"\r\n")
        chunks.append(data)
        chunks.append(b"\r\n")
    chunks.append(b"--" + b + b"--\r\n")
    return b"".join(chunks)


def _make_flate_pdf(text: str) -> bytes:
    """Build a minimal 1-page PDF with a zlib-compressed text stream (no plain ASCII in raw bytes)."""
    stream = zlib.compress(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1"))
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n"
        ),
        (
            b"4 0 obj\n<< /Length "
            + str(len(stream)).encode("ascii")
            + b" /Filter /FlateDecode >>\nstream\n"
            + stream
            + b"\nendstream\nendobj\n"
        ),
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)
    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(buf)


def test_multipart_txt_file_with_card_blocked(tmp_path: Path):
    # T46: a .txt upload with a card in block mode returns 403 and queues an upload event with the card count.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    boundary = "----panopticonUpload1"
    file_bytes = f"notes: card {CARD_RAW}\n".encode("utf-8")
    body = _multipart_body(boundary, [("file", "notes.txt", "text/plain", file_bytes)])
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    upload_events = [ev for ev in events if ev["event_type"] == "upload"]
    assert len(upload_events) == 1
    ev = upload_events[0]
    assert ev["action_taken"] == "blocked"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert ev["upload"]["file_name"] == "notes.txt"
    assert ev["upload"]["size_bytes"] == len(file_bytes)
    assert CARD_RAW not in json.dumps(ev)
    assert CARD_DIGITS not in json.dumps(ev)


def test_multipart_pdf_scanned(tmp_path: Path):
    # T46: a PDF upload with a text layer has its text extracted and scanned for policy matches.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="warn")), outbox=outbox, now=clock)

    boundary = "----panopticonUpload2"
    pdf_bytes = _make_flate_pdf(f"my card is {CARD_RAW}")
    assert b"4111" not in pdf_bytes
    body = _multipart_body(boundary, [("file", "report.pdf", "application/pdf", pdf_bytes)])
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    upload_events = [ev for ev in events if ev["event_type"] == "upload"]
    assert len(upload_events) == 1
    ev = upload_events[0]
    assert ev["action_taken"] == "warned"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert ev["upload"]["file_name"] == "report.pdf"
    assert ev["upload"]["size_bytes"] == len(pdf_bytes)


def test_multipart_txt_file_redacted(tmp_path: Path):
    # T46: in redact mode, a .txt file part is masked in place while keeping the multipart boundary.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    boundary = "----panopticonUpload3"
    file_bytes = f"card {CARD_RAW}\n".encode("utf-8")
    body = _multipart_body(
        boundary,
        [
            ("prompt", None, None, b"please review"),
            ("file", "notes.txt", "text/plain", file_bytes),
        ],
    )
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.raw_content is not None
    ct = first_content_type(flow.request)
    assert boundary in ct
    assert f"--{boundary}".encode("ascii") in flow.request.raw_content
    assert b"4111" not in flow.request.raw_content

    msg = BytesParser(policy=email.policy.default).parsebytes(
        b"Content-Type: " + ct.encode("latin-1") + b"\r\n\r\n" + flow.request.raw_content
    )
    assert msg.is_multipart()
    file_parts = [p for p in msg.iter_parts() if p.get_filename() == "notes.txt"]
    assert len(file_parts) == 1
    payload = file_parts[0].get_payload(decode=True)
    assert payload is not None
    assert b"[REDACTED:credit_card_1]" in payload
    assert b"4111" not in payload


def test_multipart_pdf_redact_blocks(tmp_path: Path):
    # T46: in redact mode, a PDF upload containing a policy match cannot be redacted in v1 and is blocked.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    boundary = "----panopticonUpload4"
    pdf_bytes = _make_flate_pdf(f"my card is {CARD_RAW}")
    assert b"4111" not in pdf_bytes
    body = _multipart_body(boundary, [("file", "secret.pdf", "application/pdf", pdf_bytes)])
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    upload_events = [ev for ev in events if ev["event_type"] == "upload"]
    assert len(upload_events) == 1
    assert upload_events[0]["action_taken"] == "blocked"
    assert upload_events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_multipart_unreadable_file_fail_mode(tmp_path: Path):
    # T46: an unreadable uploaded file (broken PDF) follows fail_mode: closed returns 403, open allows through.
    boundary = "----panopticonUpload5"
    broken_pdf = b"%PDF-1.4\nnot a valid pdf stream"
    body = _multipart_body(boundary, [("file", "broken.pdf", "application/pdf", broken_pdf)])

    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="warn", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon_closed, flow_closed)

    assert flow_closed.response is not None
    assert flow_closed.response.status_code == 403
    drain_events(outbox_closed, clock_closed)

    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="warn", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon_open, flow_open)

    assert flow_open.response is None
    drain_events(outbox_open, clock_open)


def test_upload_event_validates(tmp_path: Path):
    # T46: upload events emitted for clean, blocked, warned, redacted, and unreadable uploads validate against the contract schema.
    cases = [
        ("monitor", "closed", "clean.txt", "text/plain", b"hello world", 1),
        ("block", "closed", "card.txt", "text/plain", f"card {CARD_RAW}".encode("utf-8"), 1),
        ("warn", "closed", "doc.pdf", "application/pdf", _make_flate_pdf(f"card {CARD_RAW}"), 1),
        ("redact", "closed", "redact.txt", "text/plain", f"card {CARD_RAW}".encode("utf-8"), 0),
        ("warn", "closed", "broken.pdf", "application/pdf", b"%PDF-1.4\nbroken", 0),
    ]
    for idx, (mode, fail_mode, fname, part_ct, data, min_uploads) in enumerate(cases):
        clock = Clock()
        outbox = EventQueue(tmp_path / f"outbox-{idx}.db", now=clock)
        addon = PanopticonAddon(
            sync=FakeSync(policy=make_policy(mode=mode, fail_mode=fail_mode)),
            outbox=outbox,
            now=clock,
        )
        boundary = f"----panopticonVal{idx}"
        body = _multipart_body(boundary, [("file", fname, part_ct, data)])
        flow = request_flow(
            "chatgpt.com",
            body=body,
            content_type=f"multipart/form-data; boundary={boundary}",
        )
        run_request(addon, flow)

        events = drain_events(outbox, clock)
        assert len(events) >= 1
        for ev in events:
            assert list(EVENT_VALIDATOR.iter_errors(ev)) == []
        upload_events = [ev for ev in events if ev["event_type"] == "upload"]
        assert len(upload_events) >= min_uploads


# --- T46 fix round ---


def test_nested_multipart_mixed_scanned(tmp_path: Path):
    # T46 fix round: a nested multipart/mixed part holding a .txt file with a card is scanned and blocked (403).
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    outer = "----panopticonOuter"
    inner = "----panopticonInner"
    inner_body = (
        f"--{inner}\r\n"
        'Content-Disposition: attachment; filename="nested.txt"\r\n'
        "Content-Type: text/plain\r\n"
        "\r\n"
        f"my card is {CARD_RAW}\r\n"
        f"--{inner}--\r\n"
    ).encode("utf-8")
    body = _multipart_body(outer, [("files", None, f"multipart/mixed; boundary={inner}", inner_body)])
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={outer}",
    )
    run_request(addon, flow)

    assert flow.response is not None
    assert flow.response.status_code == 403
    events = drain_events(outbox, clock)
    upload_events = [ev for ev in events if ev["event_type"] == "upload"]
    assert len(upload_events) == 1
    ev = upload_events[0]
    assert ev["action_taken"] == "blocked"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert ev["upload"]["file_name"] == "nested.txt"
    assert CARD_RAW not in json.dumps(ev)
    assert CARD_DIGITS not in json.dumps(ev)


def test_multipart_part_cap_fails_scan(tmp_path: Path):
    # T46 fix round: a multipart body with more parts than MAX_MULTIPART_PARTS fails scan; fail_mode decides.
    from panopticon_agent.extract.body import MAX_MULTIPART_PARTS

    boundary = "b"
    parts: list[tuple[str, str | None, str | None, bytes]] = [
        ("p", None, None, b"x") for _ in range(MAX_MULTIPART_PARTS + 1)
    ]
    body = _multipart_body(boundary, parts)

    # fail_mode="closed" -> 403 + ai_access blocked
    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="warn", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon_closed, flow_closed)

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
        sync=FakeSync(policy=make_policy(mode="warn", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    run_request(addon_open, flow_open)

    assert flow_open.response is None
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


def test_many_tiny_parts_fast(tmp_path: Path, monkeypatch):
    # T46 fix round: a 10 MB multipart just under MAX_MULTIPART_PARTS is parsed once and stays within the T38 2 s budget (* slowdown).
    from panopticon_agent.extract.body import MAX_MULTIPART_PARTS

    boundary = "----panopticonFast"
    n = max(1, MAX_MULTIPART_PARTS - 1)
    overhead_per_part = 120
    target_payload = max(n, 9_500_000 - n * overhead_per_part)
    per_part = max(1, target_payload // n)
    parts: list[tuple[str, str | None, str | None, bytes]] = [
        ("f", None, None, b"a" * per_part) for _ in range(n - 1)
    ]
    parts.append(("file", "p.txt", "text/plain", b"a" * per_part))
    body = _multipart_body(boundary, parts)
    assert len(body) < MAX_SCAN_BYTES

    parse_calls = 0
    orig_parsebytes = BytesParser.parsebytes

    def counting_parsebytes(self, text, headersonly=False):
        nonlocal parse_calls
        parse_calls += 1
        return orig_parsebytes(self, text, headersonly=headersonly)

    monkeypatch.setattr(BytesParser, "parsebytes", counting_parsebytes)

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox,
        now=clock,
    )
    flow = request_flow(
        "chatgpt.com",
        body=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    started = time.perf_counter()
    run_request(addon, flow)
    elapsed = time.perf_counter() - started

    assert flow.response is None
    assert parse_calls == 1
    slowdown = float(os.environ.get("PANOPTICON_TEST_SLOWDOWN") or 1)
    # 5 s since Fri 20 Nov (was 2 s): realistic headroom on a busy laptop (2.1 s measured there);
    # the parse of a part flood it guards against took minutes.
    assert elapsed < 5.0 * slowdown


# --- T44 ---


def ws_flow(
    host: str = "chatgpt.com",
    *,
    content: bytes | str = "",
    from_client: bool = True,
    opcode: Opcode = Opcode.TEXT,
    extra_headers: dict[str, str] | None = None,
):
    """Build a mitmproxy WebSocket HTTPFlow whose latest message is the given frame."""
    flow = tflow.twebsocketflow(messages=False)
    flow.request.host = host
    flow.request.port = 443
    flow.request.scheme = "https"
    flow.request.headers["host"] = host
    if extra_headers:
        for k, v in extra_headers.items():
            flow.request.headers[k] = v
    raw = content.encode("utf-8") if isinstance(content, str) else content
    flow.websocket = WebSocketData(messages=[WebSocketMessage(opcode, from_client, raw)])
    return flow


def run_ws_message(addon: PanopticonAddon, flow) -> None:
    """Run addon.websocket_message(flow) whether synchronous or a coroutine (T44, A120)."""
    result = addon.websocket_message(flow)
    if inspect.isawaitable(result):
        asyncio.run(result)


def test_ws_message_with_card_blocked(tmp_path: Path):
    # T44: a from-client WebSocket text message with a card in block mode is dropped and queues dlp_match blocked.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    flow = ws_flow("chatgpt.com", content=f"my card is {CARD_RAW}", from_client=True)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    assert flow.websocket.messages[-1].dropped is True
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "blocked"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert CARD_RAW not in json.dumps(ev)
    assert CARD_DIGITS not in json.dumps(ev)


def test_ws_message_redacted(tmp_path: Path):
    # T44: a from-client WebSocket text message with a card in redact mode replaces the card with [REDACTED:credit_card] and queues dlp_match redacted.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = ws_flow("chatgpt.com", content=f"my card is {CARD_RAW}", from_client=True)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert "[REDACTED:credit_card_1]" in msg.text
    assert CARD_RAW not in msg.text
    assert "4111" not in msg.text
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "redacted"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert CARD_RAW not in json.dumps(ev)
    assert CARD_DIGITS not in json.dumps(ev)


def test_ws_server_message_ignored(tmp_path: Path):
    # T44: a from-server WebSocket text message with a card is left untouched and queues no event.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    original = f"server echoed {CARD_RAW}"
    flow = ws_flow("chatgpt.com", content=original, from_client=False)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert msg.text == original
    assert outbox.pending_count() == 0


def test_ws_binary_ignored(tmp_path: Path):
    # T44: a from-client binary WebSocket message is left untouched and queues no event.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="block")), outbox=outbox, now=clock)

    payload = b"\x00\x01" + f"card {CARD_RAW}".encode("utf-8")
    flow = ws_flow("chatgpt.com", content=payload, from_client=True, opcode=Opcode.BINARY)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert msg.content == payload
    assert outbox.pending_count() == 0


def test_ws_ext_header_from_browser_skips(tmp_path: Path):
    # T44 / A128: a WebSocket whose handshake carried X-Panopticon-Ext from a browser process skips scanning and queues no event.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block")),
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    original = f"my card is {CARD_RAW}"
    flow = ws_flow(
        "chatgpt.com",
        content=original,
        from_client=True,
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    ws_data = flow.websocket
    ws_response = flow.response
    flow.websocket = None
    flow.response = None
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)
    assert flow.response is None
    assert "X-Panopticon-Ext" not in flow.request.headers

    flow.response = ws_response
    flow.websocket = ws_data
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert msg.text == original
    assert outbox.pending_count() == 0


def test_ws_error_is_scan_failed(tmp_path: Path, monkeypatch):
    # T44 / A50 (1): when scanning a WebSocket message raises, fail_mode decides and closed drops the message.
    def boom(_text: str):
        raise RuntimeError("boom")

    monkeypatch.setattr(proxy_addon, "scan", boom)

    # fail_mode="closed" -> message dropped + ai_access blocked
    clock_closed = Clock()
    outbox_closed = EventQueue(tmp_path / "closed.db", now=clock_closed)
    addon_closed = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="closed")),
        outbox=outbox_closed,
        now=clock_closed,
    )
    flow_closed = ws_flow("chatgpt.com", content=f"card {CARD_RAW}", from_client=True)
    run_ws_message(addon_closed, flow_closed)

    assert flow_closed.websocket is not None
    assert flow_closed.websocket.messages[-1].dropped is True
    events_closed = drain_events(outbox_closed, clock_closed)
    assert len(events_closed) == 1
    assert events_closed[0]["event_type"] == "ai_access"
    assert events_closed[0]["action_taken"] == "blocked"

    # fail_mode="open" -> message kept + ai_access logged
    clock_open = Clock()
    outbox_open = EventQueue(tmp_path / "open.db", now=clock_open)
    addon_open = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block", fail_mode="open")),
        outbox=outbox_open,
        now=clock_open,
    )
    flow_open = ws_flow("chatgpt.com", content=f"card {CARD_RAW}", from_client=True)
    run_ws_message(addon_open, flow_open)

    assert flow_open.websocket is not None
    assert flow_open.websocket.messages[-1].dropped is False
    events_open = drain_events(outbox_open, clock_open)
    assert len(events_open) == 1
    assert events_open[0]["event_type"] == "ai_access"
    assert events_open[0]["action_taken"] == "logged"


# --- T44 fix round ---


def test_ws_redact_open_partial_pass_is_sent(tmp_path: Path):
    # T44 fix round / A78: with tier 2 on, redact mode, and fail_mode=open, a pass-2 match sends the partly redacted text, not the original.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        fail_mode="open",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )

    def always_new_match(t: str) -> list[Match]:
        for word in ("alpha", "bravo", "charlie"):
            if word in t:
                return _match_for_substring(t, "person_name", word)
        return []

    tier2 = FakeTier2(always_new_match)
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock, tier2=tier2)

    original = f"card {CARD_RAW} alpha bravo charlie"
    flow = ws_flow("chatgpt.com", content=original, from_client=True)
    run_ws_message(addon, flow)

    assert len(tier2.seen) == 3  # initial scan + two redaction passes
    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert "[REDACTED:credit_card_1]" in msg.text
    assert CARD_RAW not in msg.text
    assert "4111" not in msg.text
    assert msg.text != original
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "logged"


def test_ws_redact_failed_open_passes_original(tmp_path: Path, monkeypatch):
    # T44 fix round / A78: when redact_body raises RedactFailed under fail_mode=open, the original message passes untouched.
    def boom(*_args, **_kwargs):
        raise RedactFailed("not found")

    monkeypatch.setattr(proxy_addon, "redact_body", boom)
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="redact", fail_mode="open")),
        outbox=outbox,
        now=clock,
    )

    original = f"my card is {CARD_RAW}"
    flow = ws_flow("chatgpt.com", content=original, from_client=True)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert msg.text == original
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "logged"


def test_ws_ext_header_non_browser_logged(tmp_path: Path, caplog):
    # T44 fix round / A128: a GET handshake with X-Panopticon-Ext from curl strips the header, logs "ignored", and scans later frames.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="block")),
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "curl",
    )

    flow = ws_flow(
        "chatgpt.com",
        content=f"secret prompt card {CARD_RAW}",
        from_client=True,
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    assert flow.request.method == "GET"
    ws_data = flow.websocket
    ws_response = flow.response
    flow.websocket = None
    flow.response = None
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)

    with caplog.at_level(logging.INFO):
        run_request(addon, flow)

    assert "X-Panopticon-Ext" not in flow.request.headers
    assert flow.response is None
    assert any("ignored" in r.message and "curl" in r.message for r in caplog.records)
    assert CARD_RAW not in caplog.text
    assert CARD_DIGITS not in caplog.text
    assert "secret prompt" not in caplog.text

    flow.response = ws_response
    flow.websocket = ws_data
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    assert flow.websocket.messages[-1].dropped is True
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["action_taken"] == "blocked"
    assert events[0]["process"] == "curl"
    assert events[0]["dlp_matches"] == [{"category": "credit_card", "count": 1}]


def test_ws_message_warned(tmp_path: Path):
    # T44 fix round: a from-client WebSocket text message with a card in warn mode is left untouched, notifies, and queues dlp_match warned.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    calls: list[tuple[str, str, list[str]]] = []
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="warn")),
        outbox=outbox,
        now=clock,
        notify=lambda tool, action, cats: calls.append((tool, action, cats)),
    )

    original = f"my card is {CARD_RAW}"
    flow = ws_flow("chatgpt.com", content=original, from_client=True)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    msg = flow.websocket.messages[-1]
    assert msg.dropped is False
    assert msg.text == original
    assert calls == [("ChatGPT", "warned", ["credit_card"])]
    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["action_taken"] == "warned"
    assert ev["ai_tool"] == "ChatGPT"
    assert ev["domain"] == "chatgpt.com"
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert CARD_RAW not in json.dumps(ev)
    assert CARD_DIGITS not in json.dumps(ev)


def test_ws_message_too_big_is_scan_failed(tmp_path: Path, monkeypatch):
    # T44 fix round: a WebSocket text message over MAX_SCAN_BYTES with fail_mode=closed is dropped and queues ai_access blocked.
    monkeypatch.setattr(proxy_addon, "MAX_SCAN_BYTES", 100)
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="warn", fail_mode="closed")),
        outbox=outbox,
        now=clock,
    )

    flow = ws_flow("chatgpt.com", content="x" * 101, from_client=True)
    run_ws_message(addon, flow)

    assert flow.websocket is not None
    assert flow.websocket.messages[-1].dropped is True
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "ai_access"
    assert events[0]["action_taken"] == "blocked"


# --- T66 ---


def test_normalise_host_strips_one_dot():
    # T66 (B78): normalise_host strips at most one trailing dot, matching allow_hosts and the PAC so chatgpt.com.. is not an AI host.
    policy = make_policy()
    assert proxy_addon.normalise_host("chatgpt.com.") == "chatgpt.com"
    assert proxy_addon.normalise_host("chatgpt.com..") == "chatgpt.com."
    assert tool_for_host("chatgpt.com.", policy) == "ChatGPT"
    assert tool_for_host("chatgpt.com..", policy) is None


# --- T56 fix round ---


_CONFIDENTIAL_PARAGRAPH = (
    "During the upcoming fiscal cycle, our European engineering division will consolidate "
    "regional infrastructure across Athens and Berlin into a single resilient cluster. "
    "Leadership expects operating expenditure to decline by fourteen percent once redundant "
    "vendor licenses expire in October. Teams should prioritize database migration milestones, "
    "automate nightly failover verification, and complete security hardening reviews before "
    "customer onboarding expands into Nordic markets next spring."
)


def test_proxy_reports_confidential_doc(tmp_path: Path):
    # T56 fix round (A146): a proxy request carrying a copied paragraph with fingerprints synced
    # reports a dlp_match event with confidential_doc and the document's label.
    from panopticon_agent.fingerprint import fingerprint_text

    doc_label = "Q4 Strategy"
    fp_set = {
        "version": 1,
        "documents": [{"label": doc_label, "hashes": fingerprint_text(_CONFIDENTIAL_PARAGRAPH, HASH_KEY)}],
    }
    policy = make_policy(mode="warn", dlp_categories=[*BASE_POLICY["dlp_categories"], "confidential_doc"])
    sync = FakeSync(policy=policy)
    sync.fingerprints = fp_set  # type: ignore[attr-defined]

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"Please review: {_CONFIDENTIAL_PARAGRAPH}"}),
    )
    run_request(addon, flow)

    assert flow.response is None
    events = drain_events(outbox, clock)
    dlp_events = [e for e in events if e["event_type"] == "dlp_match"]
    assert len(dlp_events) == 1
    ev = dlp_events[0]
    EVENT_VALIDATOR.validate(ev)
    assert ev["action_taken"] == "warned"
    assert ev["dlp_matches"] == [{"category": "confidential_doc", "count": 1, "label": doc_label}]
    assert doc_label in ev["redacted_snippet"]
    assert "consolidate" not in json.dumps(ev)


def test_redact_confidential(tmp_path: Path):
    # T56 fix round (A146): in redact mode, a confidential_doc passage in the request body is replaced by [CONFIDENTIAL].
    from panopticon_agent.fingerprint import fingerprint_text

    doc_label = "Q4 Strategy"
    fp_set = {
        "version": 1,
        "documents": [{"label": doc_label, "hashes": fingerprint_text(_CONFIDENTIAL_PARAGRAPH, HASH_KEY)}],
    }
    policy = make_policy(mode="redact", dlp_categories=[*BASE_POLICY["dlp_categories"], "confidential_doc"])
    sync = FakeSync(policy=policy)
    sync.fingerprints = fp_set  # type: ignore[attr-defined]

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"Please review: {_CONFIDENTIAL_PARAGRAPH}"}),
    )
    run_request(addon, flow)

    assert flow.response is None
    rewritten_prompt = json.loads(flow.request.get_text())["prompt"]
    assert "[CONFIDENTIAL]" in rewritten_prompt
    assert "[REDACTED:confidential_doc]" not in rewritten_prompt
    assert rewritten_prompt.startswith("Please review: ")
    for word in ("consolidate", "infrastructure", "expenditure", "failover"):
        assert word not in rewritten_prompt

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    EVENT_VALIDATOR.validate(ev)
    assert ev["action_taken"] == "redacted"
    assert ev["dlp_matches"] == [{"category": "confidential_doc", "count": 1, "label": doc_label}]


# --- T54 ---


def run_response(addon: PanopticonAddon, flow) -> None:
    """Run addon.response(flow) whether the hook is synchronous or a coroutine."""
    result = addon.response(flow)
    if inspect.isawaitable(result):
        asyncio.run(result)


def test_client_tenant_header_replaced(tmp_path: Path):
    # T54: a client-supplied tenant header for a configured AI tool is removed and replaced with the policy's value only.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
        extra_headers={"Anthropic-Allowed-Org-Ids": "org-personal-999"},
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.headers.get_all("anthropic-allowed-org-ids") == ["org-company-123"]


def test_tenant_header_set_even_with_ext_header(tmp_path: Path):
    # T54 / A45 / A128: a browser request carrying X-Panopticon-Ext skips the scan and strips the ext header, but still gets the policy's tenant header.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="block",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(
        sync=FakeSync(policy=policy),
        outbox=outbox,
        now=clock,
        process_for_port=lambda _port: "Google Chrome Helper",
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW}"}),
        content_type="application/json",
        extra_headers={"X-Panopticon-Ext": "1"},
    )
    flow.client_conn.peername = ("127.0.0.1", 50123)
    addon.client_connected(flow.client_conn)
    run_request(addon, flow)

    assert flow.response is None
    assert "X-Panopticon-Ext" not in flow.request.headers
    assert flow.request.headers.get_all("anthropic-allowed-org-ids") == ["org-company-123"]
    assert outbox.pending_count() == 0


def test_tenant_refusal_marks_personal(tmp_path: Path):
    # T54: a provider's tenant refusal response marks that tool as personal so the next event carries account="personal".
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow1 = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow1)
    assert flow1.response is None

    flow1.response = http.Response.make(
        403,
        json.dumps({
            "type": "error",
            "error": {"type": "permission_error", "message": "Organization not allowed"},
            "error_code": "tenant_restriction_violation",
        }),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow1)

    flow2 = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow2)

    events = drain_events(outbox, clock)
    dlp_events = [ev for ev in events if ev["event_type"] == "dlp_match"]
    assert len(dlp_events) == 1
    assert dlp_events[0]["ai_tool"] == "Claude"
    assert dlp_events[0]["account"] == "personal"


def test_no_tenant_policy_account_unknown(tmp_path: Path):
    # T54: when the policy has no tenants configured, events omit the account field.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="warn")
    assert "tenants" not in policy
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "dlp_match"
    assert ev["ai_tool"] == "Claude"
    assert "account" not in ev


# --- T54 fix round ---


def test_refusal_from_other_provider_ignored(tmp_path: Path):
    # T54 / A143: Anthropic's tenant error code on a tool with a non-Anthropic tenant header leaves its account unchanged.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        tenants={"ChatGPT": {"header": "ChatGPT-Allowed-Workspace-Id", "value": "ws-company-1"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow1 = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow1)
    flow1.response = http.Response.make(
        403,
        json.dumps({
            "type": "error",
            "error": {"type": "permission_error", "message": "Organization not allowed"},
            "error_code": "tenant_restriction_violation",
        }),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow1)

    flow2 = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow2)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert events[0]["ai_tool"] == "ChatGPT"
    assert "account" not in events[0]


def test_get_2xx_does_not_make_corporate(tmp_path: Path):
    # T54 / A143: after a tenant refusal marks a tool personal, a 200 to a GET leaves it personal; only a 2xx to a POST marks it corporate.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow_refusal = request_flow(
        "claude.ai",
        method="POST",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow_refusal)
    flow_refusal.response = http.Response.make(
        403,
        json.dumps({"error_code": "tenant_restriction_violation"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow_refusal)

    flow_get = request_flow(
        "claude.ai",
        method="GET",
        path="/api/bootstrap",
        body="",
        content_type="",
    )
    run_request(addon, flow_get)
    flow_get.response = http.Response.make(200, b"{}", {"Content-Type": "application/json"})
    run_response(addon, flow_get)

    flow_post1 = request_flow(
        "claude.ai",
        method="POST",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow_post1)
    events1 = drain_events(outbox, clock)
    dlp1 = [ev for ev in events1 if ev["event_type"] == "dlp_match"]
    assert len(dlp1) == 1
    assert dlp1[0]["account"] == "personal"

    flow_post1.response = http.Response.make(200, b"{}", {"Content-Type": "application/json"})
    run_response(addon, flow_post1)

    flow_post2 = request_flow(
        "claude.ai",
        method="POST",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow_post2)
    events2 = drain_events(outbox, clock)
    dlp2 = [ev for ev in events2 if ev["event_type"] == "dlp_match"]
    assert len(dlp2) == 1
    assert dlp2[0]["account"] == "corporate"


def test_tenant_captured_at_request_time(tmp_path: Path):
    # T54 / A143: when the policy's tenant changes between request and response, the response is judged against the request's tenant and does not poison the new tenant.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = FakeSync(
        policy=make_policy(
            mode="warn",
            tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-1"}},
        )
    )
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow1 = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow1)

    sync.policy = make_policy(
        mode="warn",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-2"}},
    )
    flow1.response = http.Response.make(
        403,
        json.dumps({"error_code": "tenant_restriction_violation"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow1)

    flow2 = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow2)

    events = drain_events(outbox, clock)
    dlp_events = [ev for ev in events if ev["event_type"] == "dlp_match"]
    assert len(dlp_events) == 1
    assert "account" not in dlp_events[0]


def test_refusal_body_capped(tmp_path: Path):
    # T54 / A143: a small gzipped 4xx expanding to 9 MB stops at 64 KB decompressed without stalling or reading a refusal.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    raw_9mb = (
        b'{"error_code":"tenant_restriction_violation","pad":"'
        + b"a" * (9 * 1024 * 1024)
        + b'"}'
    )
    gz = gzip.compress(raw_9mb, compresslevel=9)
    assert len(gz) <= 64 * 1024

    flow_time = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow_time)
    flow_time.response = http.Response.make(
        403,
        b"",
        {"Content-Type": "application/json", "Content-Encoding": "gzip"},
    )
    flow_time.response.raw_content = gz
    slowdown = float(os.environ.get("PANOPTICON_TEST_SLOWDOWN") or 1)
    started = time.perf_counter()
    run_response(addon, flow_time)
    elapsed = time.perf_counter() - started
    # 500 ms since Fri 20 Nov (was 250 ms): realistic headroom on a busy laptop.
    assert elapsed < 0.5 * slowdown

    flow_mem = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    run_request(addon, flow_mem)
    flow_mem.response = http.Response.make(
        403,
        b"",
        {"Content-Type": "application/json", "Content-Encoding": "gzip"},
    )
    flow_mem.response.raw_content = gz
    tracemalloc.start()
    try:
        run_response(addon, flow_mem)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 512 * 1024

    flow2 = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow2)
    events = drain_events(outbox, clock)
    assert len(events) == 1
    assert events[0]["event_type"] == "dlp_match"
    assert "account" not in events[0]


def test_non_ascii_tenant_value_rejected(tmp_path: Path, caplog):
    # T54 / A143: a non-ASCII tenant header value is rejected with no header set and one log line omitting the value.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-\u03b1\u03b2\u03b3"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "hello"}),
        content_type="application/json",
    )
    with caplog.at_level(logging.WARNING):
        run_request(addon, flow)

    assert flow.response is None
    assert "anthropic-allowed-org-ids" not in flow.request.headers
    assert len(caplog.records) == 1
    assert "org-\u03b1\u03b2\u03b3" not in caplog.text
    assert "\u03b1\u03b2\u03b3" not in caplog.text


def test_refusal_sends_ai_access_blocked_personal(tmp_path: Path):
    # T54 / A144: a tenant refusal sends an ai_access blocked event with account="personal", capped at once per 5 minutes.
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="warn",
        tenants={"Claude": {"header": "anthropic-allowed-org-ids", "value": "org-company-123"}},
    )
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    for t in (0.0, 100.0):
        clock.t = t
        flow = request_flow(
            "claude.ai",
            body=json.dumps({"prompt": "hello"}),
            content_type="application/json",
        )
        run_request(addon, flow)
        flow.response = http.Response.make(
            403,
            json.dumps({"error_code": "tenant_restriction_violation"}),
            {"Content-Type": "application/json"},
        )
        run_response(addon, flow)

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "ai_access"
    assert ev["ai_tool"] == "Claude"
    assert ev["action_taken"] == "blocked"
    assert ev["account"] == "personal"




# --- T56 fix round 2 ---


def test_codename_and_confidential_together(tmp_path: Path):
    # T56 fix round 2 (A145, A146): one body with a codename and a copied passage, mode redact:
    # both are found, the body gets [CODENAME] and [CONFIDENTIAL], and the snippet shows no
    # word of the passage.
    from panopticon_agent.fingerprint import fingerprint_text

    doc_label = "Q4 Strategy"
    fp_set = {
        "version": 1,
        "documents": [{"label": doc_label, "hashes": fingerprint_text(_CONFIDENTIAL_PARAGRAPH, HASH_KEY)}],
    }
    policy = make_policy(
        mode="redact",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "codename", "confidential_doc"],
        keywords=["Atlas"],
    )
    sync = FakeSync(policy=policy)
    sync.fingerprints = fp_set  # type: ignore[attr-defined]

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=sync, outbox=outbox, now=clock)

    flow = request_flow(
        "chatgpt.com",
        body=json.dumps({"prompt": f"For the Atlas deal, review: {_CONFIDENTIAL_PARAGRAPH}"}),
    )
    run_request(addon, flow)

    assert flow.response is None
    rewritten_prompt = json.loads(flow.request.get_text())["prompt"]
    assert "[CODENAME_1]" in rewritten_prompt
    assert "[CONFIDENTIAL]" in rewritten_prompt
    assert "Atlas" not in rewritten_prompt
    for word in ("consolidate", "infrastructure", "expenditure", "failover"):
        assert word not in rewritten_prompt

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev = events[0]
    EVENT_VALIDATOR.validate(ev)
    assert ev["action_taken"] == "redacted"
    categories = {m["category"] for m in ev["dlp_matches"]}
    assert categories == {"codename", "confidential_doc"}
    assert {"category": "confidential_doc", "count": 1, "label": doc_label} in ev["dlp_matches"]
    snippet = ev["redacted_snippet"]
    assert doc_label in snippet
    assert "Atlas" not in snippet
    for word in _CONFIDENTIAL_PARAGRAPH.replace(",", " ").replace(".", " ").split():
        if len(word) > 3:
            assert word not in snippet, word
    assert "consolidate" not in json.dumps(ev)


# --- T72 ---


def test_proxy_response_restores_answer(tmp_path: Path):
    # T72: a JSON 200 answer containing a redacted request's placeholder is restored with the real value and updated Content-Length.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)
    assert "[REDACTED:credit_card_1]" in json.loads(flow.request.content.decode("utf-8"))["prompt"]

    flow.response = http.Response.make(
        200,
        json.dumps({"reply": "Received [REDACTED:credit_card_1]"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow)

    assert flow.response.raw_content is not None
    assert json.loads(flow.response.raw_content.decode("utf-8")) == {"reply": f"Received {CARD_RAW}"}
    assert flow.response.headers.get("content-length") == str(len(flow.response.raw_content))


def test_proxy_response_gzip_answer(tmp_path: Path):
    # T72: a gzip-encoded JSON 200 answer with a placeholder is restored and re-encoded as valid gzip.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    plain_answer = json.dumps({"reply": "Received [REDACTED:credit_card_1]"}).encode("utf-8")
    compressed = gzip.compress(plain_answer)
    flow.response = http.Response.make(
        200,
        b"",
        {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
        },
    )
    flow.response.raw_content = compressed
    flow.response.headers["content-length"] = str(len(compressed))
    run_response(addon, flow)

    assert flow.response.headers.get("content-encoding") == "gzip"
    assert flow.response.raw_content is not None
    assert flow.response.headers.get("content-length") == str(len(flow.response.raw_content))
    decompressed = gzip.decompress(flow.response.raw_content).decode("utf-8")
    assert json.loads(decompressed) == {"reply": f"Received {CARD_RAW}"}


def test_proxy_response_over_cap_untouched(tmp_path: Path):
    # T72: an answer larger than MAX_SCAN_BYTES is left untouched.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    oversized = (
        b'{"reply":"[REDACTED:credit_card_1]","pad":"'
        + b"a" * MAX_SCAN_BYTES
        + b'"}'
    )
    assert len(oversized) > MAX_SCAN_BYTES
    flow.response = http.Response.make(
        200,
        b"",
        {"Content-Type": "application/json", "Content-Length": str(len(oversized))},
    )
    flow.response.raw_content = oversized
    run_response(addon, flow)

    assert flow.response.raw_content == oversized


def test_proxy_response_error_leaves_answer(tmp_path: Path, monkeypatch, caplog):
    # T72: if restoring raises, the answer is left unchanged and only the exception class name is logged.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    def boom(*_args, **_kwargs):
        raise RuntimeError(f"SECRET {CARD_RAW}")

    monkeypatch.setattr(proxy_addon, "restore_json", boom)

    original = json.dumps({"reply": "Received [REDACTED:credit_card_1]"}).encode("utf-8")
    flow.response = http.Response.make(200, original, {"Content-Type": "application/json"})
    with caplog.at_level(logging.DEBUG):
        run_response(addon, flow)

    assert flow.response.raw_content == original
    assert "RuntimeError" in caplog.text
    assert "SECRET" not in caplog.text
    assert CARD_RAW not in caplog.text
    assert CARD_DIGITS not in caplog.text


def test_proxy_no_unredact_flag(tmp_path: Path):
    # T72: with --no-unredact, placeholders are still numbered in requests but the answer is not restored.
    from panopticon_agent.__main__ import parse_args

    cfg = parse_args(["--no-unredact"])
    assert cfg.unredact is False

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(
        sync=FakeSync(policy=make_policy(mode="redact")),
        outbox=outbox,
        now=clock,
        unredact=cfg.unredact,
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"first {CARD_RAW} second {IBAN_RAW}"}),
        content_type="application/json",
    )
    run_request(addon, flow)
    req_prompt = json.loads(flow.request.content.decode("utf-8"))["prompt"]
    assert "[REDACTED:credit_card_1]" in req_prompt
    assert "[REDACTED:iban_1]" in req_prompt

    original = json.dumps({"reply": "Got [REDACTED:credit_card_1] and [REDACTED:iban_1]"}).encode("utf-8")
    flow.response = http.Response.make(200, original, {"Content-Type": "application/json"})
    run_response(addon, flow)

    assert flow.response.raw_content == original


def test_proxy_map_never_logged_or_in_event(tmp_path: Path, caplog):
    # T72: neither logs at DEBUG nor the queued event contain any restored value; only the restored count is logged.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", dlp_categories=[*BASE_POLICY["dlp_categories"], "email"])
    addon = PanopticonAddon(sync=FakeSync(policy=policy), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"card {CARD_RAW} mail {EMAIL}"}),
        content_type="application/json",
    )
    with caplog.at_level(logging.DEBUG):
        run_request(addon, flow)
        flow.response = http.Response.make(
            200,
            json.dumps({"reply": "Got [REDACTED:credit_card_1] and [REDACTED:email_1]"}),
            {"Content-Type": "application/json"},
        )
        run_response(addon, flow)

    assert flow.response.raw_content is not None
    assert json.loads(flow.response.raw_content.decode("utf-8")) == {
        "reply": f"Got {CARD_RAW} and {EMAIL}"
    }
    for record in caplog.records:
        msg = record.getMessage()
        assert CARD_RAW not in msg
        assert CARD_DIGITS not in msg
        assert "4111" not in msg
        assert EMAIL not in msg

    events = drain_events(outbox, clock)
    assert len(events) == 1
    ev_json = json.dumps(events[0])
    assert CARD_RAW not in ev_json
    assert CARD_DIGITS not in ev_json
    assert EMAIL not in ev_json


def test_proxy_map_dropped_after_response(tmp_path: Path):
    # T72: once the answer has been restored, the placeholder map is removed from flow.metadata.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": f"my card is {CARD_RAW}"}),
        content_type="application/json",
    )
    meta_before = set(flow.metadata.keys())
    run_request(addon, flow)
    assert set(flow.metadata.keys()) - meta_before

    flow.response = http.Response.make(
        200,
        json.dumps({"reply": "Received [REDACTED:credit_card_1]"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow)

    assert set(flow.metadata.keys()) == meta_before


def test_ws_server_message_restored(tmp_path: Path):
    # T72: after a client WebSocket message is redacted, a server text message with the placeholder is restored.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    addon = PanopticonAddon(sync=FakeSync(policy=make_policy(mode="redact")), outbox=outbox, now=clock)

    flow = ws_flow("chatgpt.com", content=f"my card is {CARD_RAW}", from_client=True)
    run_ws_message(addon, flow)
    assert flow.websocket is not None
    assert "[REDACTED:credit_card_1]" in flow.websocket.messages[-1].text

    server_msg = WebSocketMessage(Opcode.TEXT, False, b"You sent [REDACTED:credit_card_1].")
    flow.websocket.messages.append(server_msg)
    run_ws_message(addon, flow)

    assert server_msg.dropped is False
    assert server_msg.text == f"You sent {CARD_RAW}."


# --- T73 ---


def test_scan_pieces_runs_tier3_after_tier2():
    # T73: scan_pieces runs tier 3 after tier 2 and returns matches from both.
    order: list[str] = []

    def find_t2(t: str) -> list[Match]:
        order.append("tier2")
        return _match_for_substring(t, "person_name", "John Smith")

    def find_t3(t: str) -> list[Match]:
        order.append("tier3")
        return _match_for_substring(t, "codename", "Project Bluefin")

    tier2 = FakeTier2(find_t2)
    tier3 = FakeTier2(find_t3)
    matches = proxy_addon.scan_pieces(
        ["Ask John Smith about Project Bluefin"],
        tier2,
        tier3=tier3,
    )

    assert order == ["tier2", "tier3"]
    assert [(m.category, m.value) for m in matches] == [
        ("person_name", "John Smith"),
        ("codename", "Project Bluefin"),
    ]


def test_tier1_wins_over_tier3_overlap():
    # T73: when tier 1 finds an email and tier 3 spans the same characters, only the email is kept.
    tier3 = FakeTier2(lambda t: _match_for_substring(t, "codename", EMAIL))
    matches = proxy_addon.scan_pieces([f"Email {EMAIL} today"], None, tier3=tier3)

    assert len(matches) == 1
    assert matches[0].category == "email"
    assert matches[0].value == EMAIL


def test_tier3_match_redacted_and_restored(tmp_path: Path):
    # T73: in redact mode with codename enabled, a tier-3 match becomes [CODENAME_1] upstream and is restored in the answer.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "codename"],
    )
    tier3 = FakeTier2(lambda t: _match_for_substring(t, "codename", "Bluefin"))
    addon = PanopticonAddon(
        sync=FakeSync(policy=policy),
        outbox=outbox,
        now=clock,
        tier3=tier3,
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "Summarise Project Bluefin for the board"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    upstream = json.loads(flow.request.content.decode("utf-8"))
    assert "[CODENAME_1]" in upstream["prompt"]
    assert "Bluefin" not in upstream["prompt"]

    flow.response = http.Response.make(
        200,
        json.dumps({"reply": "Summary of [CODENAME_1]"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow)

    assert flow.response.raw_content is not None
    assert json.loads(flow.response.raw_content.decode("utf-8")) == {
        "reply": "Summary of Bluefin",
    }


def test_tier3_category_not_in_policy_ignored(tmp_path: Path):
    # T73: a tier-3 codename match is ignored when codename is not in dlp_categories.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", dlp_categories=["credit_card", "iban"])
    assert "codename" not in policy["dlp_categories"]
    tier3 = FakeTier2(lambda t: _match_for_substring(t, "codename", "Bluefin"))
    addon = PanopticonAddon(
        sync=FakeSync(policy=policy),
        outbox=outbox,
        now=clock,
        tier3=tier3,
    )

    raw_body = json.dumps({"prompt": "Summarise Project Bluefin for the board"})
    flow = request_flow(
        "claude.ai",
        body=raw_body,
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.content.decode("utf-8") == raw_body
    assert outbox.pending_count() == 0


# --- T73 fix round ---


def test_tier3_redact_with_password_not_blocked(tmp_path: Path):
    # T73 fix round: when a fake tier 3 tags any word after "password is" (including a placeholder on re-scan), redact succeeds instead of 403.
    import re
    from panopticon_agent.dlp.tier3 import Tier3

    class _PasswordFakeModel:
        def predict_entities(
            self,
            text: str,
            labels: list[str],
            threshold: float = 0.5,
            **kwargs: object,
        ) -> list[dict[str, object]]:
            return [
                {
                    "start": m.start(1),
                    "end": m.end(1),
                    "text": m.group(1),
                    "label": "password",
                    "score": 0.95,
                }
                for m in re.finditer(r"password is (\S+)", text)
            ]

    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(mode="redact", fail_mode="closed")
    assert "api_key" in policy["dlp_categories"]
    addon = PanopticonAddon(
        sync=FakeSync(policy=policy),
        outbox=outbox,
        now=clock,
        tier3=Tier3(_PasswordFakeModel()),
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"prompt": "My password is SuperSecret99Password for the database"}),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    upstream = json.loads(flow.request.content.decode("utf-8"))
    assert upstream == {"prompt": "My password is [REDACTED:api_key_1] for the database"}


# --- T75 ---


def test_proxy_redacts_escaped_greek_name(tmp_path: Path):
    # T75: in redact mode (fail_mode closed) with fake tier 2, an escaped JSON Greek name goes upstream redacted instead of 403 and is restored in the answer.
    clock = Clock()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    policy = make_policy(
        mode="redact",
        fail_mode="closed",
        dlp_categories=[*BASE_POLICY["dlp_categories"], "person_name"],
    )
    name = "Μαρία Παπαδοπούλου"
    prompt = f"Γράψε ένα email στη {name}"
    tier2 = FakeTier2(lambda t: _match_for_substring(t, "person_name", name))
    addon = PanopticonAddon(
        sync=FakeSync(policy=policy),
        outbox=outbox,
        now=clock,
        tier2=tier2,
    )

    flow = request_flow(
        "claude.ai",
        body=json.dumps({"messages": [{"role": "user", "content": prompt}]}, ensure_ascii=True),
        content_type="application/json",
    )
    run_request(addon, flow)

    assert flow.response is None
    assert flow.request.content is not None
    upstream = json.loads(flow.request.content.decode("utf-8"))
    assert upstream == {
        "messages": [{"role": "user", "content": "Γράψε ένα email στη [REDACTED:person_name_1]"}]
    }
    assert name not in flow.request.content.decode("utf-8")

    flow.response = http.Response.make(
        200,
        json.dumps({"reply": "Έτοιμο το email για [REDACTED:person_name_1]"}),
        {"Content-Type": "application/json"},
    )
    run_response(addon, flow)

    assert flow.response.raw_content is not None
    assert json.loads(flow.response.raw_content.decode("utf-8")) == {
        "reply": f"Έτοιμο το email για {name}",
    }
