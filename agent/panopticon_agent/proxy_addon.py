"""mitmproxy addon on 127.0.0.1:8899: the proxy pipeline (T6b, T7b).

For every request to an AI tool: body text and uploaded files (extract) -> dlp.scan() ->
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
  each matched value in the body with a numbered "[REDACTED:<category>_<n>]", or
  "[CODENAME_<n>]" for a codename (A145, T72) (redact.redact_body,
  two body forms only, A70), sets the body back and scans the rewritten body again.
  With tier 2 on, what that re-scan finds is redacted too and the body scanned once
  more (A113: replacing one value can uncover a name). Anything of the policy's
  categories left after the last pass, or a body that can't be rewritten or read
  again, counts as scan failed and fail_mode decides. The event says "redacted"
  only when the rewritten body goes upstream, and counts every match redacted.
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
  tier 1 alone. It reads each extracted string on its own (extract.body_pieces,
  A113), only strings with two words, so it never sees "user\\n..." glued to a
  prompt. In the proxy it reads at most the last PROXY_TIER2_TAIL characters of those
  strings, counted from the last one (A91): Presidio takes ~2 s on 64 KB, and a chat
  body carries the history with the new prompt last. Its offsets are shifted to the
  joined text, so the snippet and redaction see the right place. Tier 1 still scans
  all of the joined text. Any error from tier 2 counts as "no tier-2 matches" for
  that string, never as scan failed (T22a card): tier 2 adds findings, so losing it
  must not block traffic tier 1 already passed. That includes .ready raising, scan()
  returning a non-list or failing mid-way, and matches with impossible offsets
  (dropped), all handled in localscan.tier2_matches, which both entry points share (A93).

- Tier 3 (GLiNER: project names, codenames, company names, passwords; T73,
  dlp/tier3.py) is optional the same way and runs after tier 2, on the same pieces,
  under the same PROXY_TIER2_TAIL limit and through the same tier2_matches guard;
  Tier3 itself reads at most 2,000 characters of each piece, its first 1,000 and
  its last 1,000 (tier3.HEAD_CHARS, tier3.TAIL_CHARS, T76; for speed). A tier-3 match that shares a character with a tier-1 or tier-2 match
  is dropped (tier3.outside; a confidential_doc passage doesn't count): tier 3 is
  the least precise. Tier3 never matches our own placeholders, so the re-scan after
  redaction doesn't tag "[REDACTED:api_key_1]" again. Its matches go through the same
  policy filter, redaction and numbered placeholders (T72) as every other match. With
  tier 2 or tier 3 on, redaction makes the second pass (A113): both read the words
  around a value.

- Only AI hosts are decrypted (T30, A116, B3). The PAC file sends only AI domains
  here (A1), but a client can reach the proxy another way (HTTPS_PROXY set by a
  tool). allow_patterns() turns the same policy list into mitmproxy's `allow_hosts`
  option, so mitmproxy itself passes any other CONNECT through as a plain tunnel,
  never opened. __main__.py sets the option and updates it when the policy changes.
  mitmproxy also decrypts when only the TLS SNI names an AI domain (T60, B61), so
  next_layer turns such a tunnel back into a plain one unless its real target is AI.

- One bad request can't stall or exhaust the proxy (T33, A120; B63, B32). mitmproxy
  runs every connection on one asyncio loop, so a scan inside the hook (some built
  bodies take 6-19 s) froze them all. `request` is a coroutine that waits for the
  work done in the addon's one worker thread; the loop stays free. read_body
  undoes gzip/deflate/br/zstd itself in steps and stops past MAX_SCAN_BYTES, so a
  small compressed body can't expand to gigabytes in memory.

- Desktop apps that pin their certificates (T45, B2) reject our CA, so the TLS
  handshake with them fails and no request ever reaches the request hook.
  tls_failed_client reports that use as an ai_access "logged" with the process
  name, under the same once-per-tool-per-5-minutes cap as an allowed CONNECT (A43):
  one timer per tool, shared by both hooks. Non-AI hosts are ignored. Only the
  tool, the policy's domain and the process name are used, never anything else of
  the handshake.

- File uploads (T46): a multipart/form-data body is split with the stdlib email
  parser (extract.body.split_body, once per scan; nested multipart parts are opened,
  and more than MAX_MULTIPART_PARTS parts is a failed scan, so fail_mode decides):
  its text fields are scanned like any prompt, and each file
  part is read with extract.files.file_text (text, PDF, Office, images; within its
  10 MB cap) and scanned on its own. Each file gives one upload event (name, size,
  counts, masked snippet, hash; scanned false when it could not be read). The request
  gets the most severe action of its prompt and its files. In redact mode a text
  file is masked in place in the body, like the prompt; any other file with a match
  blocks the request (architecture doc, v1: no redaction inside files). A file that
  can't be read follows fail_mode. A refused request's events all say "blocked".

- A 403 looks like the provider's own error (T47): a JSON request gets
  {"error": {"message": ..., "type": "panopticon_blocked"}}, the shape OpenAI,
  Anthropic and Google errors share, so the app shows the message instead of failing
  to parse our body; any other request gets the message as plain text. A DLP block's
  message is the policy's coach_message. Apps retry a refused prompt, so the same
  content_hash blocked again on the same tool within BLOCK_REPEAT_EVERY gives no new
  event: the server sees one event per prompt, not one per retry.

- WebSocket prompts (T44, Q-3): websocket_message scans each text message the client
  sends to an AI host, with the same tier 1 + tier 2 scan and decide() as a request
  body, on the same worker thread. block drops the message, redact rewrites its text,
  warn notifies; messages from the server are only read to put values back (T72,
  below), binary messages are left alone. A socket whose handshake carried
  X-Panopticon-Ext from a browser is skipped (A128).

- Values back in the answer (T72, unredact.py): a redacted request keeps the map
  placeholder -> real value in flow.metadata[PLACEHOLDERS_KEY], in memory only (card
  row 2). The response hook, after the T54 account step, reads the answer as text
  (decompressed, at most MAX_SCAN_BYTES; over it the answer is left as it is), puts
  the values back (JSON-escaped in JSON and SSE answers, HTML-escaped in HTML), sets the body again and
  drops the map. On a WebSocket the map belongs to the connection (one dict for all
  its client messages, so the numbers never repeat) and server text messages get
  whole placeholders put back; websocket_end drops it. Any error leaves the answer
  as the AI sent it (card row 8). --no-unredact (unredact=False) keeps no map.
  mitmproxy holds the whole answer before the response hook unless
  stream_large_bodies is set, which we never set (unverified on a real ChatGPT
  stream, card row 5).

- Company vs personal accounts (T54, tenants.py): when the policy names a
  tenant-restriction header for the tool (policy["tenants"]), the request hook removes
  any copy the client sent and sets the policy's, on every request to that tool, before
  the scan and also when the extension header skips the scan; the tenant in force is
  kept in flow.metadata (A143). The response hook reads the outcome (status code and
  error code only, at most 64 KB decompressed, the body is never kept): a refusal
  from the provider whose header was set makes the tool "personal" and sends one
  ai_access "blocked" (at most once per tool per 5 minutes, A144); a 2xx to a POST
  makes it "corporate" (A143). Events of that tool carry that `account` while the
  policy still sets the same tenant; without one, or before any answer, the field is
  left out (T54 card).

Hooks used: client_connected, client_disconnected, http_connect, next_layer,
tls_failed_client, request, response, websocket_message, websocket_end, done.

This module reads no file when it is imported (A109): the installed agent has only
the package, not contract/examples, so an import-time read crashed
`python -m panopticon_agent` there. The `mitmdump -s` dev run lives in dev_addon.py.
"""
import asyncio
import codecs
import gzip
import json
import logging
import re
import sys
import time
import zlib
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import brotli
from mitmproxy import http
from mitmproxy.net.http.headers import infer_content_encoding
from mitmproxy.proxy.layers.tcp import TCPLayer
from mitmproxy.proxy.layers.tls import ClientTLSLayer, ServerTLSLayer

# The same zstd module mitmproxy imports (net/encoding.py:15-18, venv source, mitmproxy
# 12.3.1, read): installed with mitmproxy, no new dependency. brotli likewise
# (net/encoding.py:13; "Brotli" in mitmproxy's Requires). Sure.
if sys.version_info >= (3, 14):
    from compression import zstd
else:  # pragma: no cover
    from backports import zstd

from panopticon_agent.dlp import Match, drop_overlaps, scan
from panopticon_agent.dlp.keywords import piece_keyword_matches
from panopticon_agent.dlp.tier2 import Tier2
# tier3 imports no gliner at import time (only inside Tier3), so this is safe without
# the tier3 extra.
from panopticon_agent.dlp.tier3 import Tier3, outside
from panopticon_agent.events import ai_access_event, content_hash, dlp_match_event
# is_json_type lives in extract.body (T64, B35): one rule for the proxy and the extractor.
from panopticon_agent.extract.body import TooManyParts, UploadPart, is_json_type, split_body
from panopticon_agent.extract.files import file_text
from panopticon_agent.localscan import tier2_matches
from panopticon_agent.outbox import EventQueue
from panopticon_agent.policy import decide
from panopticon_agent.redact import RedactFailed, redact_body
from panopticon_agent.tenants import is_tenant_refusal, set_tenant_header, tenant_for
from panopticon_agent.unredact import (PLACEHOLDER, restore_html, restore_json, restore_sse,
                                       restore_text)

logger = logging.getLogger(__name__)

# Architecture doc ("scan at most 10 MB", T6b card). A bigger body is not scanned and
# follows fail_mode. Sure: project constant, not a measured limit.
MAX_SCAN_BYTES = 10 * 1024 * 1024

# A43: at most one allowed-use ai_access event per tool every 5 minutes. Sure (decided).
AI_ACCESS_EVERY = 300.0

# T47 card row 2: the same content_hash blocked again by the same tool within this many
# seconds is the app retrying: no new event. Counted from the last event queued for it,
# like A43's cap. Sure (decided, card); the value is a choice, not measured.
BLOCK_REPEAT_EVERY = 60.0

# T47 card row 1: error.type in the JSON body of our 403. Sure (decided, card).
BLOCK_ERROR_TYPE = "panopticon_blocked"

# A45 / architecture doc ("Working with the agent"): the browser extension sets this
# header when it has already scanned and reported the prompt. Header names in
# mitmproxy's Headers are case-insensitive (checked in the venv, mitmproxy 12.3.1:
# "x-panopticon-ext" in headers is True for "X-Panopticon-Ext"). Sure.
EXT_HEADER = "X-Panopticon-Ext"

# A128 (B31, T40 card row 1): EXT_HEADER is honoured only when the client connection's
# process (client_connected -> proc.process_for_port) has one of these names, compared
# case-insensitively (stored lower-case). Chromium-family browsers the extension runs in.
# Unverified until the live run: on macOS Chrome's requests come from the
# "... Helper" process; the advisor checks the real names with proc.py on the Mac.
BROWSER_PROCESSES = frozenset(name.lower() for name in (
    "Google Chrome", "Google Chrome Helper", "chrome", "chrome.exe",
    "Microsoft Edge", "Microsoft Edge Helper", "msedge", "msedge.exe",
    "Brave Browser", "Brave Browser Helper", "brave", "brave.exe",
    "chromium", "Chromium Helper",
))

# T44 (A128): the key in flow.metadata that marks a WebSocket whose handshake carried
# EXT_HEADER from a browser; its messages are not scanned. Our own name. Sure.
EXT_SKIP_KEY = "panopticon_ext_skip"

# T54: the key in flow.metadata for a request on which we set the tenant header; holds
# (tool, domain, (header lowercased, value)) as they were at request time (A143). Only
# those responses say anything about the account. Our own name. Sure.
TENANT_KEY = "panopticon_tenant"

# T72 (card row 2): the key in flow.metadata for the map placeholder -> real value of a
# redacted request (or of a WebSocket connection). In memory only; never logged. Ours. Sure.
PLACEHOLDERS_KEY = "panopticon_placeholders"

# T54, A143: a refusal is a short JSON error; a response body bigger than this (raw or
# decompressed) is not read for an error code, and decompressing stops at this size.
# Keeps the response hook, which runs on mitmproxy's event loop, cheap. Our choice,
# not measured. Sure (decided).
MAX_REFUSAL_BYTES = 64 * 1024

# A91: tier 2 runs on at most the last 8 KB (characters) of the extracted text in the
# proxy; Presidio takes ~20 ms on 1 KB and ~2 s on 64 KB (T18 re-review). Sure (decided).
PROXY_TIER2_TAIL = 8 * 1024

# T46: the contract's limits on the upload object (agent-event.schema.json, upload:
# file_name maxLength 255, mime_type maxLength 127). Sure.
MAX_FILE_NAME = 255
MAX_MIME_TYPE = 127

# Severity of the request's actions, least to most: the request gets the most severe
# action of its prompt and its files (T46). Same order as policy.decide's rules
# (blocked first; MODE_TO_ACTION maps monitor/warn/redact/block in this order). Sure.
ACTION_ORDER = ("logged", "warned", "redacted", "blocked")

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
    """'ChatGPT.com.:443' -> 'chatgpt.com' (A47): lowercase, no :port, one trailing dot dropped."""
    host = host.strip().lower()
    # Drop a :port. A host with more than one ":" is a bare IPv6 address, which is
    # never an AI domain; leave it as it is.
    if host.count(":") == 1:
        host = host.split(":", 1)[0]
    # A trailing dot is the DNS root: "chatgpt.com." is the same name as "chatgpt.com".
    # T66 (B78): only one dot is dropped, like allow_patterns and the PAC, so
    # "chatgpt.com.." stays "chatgpt.com." and is not an AI host anywhere.
    return host[:-1] if host.endswith(".") else host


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
    is normalised like match_host's (A47: lowercase, one trailing dot dropped) and escaped, so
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


def _tenant_key(tenant: dict) -> tuple[str, str]:
    """(header lowercased, value): which tenant a request was sent for (T54, A143)."""
    return tenant["header"].lower(), tenant["value"]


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


# T33 (A120, B32): read_body undoes Content-Encoding itself, asking each decoder for at
# most this many bytes per call and stopping once the total passes its cap. A
# fixed small step keeps memory near the cap even when a decoder overshoots its limit:
# brotli 1.2.1's Decompressor.process(..., output_buffer_limit=1000) returned 32,752
# bytes (run in the venv). Sure (measured); the value itself is a choice, not a limit.
DECOMPRESS_STEP = 64 * 1024

# The Content-Encoding values mitmproxy decodes (net/encoding.py:223-231, custom_decode;
# venv source, mitmproxy 12.3.1, read). "none" and "identity" mean "not compressed".
# mitmproxy reads "deflateraw" with the same function as "deflate". Sure (source read).
NOT_COMPRESSED = ("", "identity", "none")
COMPRESSED = ("gzip", "deflate", "deflateraw", "br", "zstd")


class _TooBig(Exception):
    """Internal: the decompressed body passed its cap."""


def _add(out: bytearray, chunk: bytes, cap: int) -> None:
    """Append chunk, stopping as soon as the output passes cap."""
    out += chunk
    if len(out) > cap:
        raise _TooBig()


def _inflate(raw: bytes, wbits: int, cap: int) -> bytes:
    """zlib in steps (gzip, zlib or raw deflate, chosen by wbits), capped.

    zlib.decompressobj(...).decompress(data, max_length) returns at most max_length
    bytes and keeps the input it has not read yet in unconsumed_tail; eof turns True
    at the end of the stream and unused_data holds any bytes after it (Python docs,
    zlib "Decompression objects"). Sure.
    """
    d = zlib.decompressobj(wbits)
    out = bytearray()
    data = raw
    while not d.eof:
        chunk = d.decompress(data, DECOMPRESS_STEP)  # never 0: 0 would mean "no limit"
        _add(out, chunk, cap)
        data = d.unconsumed_tail
        if not data and not chunk:
            break  # all input read, nothing more comes out: the stream is cut short
    if not d.eof or d.unused_data:
        # Cut short, or bytes after the end (a second gzip member, junk): we would not
        # scan all of it, so it is not scanned at all.
        raise ScanFailed()
    return bytes(out)


def _unbrotli(raw: bytes, cap: int) -> bytes:
    """brotli in steps, capped.

    brotli 1.2.1 (venv, brotli.py; Decompressor.process docstring read, and run):
    process(data, output_buffer_limit=n) stops growing its output near n; while more
    output is pending, it is called again with b"". is_finished() is True at the end
    of the stream. Run in the venv: a cut stream returns b"" without finishing, and
    bytes after the end raise brotli.error. Sure (measured).
    """
    d = brotli.Decompressor()
    out = bytearray()
    _add(out, d.process(raw, output_buffer_limit=DECOMPRESS_STEP), cap)
    while not d.is_finished():
        chunk = d.process(b"", output_buffer_limit=DECOMPRESS_STEP)
        if not chunk:
            raise ScanFailed()  # all input read and not finished: cut short
        _add(out, chunk, cap)
    return bytes(out)


def _unzstd(raw: bytes, cap: int) -> bytes:
    """zstd in steps, capped, with the module mitmproxy imports (net/encoding.py:15-18).

    ZstdDecompressor.decompress(data, max_length) (venv, Python 3.14.7
    compression.zstd, docstring read, and run): returns at most max_length bytes;
    needs_input is False while more output is pending (call again with b""); eof is
    True at the end of a frame and unused_data holds the bytes after it. A cut
    stream ends with needs_input True and eof False. Sure (measured).
    """
    d = zstd.ZstdDecompressor()
    out = bytearray()
    _add(out, d.decompress(raw, DECOMPRESS_STEP), cap)
    while not d.eof and not d.needs_input:
        _add(out, d.decompress(b"", DECOMPRESS_STEP), cap)
    if not d.eof or d.unused_data:
        raise ScanFailed()  # cut short, or bytes after the frame (see _inflate)
    return bytes(out)


def decompress_capped(raw: bytes, content_encoding: str,
                      cap: int = MAX_SCAN_BYTES) -> bytes:
    """Undo Content-Encoding without ever holding more than about cap bytes.

    T33 (A120, B32): mitmproxy's get_content decompresses the whole body in memory,
    so a 10 MB body could expand to gigabytes before any size check. Here each
    decoder works in steps of DECOMPRESS_STEP and stops once the output passes
    cap (MAX_SCAN_BYTES for a request body; MAX_REFUSAL_BYTES for a refusal, T54,
    A143). Over the cap, a broken or cut stream, bytes after the end, more
    than one encoding ("gzip, br") or an encoding we don't know -> ScanFailed.

    content_encoding is mitmproxy's headers.get("content-encoding"): repeated headers
    come joined with ", " (checked in the venv for Content-Type, see
    first_content_type). mitmproxy itself decodes one encoding only: the whole value,
    lowercased, is the key into custom_decode (net/encoding.py:54, 67). Sure (read).
    The same rules for each encoding as mitmproxy's decoders (net/encoding.py:152-212):
    gzip with wbits 47 (gzip or zlib header), deflate with a zlib header first and
    raw deflate (-15) if that fails. An empty body is b"" for a known encoding;
    with an unknown one it is ScanFailed like any other body (A127; mitmproxy's
    get_content(strict=True) raises on it too, checked in the venv by the T33 review).
    """
    ce = content_encoding.strip().lower()
    if ce in NOT_COMPRESSED:
        if len(raw) > cap:
            raise ScanFailed()
        return raw
    if ce not in COMPRESSED:
        # Unknown, or several encodings in a row: we can't read it, so it isn't scanned.
        raise ScanFailed()
    if not raw:
        return b""
    try:
        if ce == "gzip":
            return _inflate(raw, 47, cap)
        if ce in ("deflate", "deflateraw"):
            try:
                return _inflate(raw, 15, cap)
            except zlib.error:  # no zlib header: raw deflate, as mitmproxy does
                return _inflate(raw, -15, cap)
        if ce == "br":
            return _unbrotli(raw, cap)
        if ce == "zstd":
            return _unzstd(raw, cap)
    except _TooBig as exc:
        raise ScanFailed() from exc
    except (zlib.error, brotli.error, zstd.ZstdError, EOFError) as exc:
        raise ScanFailed() from exc
    raise AssertionError(ce)  # not reached: every name in COMPRESSED returns above


def compress(data: bytes, content_encoding: str) -> bytes:
    """Apply Content-Encoding to a rewritten body ourselves (T60, B67).

    mitmproxy's `.content = ...` compresses through net/encoding.encode, which keeps
    one module-wide cache (`_cache`) and is not safe to call from our worker thread
    while the loop thread uses it. So the redacted body is compressed here, with the
    same settings mitmproxy uses (net/encoding.py:167-220, custom_encode; venv source,
    mitmproxy 12.3.1, read): gzip level 1 with mtime 0, zlib (with header) level 1 for
    both deflate and deflateraw, brotli quality 0, zstd level 1. Sure (source read).

    content_encoding is read the same way as in decompress_capped. Only names
    decompress_capped accepts reach here (the body was read with it first); anything
    else raises ScanFailed.
    """
    ce = content_encoding.strip().lower()
    if ce in NOT_COMPRESSED:
        return data
    if ce == "gzip":
        return gzip.compress(data, compresslevel=1, mtime=0)
    if ce in ("deflate", "deflateraw"):
        return zlib.compress(data, 1)
    if ce == "br":
        return brotli.compress(data, quality=0)
    if ce == "zstd":
        return zstd.compress(data, level=1)
    raise ScanFailed()


def set_body(request: http.Request, data: bytes) -> None:
    """Put a rewritten (uncompressed) body back on the request, compressed by us (B67).

    Sets raw_content directly, so nothing of mitmproxy's encode path (or its cache)
    runs, and updates Content-Length the way mitmproxy's set_content does
    (http.py:378-383, venv source, mitmproxy 12.3.1, read): not when the request has
    a Transfer-Encoding header. Sure (source read).
    """
    request.raw_content = compress(data, request.headers.get("content-encoding", ""))
    if "transfer-encoding" not in request.headers:
        request.headers["content-length"] = str(len(request.raw_content))


def read_body(request: http.Request, content_type: str) -> str:
    """The request body as text. Raises ScanFailed when it is too big or can't be decoded.

    See read_body_and_bom; this is the same without the BOM flag.
    """
    return read_body_and_bom(request, content_type)[0]


def read_body_and_bom(request: http.Request, content_type: str) -> tuple[str, bool]:
    """The request body as text, and whether a JSON body started with a UTF-8 BOM.

    Raises ScanFailed when the body is too big or can't be decoded.

    How mitmproxy holds the body (checked in the venv, mitmproxy 12.3.1, by running
    tutils.treq flows and reading mitmproxy/http.py, net/http/headers.py and
    net/encoding.py):
    - raw_content is the bytes as sent; None when the body was streamed and never
      held, so there is nothing to scan.
    - Content-Encoding is undone here by decompress_capped (T33, A120), not by
      mitmproxy's get_content, which has no size limit (B32). Nothing here calls
      get_content, get_text, .content or .text: they would decompress again, uncapped.
    - The charset is chosen by mitmproxy's infer_content_encoding (a BOM first, then
      the Content-Type charset, then utf-8 for json/html/xml/js/css, else latin-1;
      net/http/headers.py, venv source read), given the FIRST Content-Type header
      only (content_type, A50 (6)): headers.get() would join a second header in.
    - A127 (B32): the bytes are then decoded with bytes.decode(charset), never with
      mitmproxy's encoding.decode. encoding.decode also runs compressions (gzip,
      deflate, br, zstd: custom_decode) and Python's bytes-to-bytes codecs (bz2_codec,
      zlib_codec, hex_codec, ...) with no size cap, so "charset=gzip" on a small bomb
      expanded it to 25 MB (T33 review, measured). bytes.decode accepts text encodings
      only: run in the venv (Python 3.14.7), gzip, br, zstd, deflate, deflateraw,
      identity and none raise LookupError "unknown encoding"; bz2_codec, zlib_codec,
      hex_codec, base64_codec, quopri_codec, uu_codec, rot_13 (and the aliases bz2,
      zlib, hex, base64, ...) raise LookupError "not a text encoding". None of them
      gets through, so no name list is needed. Sure (measured). LookupError is not a
      ValueError (checked), so both are caught. Neither message is logged.

    A50 (2): JSON is always UTF-8 (RFC 8259, 8.1), whatever charset says; the AI
    server reads it as UTF-8, so we decode the bytes as UTF-8 ourselves (utf-8-sig:
    a leading BOM is dropped, A121). A127: whether there was one is read from these
    same capped bytes and returned, so _redact can put it back without reading the
    body through mitmproxy.
    """
    raw = request.raw_content
    if raw is None or len(raw) > MAX_SCAN_BYTES:
        raise ScanFailed()
    content = decompress_capped(raw, request.headers.get("content-encoding", ""))
    try:
        if is_json_type(content_type):
            # A121 (B36): utf-8-sig drops a leading BOM (EF BB BF), which json.loads
            # rejects; without a BOM it is plain utf-8. Sure (Python codecs docs).
            return content.decode("utf-8-sig"), content.startswith(codecs.BOM_UTF8)
        charset = infer_content_encoding(content_type, content)
        return content.decode(charset), False
    except (ValueError, LookupError) as exc:  # UnicodeDecodeError is a ValueError
        raise ScanFailed() from exc


def has_two_words(text: str) -> bool:
    """True if text has whitespace between two non-space characters (A113).

    "call Maria now" -> True; "user", "gpt-4o", a UUID, "  x  " -> False. str.split()
    with no argument splits on any run of whitespace and drops the empty ends, so two
    or more parts means two words. Sure (Python docs, str.split).
    """
    return len(text.split()) >= 2


def tier2_piece_matches(pieces: list[str], tier2: Tier2 | Tier3 | None,
                        name: str = "tier 2") -> list[Match]:
    """Tier 2 on each extracted string on its own, offsets in "\\n".join(pieces) (A113).

    T73: tier 3 goes through here too (same .ready / .scan shape), with name "tier 3"
    for the log lines, so it gets the same pieces, limit and guard as tier 2.

    - Each piece is scanned alone, so Presidio never reads "user\\n..." glued to a
      prompt (T23 smoke run: a false name and a missed one).
    - A piece without two words (a role, a model name, a UUID) is skipped: that is
      where the false names came from, and it saves calls on bodies with dozens of
      short fields. Trade-off (card): a surname alone in its own field is not found.
    - A91's limit: pieces are taken from the last one backwards until
      PROXY_TIER2_TAIL characters of piece text have been passed; the "\\n" joiners
      are not counted. A piece that crosses the limit is read from its tail. Every
      piece's characters count, skipped ones too, as the old tail of the joined text did.
    - Each piece goes through localscan.tier2_matches (shared with :8897), which
      never raises and drops bad offsets (A93). Because each piece is its own call,
      a fault in one piece gives [] for that piece only; the others are kept.
    """
    if tier2 is None:
        return []

    # Where each piece starts in the joined text: after every earlier piece and its "\n".
    starts: list[int] = []
    position = 0
    for piece in pieces:
        starts.append(position)
        position += len(piece) + 1

    found: list[Match] = []
    budget = PROXY_TIER2_TAIL  # piece characters still allowed (A91)
    for index in range(len(pieces) - 1, -1, -1):  # last piece first
        if budget <= 0:
            break
        piece = pieces[index]
        # The part of this piece inside the limit: all of it, or its last `budget` chars.
        cut = max(0, len(piece) - budget)
        budget -= len(piece) - cut
        if not has_two_words(piece[cut:]):
            continue
        # tier2_matches reads piece[cut:] and gives offsets in the piece; add the
        # piece's start to get offsets in the joined text.
        for m in tier2_matches(piece, tier2, cut, name):
            found.append(Match(m.category, m.value, m.start + starts[index], m.end + starts[index]))
    # Back in text order (the loop went from the end).
    found.sort(key=lambda m: (m.start, m.end))
    return found


def scan_pieces(pieces: list[str], tier2: Tier2 | None,
                keywords: list[str] | None = None, fingerprints: dict | None = None,
                hash_key: str | None = None, *, tier3: Tier3 | None = None) -> list[Match]:
    """Tier 1 on the joined text plus tiers 2 and 3 per piece, overlaps dropped as in tier 1 (A27).

    Tier 1 reads the joined text, exactly as before T23 (A113): its regexes don't
    depend on the words around a value. `keywords` is the policy's codename list (T55):
    they are looked for in each piece on its own (piece_keyword_matches), so a
    two-word codename never matches across the "\n" between two fields (T55 fix round).
    fingerprints and hash_key (T56, A146): the synced document fingerprint set; with
    both, tier 1 also finds confidential_doc on the joined text.
    tier3 (T73): run after tier 2 (keyword, so the positional callers are unchanged);
    its matches that share a character with a tier-1 or tier-2 match (not
    confidential_doc) are dropped.
    """
    joined = "\n".join(pieces)
    # scan(text) with one argument when there is no fingerprint set, exactly as before
    # T55/T56: tests replace scan with one-argument fakes, and a policy without keywords
    # or fingerprints must behave as it did. Codenames are never passed to scan() here.
    found = (scan(joined, fingerprints=fingerprints, hash_key=hash_key)
             if fingerprints is not None and hash_key is not None else scan(joined))
    found += piece_keyword_matches(pieces, keywords)
    found = drop_overlaps(found + tier2_piece_matches(pieces, tier2))
    if tier3 is None:
        return found
    return drop_overlaps(found + outside(tier2_piece_matches(pieces, tier3, "tier 3"), found))


def refuse(flow: http.HTTPFlow, message: str) -> None:
    """Answer the request ourselves with a 403, so it never reaches the AI server.

    T47: shaped like the provider's own error, so the app shows `message`. When the
    request was JSON (its first Content-Type, A50 (6)): {"error": {"message": message,
    "type": "panopticon_blocked"}}. The OpenAI, Anthropic and Google APIs all answer
    errors as a JSON object whose "error" holds a "message" (their public API error
    docs; from memory, not re-checked here, so unverified in detail: Anthropic also
    puts "type": "error" at the top level). Anything else (a form, a CONNECT with no
    body) gets the message as text/plain.

    Setting flow.response in a request or http_connect hook makes mitmproxy answer
    the client without contacting the server (mitmproxy docs, "Event Hooks"; the
    T1 addon already blocked this way). Not re-checked against a live mitmdump in
    T6b (AGENTS.md: no long-running proxy); the tests only see flow.response set.
    message must never contain content from the body. Never raises on a broken
    request: _scan_failed's last line of defence calls it, so if the Content-Type
    can't be read the answer is plain text.
    """
    try:
        as_json = is_json_type(first_content_type(flow.request))
    except Exception:  # noqa: BLE001 - see docstring; a 403 must still be set
        as_json = False
    if as_json:
        flow.response = http.Response.make(
            403,
            json.dumps({"error": {"message": message, "type": BLOCK_ERROR_TYPE}}),
            {"Content-Type": "application/json"},
        )
    else:
        flow.response = http.Response.make(
            403, message, {"Content-Type": "text/plain; charset=utf-8"},
        )


def coach_or(policy: dict, fallback: str) -> str:
    """The policy's coach_message (T47), or fallback when it is missing or empty.

    The schema requires coach_message as a string but allows "" (policy.schema.json);
    an empty 403 would tell the employee nothing, so the reason is shown instead.
    """
    coach = policy.get("coach_message")
    return coach if isinstance(coach, str) and coach.strip() else fallback


@dataclass
class _Upload:
    """One uploaded file of a multipart request, as scanned (T46)."""
    part: UploadPart
    kind: str  # extract.files kind: "text", "pdf", "docx", ..., "unknown"
    scanned: bool  # False: file_text could not read it; fail_mode decides
    text: str  # the text read out of it ("" when not scanned)
    matches: list[Match]  # the policy's categories (A46)
    others: list[Match]  # other categories, masked in the snippet only (A50 (4))
    action: str  # what this file alone would get


def text_file_texts(uploads: list[UploadPart]) -> list[str]:
    """The text of every upload that is a text file, in body order (T46).

    These are the files redaction may mask in place (card row 2). _redact reads them
    again from the rewritten body's uploads with this same function, so the order and
    the choice of files match the first scan.
    """
    texts: list[str] = []
    for part in uploads:
        read = file_text(part.data, part.file_name)
        if read.scanned and read.kind == "text":
            texts.append(read.text)
    return texts


def upload_event(event: dict, part: UploadPart, scanned: bool) -> dict:
    """An ai_access or dlp_match event from events.py turned into an upload event (T46).

    Only event_type changes and the contract's upload object is added (file name,
    size, the part's media type, scanned), so the DLP fields (counts, masked snippet,
    keyed hash) are built by the same code as every other event. The name and the
    media type are cut to the contract's maxLength. The caller never passes a
    "redacted" event: the contract allows "redacted" on dlp_match only.
    """
    upload: dict[str, Any] = {
        "file_name": part.file_name[:MAX_FILE_NAME],
        "size_bytes": len(part.data),
        "scanned": scanned,
    }
    if part.content_type:
        upload["mime_type"] = part.content_type[:MAX_MIME_TYPE]
    return {**event, "event_type": "upload", "upload": upload}


def in_segment(matches: list[Match], start: int, length: int) -> list[Match]:
    """The matches that start inside text[start:start + length], moved to offsets there."""
    # replace() keeps every other field, the confidential_doc label too (T56)
    return [replace(m, start=m.start - start, end=m.end - start)
            for m in matches if start <= m.start < start + length]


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
        unredact: bool = True,
        tier3: Tier3 | None = None,
    ) -> None:
        # sync: anything with .policy, .agent_id and .hash_key (the real Sync, or a fake);
        # .fingerprints too for confidential_doc (T56), optional
        self._sync = sync
        self._outbox = outbox
        self._now = now  # the clock for the ai_access cap; tests pass a fake one
        self._fallback_policy = fallback_policy
        # notify(tool, action, categories): the tray notifier (T8, A61); None = no notices
        self._notify = notify
        # tool -> when its last allowed-use ai_access event was due (A43, A49);
        # shared by http_connect and tls_failed_client (T45)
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
        # Tier 3 (T73, GLiNER): loaded once by __main__ and shared with :8897 the same
        # way; None = off (--no-tier3, the extra not installed, most tests)
        self._tier3 = tier3
        # T72: put real values back into the answer of a redacted request; False
        # (--no-unredact) keeps no map, so answers are never touched
        self._unredact = unredact
        # T33 (A120): the one thread that runs the request hook's body, off mitmproxy's
        # event loop. One worker, so Presidio, the outbox and notify see one request at
        # a time, as before. The thread starts on the first request (concurrent.futures
        # starts workers on submit); done() shuts it down.
        self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="panopticon-scan")
        # (tool, source, content_hash) -> when its last blocked event was queued (T47, T46).
        # Only touched on the worker thread, so no lock.
        self._last_block: dict[tuple[str, str, str], float] = {}
        # T54: tool -> (tenant, "corporate" or "personal"), from the last answer to a
        # request that carried the tenant header; tenant is (header lowercased, value)
        # as sent (A143). Written by the response hook (event loop), read by the
        # worker; single dict get/set, atomic in CPython (GIL), so no lock.
        self._accounts: dict[str, tuple[tuple[str, str], str]] = {}
        # T54, A144: tool -> when its last tenant-refusal ai_access was due (A43 cap).
        # Only touched on the event loop (response hook), so no lock.
        self._last_refusal: dict[str, float] = {}

    # --- helpers ---

    def _policy(self) -> dict | None:
        """The synced policy if there is one, else the fallback (A10, A41)."""
        policy = self._sync.policy if self._sync is not None else None
        return policy if policy is not None else self._fallback_policy

    def _fingerprints(self) -> tuple[dict | None, str | None]:
        """(fingerprint set, hash_key) for scan_pieces (T56, A146), read fresh on every
        scan so a set the sync thread swaps in is used from the next request. A sync
        without .fingerprints (an older fake) or not registered yet: (None, None)."""
        if self._sync is None:
            return None, None
        return getattr(self._sync, "fingerprints", None), self._sync.hash_key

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

    def _account(self, policy: dict, tool: str) -> str | None:
        """The account for this tool's events (T54), or None to leave the field out.

        Only while the policy still sets the same tenant (header and value) that the
        answer was for (A143): what we saw under another tenant, or once the header is
        gone, says nothing.
        """
        tenant = tenant_for(policy, tool)
        if tenant is None:
            return None
        seen = self._accounts.get(tool)
        if seen is None or seen[0] != _tenant_key(tenant):
            return None
        return seen[1]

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
        self._queue_access(policy, tool, domain, action, self._process_of(flow),
                           self._account(policy, tool))

    def _queue_access(self, policy: dict, tool: str, domain: str, action: str,
                      process: str | None, account: str | None = None) -> None:
        """Queue an ai_access event for a known process name (or None).

        account (T54): None leaves it out (allowed CONNECT and failed handshakes,
        nothing decrypted); the tenant refusal passes "personal" (A144).
        """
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
            process=process,
            account=account,
        ))

    def _allowed_use(self, policy: dict, tool: str, domain: str, process: str | None,
                     what: str) -> None:
        """Report allowed use: an ai_access 'logged', at most once per AI_ACCESS_EVERY
        per tool (A43). Shared by http_connect and tls_failed_client (T45), so a
        CONNECT followed by a failed handshake of the same app gives one event.

        The time is recorded when the event is due, even if it is skipped for not
        being registered, so the A42 warning is capped the same way (A49).
        """
        now = self._now()
        last = self._last_access.get(tool)
        if last is None or now - last >= AI_ACCESS_EVERY:
            self._last_access[tool] = now
            logger.info("[%s] %s %s -> logged", tool, what, domain)
            self._queue_access(policy, tool, domain, "logged", process)

    def _is_retry(self, tool: str, matches: list[Match], source: str = "") -> bool:
        """True if this block repeats one reported within BLOCK_REPEAT_EVERY (T47 row 2).

        The key is the tool, the source ("" for the prompt, the file name for an
        upload, T46) and the event's own content_hash (events.content_hash, Q-9), so
        "the same prompt" means the same matched values, as the server sees it, and a
        file holding the same card as the prompt is still reported once itself. Not registered yet (no hash_key): False; _match_event then skips the event
        anyway (A42). Entries older than the window are dropped here, so the dict
        holds at most the prompts blocked in the last minute.
        """
        hash_key = self._sync.hash_key if self._sync is not None else None
        if hash_key is None:
            return False
        now = self._now()
        self._last_block = {k: t for k, t in self._last_block.items()
                            if now - t < BLOCK_REPEAT_EVERY}
        key = (tool, source, content_hash(matches, hash_key))
        if key in self._last_block:
            return True
        self._last_block[key] = now
        return False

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
            account=self._account(policy, tool),
        ))

    def _upload_event(self, flow: http.HTTPFlow, policy: dict, tool: str, domain: str,
                      action: str, upload: _Upload) -> None:
        """Queue one upload event for a file (T46): name, size, counts, snippet, hash.

        With matches the DLP fields come from dlp_match_event on the file's own text;
        without, from ai_access_event (empty counts, no snippet, no hash).
        """
        creds = self._credentials("upload", tool)
        if creds is None or self._outbox is None:
            return
        agent_id, hash_key = creds
        account = self._account(policy, tool)
        if upload.matches:
            event = dlp_match_event(
                agent_id=agent_id, policy_version=policy["policy_version"],
                hash_key=hash_key, ai_tool=tool, domain=domain, action_taken=action,
                text=upload.text, matches=upload.matches, also_mask=upload.others,
                process=self._process_of(flow), account=account,
            )
        else:
            event = ai_access_event(
                agent_id=agent_id, policy_version=policy["policy_version"], ai_tool=tool,
                domain=domain, action_taken=action, process=self._process_of(flow),
                account=account,
            )
        self._outbox.put(upload_event(event, upload.part, upload.scanned))

    def _scan_upload(self, policy: dict, tool: str, part: UploadPart) -> _Upload:
        """Read one uploaded file with extract.files and scan its text (T46).

        Card row 2: a file that can't be read follows fail_mode (decide's scan_failed
        rule); in redact mode only a text file can be masked in place, any other file
        with a match is blocked (architecture doc: no redaction inside files in v1).
        """
        read = file_text(part.data, part.file_name)
        if not read.scanned:
            return _Upload(part, read.kind, False, "", [], [],
                           decide(policy, tool, [], scan_failed=True))
        found = scan_pieces([read.text], self._tier2, policy.get("keywords"),
                            *self._fingerprints(), tier3=self._tier3)
        matches = [m for m in found if m.category in policy["dlp_categories"]]
        others = [m for m in found if m.category not in policy["dlp_categories"]]
        action = decide(policy, tool, sorted({m.category for m in matches}))
        if action == "redacted" and read.kind != "text":
            action = "blocked"
        return _Upload(part, read.kind, True, read.text, matches, others, action)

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
                refuse(flow, "Blocked by Panopticon: the request could not be scanned")
            self._tell(tool, action, [])
            self._access_event(flow, policy, tool, domain, action)
        except Exception as exc:  # noqa: BLE001 - last line of defence, see docstring
            logger.error("%s hook: fail_mode handling failed (%s); request refused",
                         hook, type(exc).__name__)
            refuse(flow, "Blocked by Panopticon: the request could not be scanned")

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

    def next_layer(self, nextlayer: Any) -> None:
        """Decrypt a tunnel only when its real target is an AI host (T60, B61).

        mitmproxy's own NextLayer addon matches allow_hosts against every name of the
        connection, the TLS SNI included (addons/next_layer.py:219-252), so a CONNECT
        to example.org whose ClientHello says SNI chatgpt.com got TLS layers, i.e. was
        decrypted. The addon decides by the real target, so the SNI alone must not
        widen what is decrypted (AGENTS.md, "Only AI domains are decrypted").

        How it works (venv source, mitmproxy 12.3.1, read; driven in memory by
        test_sni_only_ai_host_not_decrypted, not run live):
        - next_layer is called on every addon in turn; mitmproxy's NextLayer is a
          default addon, so it runs before ours (__main__.py adds ours to DumpMaster
          after its defaults) and has already set nextlayer.layer. NextLayer itself
          never overrides a layer that is set (next_layer.py:101-103).
        - When it chose TLS interception (a ServerTLSLayer or ClientTLSLayer) and the
          CONNECT target (context.server.address, as in tls_failed_client) is not an
          AI host, we replace it with TCPLayer(ignore=True): the same plain tunnel
          NextLayer builds for a host outside allow_hosts (next_layer.py:127-132).
        - Any other layer (HTTP inside an AI tunnel, a tunnel already ignored, no
          decision yet) is left as it is.

        No policy or no target known: nothing is changed (with no policy allow_hosts
        is NO_HOST_PATTERN, so nothing is decrypted anyway). An error is logged by
        class name and leaves mitmproxy's own decision (allow_hosts) as it was.
        """
        try:
            if not isinstance(nextlayer.layer, (ServerTLSLayer, ClientTLSLayer)):
                return
            policy = self._policy()
            if policy is None:
                return
            address = nextlayer.context.server.address
            if not address or not address[0]:
                return
            if match_host(address[0], policy) is None:
                nextlayer.layer = TCPLayer(nextlayer.context, ignore=True)
        except Exception as exc:  # noqa: BLE001 - a hook never raises to mitmproxy (A50 (1))
            logger.error("next_layer hook failed (%s)", type(exc).__name__)

    def tls_failed_client(self, data: Any) -> None:
        """The TLS handshake with the client failed (T45, B2): report AI use, no content.

        A desktop app that pins its certificate rejects our CA here, so none of its
        requests reaches the request hook; this is the only place we see it.
        mitmproxy calls this hook when the client side of a TLS layer fails its
        handshake (proxy/layers/tls.py:400-403, TlsFailedClientHook(TlsData(conn,
        context, ssl_conn)); venv source, mitmproxy 12.3.1, read, not run live).
        data.context.server.address is (host, port) of the target (the CONNECT
        target in regular proxy mode); data.conn.sni is the name the client sent in
        its ClientHello, or None. As in find_tool (A50 (3)), the real target is tried
        first, then the SNI; either one being an AI host is enough.

        The process name comes from client_connected, keyed by data.conn.id (the same
        client connection object). Never raises: an error is logged by class name
        only. Nothing is refused here: the handshake already failed, so no content
        passed.
        """
        try:
            policy = self._policy()
            if policy is None:
                return
            address = data.context.server.address
            candidates = [address[0] if address else None, data.conn.sni]
            found = None
            for candidate in candidates:
                if candidate:
                    found = match_host(candidate, policy)
                    if found:
                        break
            if found is None:
                return  # not AI: leave it
            tool, domain = found
            process = self._processes.get(data.conn.id)
            self._allowed_use(policy, tool, domain, process, "TLS handshake failed")
        except Exception as exc:  # noqa: BLE001 - a hook never raises to mitmproxy (A50 (1))
            logger.error("tls_failed_client hook failed (%s)", type(exc).__name__)

    async def request(self, flow: http.HTTPFlow) -> None:
        """Called for every decrypted request, before it is sent to the server.

        T33 (A120, B63): the work (read, scan, decide, redact, events, notify) runs in
        the addon's one worker thread, and this coroutine waits for it. mitmproxy's
        event loop serves every other connection meanwhile, so a slow body no longer
        freezes the whole proxy; two AI requests at once are scanned in turn.

        Why waiting here holds the request back, and why the worker may change the
        flow (venv source, mitmproxy 12.3.1, read; not run against a live mitmdump):
        - The HTTP layer yields HttpRequestHook (proxy/layers/http/__init__.py:348,
          :377), a blocking hook (proxy/commands.py:121, blocking = True). The
          connection handler runs it as a task (proxy/server.py:426-431) and sends
          HookCompleted back to the layer only after handle_hook returns
          (server.py:356-359). Until then the layer is paused and queues every event
          (proxy/layer.py:127-132), so nothing of mitmproxy reads or sends the flow.
        - handle_hook -> addons.handle_lifecycle -> trigger_event (proxy/mode_servers.py
          :69-73, addonmanager.py:232-241, :284-293) awaits each addon in turn, and
          invoke_addon awaits a hook that returns an awaitable (addonmanager.py:264-273).
          So no other addon sees the flow while we wait either.
        - So the worker is the only one touching flow.request / flow.response, and it
          is done before the layer goes on (the await returns after the function has
          finished: Python docs, loop.run_in_executor). Sure (source read).
        """
        try:
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(self._worker, self._request_in_worker, flow)
        except Exception as exc:  # noqa: BLE001 - A50 (1): e.g. the worker already shut down
            logger.error("request hook failed (%s)", type(exc).__name__)
            self._scan_failed(flow, flow.request.method, type(exc).__name__)

    def _request_in_worker(self, flow: http.HTTPFlow) -> None:
        """The request hook's body, on the worker thread. Never raises (A50 (1)).

        Any exception is "scan failed" exactly as before T33: logged by class name,
        then fail_mode decides (_scan_failed). notify, and through it the tray's
        record_action (T31, A118), is now called from this thread instead of the
        event loop's; the tray hands every icon change to the icon's thread
        (tray.py, _call_on_icon_thread), so it is still safe.
        """
        try:
            self._request(flow)
        except Exception as exc:  # noqa: BLE001 - A50 (1); only the class is logged
            logger.error("request hook failed (%s)", type(exc).__name__)
            self._scan_failed(flow, flow.request.method, type(exc).__name__)

    async def websocket_message(self, flow: http.HTTPFlow) -> None:
        """A WebSocket message arrived from the client or the server (T44, Q-3).

        mitmproxy appends the message to flow.websocket.messages and then yields
        WebsocketMessageHook; it forwards the message only after the hook, and only if
        message.dropped is still False, sending message.content as it then stands
        (proxy/layers/websocket.py:183-191, venv source, mitmproxy 12.3.1, read). The
        hook is a blocking StartHook like the request hook, so the layer waits while
        the worker runs (see request). So drop() blocks and setting .text redacts.
        Not run against a live mitmdump.

        Only text messages from the client are scanned (card row 1): those carry the
        prompt; server messages are the answer, binary ones are not text. They are
        filtered here, on the loop, so the many server messages of a streamed answer
        never wait for the worker. A server text message on a connection with a map
        gets its placeholders put back here, on the loop (T72, _ws_restore).
        """
        message = None
        try:
            if flow.websocket is None or not flow.websocket.messages:
                return
            message = flow.websocket.messages[-1]
            if not message.is_text or message.dropped:
                return
            if not message.from_client:
                self._ws_restore(flow, message)
                return
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(self._worker, self._ws_in_worker, flow, message)
        except Exception as exc:  # noqa: BLE001 - A50 (1): e.g. the worker already shut down
            logger.error("websocket_message hook failed (%s)", type(exc).__name__)
            if message is not None:
                self._ws_scan_failed(flow, message, type(exc).__name__)

    def _ws_in_worker(self, flow: http.HTTPFlow, message: Any) -> None:
        """websocket_message's body, on the worker thread. Never raises (A50 (1))."""
        try:
            self._ws_message(flow, message)
        except Exception as exc:  # noqa: BLE001 - A50 (1); only the class is logged
            logger.error("websocket_message hook failed (%s)", type(exc).__name__)
            self._ws_scan_failed(flow, message, type(exc).__name__)

    def _ws_scan_failed(self, flow: http.HTTPFlow, message: Any, why: str) -> None:
        """_scan_failed for a WebSocket message: fail_mode decides; "blocked" drops it.

        There is no response to set on a message, so a block is message.drop(). If this
        step itself raises, the message is dropped: it must never go upstream unscanned.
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
            logger.info("[%s] WS %s -> %s (scan failed: %s)", tool, domain, action, why)
            if action == "blocked":
                message.drop()
            self._tell(tool, action, [])
            self._access_event(flow, policy, tool, domain, action)
        except Exception as exc:  # noqa: BLE001 - last line of defence, see docstring
            logger.error("websocket_message hook: fail_mode handling failed (%s); message dropped",
                         type(exc).__name__)
            message.drop()

    def response(self, flow: http.HTTPFlow) -> None:
        """The server answered a decrypted request: read the account outcome (T54),
        then put the real values back into the answer of a redacted request (T72).

        Runs on mitmproxy's event loop (a plain function, not the worker). The account
        step only looks at the status code and, for a small error body, its JSON error
        code; the body is never kept, logged or sent. Each step has its own try, so
        one failing never stops the other. Never raises (A50 (1)); an error is logged
        by class name only and leaves the account and the answer as they were.
        """
        try:
            self._response(flow)
        except Exception as exc:  # noqa: BLE001 - A50 (1); only the class is logged
            logger.warning("response hook failed (%s)", type(exc).__name__)
        # T72 card row 2: the map is taken out of the flow first, so it is gone after
        # this answer whatever happens below.
        placeholders = flow.metadata.pop(PLACEHOLDERS_KEY, None)
        if not placeholders or flow.response is None:
            return
        try:
            self._restore_answer(flow.response, placeholders)
        except Exception as exc:  # noqa: BLE001 - card row 8; only the class is logged
            logger.warning("unredact: answer left as sent (%s)", type(exc).__name__)

    def websocket_end(self, flow: http.HTTPFlow) -> None:
        """A WebSocket connection closed: drop its placeholder map (T72 card row 2)."""
        flow.metadata.pop(PLACEHOLDERS_KEY, None)

    def done(self) -> None:
        """mitmproxy is shutting down (or the addon is removed): stop the worker (T33).

        mitmproxy calls the "done" hook on every addon on shutdown: Master.run awaits
        self.done() in a finally block (master.py:91-94), which triggers DoneHook
        (master.py:106-107; hooks.py:69-77: "the final event an addon sees"). Venv
        source, mitmproxy 12.3.1, read. Sure.

        wait=False: shutdown does not wait for a scan in progress (it can take
        seconds); cancel_futures=True drops requests still waiting for the worker
        (Python docs, Executor.shutdown, 3.9+). Their connections are closing anyway.
        """
        self._worker.shutdown(wait=False, cancel_futures=True)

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
            refuse(flow, f"Blocked by Panopticon: {tool} is not allowed")
            logger.info("[%s] CONNECT %s -> blocked", tool, domain)
            self._tell(tool, "blocked", [])
            self._access_event(flow, policy, tool, domain, "blocked")  # every time (A43)
            return

        # Allowed use: report it, but not more often than AI_ACCESS_EVERY per tool.
        self._allowed_use(policy, tool, domain, self._process_of(flow), "CONNECT")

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
            refuse(flow, f"Blocked by Panopticon: {tool} is not allowed")
            logger.info("[%s] %s %s -> blocked (tool)", tool, req.method, domain)
            self._tell(tool, "blocked", [])
            self._access_event(flow, policy, tool, domain, "blocked")
            return

        # T54: the policy's tenant header, set on every request to the tool, before the
        # scan and before the extension header is looked at (card row 2: also when the
        # extension scanned it). Any copy the client sent is removed first.
        tenant = tenant_for(policy, tool)
        if tenant is not None:
            set_tenant_header(req.headers, tenant)
            flow.metadata[TENANT_KEY] = (tool, domain, _tenant_key(tenant))

        # A45: the extension sets this header on a prompt it already scanned and
        # reported. It is removed from every request, any method (T60, B72: a GET used
        # to return before this line), so the AI server never sees it.
        ext_header = EXT_HEADER in req.headers
        if ext_header:
            del req.headers[EXT_HEADER]

        # A128: the header only skips the scan when the connection's process is a
        # browser; any other program, or an unknown process (no lookup, or the lookup
        # failed), is scanned as usual (T40 card row 2: the safe side, at worst a
        # double report). The process name is read from the per-connection cache, as
        # the event code does (_process_of): it was written in client_connected before
        # this request's hook ran.
        process = self._process_of(flow)
        ext_honoured = ext_header and process is not None and process.lower() in BROWSER_PROCESSES
        if ext_honoured:
            # T44: a WebSocket handshake is a GET, so it returns just below; the mark
            # on the flow tells websocket_message to skip that socket's messages too.
            # flow.metadata is a plain dict on every mitmproxy flow (flow.py, venv
            # source, mitmproxy 12.3.1, read). Sure.
            flow.metadata[EXT_SKIP_KEY] = True
        elif ext_header:
            # Logged before the GET return below (T44 fix round), so a WebSocket
            # handshake whose header is ignored logs the same line as a POST; its
            # messages are scanned. Process name and method only, never content
            # (AGENTS.md privacy rules).
            logger.info("[%s] %s %s: extension header ignored, process %s is not a browser",
                        tool, req.method, domain, process or "unknown")

        if req.method not in SCANNED_METHODS:
            return  # A9: a GET loads a page, no prompt

        if ext_honoured:
            logger.info("[%s] %s %s -> skipped (extension header)", tool, req.method, domain)
            return

        content_type = first_content_type(req)
        try:
            body, has_bom = read_body_and_bom(req, content_type)
        except ScanFailed:
            self._scan_failed(flow, req.method, "body too big or not decodable")
            return

        # A113: tier 2 reads each extracted string on its own; tier 1, the snippet,
        # the hash and redaction read the joined text, the same text as before T23.
        # T46: for multipart/form-data the pieces are the text fields; each file part
        # is read with extract.files and scanned on its own (_scan_upload). The body is
        # parsed once for both (split_body); past MAX_MULTIPART_PARTS parts it is a
        # failed scan, and fail_mode decides (T46 fix round).
        try:
            pieces, parts = split_body(content_type, body)
        except TooManyParts:
            self._scan_failed(flow, req.method, "too many multipart parts")
            return
        text = "\n".join(pieces)
        found_matches = scan_pieces(pieces, self._tier2, policy.get("keywords"),
                                    *self._fingerprints(), tier3=self._tier3)
        # A46: only categories the policy lists are counted and decide the action.
        # A50 (4): the rest are still masked in the snippet.
        matches = [m for m in found_matches if m.category in policy["dlp_categories"]]
        others = [m for m in found_matches if m.category not in policy["dlp_categories"]]
        prompt_action = decide(policy, tool, sorted({m.category for m in matches}))
        uploads = [self._scan_upload(policy, tool, part) for part in parts]

        # T46: the request gets the most severe action of its prompt and its files.
        action = max([prompt_action] + [u.action for u in uploads], key=ACTION_ORDER.index)

        if action == "redacted":
            # The prompt and the text files are redacted together: their texts are
            # joined (as text_file_texts gives them, so _redact's re-scan reads the
            # same) and every match moved to its place in the joined text.
            segments = [(text, matches, others)] + [
                (u.text, u.matches, u.others) for u in uploads if u.scanned and u.kind == "text"]
            all_matches: list[Match] = []
            all_others: list[Match] = []
            starts: list[int] = []
            position = 0
            for seg_text, seg_matches, seg_others in segments:
                starts.append(position)
                # replace() keeps the confidential_doc label (T56)
                all_matches += [replace(m, start=m.start + position, end=m.end + position)
                                for m in seg_matches]
                all_others += [replace(m, start=m.start + position, end=m.end + position)
                               for m in seg_others]
                position += len(seg_text) + 1
            joined = "\n".join(seg[0] for seg in segments)
            redacted = self._redact(flow, policy, content_type, body, joined, all_matches,
                                    all_others, has_bom)
            if redacted is None:
                return  # could not redact: _scan_failed already acted (A62)
            # A113: the event counts every match redacted, in either pass. A121: the
            # other categories the re-scans found are masked in the snippet too.
            # Each segment takes back the matches that start inside it.
            done, found_later = redacted
            text_uploads = [u for u in uploads if u.scanned and u.kind == "text"]
            for index, (seg_text, _m, seg_others) in enumerate(segments):
                seg_done = in_segment(done, starts[index], len(seg_text))
                seg_later = in_segment(found_later, starts[index], len(seg_text))
                # A segment with anything redacted says "redacted", even when only the
                # second pass (A113) found something in it.
                if index == 0:
                    matches, others = seg_done, seg_others + seg_later
                    if seg_done:
                        prompt_action = "redacted"
                else:
                    upload = text_uploads[index - 1]
                    upload.matches, upload.others = seg_done, seg_others + seg_later
                    if seg_done:
                        upload.action = "redacted"

        categories = sorted({m.category for m in matches}
                            | {m.category for u in uploads for m in u.matches})
        counts = {c: sum(1 for m in matches if m.category == c)
                  + sum(1 for u in uploads for m in u.matches if m.category == c)
                  for c in categories}
        logger.info("[%s] %s %s -> %s %s (%d file(s))", tool, req.method, domain, action,
                    counts, len(uploads))

        if action == "blocked":
            if matches or any(u.matches for u in uploads):
                # T47: the coach message, so the app shows the company's advice.
                refuse(flow, coach_or(policy, f"Blocked by Panopticon: {tool} / {', '.join(categories)}"))
            else:
                # T46: only a file that could not be read blocked it (fail_mode closed).
                refuse(flow, "Blocked by Panopticon: the request could not be scanned")
        # "warned", "redacted" and "logged" pass (A61, A62).

        self._tell(tool, action, categories)

        # Each event says what happened to the request when it was refused (nothing
        # went upstream), else what its own content got.
        def taken(own: str) -> str:
            return "blocked" if action == "blocked" else own

        if matches and taken(prompt_action) == "blocked" and self._is_retry(tool, matches):
            # T47: the app retried a refused prompt; it was reported already.
            logger.info("[%s] %s %s -> blocked again within %ds: no new event",
                        tool, req.method, domain, int(BLOCK_REPEAT_EVERY))
        elif matches:
            # Built from the original text and matches: the event describes what was
            # found, the snippet masks it (events.py). The rewritten body is not used.
            self._match_event(flow, policy, tool, domain, taken(prompt_action), text,
                              matches, others)

        for upload in uploads:
            upload_action = taken(upload.action)
            if upload.matches and upload_action == "blocked" and \
                    self._is_retry(tool, upload.matches, upload.part.file_name):
                logger.info("[%s] %s %s -> file blocked again within %ds: no new event",
                            tool, req.method, domain, int(BLOCK_REPEAT_EVERY))
            elif upload_action == "redacted":
                # The contract allows "redacted" on dlp_match events only
                # (agent-event.schema.json, last allOf rule), so a file masked in place
                # is reported as one, built from its own text.
                self._match_event(flow, policy, tool, domain, "redacted", upload.text,
                                  upload.matches, upload.others)
            else:
                self._upload_event(flow, policy, tool, domain, upload_action, upload)

    def _response(self, flow: http.HTTPFlow) -> None:
        """T54: a tenant refusal -> personal; a 2xx to a POST -> corporate (A143).

        Only for requests that carried our tenant header (TENANT_KEY, set in _request),
        so a tool without one never gets an account. The tool and tenant are the ones
        captured at request time (A143), so a policy change in between can't put this
        answer on the new tenant. A refusal counts only from the provider whose header
        was set (tenants.is_tenant_refusal). Other answers (3xx, 5xx, another 4xx, a
        2xx to anything but a POST) change nothing.
        """
        sent = flow.metadata.get(TENANT_KEY)
        if not sent or flow.response is None:
            return
        tool, domain, tenant = sent
        status = flow.response.status_code
        if 200 <= status < 300 and flow.request.method.upper() == "POST":
            account = "corporate"
        elif is_tenant_refusal(tenant[0], status, self._small_body(flow.response)):
            account = "personal"
        else:
            return
        old = self._accounts.get(tool)
        if old != (tenant, account):
            logger.info("[%s] %s -> account %s (HTTP %d)", tool, domain, account, status)
        self._accounts[tool] = (tenant, account)
        if account == "personal":
            self._refusal_event(flow, tool, domain)

    def _refusal_event(self, flow: http.HTTPFlow, tool: str, domain: str) -> None:
        """A144: the refusal itself is an ai_access 'blocked' with account 'personal',
        at most once per tool per AI_ACCESS_EVERY (as A43). Like _allowed_use, the time
        is recorded when the event is due, even if it is skipped (A49)."""
        policy = self._policy()
        if policy is None:
            return
        now = self._now()
        last = self._last_refusal.get(tool)
        if last is not None and now - last < AI_ACCESS_EVERY:
            return
        self._last_refusal[tool] = now
        self._queue_access(policy, tool, domain, "blocked", self._process_of(flow),
                           "personal")

    @staticmethod
    def _small_body(response: http.Response) -> bytes | None:
        """The response body, decompressed, if it is at most MAX_REFUSAL_BYTES; else None.

        raw_content is None for a streamed body (mitmproxy http.Message.raw_content).
        Decompressing stops as soon as the output passes MAX_REFUSAL_BYTES (A143), so a
        small compressed body can't expand to megabytes on the event loop.
        """
        raw = response.raw_content
        if raw is None or len(raw) > MAX_REFUSAL_BYTES:
            return None
        try:
            return decompress_capped(raw, response.headers.get("content-encoding", ""),
                                     MAX_REFUSAL_BYTES)
        except ScanFailed:
            return None

    @staticmethod
    def _restore_answer(response: http.Response, placeholders: dict[str, str]) -> None:
        """T72 card row 4: the answer with the real values in place of the placeholders.

        Read like a request body (read_body_and_bom): raw_content, never .content or
        .text (they decompress again with no cap), at most MAX_SCAN_BYTES raw and
        decompressed (over it, or unreadable: ScanFailed, the caller leaves the
        answer). text/html gets the value HTML-escaped (T72 Q2). JSON and SSE are UTF-8 (RFC 8259 8.1; WHATWG SSE: the stream is
        always UTF-8); other text gets mitmproxy's infer_content_encoding, as a
        request. Nothing put back: the body is not set again, so it stays byte for
        byte. Set back the way set_body sets a request (our own compress; Content-Length
        unless Transfer-Encoding). Only the count is logged (card row 8).
        """
        raw = response.raw_content
        if raw is None or len(raw) > MAX_SCAN_BYTES:
            return  # streamed (never held) or over the cap: left as it is
        encoding = response.headers.get("content-encoding", "")
        content = decompress_capped(raw, encoding)
        values = response.headers.get_all("content-type")
        content_type = values[0] if values else ""  # the first one (A50 (6))
        media = content_type.split(";", 1)[0].strip().lower()
        bom = b""
        if media == "text/event-stream":
            text = content.decode("utf-8")
            restored, count = restore_sse(text, placeholders)
            charset = "utf-8"
        elif is_json_type(content_type):
            # As read_body_and_bom (A121): utf-8-sig drops a BOM; it is put back below.
            if content.startswith(codecs.BOM_UTF8):
                bom = codecs.BOM_UTF8
            text = content.decode("utf-8-sig")
            restored, count = restore_json(text, placeholders)
            charset = "utf-8"
        else:
            charset = infer_content_encoding(content_type, content)
            text = content.decode(charset)
            # T72 Q2 (a): HTML-escaped in an HTML page, as it is in plain text elsewhere.
            restore = restore_html if media == "text/html" else restore_text
            restored, count = restore(text, placeholders)
        if count == 0:
            return
        response.raw_content = compress(bom + restored.encode(charset), encoding)
        if "transfer-encoding" not in response.headers:
            response.headers["content-length"] = str(len(response.raw_content))
        logger.info("unredact: %d placeholder(s) put back in the answer", count)

    def _ws_restore(self, flow: http.HTTPFlow, message: Any) -> None:
        """T72 card row 6: a server text message on a connection whose client messages
        were redacted gets whole placeholders put back; a placeholder cut across two
        messages stays as it is (backlog). A message that is JSON gets the value
        JSON-escaped, so it stays valid JSON; any other text gets it as it is. Runs on
        the event loop: the search is one regex over the message, and the JSON parse
        only happens when a placeholder is there. Never raises; an error leaves the
        message as the AI sent it, logged by class name only (card row 8).
        """
        placeholders = flow.metadata.get(PLACEHOLDERS_KEY)
        if not placeholders:
            return
        try:
            if len(message.content) > MAX_SCAN_BYTES:
                return
            text = message.text
            if PLACEHOLDER.search(text) is None:
                return
            try:
                json.loads(text)
                restored, count = restore_json(text, placeholders)
            except ValueError:
                restored, count = restore_text(text, placeholders)
            if count:
                message.text = restored
                logger.info("unredact: %d placeholder(s) put back in a WS message", count)
        except Exception as exc:  # noqa: BLE001 - card row 8; only the class is logged
            logger.warning("unredact: WS message left as sent (%s)", type(exc).__name__)

    def _ws_message(self, flow: http.HTTPFlow, message: Any) -> None:
        """One client text message on a WebSocket (T44): scan, decide, act, report.

        The same steps as _request for a prompt, on the message's text: the message is
        the whole prompt, so it is one piece for tier 2 (A113). Blocking drops it,
        redacting rewrites its text, warning notifies (card row 2).
        """
        policy = self._policy()
        if policy is None:
            return
        found = find_tool(flow.request, policy)
        if found is None:
            return  # not AI: leave it
        tool, domain = found

        # A50 (5), as in _request: a tool blocked mid-session gets nothing through.
        if decide(policy, tool, []) == "blocked":
            message.drop()
            logger.info("[%s] WS %s -> blocked (tool)", tool, domain)
            self._tell(tool, "blocked", [])
            self._access_event(flow, policy, tool, domain, "blocked")
            return

        # A128: the handshake carried X-Panopticon-Ext from a browser (_request marked it).
        if flow.metadata.get(EXT_SKIP_KEY):
            return

        # Same 10 MB cap as a body (MAX_SCAN_BYTES); bigger is scan failed.
        if len(message.content) > MAX_SCAN_BYTES:
            self._ws_scan_failed(flow, message, "message too big")
            return
        # .text decodes the bytes as UTF-8 (websocket.py); wsproto already decoded a
        # text frame as UTF-8, so this does not fail on real traffic. If it did, the
        # hook's except makes it scan failed.
        text = message.text
        found_matches = scan_pieces([text], self._tier2, policy.get("keywords"),
                                    *self._fingerprints(), tier3=self._tier3)
        matches = [m for m in found_matches if m.category in policy["dlp_categories"]]
        others = [m for m in found_matches if m.category not in policy["dlp_categories"]]
        action = decide(policy, tool, sorted({m.category for m in matches}))

        if action == "redacted":
            # A78: _redact_text sets message.text after each pass, so under fail_mode
            # "open" a failed redaction sends the partly redacted text (or the
            # original, if nothing was rewritten yet); "closed" drops the message.
            redacted = self._redact_text(flow, policy, message, text, matches, others)
            if redacted is None:
                self._ws_scan_failed(flow, message, "redaction failed or match left")
                return
            matches, found_later = redacted
            others = others + found_later

        categories = sorted({m.category for m in matches})
        counts = {c: sum(1 for m in matches if m.category == c) for c in categories}
        logger.info("[%s] WS %s -> %s %s", tool, domain, action, counts)

        if action == "blocked":
            message.drop()
        self._tell(tool, action, categories)

        if matches and action == "blocked" and self._is_retry(tool, matches):
            # T47: the app resent a refused prompt; it was reported already.
            logger.info("[%s] WS %s -> blocked again within %ds: no new event",
                        tool, domain, int(BLOCK_REPEAT_EVERY))
        elif matches:
            self._match_event(flow, policy, tool, domain, action, text, matches, others)

    def _redact_text(self, flow: http.HTTPFlow, policy: dict, message: Any, text: str,
                     matches: list[Match],
                     others: list[Match]) -> tuple[list[Match], list[Match]] | None:
        """_redact for a WebSocket message (T44): the same passes, on a string.

        A message has no body encoding or Content-Type, so the text is rewritten
        with redact_body (body and text are the same string) and scanned again: one
        pass with tier 1 alone, two with tier 2 or 3 (A113). As _redact sets the body on
        each pass, message.text is set after each successful rewrite (A78, T44 fix
        round): if a later pass fails, the message holds the partly redacted text,
        and fail_mode "open" sends that, not the original. After RedactFailed in the
        first pass nothing was set, so the original is what passes.

        Returns (every match redacted, other categories first found by a re-scan),
        with offsets in `text`; or None when a value can't be replaced or a policy
        match is left (the caller makes it scan failed, A62).

        T72: the placeholder map is the connection's (flow.metadata[PLACEHOLDERS_KEY],
        made on the first redacted message), so a later message never gives another
        value a number already used; the server's messages are restored from it.
        """
        placeholders = self._placeholders(flow)
        passes = 2 if self._context_tier_on() else 1
        current, to_redact = text, matches
        redacted = list(matches)
        found_later: list[Match] = []
        for pass_number in range(1, passes + 1):
            try:
                current = redact_body(current, current, to_redact, placeholders)
            except RedactFailed:
                return None
            # Runs on the worker thread, as the old caller's assignment did; the
            # event loop sends message.content only after the hook returns
            # (websocket.py:183-191, venv source, mitmproxy 12.3.1, read).
            message.text = current
            rescan = scan_pieces([current], self._tier2, policy.get("keywords"),
                                 *self._fingerprints(), tier3=self._tier3)
            left = [m for m in rescan if m.category in policy["dlp_categories"]]
            if left and pass_number == passes:
                return None
            to_redact = left
            redacted += in_original_text(text, current, left, redacted)
            new_others = [m for m in rescan if m.category not in policy["dlp_categories"]]
            found_later += in_original_text(text, current, new_others,
                                            redacted + others + found_later)
            if not left:
                return redacted, found_later
        return None  # not reached: the last pass returns above

    def _placeholders(self, flow: http.HTTPFlow) -> dict[str, str]:
        """T72: the map placeholder -> value that redact_body fills in for this flow.

        With unredact on it lives in flow.metadata (made here on first use), where the
        response / WebSocket server side reads it; it is in place before any
        redacted body or message is set, so a partly redacted body that goes out
        under fail_mode "open" (A78) still gets its values back. With --no-unredact
        it is a throwaway dict: numbered all the same, nothing kept (card row 7).
        flow.metadata is a plain dict on every mitmproxy flow (see EXT_SKIP_KEY).
        """
        if not self._unredact:
            return {}
        return flow.metadata.setdefault(PLACEHOLDERS_KEY, {})

    def _context_tier_on(self) -> bool:
        """True if tier 2 or tier 3 is there and ready: both read the words around a
        value, so replacing one can uncover another and redaction makes a second pass
        (A113; T73 for tier 3). Reading .ready may raise: that tier then counts as off (A93)."""
        for tier in (self._tier2, self._tier3):
            try:
                if tier is not None and bool(tier.ready):
                    return True
            except Exception:  # noqa: BLE001 - A93: a faulty tier counts as off
                continue
        return False

    def _redact(self, flow: http.HTTPFlow, policy: dict, content_type: str,
                body: str, text: str, matches: list[Match], others: list[Match],
                keep_bom: bool) -> tuple[list[Match], list[Match]] | None:
        """A62 + A113: rewrite the body with each policy match replaced, then scan it again.

        others: the first scan's other-category matches, already masked in the snippet;
        a re-scan finding them again does not add them a second time (T60, B68).

        Returns (every match redacted, other-category matches the re-scans newly
        found), both with offsets in the original text (for the event: counts, and the
        snippet's masking, A121), or None: it could not be done (RedactFailed, ScanFailed on the
        re-read, or a policy-category match left); _scan_failed has already applied
        fail_mode, and the caller must stop.

        A113, the second pass: tier 2 reads the words around a name, so replacing one
        value can uncover another (smoke run: the phone replaced, then the name found).
        What the re-scan finds is redacted too and the body scanned once more; only
        what is left after that counts as scan failed. With tier 1 alone there is one
        pass, as before: tier 1's regexes don't depend on the words around a value, so
        a match left after redaction means the redaction itself went wrong.

        T46: for a multipart body, `text` is the prompt's text and every text file's
        text joined with "\n" (in _request); the re-scan reads them back the same way
        (split_body's text fields + text_file_texts).

        Only the policy's matches are replaced (A46): other categories stay as sent.
        A121: a re-scan's results are placed in the original text only on a pass that
        is used (one that succeeds, or is followed by another pass); on the last,
        failing pass nothing is placed and nothing is logged about it.
        """
        req = flow.request
        # T72: one map for every pass of this request (card row 3: numbers continue).
        placeholders = self._placeholders(flow)
        passes = 2 if self._context_tier_on() else 1
        current_body, current_text, to_redact = body, text, matches
        redacted = list(matches)  # every match redacted so far, offsets in `text`
        found_later: list[Match] = []  # other categories first found by a re-scan
        # A121 (B36): read_body drops a JSON body's UTF-8 BOM (utf-8-sig); put it back
        # so the body goes upstream as it came, only the values changed. A127: keep_bom
        # comes from read_body_and_bom, i.e. from our own capped bytes, never from
        # get_content (which would decompress the body again with no cap).
        for pass_number in range(1, passes + 1):
            try:
                new_body = redact_body(current_body, current_text, to_redact, placeholders)
            except RedactFailed:
                # In the first pass nothing has been set yet, so with fail_mode "open"
                # the body goes as sent.
                self._scan_failed(flow, req.method, "value not found for redaction")
                return None

            # Setting the body back, encoded and compressed by us (T60): set_body applies
            # Content-Encoding itself and updates Content-Length (B67: mitmproxy's
            # .content would go through its shared encode cache from this thread).
            # JSON is UTF-8 whatever charset says (A50 (2)), so it is encoded as
            # read_body decoded it. Other text is encoded with the FIRST Content-Type's
            # charset (A50 (6), B71: mitmproxy's .text read all the headers joined and
            # raised TypeError on two conflicting ones), inferred the way mitmproxy's
            # set_text does (infer_content_encoding of the header alone; http.py:411,
            # venv source, mitmproxy 12.3.1, read). An unencodable body raises
            # ValueError/LookupError: the hook's except makes it scan failed (A50 (1)).
            if is_json_type(content_type):
                data = (codecs.BOM_UTF8 if keep_bom else b"") + new_body.encode("utf-8")
            else:
                data = new_body.encode(infer_content_encoding(content_type))
            set_body(req, data)

            # Scan what will actually go upstream, read back the same way as the first time.
            try:
                current_body = read_body(req, content_type)
            except ScanFailed:
                self._scan_failed(flow, req.method, "rewritten body not readable")
                return None
            # T46: the text files of a multipart body are read again too, in the order
            # _request joined them.
            # One parse of the rewritten body, as in _request. It has as many parts as
            # the body _request parsed, so TooManyParts is not expected; caught anyway.
            try:
                fields, files = split_body(content_type, current_body)
            except TooManyParts:
                self._scan_failed(flow, req.method, "rewritten body not readable")
                return None
            pieces = fields + text_file_texts(files)
            current_text = "\n".join(pieces)
            rescan = scan_pieces(pieces, self._tier2, policy.get("keywords"),
                                 *self._fingerprints(), tier3=self._tier3)
            left = [m for m in rescan if m.category in policy["dlp_categories"]]
            if left and pass_number == passes:
                break  # the last pass failed: nothing to place or count (A121)
            # Redacted in the next pass, if there is one (A113).
            to_redact = left
            redacted += in_original_text(text, current_text, left, redacted)
            # A121: other categories (A46: not redacted, not counted) still get masked
            # in the snippet. Ones already masked are skipped by in_original_text.
            new_others = [m for m in rescan if m.category not in policy["dlp_categories"]]
            # B68: the first scan's `others` are taken too, so they are not listed twice.
            found_later += in_original_text(text, current_text, new_others,
                                            redacted + others + found_later)
            if not left:
                return redacted, found_later

        self._scan_failed(flow, req.method, "match left after redaction")
        return None


def in_original_text(text: str, rewritten: str, found: list[Match],
                     taken: list[Match]) -> list[Match]:
    """Matches found in the rewritten text, placed where they are in the original text.

    The second redaction pass (A113) finds values in the rewritten text, but the event
    is built from the original text (its snippet and counts, as before T23), so each
    value is looked up there. redact_body replaces a value everywhere in the body, so
    every occurrence in the original text is returned, except where it lies on a match
    already in `taken` (that stretch is already redacted and masked).

    A value that is not in the original text at all can only cross one of our
    "[REDACTED:..._<n>]" / "[CODENAME_<n>]" placeholders; it is still redacted, but it can't be placed in the
    original text, so it is left out of the event (only a count is logged).
    """
    placed: list[Match] = []
    missing = 0
    for m in found:
        value = rewritten[m.start:m.end]  # the text as it stands, as redact_body looks for it
        start = text.find(value)
        if start == -1:
            missing += 1
            continue
        while start != -1:
            end = start + len(value)
            # Skip an occurrence that overlaps a match already counted.
            if not any(t.start < end and start < t.end for t in taken + placed):
                placed.append(replace(m, start=start, end=end))  # keeps the label (T56)
            start = text.find(value, end)
    if missing:
        logger.warning("redaction: %d match(es) not in the original text; left out of the event",
                       missing)
    return placed

