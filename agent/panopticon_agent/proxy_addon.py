"""mitmproxy addon on 127.0.0.1:8899: the proxy pipeline (T6b).

For every request to an AI tool: body text (extract.body) -> dlp.scan() ->
policy.decide() -> act (pass or 403) -> event (events.py) -> outbox (SQLite queue).
Only hosts in policy["ai_tool_domains"] are touched; everything else passes as it came.

Why it is built this way:
- The addon gets `sync` and `outbox` passed in (A41): mitmproxy runs inside our own
  process, so the policy, the agent id and the hash key are read from the one Sync
  object, never from disk a second time. Tests pass fakes.
- The policy is `sync.policy` once the server has sent one, else `fallback_policy`
  (the example policy, A10). It is read again on every hook, so a new policy
  applies at once.
- Blocking never waits for the server (A42): before register there are no events,
  but a 403 is still a 403.
- Nothing from the body goes into a log line: tool, host, method, action and
  category counts only (AGENTS.md, "Data and privacy").

Hooks used: http_connect, request. websocket_message (Q-3), tls_failed_client (B2)
and client_connected (T11) are not in T6b.

Dev run (A41: example policy, no outbox, logs only):
    mitmdump --listen-host 127.0.0.1 -p 8899 --flow-detail 0 -s panopticon_agent/proxy_addon.py
"""
import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from mitmproxy import http

from panopticon_agent.dlp import Match, scan
from panopticon_agent.events import ai_access_event, dlp_match_event
from panopticon_agent.extract.body import body_text
from panopticon_agent.outbox import EventQueue
from panopticon_agent.policy import decide

logger = logging.getLogger(__name__)

# Architecture doc ("scan at most 10 MB", T6b card). A bigger body is not scanned and
# follows fail_mode. Sure: project constant, not a measured limit.
MAX_SCAN_BYTES = 10 * 1024 * 1024

# A43: at most one allowed-use ai_access event per tool every 5 minutes. Sure (decided).
AI_ACCESS_EVERY = 300.0

# A45 / architecture doc ("Working with the agent"): the browser extension sets this
# header when it has already scanned and reported the prompt. Header names in
# mitmproxy's Headers are case-insensitive (checked in the venv, mitmproxy 12.3.1:
# "x-panopticon-ext" in headers is True for "X-Panopticon-Ext"). Sure.
EXT_HEADER = "X-Panopticon-Ext"

# A9: only these methods carry a prompt body. Sure (decided).
SCANNED_METHODS = ("POST", "PUT", "PATCH")

# A10: the example policy from the contract, used by the dev run below.
EXAMPLE_POLICY_FILE = Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json"


def normalise_host(host: str) -> str:
    """'ChatGPT.com.:443' -> 'chatgpt.com' (A47): lowercase, no :port, no trailing dot."""
    host = host.strip().lower()
    # Drop a :port. A host with more than one ":" is a bare IPv6 address, which is
    # never an AI domain; leave it as it is.
    if host.count(":") == 1:
        host = host.split(":", 1)[0]
    # A trailing dot is the DNS root: "chatgpt.com." is the same name as "chatgpt.com".
    return host.rstrip(".")


def tool_for_host(host: str, policy: dict) -> str | None:
    """'chatgpt.com' -> 'ChatGPT'. None if the host isn't an AI tool.

    A host belongs to a tool when it equals one of its domains or is a subdomain (A8).
    Both sides are normalised (A47); an empty domain never matches (B28), otherwise
    "" would match every host that ends in a dot.
    """
    host = normalise_host(host)
    if not host:
        return None
    for tool, domains in policy["ai_tool_domains"].items():
        for domain in domains:
            d = normalise_host(domain)
            if not d:
                continue
            if host == d or host.endswith("." + d):
                return tool
    return None


def refuse(flow: http.HTTPFlow, reason: str) -> None:
    """Answer the request ourselves with a 403, so it never reaches the AI server.

    Setting flow.response in a request or http_connect hook makes mitmproxy answer
    the client without contacting the server (mitmproxy docs, "Event Hooks"; the
    T1 addon already blocked this way). Not re-checked against a live mitmdump in
    T6b (AGENTS.md: no long-running proxy); the tests only see flow.response set.
    reason must never contain content from the body.
    """
    flow.response = http.Response.make(
        403,
        json.dumps({"error": f"Blocked by Panopticon: {reason}"}),
        {"Content-Type": "application/json"},
    )


class PanopticonAddon:
    """The mitmproxy hooks. One object per process; mitmproxy calls its methods."""

    def __init__(
        self,
        *,
        sync: Any,
        outbox: EventQueue | None,
        now: Callable[[], float] = time.time,
        fallback_policy: dict | None = None,
    ) -> None:
        # sync: anything with .policy, .agent_id and .hash_key (the real Sync, or a fake)
        self._sync = sync
        self._outbox = outbox
        self._now = now  # the clock for the ai_access cap; tests pass a fake one
        self._fallback_policy = fallback_policy
        # tool -> when its last allowed-use ai_access event was due (A43)
        self._last_access: dict[str, float] = {}

    # --- helpers ---

    def _policy(self) -> dict | None:
        """The synced policy if there is one, else the fallback (A10, A41)."""
        policy = self._sync.policy if self._sync is not None else None
        return policy if policy is not None else self._fallback_policy

    def _put(self, build: Callable[[str, str], dict], kind: str, tool: str) -> None:
        """Build an event with (agent_id, hash_key) and queue it.

        Not registered yet or no outbox: no event, one WARNING without content (A42).
        """
        agent_id = self._sync.agent_id if self._sync is not None else None
        hash_key = self._sync.hash_key if self._sync is not None else None
        if self._outbox is None or agent_id is None or hash_key is None:
            logger.warning("%s event for %s skipped: agent not registered or no outbox", kind, tool)
            return
        self._outbox.put(build(agent_id, hash_key))

    def _access_event(self, policy: dict, tool: str, host: str, action: str) -> None:
        """Queue an ai_access event (no DLP fields)."""
        self._put(
            lambda agent_id, _key: ai_access_event(
                agent_id=agent_id,
                policy_version=policy["policy_version"],
                ai_tool=tool,
                domain=host,
                action_taken=action,
            ),
            "ai_access",
            tool,
        )

    def _match_event(self, policy: dict, tool: str, host: str, action: str,
                     text: str, matches: list[Match]) -> None:
        """Queue a dlp_match event: counts, masked snippet, keyed hash (events.py)."""
        self._put(
            lambda agent_id, hash_key: dlp_match_event(
                agent_id=agent_id,
                policy_version=policy["policy_version"],
                hash_key=hash_key,
                ai_tool=tool,
                domain=host,
                action_taken=action,
                text=text,
                matches=matches,
            ),
            "dlp_match",
            tool,
        )

    def _read_body(self, flow: http.HTTPFlow) -> str | None:
        """The request body as text, or None when it is too big or can't be decoded.

        How mitmproxy decodes (checked in the venv, mitmproxy 12.3.1, by running
        tutils.treq flows and reading mitmproxy/http.py and net/http/headers.py):
        - flow.request.raw_content is the bytes as sent. get_content(strict=True)
          undoes Content-Encoding (gzip, deflate, br, zstd) and raises ValueError
          for a broken or unknown encoding; strict=False would silently hand back
          the compressed bytes, which would scan as noise, so strict=True is used.
        - get_text(strict=True) then decodes the charset: a BOM first, then the
          Content-Type charset, then utf-8 for json/html/xml/js/css, else latin-1
          (which never fails). It raises ValueError when the bytes don't fit the
          charset (e.g. invalid UTF-8 in application/json).
        - mitmproxy's ValueError message contains the first bytes of the body
          (net/encoding.py: repr(encoded)[:10]), so the exception is never logged.
        The size is checked on the raw bytes and again after decompression
        (unverified: a compression bomb is still decompressed in memory once).
        """
        req = flow.request
        raw = req.raw_content or b""
        if len(raw) > MAX_SCAN_BYTES:
            return None
        try:
            content = req.get_content(strict=True) or b""
            if len(content) > MAX_SCAN_BYTES:
                return None
            return req.get_text(strict=True) or ""
        except ValueError:
            return None

    # --- hooks ---

    def http_connect(self, flow: http.HTTPFlow) -> None:
        """A client asks to open a tunnel (CONNECT host:443), before any TLS.

        Blocked tools are refused here, so nothing is decrypted for them (A4).
        Allowed tools get an ai_access 'logged' at most once per AI_ACCESS_EVERY (A43).
        """
        policy = self._policy()
        if policy is None:
            return
        host = normalise_host(flow.request.pretty_host)
        tool = tool_for_host(host, policy)
        if tool is None:
            return  # not AI: leave it

        action = decide(policy, tool, [])
        if action == "blocked":
            refuse(flow, f"{tool} is not allowed")
            logger.info("[%s] CONNECT %s -> blocked", tool, host)
            self._access_event(policy, tool, host, "blocked")  # every time (A43)
            return

        # Allowed use: report it, but not more often than AI_ACCESS_EVERY per tool.
        # The time is recorded when the event is due, even if it is skipped for not
        # being registered, so the A42 warning is capped the same way.
        now = self._now()
        last = self._last_access.get(tool)
        if last is None or now - last >= AI_ACCESS_EVERY:
            self._last_access[tool] = now
            logger.info("[%s] CONNECT %s -> logged", tool, host)
            self._access_event(policy, tool, host, "logged")

    def request(self, flow: http.HTTPFlow) -> None:
        """Called for every decrypted request, before it is sent to the server."""
        policy = self._policy()
        if policy is None:
            return
        req = flow.request
        host = normalise_host(req.pretty_host)
        tool = tool_for_host(host, policy)
        if tool is None:
            return  # not AI: leave it
        if req.method not in SCANNED_METHODS:
            return  # A9: a GET loads a page, no prompt

        # A45: the extension already scanned and reported this one. Remove the header
        # so the AI server never sees it. (Known bypass, see the backlog.)
        if EXT_HEADER in req.headers:
            del req.headers[EXT_HEADER]
            logger.info("[%s] %s %s -> skipped (extension header)", tool, req.method, host)
            return

        body = self._read_body(flow)
        if body is None:
            # Too big or undecodable: fail_mode decides (A3 rule 2).
            action = decide(policy, tool, [], scan_failed=True)
            logger.info("[%s] %s %s -> %s (scan failed)", tool, req.method, host, action)
            if action == "blocked":
                refuse(flow, "the request could not be scanned")
            self._access_event(policy, tool, host, action)
            return

        text = body_text(req.headers.get("content-type", ""), body)
        # A46: only categories the policy lists are counted and reported.
        matches = [m for m in scan(text) if m.category in policy["dlp_categories"]]
        categories = sorted({m.category for m in matches})

        action = decide(policy, tool, categories)
        if action == "redacted":
            action = "blocked"  # A44: no rewriting before T7, so fail safe

        counts = {c: sum(1 for m in matches if m.category == c) for c in categories}
        logger.info("[%s] %s %s -> %s %s", tool, req.method, host, action, counts)

        if action == "blocked":
            refuse(flow, f"{tool} / {', '.join(categories) or 'tool not allowed'}")
        # "warned" and "logged" pass; the warn notification is T8.

        if matches:
            self._match_event(policy, tool, host, action, text, matches)


def _dev_addon() -> PanopticonAddon:
    """`mitmdump -s` run (A41): the example policy, no sync, no outbox, logs only."""
    policy = json.loads(EXAMPLE_POLICY_FILE.read_text())
    return PanopticonAddon(sync=None, outbox=None, fallback_policy=policy)


addons = [_dev_addon()]
