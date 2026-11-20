"""T5: server synchronization (panopticon_agent/sync.py).

The tests follow the T5 card in docs/TASKS.md, one test per row of its test list.
Decisions they rely on (docs/DECISIONS.md): A10, A28, A31, A33-A38, and B20.

Every test uses a fake transport (no real network), a fake clock, a state file
under pytest's tmp_path, and a real EventQueue. Request bodies sent by Sync are
validated against contract/schemas/ with jsonschema, and canned server answers
come from contract/examples/.
"""
import inspect
import json
import logging
import platform
import shlex
import shutil
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[2]

# contract/ is outside the package; add it to sys.path to load the schema validator
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

from panopticon_agent.events import ai_access_event  # noqa: E402
from panopticon_agent.outbox import BatchRejected, EventQueue  # noqa: E402
from panopticon_agent.sync import (  # noqa: E402
    AGENT_VERSION,
    HEARTBEAT_DEFAULT,
    HTTP_TIMEOUT,
    REGISTER_RETRY,
    SERVER_URL_DEFAULT,
    SendFailed,
    Sync,
    http_transport,
    make_opener,
    os_name,
)

REGISTER_REQ_VALIDATOR = validator_for("register-request.schema.json")
HEARTBEAT_REQ_VALIDATOR = validator_for("heartbeat.schema.json", "/$defs/request")

EXAMPLES = REPO / "contract/examples"
REGISTER_REQUEST = json.loads((EXAMPLES / "register-request.agent.json").read_text())
REGISTER_RESPONSE = json.loads((EXAMPLES / "register-response.json").read_text())
HEARTBEAT_RESPONSE = json.loads((EXAMPLES / "heartbeat-response.json").read_text())
POLICY_EFFECTIVE = json.loads((EXAMPLES / "policy-effective.json").read_text())
EVENTS_BATCH_RESPONSE = json.loads((EXAMPLES / "events-batch-response.json").read_text())

AGENT_ID = REGISTER_RESPONSE["agent_id"]
TOKEN = REGISTER_RESPONSE["token"]
HASH_KEY = REGISTER_RESPONSE["hash_key"]
POLICY_VERSION = REGISTER_RESPONSE["policy_version"]


class Clock:
    """Fake wall clock for Sync(now=clock) and EventQueue(now=clock)."""

    def __init__(self, t: float = 0.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


@dataclass
class Call:
    """One recorded HTTP request passed to the fake transport."""

    method: str
    url: str
    body: Any
    token: str | None


class FakeTransport:
    """Records (method, url, body, token) and answers from scripted responses or contract defaults."""

    def __init__(self) -> None:
        self.calls: list[Call] = []
        self.routes: dict[tuple[str, str], list[ Any ]] = {}

    def on(self, method: str, path_suffix: str, *answers: Any) -> None:
        """Queue one or more (status, body) pairs or Exception instances for (method, path_suffix)."""
        key = (method, path_suffix)
        self.routes.setdefault(key, []).extend(answers)

    def __call__(
        self, method: str, url: str, body: dict | None, token: str | None
    ) -> tuple[int, Any]:
        self.calls.append(Call(method, url, body, token))
        for (route_method, suffix), queue in self.routes.items():
            if method == route_method and url.endswith(suffix) and queue:
                ans = queue.pop(0)
                if isinstance(ans, BaseException):
                    raise ans
                if isinstance(ans, type) and issubclass(ans, BaseException):
                    raise ans()
                return ans

        # Default contract-valid responses when a test doesn't override a route
        if method == "POST" and url.endswith("/api/agents/register"):
            return 201, dict(REGISTER_RESPONSE)
        if method == "POST" and url.endswith("/heartbeat"):
            return 200, dict(HEARTBEAT_RESPONSE)
        if method == "GET" and url.endswith("/policy"):
            return 200, dict(POLICY_EFFECTIVE)
        if method == "POST" and url.endswith("/api/events"):
            return 200, dict(EVENTS_BATCH_RESPONSE)
        raise AssertionError(f"unexpected request: {method} {url}")


def write_state(
    state_path: Path,
    *,
    agent_id: str = AGENT_ID,
    token: str = TOKEN,
    hash_key: str = HASH_KEY,
    policy_version: int = POLICY_VERSION,
    policy: dict | None = POLICY_EFFECTIVE,
) -> None:
    """Seed a state.json file as if the agent had already registered."""
    state_path.write_text(
        json.dumps(
            {
                "agent_id": agent_id,
                "token": token,
                "hash_key": hash_key,
                "policy_version": policy_version,
                "policy": policy,
            }
        )
    )


def make_event() -> dict:
    """Build a valid contract ai_access event."""
    return ai_access_event(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        ai_tool="ChatGPT",
        domain="chatgpt.com",
        action_taken="logged",
    )


def make_sync(
    tmp_path: Path,
    *,
    transport: FakeTransport | None = None,
    clock: Clock | None = None,
    outbox: EventQueue | None = None,
    identity: dict | None = REGISTER_REQUEST,
    health=lambda: ("ok", None),
) -> tuple[Sync, FakeTransport, Clock, EventQueue, Path]:
    """Create a Sync wired to tmp_path, FakeTransport, Clock, and EventQueue."""
    clock = clock or Clock(0.0)
    transport = transport or FakeTransport()
    outbox = outbox or EventQueue(tmp_path / "outbox.db", now=clock)
    state_path = tmp_path / "state.json"
    # T36 (A123 / B25): existing tests drive scheduling via Clock; pass monotonic=clock once Sync accepts it.
    extra: dict[str, Any] = {}
    if "monotonic" in inspect.signature(Sync.__init__).parameters:
        extra["monotonic"] = clock
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=clock,
        identity=identity,
        health=health,
        **extra,
    )
    return sync, transport, clock, outbox, state_path


# --- registration and state file ---

def test_first_tick_registers_and_saves_state(tmp_path: Path):
    # With no state file, tick() posts to /api/agents/register, saves state.json, and sets sync.agent_id
    sync, transport, _, _, state_path = make_sync(tmp_path)
    sync.tick()

    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    assert len(reg_calls) == 1
    assert reg_calls[0].method == "POST"
    assert sync.agent_id == AGENT_ID
    assert sync.hash_key == HASH_KEY

    saved = json.loads(state_path.read_text())
    assert saved["agent_id"] == AGENT_ID
    assert saved["token"] == TOKEN
    assert saved["hash_key"] == HASH_KEY


def test_register_body_follows_contract(tmp_path: Path):
    # Register request body validates against register-request.schema.json with kind=="agent" and no token
    identity = {
        "kind": "agent",
        "hostname": "FIN-LAPTOP-07",
        "os": "windows",
        "os_version": "11 23H2",
        "agent_version": AGENT_VERSION,
        "os_user": "mpapadopoulou",
    }
    sync, transport, _, _, _ = make_sync(tmp_path, identity=identity)
    sync.tick()

    reg_call = next(c for c in transport.calls if c.url.endswith("/api/agents/register"))
    errors = [e.message for e in REGISTER_REQ_VALIDATOR.iter_errors(reg_call.body)]
    assert errors == []
    assert reg_call.body["kind"] == "agent"
    assert reg_call.token is None


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file permissions")
def test_state_file_is_private(tmp_path: Path):
    # A33: state.json is written with mode 0600 so other local users cannot read the bearer token
    sync, _, _, _, state_path = make_sync(tmp_path)
    sync.tick()
    assert (state_path.stat().st_mode & 0o777) == 0o600


def test_existing_state_skips_register(tmp_path: Path):
    # When state.json already exists at startup, the first tick sends a heartbeat without registering
    write_state(tmp_path / "state.json")
    sync, transport, _, _, _ = make_sync(tmp_path)
    sync.tick()

    assert [c for c in transport.calls if c.url.endswith("/api/agents/register")] == []
    hb_calls = [c for c in transport.calls if c.url.endswith(f"/api/agents/{AGENT_ID}/heartbeat")]
    assert len(hb_calls) == 1


def test_register_failure_retries_after_30s(tmp_path: Path):
    # After a failed register at t=0, Sync waits REGISTER_RETRY (30s) before trying again
    assert REGISTER_RETRY == 30.0
    transport = FakeTransport()
    transport.on(
        "POST",
        "/api/agents/register",
        ConnectionError("server down"),
        (201, dict(REGISTER_RESPONSE)),
    )
    sync, _, clock, _, state_path = make_sync(tmp_path, transport=transport)

    sync.tick()
    assert not state_path.exists()
    assert sync.agent_id is None
    assert len([c for c in transport.calls if c.url.endswith("/api/agents/register")]) == 1

    clock.t = 29.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/api/agents/register")]) == 1
    assert not state_path.exists()

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/api/agents/register")]) == 2
    assert state_path.exists()
    assert sync.agent_id == AGENT_ID


def test_register_bad_answer_is_not_saved(tmp_path: Path):
    # Neither a 201 with an invalid hash_key nor a 400 response is saved to state.json
    bad_201 = dict(REGISTER_RESPONSE, hash_key="deadbeef")
    transport = FakeTransport()
    transport.on(
        "POST",
        "/api/agents/register",
        (201, bad_201),
        (400, {"error": "bad request"}),
    )
    sync, _, clock, _, state_path = make_sync(tmp_path, transport=transport)

    sync.tick()
    assert not state_path.exists()
    assert sync.agent_id is None

    clock.t = 30.0
    sync.tick()
    assert not state_path.exists()
    assert sync.agent_id is None


# --- heartbeat ---

def test_heartbeat_every_30s_by_default(tmp_path: Path):
    # Heartbeats fire at t=0 and t=30 by default (HEARTBEAT_DEFAULT = 30), not at t=29
    assert HEARTBEAT_DEFAULT == 30
    sync, transport, clock, _, _ = make_sync(tmp_path)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 29.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 2


def test_heartbeat_uses_policy_interval(tmp_path: Path):
    # When the cached policy sets heartbeat_seconds=60, heartbeats are sent 60s apart
    slow_policy = dict(POLICY_EFFECTIVE, heartbeat_seconds=60)
    write_state(tmp_path / "state.json", policy=slow_policy)
    sync, transport, clock, _, _ = make_sync(tmp_path)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 59.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 2


def test_heartbeat_body_and_token(tmp_path: Path):
    # Heartbeat sends the bearer token and a schema-valid body with status, detail, and queue_depth
    write_state(tmp_path / "state.json")
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    outbox.put(make_event())
    outbox.put(make_event())

    sync, transport, _, _, _ = make_sync(
        tmp_path,
        clock=clock,
        outbox=outbox,
        health=lambda: ("degraded", "proxy down"),
    )
    sync.tick()

    hb = next(c for c in transport.calls if c.url.endswith("/heartbeat"))
    assert hb.method == "POST"
    assert hb.url == f"{SERVER_URL_DEFAULT}/api/agents/{AGENT_ID}/heartbeat"
    assert hb.token == TOKEN
    errors = [e.message for e in HEARTBEAT_REQ_VALIDATOR.iter_errors(hb.body)]
    assert errors == []
    assert hb.body["queue_depth"] == 2
    assert hb.body["status"] == "degraded"
    assert hb.body["detail"] == "proxy down"


# --- policy pull and validation ---

def test_newer_policy_version_fetches_policy(tmp_path: Path):
    # When heartbeat reports policy_version 5 > cached 4, Sync GETs /policy and updates state
    write_state(tmp_path / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)
    new_policy = dict(POLICY_EFFECTIVE, policy_version=5, mode="block")
    transport = FakeTransport()
    transport.on("POST", "/heartbeat", (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}))
    transport.on("GET", "/policy", (200, new_policy))

    sync, _, _, _, state_path = make_sync(tmp_path, transport=transport)
    sync.tick()

    get_calls = [c for c in transport.calls if c.method == "GET"]
    assert len(get_calls) == 1
    assert get_calls[0].url == f"{SERVER_URL_DEFAULT}/api/agents/{AGENT_ID}/policy"
    assert get_calls[0].token == TOKEN
    assert sync.policy == new_policy
    saved = json.loads(state_path.read_text())
    assert saved["policy"] == new_policy
    assert saved["policy_version"] == 5


def test_same_policy_version_does_not_fetch(tmp_path: Path):
    # When heartbeat reports the same policy_version (4) and a cached policy exists, Sync makes no GET
    write_state(tmp_path / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)
    transport = FakeTransport()
    transport.on("POST", "/heartbeat", (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}))

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    sync.tick()

    assert [c for c in transport.calls if c.method == "GET"] == []


def test_invalid_policy_keeps_old(tmp_path: Path, caplog: pytest.LogCaptureFixture):
    # A37: a policy missing required keys (e.g. ai_tool_domains) is rejected with a WARNING and the old one kept
    write_state(tmp_path / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)
    broken_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    del broken_policy["ai_tool_domains"]

    transport = FakeTransport()
    transport.on("POST", "/heartbeat", (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}))
    transport.on("GET", "/policy", (200, broken_policy))

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    with caplog.at_level(logging.WARNING):
        sync.tick()

    assert sync.policy == POLICY_EFFECTIVE
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings


def test_policy_survives_restart(tmp_path: Path):
    # A fetched policy is saved in state.json and loaded on the next Sync startup without any request
    sync, transport, clock, outbox, state_path = make_sync(tmp_path)
    sync.tick()
    assert sync.policy == POLICY_EFFECTIVE

    before = len(transport.calls)
    restarted = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=clock,
    )
    assert restarted.policy == POLICY_EFFECTIVE
    assert len(transport.calls) == before


def test_401_on_heartbeat_registers_again(tmp_path: Path):
    # A36: a 401 on heartbeat drops the token and re-registers on the next tick, keeping agent_id
    write_state(tmp_path / "state.json", token="stk_old_token_000000000000000000000000")
    new_token = "stk_new_token_111111111111111111111111"
    transport = FakeTransport()
    transport.on("POST", "/heartbeat", (401, {"error": "invalid token"}))
    transport.on("POST", "/api/agents/register", (201, dict(REGISTER_RESPONSE, token=new_token)))

    sync, _, clock, _, state_path = make_sync(tmp_path, transport=transport)
    sync.tick()

    clock.t = 30.0
    sync.tick()

    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    assert len(reg_calls) == 1
    assert sync.agent_id == AGENT_ID
    saved = json.loads(state_path.read_text())
    assert saved["token"] == new_token
    assert saved["agent_id"] == AGENT_ID


# --- send(batch) and outbox integration ---

def test_send_posts_batch_with_token(tmp_path: Path):
    # send(batch) posts the batch list to /api/events with the bearer token and returns the parsed 200 body
    write_state(tmp_path / "state.json")
    sync, transport, _, _, _ = make_sync(tmp_path)
    batch = [make_event(), make_event()]

    result = sync.send(batch)
    assert result == EVENTS_BATCH_RESPONSE
    assert len(transport.calls) == 1
    call = transport.calls[0]
    assert call.method == "POST"
    assert call.url == f"{SERVER_URL_DEFAULT}/api/events"
    assert call.token == TOKEN
    assert call.body == batch


def test_send_400_raises_batch_rejected(tmp_path: Path):
    # A 400 on /api/events raises BatchRejected so the outbox drops the malformed batch (A31)
    write_state(tmp_path / "state.json")
    transport = FakeTransport()
    transport.on("POST", "/api/events", (400, {"error": "invalid event schema"}))
    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)

    with pytest.raises(BatchRejected):
        sync.send([make_event()])


def test_send_retryable_answers_raise_send_failed(tmp_path: Path):
    # 401, 429, 500, 503, and ConnectionError all raise SendFailed so the outbox retains the batch
    answers = [
        (429, {"error": "rate limit"}),
        (500, {"error": "internal"}),
        (503, {"error": "unavailable"}),
        ConnectionError("connection reset"),
        (401, {"error": "unauthorized"}),
    ]
    for ans in answers:
        write_state(tmp_path / "state.json")
        transport = FakeTransport()
        transport.on("POST", "/api/events", ans)
        sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
        with pytest.raises(SendFailed):
            sync.send([make_event()])
        assert len(transport.calls) == 1


def test_send_malformed_ok_raises_send_failed(tmp_path: Path):
    # B20: a 200 answer that does not match the events-batch response contract raises SendFailed
    write_state(tmp_path / "state.json")
    malformed_bodies = [
        None,
        [],
        {},
        {"accepted": 1, "duplicates": 0, "rejected": None},
        {"accepted": 1, "duplicates": 0, "rejected": ["x"]},
    ]
    for bad_body in malformed_bodies:
        transport = FakeTransport()
        transport.on("POST", "/api/events", (200, bad_body))
        sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
        with pytest.raises(SendFailed):
            sync.send([make_event()])


def test_malformed_ok_keeps_events_in_outbox(tmp_path: Path):
    # B20 end-to-end: when /api/events returns 200 {}, SendFailed keeps the event in the outbox
    write_state(tmp_path / "state.json")
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    outbox.put(make_event())

    transport = FakeTransport()
    transport.on("POST", "/api/events", (200, {}))
    sync, _, _, _, _ = make_sync(tmp_path, transport=transport, clock=clock, outbox=outbox)

    clock.t = 5.0
    sync.tick()
    assert outbox.pending_count() == 1


def test_send_before_register_raises_without_request(tmp_path: Path):
    # Calling send() before the agent has registered raises SendFailed without calling transport
    sync, transport, _, _, _ = make_sync(tmp_path)
    with pytest.raises(SendFailed):
        sync.send([make_event()])
    assert transport.calls == []


def test_tick_flushes_outbox(tmp_path: Path):
    # tick() flushes a due event from the outbox via self.send and removes it on 200 OK
    write_state(tmp_path / "state.json")
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    event = make_event()
    outbox.put(event)

    sync, transport, _, _, _ = make_sync(tmp_path, clock=clock, outbox=outbox)
    clock.t = 5.0
    sync.tick()

    event_calls = [c for c in transport.calls if c.url.endswith("/api/events")]
    assert len(event_calls) == 1
    assert event_calls[0].body == [event]
    assert outbox.pending_count() == 0


# --- privacy, proxy bypass, and OS mapping ---

def test_token_and_bodies_never_logged(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # Neither the bearer token, hash_key, nor any response/exception SECRET text appears in logs
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    outbox.put(make_event())

    transport = FakeTransport()
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE)),
        (201, dict(REGISTER_RESPONSE)),
    )
    transport.on(
        "POST",
        "/heartbeat",
        (401, {"error": "SECRET_HB"}),
        (200, dict(HEARTBEAT_RESPONSE)),
    )
    transport.on(
        "POST",
        "/api/events",
        ConnectionError("http://localhost:3000/api/events?secret=SECRET_ERR"),
    )

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport, clock=clock, outbox=outbox)
    with caplog.at_level(logging.DEBUG):
        clock.t = 0.0
        sync.tick()  # registers, then heartbeat gets 401
        clock.t = 30.0
        sync.tick()  # re-registers, heartbeat 200, send raises ConnectionError("...SECRET...")

    for record in caplog.records:
        msg = record.getMessage()
        assert TOKEN not in msg
        assert HASH_KEY not in msg
        assert "SECRET" not in msg


def test_opener_ignores_proxy_settings(monkeypatch: pytest.MonkeyPatch):
    # A38: make_opener() installs ProxyHandler({}) so HTTPS_PROXY/HTTP_PROXY are ignored
    assert HTTP_TIMEOUT == 10.0
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:8899")
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:8899")

    opener = make_opener()
    non_empty_proxy_handlers = [
        h
        for h in opener.handlers
        if isinstance(h, urllib.request.ProxyHandler) and h.proxies
    ]
    assert non_empty_proxy_handlers == []


def test_os_name_mapping():
    # platform.system() names map to the contract's os enum values
    assert os_name("Darwin") == "macos"
    assert os_name("Windows") == "windows"
    assert os_name("Linux") == "linux"


# --- Follow-up in T5: never follow redirects (decision A39) ---

def test_opener_does_not_follow_redirects():
    # A39: every HTTPRedirectHandler in make_opener() returns None from redirect_request so 3xx is not followed
    opener = make_opener()
    redirect_handlers = [
        h for h in opener.handlers if isinstance(h, urllib.request.HTTPRedirectHandler)
    ]
    assert redirect_handlers
    req = urllib.request.Request(f"{SERVER_URL_DEFAULT}/api/events", method="POST")
    for handler in redirect_handlers:
        assert (
            handler.redirect_request(
                req, None, 302, "Found", {}, "http://other.example/"
            )
            is None
        )


def test_send_redirect_raises_send_failed(tmp_path: Path):
    # A39: 301, 302, 307, 308 raise SendFailed and keep the token (next tick does not re-register)
    write_state(tmp_path / "state.json")
    transport = FakeTransport()
    for code in (301, 302, 307, 308):
        transport.on("POST", "/api/events", (code, None))
    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)

    for _ in (301, 302, 307, 308):
        with pytest.raises(SendFailed):
            sync.send([make_event()])

    sync.tick()
    assert [c for c in transport.calls if c.url.endswith("/api/agents/register")] == []


# --- Fix round for T5: validate server/state values and 401 retry delay (decision A40) ---

def test_policy_with_bad_values_keeps_old(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # A40: a v5 policy with any invalid field type/range/enum is rejected with a WARNING and v4 stays
    bad_mutations: list[tuple[str, Any]] = [
        ("heartbeat_seconds", 10**400),
        ("heartbeat_seconds", 10),
        ("heartbeat_seconds", 301),
        ("heartbeat_seconds", "60"),
        ("heartbeat_seconds", True),
        ("mode", "unknown"),
        ("fail_mode", "maybe"),
        ("ai_tool_domains", None),
        ("ai_tool_domains", {"ChatGPT": []}),
        ("ai_tool_domains", {"ChatGPT": "chatgpt.com"}),
        ("blocked_ai_tools", None),
        ("allowed_ai_tools", "ChatGPT"),
        ("dlp_categories", None),
        ("coach_message", None),
        ("policy_version", 0),
        ("policy_version", True),
    ]
    for i, (field, bad_value) in enumerate(bad_mutations):
        case_dir = tmp_path / f"case_{i}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        bad_policy = dict(POLICY_EFFECTIVE, policy_version=5)
        bad_policy[field] = bad_value

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, bad_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            sync.tick()

        assert sync.policy == POLICY_EFFECTIVE, f"accepted bad {field}={bad_value!r}"
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert warnings, f"missing warning for {field}={bad_value!r}"


def test_register_answer_with_bad_values_is_not_saved(tmp_path: Path):
    # A40: 201 register answers with non-UUID agent_id, policy_version 0, or short token are rejected
    bad_answers = [
        dict(REGISTER_RESPONSE, agent_id="../other"),
        dict(REGISTER_RESPONSE, policy_version=0),
        dict(REGISTER_RESPONSE, token="s" * 31),
    ]
    for i, bad_body in enumerate(bad_answers):
        case_dir = tmp_path / f"reg_{i}"
        case_dir.mkdir()
        transport = FakeTransport()
        transport.on("POST", "/api/agents/register", (201, bad_body))

        sync, _, _, _, state_path = make_sync(case_dir, transport=transport)
        sync.tick()

        assert not state_path.exists()
        assert sync.agent_id is None


def test_bad_state_file_means_register_again(tmp_path: Path):
    # A40: a state file with invalid token, hash_key, agent_id, or policy_version is ignored and triggers register
    bad_overrides = [
        {"token": ""},
        {"hash_key": "not-hex"},
        {"agent_id": "../other"},
        {"policy_version": 0},
    ]
    for i, override in enumerate(bad_overrides):
        case_dir = tmp_path / f"state_{i}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", **override)

        sync, transport, _, _, _ = make_sync(case_dir)
        sync.tick()

        reg_calls = [
            c for c in transport.calls if c.url.endswith("/api/agents/register")
        ]
        assert len(reg_calls) == 1, f"did not re-register for {override!r}"


def test_reregister_after_401_waits_30s(tmp_path: Path):
    # A40: when heartbeat always returns 401, ticking every second from t=0..120 registers only at 0, 30, 60, 90, 120
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        *[(401, {"error": "unauthorized"}) for _ in range(130)],
    )
    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    reg_times: list[float] = []
    seen_regs = 0
    for sec in range(0, 121):
        clock.t = float(sec)
        sync.tick()
        total_regs = len(
            [c for c in transport.calls if c.url.endswith("/api/agents/register")]
        )
        if total_regs > seen_regs:
            reg_times.extend([clock.t] * (total_regs - seen_regs))
            seen_regs = total_regs

    assert reg_times == [0.0, 30.0, 60.0, 90.0, 120.0]


def test_policy_interval_applies_from_first_pull(tmp_path: Path):
    # A40: next heartbeat is scheduled after the first policy pull so heartbeat_seconds=60 applies immediately
    transport = FakeTransport()
    transport.on(
        "GET",
        "/policy",
        (200, dict(POLICY_EFFECTIVE, heartbeat_seconds=60)),
    )
    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 2


# --- D3 enrollment code (contract, Mon 16 Nov) ---

def test_register_sends_enroll_code_when_set(tmp_path: Path):
    sync, transport, clock, outbox, state_path = make_sync(tmp_path)
    sync = Sync(server_url=SERVER_URL_DEFAULT, state_path=state_path, outbox=outbox,
                transport=transport, now=clock, identity=REGISTER_REQUEST, enroll_code="demo-enroll-code")
    sync.tick()
    reg = next(c for c in transport.calls if c.url.endswith("/api/agents/register"))
    assert reg.body["enroll_code"] == "demo-enroll-code"
    assert [e.message for e in REGISTER_REQ_VALIDATOR.iter_errors(reg.body)] == []


def test_register_without_enroll_code_leaves_it_out(tmp_path: Path):
    sync, transport, _, _, _ = make_sync(tmp_path)
    sync.tick()
    reg = next(c for c in transport.calls if c.url.endswith("/api/agents/register"))
    assert "enroll_code" not in reg.body


def test_enroll_code_never_logged(tmp_path: Path, caplog):
    transport = FakeTransport()
    transport.on("POST", "/api/agents/register", (401, {"error": "enrollment code missing or wrong"}))
    sync, _, clock, outbox, state_path = make_sync(tmp_path, transport=transport)
    sync = Sync(server_url=SERVER_URL_DEFAULT, state_path=state_path, outbox=outbox,
                transport=transport, now=clock, identity=REGISTER_REQUEST, enroll_code="demo-enroll-code")
    with caplog.at_level("DEBUG"):
        sync.tick()
    assert "demo-enroll-code" not in caplog.text


def test_empty_enroll_code_counts_as_unset(tmp_path: Path):
    # A108: empty enroll_code="" counts as unset, omits "enroll_code", and validates against the register schema.
    _, transport, clock, outbox, state_path = make_sync(tmp_path)
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=clock,
        identity=REGISTER_REQUEST,
        enroll_code="",
    )
    sync.tick()
    reg = next(c for c in transport.calls if c.url.endswith("/api/agents/register"))
    assert "enroll_code" not in reg.body
    assert [e.message for e in REGISTER_REQ_VALIDATOR.iter_errors(reg.body)] == []


def test_enroll_code_not_in_state_file(tmp_path: Path):
    # A108: when register succeeds with an enrollment code, state.json does not contain that code.
    _, transport, clock, outbox, state_path = make_sync(tmp_path)
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=clock,
        identity=REGISTER_REQUEST,
        enroll_code="demo-enroll-code",
    )
    sync.tick()
    assert sync.agent_id == AGENT_ID
    assert state_path.exists()
    assert "demo-enroll-code" not in state_path.read_text(encoding="utf-8")


# --- T24: allowed_mcp_servers policy validation (A95) ---


def test_policy_with_bad_allowed_list_refused(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # A95 / T24: allowed_mcp_servers must be null, missing, or a list of strings; "x" and [1] are refused.
    for i, bad_value in enumerate(["x", [1]]):
        case_dir = tmp_path / f"bad_{i}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        bad_policy = dict(POLICY_EFFECTIVE, policy_version=5, allowed_mcp_servers=bad_value)

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, bad_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            sync.tick()

        assert sync.policy == POLICY_EFFECTIVE, f"accepted bad allowed_mcp_servers={bad_value!r}"
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert warnings, f"missing warning for allowed_mcp_servers={bad_value!r}"

    good_variants: list[tuple[str, Any]] = [
        ("null", None),
        ("missing", ...),
        ("list", ["a"]),
    ]
    for label, value in good_variants:
        case_dir = tmp_path / f"good_{label}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        good_policy = dict(POLICY_EFFECTIVE, policy_version=5)
        if value is ...:
            good_policy.pop("allowed_mcp_servers", None)
        else:
            good_policy["allowed_mcp_servers"] = value

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, good_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        sync.tick()

        assert sync.policy == good_policy, f"rejected valid allowed_mcp_servers ({label})"


# --- T36: monotonic scheduling, approved_alternative sanitization, and B27/B30 coverage ---


def test_heartbeat_not_paused_by_wall_clock_step_back(tmp_path: Path):
    # A123 / B25: stepping the wall clock back 1h while monotonic clock moves 31s still sends the next heartbeat
    wall = Clock(1_700_000_000.0)
    mono = Clock(0.0)
    state_path = tmp_path / "state.json"
    write_state(state_path)
    outbox = EventQueue(tmp_path / "outbox.db", now=wall)
    transport = FakeTransport()
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=wall,
        monotonic=mono,
        identity=REGISTER_REQUEST,
    )

    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1

    wall.t -= 3600.0
    mono.t = 31.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 2


def test_sent_at_still_wall_clock(tmp_path: Path):
    # A123 / B25: even when scheduling uses the monotonic clock, heartbeat sent_at still uses the wall clock
    wall = Clock(1_700_000_000.0)
    mono = Clock(0.0)
    state_path = tmp_path / "state.json"
    write_state(state_path)
    outbox = EventQueue(tmp_path / "outbox.db", now=wall)
    transport = FakeTransport()
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=wall,
        monotonic=mono,
        identity=REGISTER_REQUEST,
    )

    sync.tick()
    wall.t -= 3600.0
    mono.t = 31.0
    sync.tick()

    hb_calls = [c for c in transport.calls if c.url.endswith("/heartbeat")]
    assert len(hb_calls) == 2
    assert hb_calls[1].body["sent_at"] == time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(wall.t))


def test_bad_approved_alternative_becomes_null(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # A123 / B29: a non-string/non-null approved_alternative is coerced to None with one warning while the policy is used
    state_path = tmp_path / "state.json"
    write_state(state_path, policy_version=4, policy=POLICY_EFFECTIVE)
    bad_alt_policy = dict(POLICY_EFFECTIVE, policy_version=5, approved_alternative=5)

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
    )
    transport.on("GET", "/policy", (200, bad_alt_policy))

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    with caplog.at_level(logging.WARNING):
        sync.tick()

    expected = dict(POLICY_EFFECTIVE, policy_version=5, approved_alternative=None)
    assert sync.policy == expected
    assert sync.policy["approved_alternative"] is None
    assert json.loads(state_path.read_text())["policy"] == expected
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1


def test_default_identity_fields(tmp_path: Path):
    # B27: without an explicit identity, Sync builds _default_identity() matching register-request.schema.json
    clock = Clock(0.0)
    transport = FakeTransport()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=tmp_path / "state.json",
        outbox=outbox,
        transport=transport,
        now=clock,
    )
    sync.tick()

    reg = next(c for c in transport.calls if c.url.endswith("/api/agents/register"))
    assert [e.message for e in REGISTER_REQ_VALIDATOR.iter_errors(reg.body)] == []
    assert set(reg.body.keys()) == {
        "kind",
        "hostname",
        "os",
        "os_version",
        "agent_version",
        "os_user",
    }
    assert reg.body["kind"] == "agent"
    assert reg.body["agent_version"] == AGENT_VERSION


def test_os_name_unknown_raises():
    # B27: os_name() raises ValueError for an unsupported OS name
    with pytest.raises(ValueError):
        os_name("FreeBSD")
    with pytest.raises(ValueError):
        os_name("")


def test_401_on_policy_get_reregisters(tmp_path: Path):
    # B27 / A36 / A40: a 401 on GET /policy drops the token and re-registers after REGISTER_RETRY (30s)
    write_state(
        tmp_path / "state.json",
        token="stk_old_token_000000000000000000000000",
        policy_version=4,
        policy=POLICY_EFFECTIVE,
    )
    new_token = "stk_new_token_111111111111111111111111"
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
    )
    transport.on(
        "GET",
        "/policy",
        (401, {"error": "invalid token"}),
        (200, v5_policy),
    )
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE, token=new_token)),
    )

    sync, _, clock, _, state_path = make_sync(tmp_path, transport=transport)
    clock.t = 0.0
    sync.tick()

    clock.t = 29.0
    sync.tick()
    assert [c for c in transport.calls if c.url.endswith("/api/agents/register")] == []

    clock.t = 30.0
    sync.tick()
    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    assert len(reg_calls) == 1
    assert sync.agent_id == AGENT_ID
    assert sync.policy == v5_policy
    saved = json.loads(state_path.read_text())
    assert saved["token"] == new_token


def test_401_on_events_reregisters(tmp_path: Path):
    # B27 / A36 / A40: a 401 on POST /api/events drops the token, keeps the event, and re-registers after 30s
    write_state(tmp_path / "state.json", token="stk_old_token_000000000000000000000000")
    clock = Clock(0.0)
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    outbox.put(make_event())

    new_token = "stk_new_token_111111111111111111111111"
    transport = FakeTransport()
    transport.on(
        "POST",
        "/api/events",
        (401, {"error": "invalid token"}),
        (200, dict(EVENTS_BATCH_RESPONSE)),
    )
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE, token=new_token)),
    )

    sync, _, _, _, state_path = make_sync(tmp_path, transport=transport, clock=clock, outbox=outbox)
    clock.t = 5.0
    sync.tick()
    assert outbox.pending_count() == 1

    clock.t = 34.0
    sync.tick()
    assert [c for c in transport.calls if c.url.endswith("/api/agents/register")] == []

    clock.t = 35.0
    sync.tick()
    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    assert len(reg_calls) == 1
    assert json.loads(state_path.read_text())["token"] == new_token
    event_calls = [c for c in transport.calls if c.url.endswith("/api/events")]
    assert event_calls[-1].token == new_token
    assert outbox.pending_count() == 0


def test_corrupt_state_file_starts_fresh(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # B27: a corrupt non-JSON state.json logs a WARNING without contents and registers fresh
    state_path = tmp_path / "state.json"
    state_path.write_text("{not valid json", encoding="utf-8")

    with caplog.at_level(logging.WARNING):
        sync, transport, _, _, _ = make_sync(tmp_path)

    assert sync.agent_id is None
    assert sync.policy is None
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings
    assert all("{not valid json" not in r.getMessage() for r in caplog.records)

    sync.tick()
    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    assert len(reg_calls) == 1
    assert sync.agent_id == AGENT_ID
    assert json.loads(state_path.read_text())["agent_id"] == AGENT_ID


def test_invalid_cached_policy_dropped_and_repulled(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # B30 / A40: valid credentials with an invalid cached policy drop the policy and pull a fresh one on first heartbeat
    state_path = tmp_path / "state.json"
    bad_cached_policy = dict(POLICY_EFFECTIVE, mode="broken")
    write_state(state_path, policy_version=4, policy=bad_cached_policy)

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}),
    )
    transport.on("GET", "/policy", (200, dict(POLICY_EFFECTIVE)))

    with caplog.at_level(logging.WARNING):
        sync, _, _, _, _ = make_sync(tmp_path, transport=transport)

    assert sync.agent_id == AGENT_ID
    assert sync.policy is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)

    sync.tick()
    assert [c for c in transport.calls if c.url.endswith("/api/agents/register")] == []
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1
    assert len([c for c in transport.calls if c.method == "GET"]) == 1
    assert sync.policy == POLICY_EFFECTIVE
    assert json.loads(state_path.read_text())["policy"] == POLICY_EFFECTIVE


# --- T41 ---


def test_lower_announced_version_is_pulled(tmp_path: Path):
    # B24 / A129: when cached policy is v5 and heartbeat announces v1, Sync pulls and saves v1.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    v1_policy = dict(POLICY_EFFECTIVE, policy_version=1, mode="block")
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 1, "server_time": "2026-11-16T10:00:00Z"}),
    )
    transport.on("GET", "/policy", (200, v1_policy))

    sync, _, _, _, state_path = make_sync(tmp_path, transport=transport)
    sync.tick()

    get_calls = [c for c in transport.calls if c.method == "GET"]
    assert len(get_calls) == 1
    assert get_calls[0].url == f"{SERVER_URL_DEFAULT}/api/agents/{AGENT_ID}/policy"
    assert sync.policy == v1_policy
    saved = json.loads(state_path.read_text())
    assert saved["policy"] == v1_policy
    assert saved["policy_version"] == 1


def test_same_version_not_pulled(tmp_path: Path):
    # B24 / A129: when cached policy is v5 and heartbeat announces v5, Sync does not pull.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
    )

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    sync.tick()

    assert [c for c in transport.calls if c.method == "GET"] == []
    assert sync.policy == v5_policy


def test_pull_returning_other_version_not_repeated(tmp_path: Path):
    # B24 / A129: a pull for announced v6 that returns v5 is not repeated for 6, but pulls when 7 is announced.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    v7_policy = dict(POLICY_EFFECTIVE, policy_version=7)
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:30Z"}),
        (200, {"policy_version": 7, "server_time": "2026-11-16T10:01:00Z"}),
    )
    transport.on("GET", "/policy", (200, v5_policy), (200, v7_policy))

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 1

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 1

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 2
    assert sync.policy == v7_policy


def test_failed_pull_retried_next_heartbeat(tmp_path: Path):
    # B24 / A129: a failed pull (500 or no answer) is not marked tried, so the next heartbeat pulls again.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    v6_policy = dict(POLICY_EFFECTIVE, policy_version=6)
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:30Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:01:00Z"}),
    )
    transport.on(
        "GET",
        "/policy",
        (500, {"error": "internal"}),
        ConnectionError("connection reset"),
        (200, v6_policy),
    )

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 1
    assert sync.policy == v5_policy

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 2
    assert sync.policy == v5_policy

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 3
    assert sync.policy == v6_policy


def test_reregister_forgets_tried_version(tmp_path: Path):
    # B24 / A129: after 401 and re-register, Sync forgets the tried version and pulls when 6 is announced again.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    v6_policy = dict(POLICY_EFFECTIVE, policy_version=6)
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    new_token = "stk_new_token_111111111111111111111111"

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:00Z"}),
        (401, {"error": "unauthorized"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:01:00Z"}),
    )
    transport.on("GET", "/policy", (200, v5_policy), (200, v6_policy))
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE, token=new_token)),
    )

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 1

    clock.t = 30.0
    sync.tick()

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/api/agents/register")]) == 1
    assert len([c for c in transport.calls if c.method == "GET"]) == 2
    assert sync.policy == v6_policy


# --- T62 ---


def test_empty_approved_alternative_becomes_null(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # B69: an empty string approved_alternative is coerced to None with one warning while the policy is used.
    state_path = tmp_path / "state.json"
    write_state(state_path, policy_version=4, policy=POLICY_EFFECTIVE)
    empty_alt_policy = dict(POLICY_EFFECTIVE, policy_version=5, approved_alternative="")

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
    )
    transport.on("GET", "/policy", (200, empty_alt_policy))

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    with caplog.at_level(logging.WARNING):
        sync.tick()

    expected = dict(POLICY_EFFECTIVE, policy_version=5, approved_alternative=None)
    assert sync.policy == expected
    assert sync.policy["approved_alternative"] is None
    assert json.loads(state_path.read_text())["policy"] == expected
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1


def test_cleaned_cached_policy_saved(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    # B69: loading state.json with a malformed approved_alternative cleans it and rewrites state.json.
    state_path = tmp_path / "state.json"
    bad_cached = dict(POLICY_EFFECTIVE, policy_version=4, approved_alternative=5)
    write_state(state_path, policy_version=4, policy=bad_cached)

    with caplog.at_level(logging.WARNING):
        sync, _, _, _, _ = make_sync(tmp_path)

    expected = dict(POLICY_EFFECTIVE, policy_version=4, approved_alternative=None)
    assert sync.policy == expected
    assert json.loads(state_path.read_text())["policy"] == expected
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1


def test_policy_401_and_invalid_retry(tmp_path: Path):
    # B70: a 401 or invalid policy on pull leaves tried-version unset so the next heartbeat retries until OK.
    v5_policy = dict(POLICY_EFFECTIVE, policy_version=5)
    v6_policy = dict(POLICY_EFFECTIVE, policy_version=6)
    invalid_policy = dict(POLICY_EFFECTIVE, policy_version=6, mode="broken")
    write_state(tmp_path / "state.json", policy_version=5, policy=v5_policy)
    new_token = "stk_new_token_111111111111111111111111"

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:00:30Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:01:00Z"}),
    )
    transport.on(
        "GET",
        "/policy",
        (401, {"error": "unauthorized"}),
        (200, invalid_policy),
        (200, v6_policy),
    )
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE, token=new_token)),
    )

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 1
    assert sync.policy == v5_policy

    clock.t = 30.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/api/agents/register")]) == 1
    assert len([c for c in transport.calls if c.method == "GET"]) == 2
    assert sync.policy == v5_policy

    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.method == "GET"]) == 3
    assert sync.policy == v6_policy


# --- T53 ---


def _mock_macos_security(
    monkeypatch: pytest.MonkeyPatch, *, fail: bool = False
) -> tuple[list[list[str]], dict[tuple[str, str], str]]:
    """Mock macOS `security` keychain commands in memory without touching the real keychain."""
    calls: list[list[str]] = []
    store: dict[tuple[str, str], str] = {}

    def _flag_value(tokens: list[str], flag: str) -> str:
        if flag in tokens:
            idx = tokens.index(flag)
            if idx + 1 < len(tokens):
                return tokens[idx + 1]
        return ""

    def _fake_run(
        cmd: list[str] | tuple[str, ...], *args: Any, **kwargs: Any
    ) -> subprocess.CompletedProcess[Any]:
        argv = [str(part) for part in cmd]

        is_text = bool(
            kwargs.get("text")
            or kwargs.get("encoding")
            or kwargs.get("universal_newlines")
        )
        raw_input = kwargs.get("input")
        if isinstance(raw_input, bytes):
            stdin_text = raw_input.decode("utf-8", errors="replace")
        elif isinstance(raw_input, str):
            stdin_text = raw_input
        else:
            stdin_text = ""

        def _result(returncode: int, out: str = "", err: str = "") -> subprocess.CompletedProcess[Any]:
            stdout_val: Any = out if is_text else out.encode("utf-8")
            stderr_val: Any = err if is_text else err.encode("utf-8")
            if returncode != 0 and kwargs.get("check"):
                raise subprocess.CalledProcessError(
                    returncode, argv, output=stdout_val, stderr=stderr_val
                )
            return subprocess.CompletedProcess(
                args=argv, returncode=returncode, stdout=stdout_val, stderr=stderr_val
            )

        if fail:
            calls.append(argv)
            return _result(1, "", f"security: keychain error for token {TOKEN}\n")

        tokens = shlex.split(stdin_text) if "-i" in argv and stdin_text else argv
        calls.append(tokens)
        key = (_flag_value(tokens, "-s"), _flag_value(tokens, "-a"))

        if "add-generic-password" in tokens:
            secret = _flag_value(tokens, "-w") or stdin_text.strip()
            store[key] = secret
            return _result(0)
        if "find-generic-password" in tokens:
            if key in store:
                return _result(0, f"{store[key]}\n")
            return _result(44, "", "security: The specified item could not be found in the keychain.\n")
        if "delete-generic-password" in tokens:
            if key in store:
                del store[key]
                return _result(0)
            return _result(44, "", "security: The specified item could not be found in the keychain.\n")
        return _result(1, "", "unexpected security command\n")

    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(shutil, "which", lambda name: "/usr/bin/security" if name == "security" else None)
    monkeypatch.setattr(subprocess, "run", _fake_run)
    return calls, store


def test_token_saved_to_keychain_on_macos(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53: on macOS with mocked `security`, register saves the token to Keychain and omits it from state.json.
    calls, store = _mock_macos_security(monkeypatch)
    sync, _, _, _, state_path = make_sync(tmp_path)
    sync.tick()

    assert sync.agent_id == AGENT_ID
    assert sync.hash_key == HASH_KEY
    assert calls
    assert TOKEN in store.values()
    raw_state = state_path.read_text(encoding="utf-8")
    assert TOKEN not in raw_state
    saved = json.loads(raw_state)
    assert saved.get("token") is None
    assert saved["agent_id"] == AGENT_ID
    assert saved["hash_key"] == HASH_KEY


def test_token_read_back_from_keychain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53: after restart with token only in mocked Keychain, Sync reads back the same token without re-registering.
    calls, _ = _mock_macos_security(monkeypatch)
    sync, _, clock, outbox, state_path = make_sync(tmp_path)
    sync.tick()

    assert TOKEN not in state_path.read_text(encoding="utf-8")

    restarted_transport = FakeTransport()
    restarted = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=restarted_transport,
        now=clock,
        monotonic=clock,
        identity=REGISTER_REQUEST,
    )
    restarted.tick()

    assert restarted.agent_id == AGENT_ID
    assert restarted.hash_key == HASH_KEY
    assert [c for c in restarted_transport.calls if c.url.endswith("/api/agents/register")] == []
    hb_calls = [c for c in restarted_transport.calls if c.url.endswith(f"/api/agents/{AGENT_ID}/heartbeat")]
    assert len(hb_calls) == 1
    assert hb_calls[0].token == TOKEN
    assert any("find-generic-password" in " ".join(c) for c in calls)


def test_no_keyring_falls_back_to_state_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53: when no keyring command is installed, Sync falls back to storing and reloading the token in state.json.
    monkeypatch.setattr(platform, "system", lambda: "Linux")
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(shutil, "which", lambda _name: None)

    def _missing(*args: Any, **kwargs: Any) -> Any:
        raise FileNotFoundError("secret-tool")

    monkeypatch.setattr(subprocess, "run", _missing)

    sync, _, clock, outbox, state_path = make_sync(tmp_path)
    sync.tick()

    saved = json.loads(state_path.read_text(encoding="utf-8"))
    assert saved["token"] == TOKEN
    assert saved["agent_id"] == AGENT_ID
    assert saved["hash_key"] == HASH_KEY

    restarted_transport = FakeTransport()
    restarted = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=restarted_transport,
        now=clock,
        monotonic=clock,
        identity=REGISTER_REQUEST,
    )
    restarted.tick()

    assert [c for c in restarted_transport.calls if c.url.endswith("/api/agents/register")] == []
    hb_calls = [c for c in restarted_transport.calls if c.url.endswith(f"/api/agents/{AGENT_ID}/heartbeat")]
    assert len(hb_calls) == 1
    assert hb_calls[0].token == TOKEN


def test_keyring_error_never_logs_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    # T53: when the mocked keyring command fails, no log line ever contains the token.
    calls, _ = _mock_macos_security(monkeypatch, fail=True)
    sync, _, clock, outbox, state_path = make_sync(tmp_path)

    with caplog.at_level(logging.DEBUG):
        sync.tick()
        Sync(
            server_url=SERVER_URL_DEFAULT,
            state_path=state_path,
            outbox=outbox,
            transport=FakeTransport(),
            now=clock,
            monotonic=clock,
            identity=REGISTER_REQUEST,
        )

    assert calls
    assert TOKEN not in caplog.text
    assert all(TOKEN not in record.getMessage() for record in caplog.records)


# --- T53 fix round ---


def _mock_keyring_capture(
    monkeypatch: pytest.MonkeyPatch, *, os_kind: str
) -> list[tuple[list[str], str]]:
    """Mock macOS `security` or Linux `secret-tool`, recording raw (argv, stdin) per call."""
    recorded: list[tuple[list[str], str]] = []
    store: dict[str, str] = {}

    if os_kind == "Darwin":
        monkeypatch.setattr(platform, "system", lambda: "Darwin")
        monkeypatch.setattr(sys, "platform", "darwin")
        monkeypatch.setattr(
            shutil, "which", lambda name: "/usr/bin/security" if name == "security" else None
        )
    else:
        monkeypatch.setattr(platform, "system", lambda: "Linux")
        monkeypatch.setattr(sys, "platform", "linux")
        monkeypatch.setattr(
            shutil, "which", lambda name: "/usr/bin/secret-tool" if name == "secret-tool" else None
        )

    def _fake_run(
        cmd: list[str] | tuple[str, ...], *args: Any, **kwargs: Any
    ) -> subprocess.CompletedProcess[Any]:
        argv = [str(part) for part in cmd]
        is_text = bool(
            kwargs.get("text")
            or kwargs.get("encoding")
            or kwargs.get("universal_newlines")
        )
        raw_input = kwargs.get("input")
        if isinstance(raw_input, bytes):
            stdin_text = raw_input.decode("utf-8", errors="replace")
        elif isinstance(raw_input, str):
            stdin_text = raw_input
        else:
            stdin_text = ""

        recorded.append((argv, stdin_text))

        def _result(returncode: int, out: str = "", err: str = "") -> subprocess.CompletedProcess[Any]:
            stdout_val: Any = out if is_text else out.encode("utf-8")
            stderr_val: Any = err if is_text else err.encode("utf-8")
            if returncode != 0 and kwargs.get("check"):
                raise subprocess.CalledProcessError(
                    returncode, argv, output=stdout_val, stderr=stderr_val
                )
            return subprocess.CompletedProcess(
                args=argv, returncode=returncode, stdout=stdout_val, stderr=stderr_val
            )

        if os_kind == "Darwin":
            tokens = shlex.split(stdin_text) if "-i" in argv and stdin_text else argv
            if "add-generic-password" in tokens:
                if "-w" in tokens and tokens.index("-w") + 1 < len(tokens):
                    store["token"] = tokens[tokens.index("-w") + 1]
                else:
                    store["token"] = stdin_text.strip()
                return _result(0)
            if "find-generic-password" in tokens:
                if "token" in store:
                    return _result(0, f"{store['token']}\n")
                return _result(44, "", "security: The specified item could not be found in the keychain.\n")
            if "delete-generic-password" in tokens:
                store.pop("token", None)
                return _result(0)
            return _result(1, "", "unexpected security command\n")

        if "store" in argv:
            store["token"] = stdin_text.rstrip("\r\n")
            return _result(0)
        if "lookup" in argv:
            if "token" in store:
                return _result(0, f"{store['token']}\n")
            return _result(1)
        if "clear" in argv:
            store.pop("token", None)
            return _result(0)
        return _result(1, "", "unexpected secret-tool command\n")

    monkeypatch.setattr(subprocess, "run", _fake_run)
    return recorded


def test_token_never_in_argv(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round (A138): saving the token on macOS and Linux passes it only on stdin, never in argv.
    for os_kind in ("Darwin", "Linux"):
        workdir = tmp_path / os_kind.lower()
        workdir.mkdir()
        recorded = _mock_keyring_capture(monkeypatch, os_kind=os_kind)
        sync, _, _, _, state_path = make_sync(workdir)
        sync.tick()

        assert recorded, f"expected keyring command call on {os_kind}"
        assert all(TOKEN not in part for argv, _ in recorded for part in argv)
        assert any(TOKEN in stdin_text for _, stdin_text in recorded)
        assert TOKEN not in state_path.read_text(encoding="utf-8")


# --- T53 fix round 2 ---


def test_keyring_non_utf8_output_falls_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round 2: invalid UTF-8 bytes from the keyring command never raise; token stays in state.json.
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(
        shutil, "which", lambda name: "/usr/bin/security" if name == "security" else None
    )

    def _fake_non_utf8_run(
        cmd: list[str] | tuple[str, ...], *args: Any, **kwargs: Any
    ) -> subprocess.CompletedProcess[Any]:
        argv = [str(part) for part in cmd]
        is_text = bool(
            kwargs.get("text")
            or kwargs.get("encoding")
            or kwargs.get("universal_newlines")
            or kwargs.get("errors")
        )
        raw_bytes = b"\xff\xfe"
        if is_text:
            encoding = kwargs.get("encoding") or "utf-8"
            errors = kwargs.get("errors") or "strict"
            out: Any = raw_bytes.decode(encoding, errors=errors)
            err: Any = raw_bytes.decode(encoding, errors=errors)
        else:
            out = raw_bytes
            err = raw_bytes
        return subprocess.CompletedProcess(
            args=argv, returncode=0, stdout=out, stderr=err
        )

    monkeypatch.setattr(subprocess, "run", _fake_non_utf8_run)

    sync, _, _, _, state_path = make_sync(tmp_path)
    sync.tick()

    saved = json.loads(state_path.read_text(encoding="utf-8"))
    assert saved["token"] == TOKEN
    assert saved["agent_id"] == AGENT_ID


def test_existing_state_token_moved_to_keyring(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round 2: a pre-T53 state.json token is moved to the keyring on start and replaced with null.
    _, store = _mock_macos_security(monkeypatch)
    clock = Clock(0.0)
    transport = FakeTransport()
    outbox = EventQueue(tmp_path / "outbox.db", now=clock)
    state_path = tmp_path / "state.json"
    write_state(state_path)

    sync = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=transport,
        now=clock,
        monotonic=clock,
        identity=REGISTER_REQUEST,
    )

    assert store[("panopticon-agent", AGENT_ID)] == TOKEN
    raw_state = state_path.read_text(encoding="utf-8")
    assert TOKEN not in raw_state
    saved = json.loads(raw_state)
    assert "token" in saved and saved["token"] is None
    assert sync.agent_id == AGENT_ID


def test_keyring_failure_keeps_token_in_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round 2: exit 1, timeout, OSError, and read-back mismatch all fall back to keeping token in state.json.
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(
        shutil, "which", lambda name: "/usr/bin/security" if name == "security" else None
    )

    for mode in ("exit_1", "timeout", "oserror", "readback_mismatch"):
        workdir = tmp_path / mode
        workdir.mkdir()

        def _fake_fail_run(
            cmd: list[str] | tuple[str, ...],
            *args: Any,
            _mode: str = mode,
            **kwargs: Any,
        ) -> subprocess.CompletedProcess[Any]:
            argv = [str(part) for part in cmd]
            is_text = bool(
                kwargs.get("text")
                or kwargs.get("encoding")
                or kwargs.get("universal_newlines")
            )
            if _mode == "timeout":
                raise subprocess.TimeoutExpired(cmd=argv, timeout=5.0)
            if _mode == "oserror":
                raise OSError("keyring exec failed")
            if _mode == "exit_1":
                out: Any = "" if is_text else b""
                err: Any = "security failed\n" if is_text else b"security failed\n"
                return subprocess.CompletedProcess(
                    args=argv, returncode=1, stdout=out, stderr=err
                )
            # readback_mismatch: write claims success, read-back returns a different string
            if "-i" in argv:
                return subprocess.CompletedProcess(
                    args=argv,
                    returncode=0,
                    stdout="" if is_text else b"",
                    stderr="" if is_text else b"",
                )
            mismatch = "wrong-token-readback\n"
            return subprocess.CompletedProcess(
                args=argv,
                returncode=0,
                stdout=mismatch if is_text else mismatch.encode("utf-8"),
                stderr="" if is_text else b"",
            )

        monkeypatch.setattr(subprocess, "run", _fake_fail_run)
        sync, _, _, _, state_path = make_sync(workdir)
        sync.tick()

        saved = json.loads(state_path.read_text(encoding="utf-8"))
        assert saved["token"] == TOKEN, mode
        assert saved["agent_id"] == AGENT_ID, mode


def test_reregister_after_401_overwrites_keyring(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round 2: after a 401 and re-registration, the keyring is updated (-U) with the new token.
    calls, store = _mock_macos_security(monkeypatch)
    new_token = "stk_new_token_111111111111111111111111"
    transport = FakeTransport()
    transport.on(
        "POST",
        "/api/agents/register",
        (201, dict(REGISTER_RESPONSE)),
        (201, dict(REGISTER_RESPONSE, token=new_token)),
    )
    transport.on("POST", "/heartbeat", (401, {"error": "invalid token"}))

    sync, _, clock, _, state_path = make_sync(tmp_path, transport=transport)
    sync.tick()
    assert store[("panopticon-agent", AGENT_ID)] == TOKEN

    clock.t = 30.0
    sync.tick()

    assert store[("panopticon-agent", AGENT_ID)] == new_token
    add_calls = [c for c in calls if "add-generic-password" in c]
    assert len(add_calls) == 2
    assert "-U" in add_calls[-1]
    raw_state = state_path.read_text(encoding="utf-8")
    assert new_token not in raw_state
    assert json.loads(raw_state).get("token") is None


def test_linux_restart_reads_token_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # T53 fix round 2: on Linux, restarting with token=null reads the same token back via secret-tool lookup.
    recorded = _mock_keyring_capture(monkeypatch, os_kind="Linux")
    sync, _, clock, outbox, state_path = make_sync(tmp_path)
    sync.tick()

    assert TOKEN not in state_path.read_text(encoding="utf-8")
    before_restart = len(recorded)

    restarted_transport = FakeTransport()
    restarted = Sync(
        server_url=SERVER_URL_DEFAULT,
        state_path=state_path,
        outbox=outbox,
        transport=restarted_transport,
        now=clock,
        monotonic=clock,
        identity=REGISTER_REQUEST,
    )
    restarted.tick()

    restart_calls = recorded[before_restart:]
    assert any(argv[:2] == ["secret-tool", "lookup"] for argv, _ in restart_calls)
    assert [c for c in restarted_transport.calls if c.url.endswith("/api/agents/register")] == []
    hb_calls = [c for c in restarted_transport.calls if c.url.endswith(f"/api/agents/{AGENT_ID}/heartbeat")]
    assert len(hb_calls) == 1
    assert hb_calls[0].token == TOKEN


# --- T56 fix round ---


def test_index_built_on_sync_thread(tmp_path: Path):
    # T56 fix round (A146): fetching a fingerprint set on the sync thread builds the index there,
    # so scan() gets a ready index and does not iterate document hashes inside the scan.
    import threading

    from panopticon_agent.dlp import scan
    from panopticon_agent.fingerprint import fingerprint_text

    class _TrackingList(list):
        def __init__(self, items: list[str]) -> None:
            super().__init__(items)
            self.armed = False
            self.iters_after_fetch = 0

        def __iter__(self):
            if self.armed:
                self.iters_after_fetch += 1
            return super().__iter__()

    doc_text = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October."
    )
    tracked_hashes = _TrackingList(fingerprint_text(doc_text, HASH_KEY))
    fp_v1 = {"version": 1, "documents": [{"label": "Q4 Strategy", "hashes": tracked_hashes}]}
    policy_v4 = dict(POLICY_EFFECTIVE, policy_version=4, fingerprints_version=1)
    write_state(tmp_path / "state.json", policy_version=4, policy=policy_v4)

    transport = FakeTransport()
    transport.on("POST", "/heartbeat", (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}))
    transport.on("GET", "/fingerprints", (200, fp_v1))

    sync, _, _, _, _ = make_sync(tmp_path, transport=transport)
    sync_thread = threading.Thread(target=sync.tick)
    sync_thread.start()
    sync_thread.join(timeout=5.0)
    assert not sync_thread.is_alive()

    assert sync.fingerprints is not None
    tracked_hashes.armed = True

    matches = scan(doc_text, fingerprints=sync.fingerprints, hash_key=HASH_KEY)
    doc_matches = [m for m in matches if m.category == "confidential_doc"]
    assert len(doc_matches) == 1
    assert doc_matches[0].label == "Q4 Strategy"
    assert tracked_hashes.iters_after_fetch == 0


def test_fingerprints_fetched_when_version_differs(tmp_path: Path):
    # T56 fix round: when the held fingerprint version is 1 and policy announces 2, Sync makes one GET and uses v2.
    from panopticon_agent.dlp import scan
    from panopticon_agent.fingerprint import fingerprint_text

    doc_v1 = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October."
    )
    doc_v2 = (
        "On Saturday morning we walked through the neighborhood market to buy fresh tomatoes, "
        "basil leaves, olive oil, and crusty sourdough bread for dinner. Later in the afternoon "
        "we planted rosemary in ceramic pots on the balcony, watered the lemon tree, and read "
        "several chapters of a mystery novel while waiting for the evening breeze."
    )
    fp_v1 = {"version": 1, "documents": [{"label": "Doc V1", "hashes": fingerprint_text(doc_v1, HASH_KEY)}]}
    fp_v2 = {"version": 2, "documents": [{"label": "Doc V2", "hashes": fingerprint_text(doc_v2, HASH_KEY)}]}

    policy_v4 = dict(POLICY_EFFECTIVE, policy_version=4, fingerprints_version=1)
    policy_v5 = dict(POLICY_EFFECTIVE, policy_version=5, fingerprints_version=2)
    write_state(tmp_path / "state.json", policy_version=4, policy=policy_v4)

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:30Z"}),
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:01:00Z"}),
    )
    transport.on("GET", "/policy", (200, policy_v5))
    transport.on("GET", "/fingerprints", (200, fp_v1), (200, fp_v2))

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert sync.fingerprints is not None
    assert [m.label for m in scan(doc_v1, fingerprints=sync.fingerprints, hash_key=HASH_KEY) if m.category == "confidential_doc"] == ["Doc V1"]
    fp_calls_before = len([c for c in transport.calls if c.url.endswith("/fingerprints")])

    clock.t = 30.0
    sync.tick()
    fp_calls_after = [c for c in transport.calls if c.url.endswith("/fingerprints")]
    assert len(fp_calls_after) - fp_calls_before == 1
    assert fp_calls_after[-1].method == "GET"
    assert sync.fingerprints is not None
    assert [m.label for m in scan(doc_v2, fingerprints=sync.fingerprints, hash_key=HASH_KEY) if m.category == "confidential_doc"] == ["Doc V2"]
    assert scan(doc_v1, fingerprints=sync.fingerprints, hash_key=HASH_KEY) == []

    # Same announced version on next heartbeat: no second GET.
    clock.t = 60.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/fingerprints")]) == len(fp_calls_after)


def test_fingerprints_404_means_none(tmp_path: Path):
    # T56 fix round: a 404 from /fingerprints clears fingerprints to None without crashing and is not retried for the same version.
    policy_v4 = dict(POLICY_EFFECTIVE, policy_version=4, fingerprints_version=1)
    write_state(tmp_path / "state.json", policy_version=4, policy=policy_v4)

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:30Z"}),
    )
    transport.on("GET", "/fingerprints", (404, {"error": "no fingerprints"}))

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert sync.fingerprints is None
    assert len([c for c in transport.calls if c.url.endswith("/fingerprints")]) == 1

    clock.t = 30.0
    sync.tick()
    assert sync.fingerprints is None
    assert len([c for c in transport.calls if c.url.endswith("/fingerprints")]) == 1


def test_invalid_fingerprints_keep_old_set(tmp_path: Path):
    # T56 fix round: invalid JSON (None) or a malformed hash (including trailing newline) keeps the old fingerprint set.
    from panopticon_agent.dlp import scan
    from panopticon_agent.fingerprint import fingerprint_text

    doc_v1 = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October."
    )
    fp_v1 = {"version": 1, "documents": [{"label": "Doc V1", "hashes": fingerprint_text(doc_v1, HASH_KEY)}]}

    policy_v4 = dict(POLICY_EFFECTIVE, policy_version=4, fingerprints_version=1)
    policy_v5 = dict(POLICY_EFFECTIVE, policy_version=5, fingerprints_version=2)
    policy_v6 = dict(POLICY_EFFECTIVE, policy_version=6, fingerprints_version=3)
    policy_v7 = dict(POLICY_EFFECTIVE, policy_version=7, fingerprints_version=4)
    write_state(tmp_path / "state.json", policy_version=4, policy=policy_v4)

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 4, "server_time": "2026-11-16T10:00:00Z"}),
        (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:30Z"}),
        (200, {"policy_version": 6, "server_time": "2026-11-16T10:01:00Z"}),
        (200, {"policy_version": 7, "server_time": "2026-11-16T10:01:30Z"}),
    )
    transport.on("GET", "/policy", (200, policy_v5), (200, policy_v6), (200, policy_v7))
    transport.on(
        "GET",
        "/fingerprints",
        (200, fp_v1),
        (200, None),
        (200, {"version": 3, "documents": [{"label": "Bad", "hashes": ["not-16-hex"]}]}),
        (200, {"version": 4, "documents": [{"label": "Bad", "hashes": ["0123456789abcdef\n"]}]}),
    )

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert sync.fingerprints is not None

    for t in (30.0, 60.0, 90.0):
        clock.t = t
        sync.tick()
        assert sync.fingerprints is not None
        matches = [m for m in scan(doc_v1, fingerprints=sync.fingerprints, hash_key=HASH_KEY) if m.category == "confidential_doc"]
        assert [m.label for m in matches] == ["Doc V1"]


# --- T55 fix round ---


def test_policy_keywords_validated(tmp_path: Path, caplog: pytest.LogCaptureFixture):
    # T55 fix round: invalid keywords (not a list, non-string item, >64-char item, >200 items) are rejected (A40) or dropped with a warning; valid ones pass.
    bad_values: list[Any] = [
        "Atlas",
        [123],
        ["a" * 65],
        [f"kw{i:03d}" for i in range(201)],
    ]
    for i, bad_value in enumerate(bad_values):
        case_dir = tmp_path / f"bad_{i}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        bad_policy = dict(POLICY_EFFECTIVE, policy_version=5, keywords=bad_value)

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, bad_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            sync.tick()

        assert sync.policy == POLICY_EFFECTIVE or (
            sync.policy["policy_version"] == 5 and not sync.policy.get("keywords")
        ), f"accepted invalid keywords={bad_value!r}"
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert warnings, f"missing warning for keywords={bad_value!r}"

    good_variants: list[tuple[str, Any]] = [
        ("null", None),
        ("missing", ...),
        ("list", ["Atlas", "Project Alpha"]),
    ]
    for label, value in good_variants:
        case_dir = tmp_path / f"good_{label}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        good_policy = dict(POLICY_EFFECTIVE, policy_version=5)
        if value is ...:
            good_policy.pop("keywords", None)
        else:
            good_policy["keywords"] = value

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, good_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        sync.tick()

        assert sync.policy == good_policy, f"rejected valid keywords ({label})"


# --- T74 ---


def test_policy_with_bad_domain_refused(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # T74 / B91: policies with ai_tool_domains hosts failing ^[a-z0-9.-]+$ or empty are refused and the cached policy stays.
    for i, bad_host in enumerate(("ChatGPT.com.", "", "a b")):
        case_dir = tmp_path / f"bad_domain_{i}"
        case_dir.mkdir()
        write_state(case_dir / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)

        bad_policy = dict(POLICY_EFFECTIVE, policy_version=5)
        bad_policy["ai_tool_domains"] = {"ChatGPT": [bad_host]}

        transport = FakeTransport()
        transport.on(
            "POST",
            "/heartbeat",
            (200, {"policy_version": 5, "server_time": "2026-11-16T10:00:00Z"}),
        )
        transport.on("GET", "/policy", (200, bad_policy))

        sync, _, _, _, _ = make_sync(case_dir, transport=transport)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            sync.tick()

        assert sync.policy == POLICY_EFFECTIVE, f"accepted bad domain {bad_host!r}"
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert warnings, f"missing warning for bad domain {bad_host!r}"


# --- T79 ---


def test_sync_refresh_now_heartbeats_next_tick(tmp_path: Path) -> None:
    # T79: refresh_now() makes the next tick() heartbeat immediately (even 2s after the last) and pull the changed policy.
    write_state(tmp_path / "state.json", policy_version=4, policy=POLICY_EFFECTIVE)
    updated_policy = dict(POLICY_EFFECTIVE, policy_version=5, mode="warn", dlp_categories=[])

    transport = FakeTransport()
    transport.on(
        "POST",
        "/heartbeat",
        (200, {"policy_version": 4, "server_time": "2026-11-20T10:00:00Z"}),
        (200, {"policy_version": 5, "server_time": "2026-11-20T10:00:02Z"}),
    )
    transport.on("GET", "/policy", (200, updated_policy))

    sync, _, clock, _, _ = make_sync(tmp_path, transport=transport)

    clock.t = 0.0
    sync.tick()
    assert len([c for c in transport.calls if c.url.endswith("/heartbeat")]) == 1
    assert [c for c in transport.calls if c.url.endswith("/policy")] == []

    clock.t = 2.0
    sync.refresh_now()
    sync.tick()

    hb_calls = [c for c in transport.calls if c.url.endswith("/heartbeat")]
    policy_calls = [c for c in transport.calls if c.url.endswith("/policy")]
    assert len(hb_calls) == 2
    assert len(policy_calls) == 1
    assert sync.policy == updated_policy


def test_sync_refresh_now_before_register(tmp_path: Path) -> None:
    # T79: calling refresh_now() before registration (no token yet) does nothing harmful and registration proceeds as normal.
    sync, transport, _, _, state_path = make_sync(tmp_path)
    assert sync.agent_id is None

    sync.refresh_now()
    sync.tick()

    reg_calls = [c for c in transport.calls if c.url.endswith("/api/agents/register")]
    hb_calls = [c for c in transport.calls if c.url.endswith("/heartbeat")]
    assert len(reg_calls) == 1
    assert len(hb_calls) == 1
    assert sync.agent_id == AGENT_ID
    assert state_path.exists()
    assert sync.policy == POLICY_EFFECTIVE



