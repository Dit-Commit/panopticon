"""mitmproxy addon on 127.0.0.1:8899: the proxy pipeline (T6b, T7b).

For every request to an AI tool: body text (extract.body) -> dlp.scan() ->
policy.decide() -> act (pass, warn, redact or 403) -> notify (tray, T8) ->
event (events.py) -> outbox (SQLite queue).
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
- A hook never raises (A50 (1)). mitmproxy catches an exception from an addon,
  logs it and carries on, which would forward the request unscanned. So any
  exception counts as "scan failed" and fail_mode decides.
- Nothing from the body or the Host header goes into a log line, an event or the
  notify call: tool, the policy's domain, method, action and category names or
  counts only (AGENTS.md, "Data and privacy"; A50 (3)).
- "warned" passes and calls notify (A61). "redacted" (A62, replaces A44) replaces
  each matched value in the body with "[REDACTED:<category>]" (redact.redact_body,
  two body forms only, A70), sets the body back and scans the rewritten body again.
  Anything of the policy's categories left, or a body that can't be rewritten or
  read again, counts as scan failed and fail_mode decides. The event says
  "redacted" only when the rewritten body goes upstream.
- notify(tool, action, categories) is called for every blocked / warned /
  redacted decision, never for logged (A61). It is the tray's job and must never
  change what the proxy does, so its errors are caught and logged on their own.

- The process name (T15, A65) is looked up once per client connection, in
  client_connected, from the client's source port (proc.process_for_port), and kept
  until client_disconnected. One connection carries many requests, and the lookup
  walks the OS socket table, so doing it per request would cost far more. Every
  event from a flow on that connection carries the name; unknown, refused or a
  failed lookup gives null, never a guess and never a changed decision.

- Tier 2 (Presidio: names, phones; T18, A80) is optional: None or not ready means
  tier 1 alone. In the proxy it runs only on the last PROXY_TIER2_TAIL characters of
  the text (A91): Presidio takes ~2 s on 64 KB, and a chat body carries the history
  with the new prompt last. Its offsets are shifted back to the full text, so the
  snippet and redaction see the right place. Tier 1 still scans everything. Any
  error from tier 2 counts as "no tier-2 matches", never as scan failed (T22a card):
  tier 2 adds findings, so losing it must not block traffic tier 1 already passed.
  That includes .ready raising, scan() returning a non-list or failing mid-way, and
  matches with impossible offsets (dropped), all handled in localscan.tier2_matches,
  which both entry points share (A93).

- Only AI hosts are decrypted (T30, A116, B3). The PAC file sends only AI domains
  here (A1), but a client can reach the proxy another way (HTTPS_PROXY set by a
  tool). allow_patterns() turns the same policy list into mitmproxy's `allow_hosts`
  option, so mitmproxy itself passes any other CONNECT through as a plain tunnel,
  never opened. __main__.py sets the option and updates it when the policy changes.

Hooks used: client_connected, client_disconnected, http_connect, request.
websocket_message (Q-3) and tls_failed_client (B2) are not used.

This module reads no file when it is imported (A109): the installed agent has only
the package, not contract/examples, so an import-time read crashed
`python -m panopticon_agent` there. The `mitmdump -s` dev run lives in dev_addon.py.
"""
import json
import logging
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from mitmproxy import http

from panopticon_agent.dlp import Match, drop_overlaps, scan
from panopticon_agent.dlp.tier2 import Tier2
from panopticon_agent.events import ai_access_event, dlp_match_event
from panopticon_agent.extract.body import body_text
from panopticon_agent.localscan import tier2_matches
from panopticon_agent.outbox import EventQueue
from panopticon_agent.policy import decide
from panopticon_agent.redact import RedactFailed, redact_body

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

# A91: tier 2 runs on at most the last 8 KB (characters) of the extracted text in the
# proxy; Presidio takes ~20 ms on 1 KB and ~2 s on 64 KB (T18 re-review). Sure (decided).
PROXY_TIER2_TAIL = 8 * 1024

# A9: only these methods carry a prompt body. Sure (decided).
SCANNED_METHODS = ("POST", "PUT", "PATCH")

# A10: the example policy from the contract, the default --fallback-policy (__main__.py)
# and the dev run's policy (dev_addon.py). Only a path: nothing here opens it (A109).
# It exists only in a repo checkout (parents[2] is the repo root); elsewhere the file is
# missing and A51 applies (no policy until the first sync).
EXAMPLE_POLICY_FILE = Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json"


class ScanFailed(Exception):
    """The body can't be scanned (too big, can't be decoded, streamed). fail_mode decides."""


def normalise_host(host: str) -> str:
    """'ChatGPT.com.:443' -> 'chatgpt.com' (A47): lowercase, no :port, no trailing dot."""
    host = host.strip().lower()
    # Drop a :port. A host with more than one ":" is a bare IPv6 address, which is
    # never an AI domain; leave it as it is.
    if host.count(":") == 1:
        host = host.split(":", 1)[0]
    # A trailing dot is the DNS root: "chatgpt.com." is the same name as "chatgpt.com".
    return host.rstrip(".")


def match_host(host: str, policy: dict) -> tuple[str, str] | None:
    """'api.chatgpt.com' -> ('ChatGPT', 'chatgpt.com'): the tool and the policy domain
    that matched. None if the host isn't an AI tool.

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
                return tool, d
    return None


# T30 card / A116: mitmproxy's allow_hosts value when there is nothing to decrypt.
# An empty allow_hosts list means "no allow-list", i.e. decrypt everything
# (addons/next_layer.py:212-213 returns "don't ignore" when both ignore_hosts and
# allow_hosts are empty; venv source, mitmproxy 12.3.1, read). So "nothing" has to be
# one pattern that matches no host. Every string mitmproxy matches is "host:port"
# (next_layer.py:219-240, all built as f"{host}:{port}"), never empty, so "^$" never
# matches. Sure (source read), not run live.
NO_HOST_PATTERN = r"^$"


def allow_patterns(policy: dict | None) -> list[str]:
    """policy -> mitmproxy allow_hosts: one pattern per policy domain (T30, A116).

    'chatgpt.com' -> the pattern ^(.+[.])?chatgpt[.]com[.]?(:[0-9]+)?$ (written here
    without backslashes; the code builds the same with re.escape): the domain itself
    or any subdomain (A8, the same rule as match_host), with or without one trailing
    DNS root dot, with or without a :port. The domain
    is normalised like match_host's (A47: lowercase, no trailing dot) and escaped, so
    its dots match only dots. Empty domains are skipped (B28). No policy, or no
    domain left, gives [NO_HOST_PATTERN]: nothing is decrypted until a policy exists.

    How mitmproxy uses the list (addons/next_layer.py, venv source, mitmproxy 12.3.1,
    read, not run live):
    - next_layer.py:245-252: `re.search(rex, host, re.IGNORECASE)` for every pattern
      against every string of the connection; if none matches, the connection is
      "ignored". So the case of the host does not matter, and the patterns are
      anchored with ^ and $ because search() finds a match anywhere.
    - next_layer.py:219-240: the strings are "host:port": the server's IP address
      once connected (peername), the CONNECT target, the Host header of plain HTTP
      inside the tunnel, the TLS SNI. One match is enough. Our pattern needs to match
      only the name (the CONNECT target or SNI); an IP never has to match.
    - The strings are the raw host as the client wrote it, not normalised: a CONNECT
      to "chatgpt.com.:443" is matched as "chatgpt.com.:443" (next_layer.py:223-225,
      f"{host}:{port}" from server.address, which http/__init__.py:777 takes from the
      request). "chatgpt.com." is the same name (A47), so the pattern allows one
      optional "." after the domain (T30 fix round). Only that one form is added:
      "chatgpt.com..", "chatgpt.com.evil.org" and "evilchatgpt.com." still don't match.
    - next_layer.py:127-132: an ignored connection becomes TCPLayer(ignore=True), a
      plain tunnel: no TLS interception, no flow, no hooks of ours.
    """
    if policy is None:
        return [NO_HOST_PATTERN]
    patterns: list[str] = []
    for domains in policy["ai_tool_domains"].values():
        for domain in domains:
            d = normalise_host(domain)
            if not d:
                continue  # B28: an empty domain would match any host
            # (.+\.)? any subdomain; \.? one trailing root dot; (:\d+)? any port
            pattern = r"^(.+\.)?" + re.escape(d) + r"\.?(:\d+)?$"
            if pattern not in patterns:  # two tools may share a domain
                patterns.append(pattern)
    return patterns or [NO_HOST_PATTERN]


def tool_for_host(host: str, policy: dict) -> str | None:
    """'chatgpt.com' -> 'ChatGPT'. None if the host isn't an AI tool."""
    found = match_host(host, policy)
    return found[0] if found else None


def find_tool(request: http.Request, policy: dict) -> tuple[str, str] | None:
    """The (tool, policy domain) of a request, from its real target and its Host header.

    A50 (3): flow.request.host is where mitmproxy actually connects (the CONNECT
    target, or the server of the decrypted tunnel); the Host header (HTTP/2:
    :authority) is whatever the client wrote and can be faked. If either one is an
    AI tool, the request is treated as that tool; the real target is tried first.
    Checked in the venv (mitmproxy 12.3.1): with a Host header "example.org" on a
    flow to chatgpt.com, .host is "chatgpt.com", .host_header and .pretty_host are
    "example.org"; reading http.py, pretty_host prefers the header.
    """
    for candidate in (request.host, request.host_header):
        if candidate:
            found = match_host(candidate, policy)
            if found:
                return found
    return None


def first_content_type(request: http.Request) -> str:
    """The first Content-Type header, or "" (A50 (6)).

    mitmproxy's headers.get() joins repeated headers with ", " (checked in the venv,
    mitmproxy 12.3.1: two Content-Type headers give "a/json, b"), which no media
    type parser recognises. get_all() returns them one by one.
    """
    values = request.headers.get_all("content-type")
    return values[0] if values else ""


def is_json_type(content_type: str) -> bool:
    """application/json or any "+json" type (RFC 6839, 3.1). Same rule as extract.body."""
    media_type = content_type.split(";", 1)[0].strip().lower()
    return media_type == "application/json" or media_type.endswith("+json")


def read_body(request: http.Request, content_type: str) -> str:
    """The request body as text. Raises ScanFailed when it is too big or can't be decoded.

    How mitmproxy decodes (checked in the venv, mitmproxy 12.3.1, by running
    tutils.treq flows and reading mitmproxy/http.py, net/http/headers.py and
    net/encoding.py):
    - raw_content is the bytes as sent; None when the body was streamed and never
      held, so there is nothing to scan.
    - get_content(strict=True) undoes Content-Encoding (gzip, deflate, br, zstd) and
      raises ValueError for a broken or unknown encoding. (strict=False would hand
      back the compressed bytes silently.)
    - get_text(strict=True) decodes the charset: a BOM first, then the Content-Type
      charset, then utf-8 for json/html/xml/js/css, else latin-1. It raises
      ValueError when the bytes don't fit, and returns *bytes* for a bytes-to-bytes
      "charset" such as identity or quoted-printable (it only casts the result).
    - Its ValueError message contains the first bytes of the body
      (net/encoding.py: repr(encoded)[:10]), so the exception is never logged.

    A50 (2): JSON is always UTF-8 (RFC 8259, 8.1), whatever charset says; the AI
    server reads it as UTF-8, so we decode the bytes as UTF-8 ourselves and never
    use get_text for JSON. Other types go through get_text, and anything that isn't
    a str comes back as ScanFailed.

    The size is checked on the raw bytes and again after decompression
    (unverified: a compression bomb is still decompressed in memory once).
    """
    raw = request.raw_content
    if raw is None or len(raw) > MAX_SCAN_BYTES:
        raise ScanFailed()
    try:
        content = request.get_content(strict=True)
        if content is None or len(content) > MAX_SCAN_BYTES:
            raise ScanFailed()
        if is_json_type(content_type):
            return content.decode("utf-8")
        text = request.get_text(strict=True)
    except ValueError as exc:  # mitmproxy's decode errors, and UnicodeDecodeError (a ValueError)
        raise ScanFailed() from exc
    if not isinstance(text, str):
        raise ScanFailed()
    return text


def tier2_tail_matches(text: str, tier2: Tier2 | None) -> list[Match]:
    """Tier 2 on the last PROXY_TIER2_TAIL characters of text, offsets in the full text (A91).

    The work, the offset checks and the error handling are in localscan.tier2_matches,
    shared with :8897 so both follow A93 the same way: any tier-2 fault gives [] (or
    drops a bad-offset match) and never becomes a scan failure.
    """
    offset = max(0, len(text) - PROXY_TIER2_TAIL)
    return tier2_matches(text, tier2, offset)


def scan_text(text: str, tier2: Tier2 | None) -> list[Match]:
    """Tier 1 on all of text plus tier 2 on its tail, overlaps dropped as in tier 1 (A27)."""
    return drop_overlaps(scan(text) + tier2_tail_matches(text, tier2))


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
        notify: Callable[[str, str, list[str]], None] | None = None,
        process_for_port: Callable[[int], str | None] | None = None,
        tier2: Tier2 | None = None,
    ) -> None:
        # sync: anything with .policy, .agent_id and .hash_key (the real Sync, or a fake)
        self._sync = sync
        self._outbox = outbox
        self._now = now  # the clock for the ai_access cap; tests pass a fake one
        self._fallback_policy = fallback_policy
        # notify(tool, action, categories): the tray notifier (T8, A61); None = no notices
        self._notify = notify
        # tool -> when its last allowed-use ai_access event was due (A43, A49)
        self._last_access: dict[str, float] = {}
        # process_for_port(client port) -> process name or None (proc.py, T11a);
        # None = no lookup at all (dev run, most tests): events say process null
        self._process_for_port = process_for_port
        # client connection id -> its process name, from client_connected until
        # client_disconnected (T15)
        self._processes: dict[str, str | None] = {}
        # Tier 2 (T18): loaded once by __main__ and shared with :8897 (A80);
        # None = tier 1 only (dev run, most tests)
        self._tier2 = tier2

    # --- helpers ---

    def _policy(self) -> dict | None:
        """The synced policy if there is one, else the fallback (A10, A41)."""
        policy = self._sync.policy if self._sync is not None else None
        return policy if policy is not None else self._fallback_policy

    def _credentials(self, kind: str, tool: str) -> tuple[str, str] | None:
        """(agent_id, hash_key) if an event can be queued now.

        Not registered yet or no outbox: None, and one WARNING without content (A42).
        """
        agent_id = self._sync.agent_id if self._sync is not None else None
        hash_key = self._sync.hash_key if self._sync is not None else None
        if self._outbox is None or agent_id is None or hash_key is None:
            logger.warning("%s event for %s skipped: agent not registered or no outbox", kind, tool)
            return None
        return agent_id, hash_key

    def _process_of(self, flow: http.HTTPFlow) -> str | None:
        """The process name found for this flow's client connection, or None."""
        return self._processes.get(flow.client_conn.id)

    def _tell(self, tool: str, action: str, categories: list[str]) -> None:
        """Call notify for a blocked / warned / redacted decision (A61); never for logged.

        Own try/except: a broken notifier is logged (class name only, never the
        message, which we don't control) and changes nothing. It must not reach the
        hook's except, which would turn it into a "scan failed" (A50 (1)).
        categories holds category names only, never content.
        """
        if self._notify is None or action == "logged":
            return
        try:
            self._notify(tool, action, list(categories))
        except Exception as exc:  # noqa: BLE001 - see docstring
            logger.warning("[%s] notify failed (%s); %s stands", tool, type(exc).__name__, action)

    def _access_event(self, flow: http.HTTPFlow, policy: dict, tool: str, domain: str,
                      action: str) -> None:
        """Queue an ai_access event (no DLP fields)."""
        creds = self._credentials("ai_access", tool)
        if creds is None or self._outbox is None:
            return
        agent_id, _hash_key = creds
        self._outbox.put(ai_access_event(
            agent_id=agent_id,
            policy_version=policy["policy_version"],
            ai_tool=tool,
            domain=domain,
            action_taken=action,
            process=self._process_of(flow),
        ))

    def _match_event(self, flow: http.HTTPFlow, policy: dict, tool: str, domain: str, action: str,
                     text: str, matches: list[Match], others: list[Match]) -> None:
        """Queue a dlp_match event: counts, masked snippet, keyed hash (events.py).

        others: matches outside the policy's categories, masked in the snippet but
        not counted (A46, A50 (4)).
        """
        creds = self._credentials("dlp_match", tool)
        if creds is None or self._outbox is None:
            return
        agent_id, hash_key = creds
        self._outbox.put(dlp_match_event(
            agent_id=agent_id,
            policy_version=policy["policy_version"],
            hash_key=hash_key,
            ai_tool=tool,
            domain=domain,
            action_taken=action,
            text=text,
            matches=matches,
            also_mask=others,
            process=self._process_of(flow),
        ))

    def _scan_failed(self, flow: http.HTTPFlow, hook: str, why: str) -> None:
        """A50 (1): the scan failed or the hook broke: fail_mode decides (A3 rule 2).

        Sends an ai_access event with the action taken. If even this step raises
        (policy or outbox broken), the flow is refused: a hook must never end with
        an unscanned request on its way upstream.
        """
        try:
            policy = self._policy()
            if policy is None:
                return
            found = find_tool(flow.request, policy)
            if found is None:
                return  # not AI: leave it
            tool, domain = found
            action = decide(policy, tool, [], scan_failed=True)
            logger.info("[%s] %s %s -> %s (scan failed: %s)", tool, hook, domain, action, why)
            if action == "blocked":
                refuse(flow, "the request could not be scanned")
            self._tell(tool, action, [])
            self._access_event(flow, policy, tool, domain, action)
        except Exception as exc:  # noqa: BLE001 - last line of defence, see docstring
            logger.error("%s hook: fail_mode handling failed (%s); request refused",
                         hook, type(exc).__name__)
            refuse(flow, "the request could not be scanned")

    # --- hooks: each one wraps its body so nothing reaches mitmproxy's error handler ---

    def client_connected(self, client: Any) -> None:
        """A client opened a TCP connection to the proxy: find its process once (T15).

        client.peername is (ip, port) of the client's side of the socket (mitmproxy
        connection.py, Client.peername "The client's address"; read in the venv
        source, mitmproxy 12.3.1). That port is what proc.process_for_port matches
        (A71). client.id is a uuid per connection (connection.py, Connection.id),
        used as the cache key. client_connected comes before any request on that
        connection (mitmproxy docs, "Event Hooks"; not checked in a live run).

        Any error from the lookup gives None: the name is nice to have and must
        never stop a request. Only the exception class is logged.
        """
        if self._process_for_port is None:
            return
        try:
            name = self._process_for_port(client.peername[1])
        except Exception as exc:  # noqa: BLE001 - see docstring
            logger.debug("process lookup failed (%s)", type(exc).__name__)
            name = None
        self._processes[client.id] = name

    def client_disconnected(self, client: Any) -> None:
        """The client closed its connection: forget its process name (T15)."""
        self._processes.pop(client.id, None)

    def http_connect(self, flow: http.HTTPFlow) -> None:
        """A client asks to open a tunnel (CONNECT host:443), before any TLS."""
        try:
            self._http_connect(flow)
        except Exception as exc:  # noqa: BLE001 - A50 (1); only the class is logged
            logger.error("http_connect hook failed (%s)", type(exc).__name__)
            self._scan_failed(flow, "CONNECT", type(exc).__name__)

    def request(self, flow: http.HTTPFlow) -> None:
        """Called for every decrypted request, before it is sent to the server."""
        try:
            self._request(flow)
        except Exception as exc:  # noqa: BLE001 - A50 (1); only the class is logged
            logger.error("request hook failed (%s)", type(exc).__name__)
            self._scan_failed(flow, flow.request.method, type(exc).__name__)

    # --- hook bodies ---

    def _http_connect(self, flow: http.HTTPFlow) -> None:
        """Blocked tools are refused here, so nothing is decrypted for them (A4).
        Allowed tools get an ai_access 'logged' at most once per AI_ACCESS_EVERY (A43)."""
        policy = self._policy()
        if policy is None:
            return
        found = find_tool(flow.request, policy)
        if found is None:
            return  # not AI: leave it
        tool, domain = found

        action = decide(policy, tool, [])
        if action == "blocked":
            refuse(flow, f"{tool} is not allowed")
            logger.info("[%s] CONNECT %s -> blocked", tool, domain)
            self._tell(tool, "blocked", [])
            self._access_event(flow, policy, tool, domain, "blocked")  # every time (A43)
            return

        # Allowed use: report it, but not more often than AI_ACCESS_EVERY per tool.
        # The time is recorded when the event is due, even if it is skipped for not
        # being registered, so the A42 warning is capped the same way (A49).
        now = self._now()
        last = self._last_access.get(tool)
        if last is None or now - last >= AI_ACCESS_EVERY:
            self._last_access[tool] = now
            logger.info("[%s] CONNECT %s -> logged", tool, domain)
            self._access_event(flow, policy, tool, domain, "logged")

    def _request(self, flow: http.HTTPFlow) -> None:
        policy = self._policy()
        if policy is None:
            return
        req = flow.request
        found = find_tool(req, policy)
        if found is None:
            return  # not AI: leave it
        tool, domain = found

        # A50 (5): the tool may have been blocked after its tunnel opened (a new
        # policy mid-session). Refuse anything on it: any method, header or not.
        if decide(policy, tool, []) == "blocked":
            refuse(flow, f"{tool} is not allowed")
            logger.info("[%s] %s %s -> blocked (tool)", tool, req.method, domain)
            self._tell(tool, "blocked", [])
            self._access_event(flow, policy, tool, domain, "blocked")
            return

        if req.method not in SCANNED_METHODS:
            return  # A9: a GET loads a page, no prompt

        # A45: the extension already scanned and reported this one. Remove the header
        # so the AI server never sees it. (Known bypass, see the backlog.)
        if EXT_HEADER in req.headers:
            del req.headers[EXT_HEADER]
            logger.info("[%s] %s %s -> skipped (extension header)", tool, req.method, domain)
            return

        content_type = first_content_type(req)
        try:
            body = read_body(req, content_type)
        except ScanFailed:
            self._scan_failed(flow, req.method, "body too big or not decodable")
            return

        text = body_text(content_type, body)
        found_matches = scan_text(text, self._tier2)
        # A46: only categories the policy lists are counted and decide the action.
        # A50 (4): the rest are still masked in the snippet.
        matches = [m for m in found_matches if m.category in policy["dlp_categories"]]
        others = [m for m in found_matches if m.category not in policy["dlp_categories"]]
        categories = sorted({m.category for m in matches})

        action = decide(policy, tool, categories)

        if action == "redacted" and not self._redact(flow, policy, content_type, body, text, matches):
            return  # could not redact: _scan_failed already acted (A62)

        counts = {c: sum(1 for m in matches if m.category == c) for c in categories}
        logger.info("[%s] %s %s -> %s %s", tool, req.method, domain, action, counts)

        if action == "blocked":
            refuse(flow, f"{tool} / {', '.join(categories)}")
        # "warned", "redacted" and "logged" pass (A61, A62).

        self._tell(tool, action, categories)

        if matches:
            # Built from the original text and matches: the event describes what was
            # found, the snippet masks it (events.py). The rewritten body is not used.
            self._match_event(flow, policy, tool, domain, action, text, matches, others)

    def _redact(self, flow: http.HTTPFlow, policy: dict, content_type: str,
                body: str, text: str, matches: list[Match]) -> bool:
        """A62: rewrite the body with each policy match replaced, then scan it again.

        True: the rewritten body is set and clean, the request may pass as
        "redacted". False: it could not be done (RedactFailed, ScanFailed on the
        re-read, or a policy-category match left); _scan_failed has already applied
        fail_mode, and the caller must stop.

        Only the policy's matches are replaced (A46): other categories stay as sent.
        """
        req = flow.request
        try:
            new_body = redact_body(body, text, matches)
        except RedactFailed:
            # Nothing has been set yet, so with fail_mode "open" the body goes as sent.
            self._scan_failed(flow, req.method, "value not found for redaction")
            return False

        # Setting the body back (checked in the venv, mitmproxy 12.3.1, on tutils.treq
        # requests): .content = bytes re-applies Content-Encoding (a gzip body stays
        # gzip, header kept) and updates Content-Length; .text = str encodes with the
        # Content-Type charset (latin-1 stayed latin-1) and then does the same. JSON
        # is UTF-8 whatever charset says (A50 (2)), so it is encoded here, as read_body
        # decoded it.
        if is_json_type(content_type):
            req.content = new_body.encode("utf-8")
        else:
            req.text = new_body

        # Scan what will actually go upstream, read back the same way as the first time.
        try:
            again = scan_text(body_text(content_type, read_body(req, content_type)), self._tier2)
        except ScanFailed:
            self._scan_failed(flow, req.method, "rewritten body not readable")
            return False
        if any(m.category in policy["dlp_categories"] for m in again):
            self._scan_failed(flow, req.method, "match left after redaction")
            return False
        return True

