"""Local scan API on 127.0.0.1:8897 for the browser extension: POST /scan, POST /scan-file,
and POST /refresh-policy (T79).

The extension sends what the user is about to paste or upload into an AI tool and
gets back which sensitive categories are in it (A68):

- POST /scan       {"text": str}  -> {"matches": [{"category", "count"}], "masked_text": str}
- POST /scan-file  raw file bytes -> {"matches": [{"category", "count"}], "scanned": bool}
                   (optional X-File-Name header, passed on to file_text)
                   An image also gets "redacted_image": base64 PNG with the matched
                   words painted black, or null (A85).
- POST /refresh-policy  no body -> 202 {"status": "refreshing"}: the agent asks the
                   server for its policy at the next sync tick (about a second)
                   instead of at the next heartbeat (T79, for the try page's Save).
                   It can't change the policy itself; the policy still comes from
                   the server. Only there when the agent wires a refresh_now in.

Why it is built this way:
- All the logic is in handle(), a pure function of (method, path, headers, body),
  like build_pac() in pac.py. The HTTP handler in serve_localscan() only reads the
  request, calls handle() and writes the answer, so every rule is tested without a
  socket.
- Only the extension ids given with --extension-id may call it (A67): the browser
  sets the Origin header and a web page can't fake it, so "Origin:
  chrome-extension://<id>" is the check. Anything else is 403, before the body is
  looked at.
- T59: with --local-clients, a request with no Origin header at all is allowed
  too. Browsers always send Origin on these requests, so that means a local
  program (such as clipctl), not a web page; web pages stay refused. Its answers
  carry no Access-Control-Allow-Origin: there is no browser to read them.
- T59 fix round: every request, whatever its Origin, must name a loopback Host
  (127.0.0.1, localhost or [::1], any port, case ignored); anything else is 403
  before the body is read. This stops DNS rebinding: a page on evil.example whose
  name now points at 127.0.0.1 still sends "Host: evil.example", and a page can't
  set Host. handle() checks a Host that is there; the socket layer also refuses a
  missing or repeated Host (every browser, curl and Go's client send one).
- Only the policy's dlp_categories are counted and masked (A46), the same filter as
  the proxy.
- Nothing is kept, logged or sent (A68): no event, no queue. Error bodies are fixed
  strings, so no part of a request can come back in an error or reach a log line.
- 400, 413 and 503 answers to an allowed origin carry Access-Control-Allow-Origin
  (A76), so the extension can read which error it got. 403 never does: a caller we
  refuse learns nothing.
- The socket layer (LocalScanHandler) is kept thin, but the parts of it that can go
  wrong are small pure helpers with their own tests (T9 fix round, from the T9
  review): read_body() reads the body strictly (no guessing on a bad
  Content-Length, no chunked bodies), single_header() treats a repeated header as
  missing, and the handler has a 10-second socket timeout (A76).
- Tier 2 (Presidio, T18) runs after tier 1 on the whole text, any length (A80, A91:
  only the proxy cuts to a tail; Tier2 chunks long text itself). It is optional:
  None or not ready means tier 1 alone, and any error from it counts as "no tier-2
  matches", logged by class name only (T22a card). tier2_matches() is the one place
  that calls Tier2, shared with the proxy: a raising .ready, a non-list result or an
  error mid-way gives []; a match with impossible offsets is dropped (A93).
- Tier 3 (GLiNER, T73, dlp/tier3.py) is optional the same way, runs after tier 2
  through the same tier2_matches guard, and a tier-3 match sharing a character with
  a tier-1 or tier-2 match is dropped (tier3.outside; a confidential_doc passage
  doesn't count): tier 3 is the least precise. Tier3 reads at most 2,000
  characters of the text: all of a short text, else its first 1,000 and its last
  1,000 (tier3.HEAD_CHARS, tier3.TAIL_CHARS, T76), so /scan and /scan-file stay bounded.
- /refresh-policy (T79) goes through the same Host and Origin checks as /scan
  (A67, A133), so only the extension or, with --local-clients, a local program
  may call it. It needs no policy (it is how a policy arrives) and reads no body.
- The handler checks the Origin before it reads the body (T9 review, T22a): a
  refused caller gets 403 and not one byte of its body is read.
"""

import base64
import email.message
import json
import logging
import re
import threading
from collections.abc import Callable, Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, BinaryIO, Protocol

from .dlp import Match, drop_overlaps, scan
from .dlp.tier2 import Tier2
# tier3 imports no gliner at import time (only inside Tier3), so this is safe without
# the tier3 extra.
from .dlp.tier3 import Tier3, outside
from .events import count_by_category
from .redact import mask_text

logger = logging.getLogger(__name__)

# A2: fixed loopback address and port for the local scan API. Sure (decided).
LOCALSCAN_HOST = "127.0.0.1"
LOCALSCAN_PORT = 8897

# Largest /scan body we accept. Ours (T9 card): 1 MiB is far more than any prompt.
MAX_TEXT_BYTES = 1 * 1024 * 1024
# Largest /scan-file body. Same as proxy_addon.MAX_SCAN_BYTES and
# extract.files.MAX_FILE_BYTES (T9 card). Sure.
MAX_FILE_BYTES = 10 * 1024 * 1024

SCAN_PATH = "/scan"
SCAN_FILE_PATH = "/scan-file"
REFRESH_PATH = "/refresh-policy"  # T79

# The only Origin form accepted (A67; T59 adds "no Origin" with --local-clients). Chrome sends "chrome-extension://<id>" with
# no trailing slash for requests from an extension page or service worker
# (unverified against a live Chrome: Evgenii checks in the live run).
EXTENSION_ORIGIN = "chrome-extension://{id}"

# T59 fix round: the only host names a request may carry in its Host header
# (DNS-rebinding guard). Any port, or none, is accepted: the listener is bound to
# 127.0.0.1:8897 anyway, so the port adds nothing. Compared in lower case.
LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]"})
_PORT = re.compile(r"[0-9]*")

# CORS answers for the preflight (T9 card). The extension sends JSON (Content-Type)
# and, for files, the file name (X-File-Name).
ALLOW_METHODS = "POST, OPTIONS"
ALLOW_HEADERS = "Content-Type, X-File-Name"

# A76: seconds a client may stay silent before its socket times out, so a local
# program that opens a connection and sends nothing can't hold a handler thread
# forever. socketserver.StreamRequestHandler.setup() applies the class attribute
# `timeout` with settimeout() (CPython source, sure). It limits each wait for data,
# not the whole request: a client sending one byte every 9 seconds is not cut off
# (sure; good enough for a loopback-only API, per A76).
REQUEST_TIMEOUT = 10.0

# RFC 9110 section 8.6: Content-Length = 1*DIGIT. A sign, a space inside or a
# non-ASCII digit is not a length. Sure.
_CONTENT_LENGTH = re.compile(r"[0-9]+")

# Longest Content-Length (in digits) we parse. Python's int() refuses strings over
# 4300 digits (sys.int_info.default_max_str_digits, CPython 3.11+, sure) with a
# ValueError; T9 review. Anything over 18 digits is already beyond 10^18 bytes, far
# over every limit here, so it is a BadRequest. Ours; sure.
_MAX_LENGTH_DIGITS = 18

Response = tuple[int, dict[str, str], bytes]


class BadRequest(Exception):
    """The request's framing is wrong (body length unknown or not what was announced).

    The handler answers 400 with a fixed message and closes the connection. The
    exception never carries request data (T9 fix round).
    """


class FileTextResult(Protocol):
    """What extract.files.file_text returns (T12's FileText); only these three fields are read."""

    text: str
    scanned: bool
    kind: str  # "image" gets a redacted_image (A85)


FileTextFn = Callable[[bytes, str | None], FileTextResult]

# redact_image_fn(file bytes, find) -> PNG bytes or None (A85). find(text) returns
# the policy's matches in a text; the function OCRs the image itself, so the matches
# point into its own word text (extract.image_redact).
RedactImageFn = Callable[[bytes, Callable[[str], list[Match]]], bytes | None]


def _json(status: int, payload: dict[str, Any], extra: dict[str, str] | None = None) -> Response:
    """A JSON response with the given status and headers."""
    headers = {"Content-Type": "application/json"}
    if extra:
        headers.update(extra)
    return status, headers, json.dumps(payload).encode("utf-8")


def _error(status: int, message: str, extra: dict[str, str] | None = None) -> Response:
    """An error response. message is always a fixed string from this module, never request data."""
    return _json(status, {"error": message}, extra)


def _origin_allowed(origin: str | None, extension_ids: set[str],
                    local_clients: bool = False) -> bool:
    """A67: the Origin is exactly "chrome-extension://<id>" for one of the given ids.

    T59: with local_clients, no Origin at all is allowed too (a local program).
    """
    if origin is None:
        return local_clients
    allowed = {EXTENSION_ORIGIN.format(id=ext_id) for ext_id in extension_ids}
    return origin in allowed


def _host_allowed(host: str) -> bool:
    """T59 fix round: the Host header names 127.0.0.1, localhost or [::1], any port.

    "localhost", "LOCALHOST:8897" and "[::1]:8897" pass; "evil.example:8897",
    "localhost.evil.example" and "127.0.0.1:x" don't.
    """
    host = host.strip().lower()
    if host.startswith("["):
        name, bracket, port = host.partition("]")
        name += bracket
        if port and not port.startswith(":"):
            return False
        port = port[1:]
    else:
        name, _, port = host.partition(":")
    return name in LOCAL_HOSTS and _PORT.fullmatch(port) is not None


def single_header(headers: email.message.Message, name: str) -> str | None:
    """The header's value if it appears exactly once, else None.

    From the T9 review: dict(headers.items()) keeps only the last of two Origin
    headers, so "Origin: <web page>" followed by "Origin: <our extension>" would pass
    the A67 check. A browser sends one Origin; two means someone built the request by
    hand, so it counts as no Origin (403). Lookup ignores case (email.message, sure).
    """
    values = headers.get_all(name)
    if values is None or len(values) != 1:
        return None
    return values[0]


def read_body(headers: email.message.Message, rfile: BinaryIO, limit: int) -> bytes:
    """Read the request body strictly; raise BadRequest when its length is unclear.

    Rules (T9 fix round, from the T9 review; the old code turned a bad length into 0
    and read on):
    - Any Transfer-Encoding -> BadRequest. The extension sends fetch() bodies with a
      Content-Length (unverified for every Chrome version; Evgenii checks in the live
      run) and http.server does not decode chunked bodies (CPython, sure).
    - No Content-Length -> b"" (a POST with no body; handle() then answers 400).
    - Content-Length repeated, negative or not a number -> BadRequest (RFC 9110
      section 8.6: a server must not guess). Sure.
    - Reads at most limit + 1 bytes: enough for handle() to see "too big" and answer
      413, without reading a huge body into memory.
    - Fewer bytes than announced (and not over the limit) -> BadRequest: the client
      closed early, so the body is cut.
    """
    if headers.get_all("Transfer-Encoding") is not None:
        raise BadRequest("transfer-encoding not supported")
    values = headers.get_all("Content-Length")
    if values is None:
        return b""
    if len(values) != 1 or not _CONTENT_LENGTH.fullmatch(values[0].strip()):
        raise BadRequest("bad content-length")
    # Strip leading zeros first: "000...010" is a valid 10. More digits than that
    # can't be a size we would read, and int() would raise ValueError (T9 review).
    digits = values[0].strip().lstrip("0") or "0"
    if len(digits) > _MAX_LENGTH_DIGITS:
        raise BadRequest("bad content-length")
    length = int(digits)
    to_read = min(length, limit + 1)
    body = rfile.read(to_read) if to_read else b""
    if len(body) < to_read:
        raise BadRequest("body shorter than content-length")
    return body


def tier2_matches(text: str, tier2: Tier2 | Tier3 | None, offset: int = 0,
                  name: str = "tier 2") -> list[Match]:
    """Tier 2 on text[offset:], with offsets in the full text. Never raises (A93).

    T73: tier 3 goes through here too (same .ready / .scan shape); `name` ("tier 3")
    only changes the log lines.

    Used by both the proxy (offset = start of its A91 tail) and this API (offset 0),
    so the two can't drift apart. All tier-2 work sits in one try (A93, "A50 for
    tier 2"; T22a review: a bad Presidio offset blocked a request):
    - None, not ready, or reading .ready raising: [] (tier 1 alone).
    - scan() raising, returning something that is not a list (None, a generator), or
      an element that is not a Match: [] for the whole result, so a partial result is
      never used.
    - A match whose start/end is not 0 <= start < end <= len(the text tier 2 saw) is
      dropped on its own (A93 "bad offsets dropped"); its neighbours are kept. Checked
      before the shift, so a shifted match can never point outside the tail.
    Only the exception class is logged, and only a count for dropped offsets: a
    library's message can quote the text. Sure (tests in the T22a fix round).
    """
    if tier2 is None:
        return []
    try:
        if not tier2.ready:
            return []
        seen = text[offset:]
        found = tier2.scan(seen)
        # T18's Tier2.scan returns a list; anything else means it misbehaved (A93).
        if not isinstance(found, list):
            raise TypeError("tier 2 returned a non-list")
        kept: list[Match] = []
        dropped = 0
        for m in found:
            if not isinstance(m, Match):
                raise TypeError("tier 2 returned a non-Match")
            if not (isinstance(m.start, int) and isinstance(m.end, int)
                    and 0 <= m.start < m.end <= len(seen)):
                dropped += 1
                continue
            # Shift from the tail back to where the match sits in the full text (A91).
            kept.append(Match(m.category, m.value, m.start + offset, m.end + offset))
    except Exception as exc:  # noqa: BLE001 - see docstring
        logger.warning("%s scan failed (%s); its matches skipped", name, type(exc).__name__)
        return []
    if dropped:
        logger.warning("%s: %d match(es) with bad offsets dropped", name, dropped)
    return kept


def _policy_matches(text: str, policy: dict, tier2: Tier2 | None = None,
                    fingerprints: dict | None = None, hash_key: str | None = None,
                    tier3: Tier3 | None = None) -> list[Match]:
    """Tier 1 + tiers 2 and 3 over text (overlaps dropped as in tier 1, A27), keeping only
    the categories the policy lists (A46). Tier 1 includes the policy's codenames
    (`keywords`, T55 fix round): the extension, /scan-file and clipctl find them too.
    fingerprints and hash_key (T56, A146): the synced document fingerprint set, for
    confidential_doc; None for neither. tier3 (T73): a tier-3 match that shares a
    character with a tier-1 or tier-2 match (not confidential_doc) is dropped."""
    found = drop_overlaps(scan(text, policy.get("keywords"), fingerprints=fingerprints,
                               hash_key=hash_key)
                          + tier2_matches(text, tier2))
    if tier3 is not None:
        found = drop_overlaps(found + outside(tier2_matches(text, tier3, 0, "tier 3"), found))
    return [m for m in found if m.category in policy["dlp_categories"]]


def _redacted_image(data: bytes, policy: dict, tier2: Tier2 | None,
                    redact_image_fn: RedactImageFn | None,
                    tier3: Tier3 | None = None) -> str | None:
    """A85: base64 PNG of the image with the policy's matches painted black, or None.

    The stdlib base64 module; ASCII, so it fits in JSON as it is. Any error from the
    painter gives None (class name logged only): the counts are still answered.
    """
    if redact_image_fn is None:
        # Imported here, like extract.files in serve_localscan: Pillow and tesseract
        # are only touched when an image really needs painting.
        from .extract.image_redact import redact_image_matches as redact_image_fn
    try:
        png = redact_image_fn(data, lambda text: _policy_matches(text, policy, tier2,
                                                                       tier3=tier3))
    except Exception as exc:  # noqa: BLE001 - see docstring
        logger.warning("redacted image failed (%s)", type(exc).__name__)
        return None
    if png is None:
        return None
    return base64.b64encode(png).decode("ascii")


def handle(
    method: str,
    path: str,
    headers: Mapping[str, str],
    body: bytes,
    *,
    extension_ids: set[str],
    get_policy: Callable[[], dict | None],
    file_text: FileTextFn,
    tier2: Tier2 | None = None,
    redact_image_fn: RedactImageFn | None = None,
    local_clients: bool = False,
    get_fingerprints: Callable[[], dict | None] = lambda: None,
    get_hash_key: Callable[[], str | None] = lambda: None,
    tier3: Tier3 | None = None,
    refresh_now: Callable[[], None] | None = None,
) -> Response:
    """Everything the HTTP handler does, minus the socket. Returns (status, headers, body).

    get_fingerprints / get_hash_key (T56, A146): the synced fingerprint set and the
    deployment hash_key, read on every request like get_policy; with both, a passage
    copied from a fingerprinted document is a confidential_doc match (masked as
    "[CONFIDENTIAL]"). The image painter (A85) doesn't look for them.

    Checks in the order of the T9 card: Host and Origin (403) -> path (404) ->
    method (405) -> policy (503) -> size (413) -> parse (400) -> scan.
    local_clients (T59, --local-clients): a request with no Origin is allowed too.
    A Host header that is there must be a loopback name (T59 fix round); a missing
    Host is refused by the socket layer, not here.
    refresh_now (T79, Sync.refresh_now): called by POST /refresh-policy after the same
    Host and Origin checks; 202, no policy needed, the body ignored. None: that path
    is 404, as before T79.
    """
    # Header names are case-insensitive in HTTP; compare them in lower case.
    lower = {name.lower(): value for name, value in headers.items()}

    # 1. Origin (A67): exactly "chrome-extension://<id>" for one of the given ids,
    # or no Origin at all when local_clients is on (T59). A 403 carries no CORS
    # header (A76).
    # The Host must be loopback whatever the Origin (T59 fix round, DNS rebinding).
    origin = lower.get("origin")
    host = lower.get("host")
    if host is not None and not _host_allowed(host):
        return _error(403, "forbidden")
    if not _origin_allowed(origin, extension_ids, local_clients):
        return _error(403, "forbidden")
    # Every 2xx answer, and the 400/413/503 errors (A76), tell the browser this
    # origin may read the answer. Safe: the origin is already checked and the
    # error bodies are fixed strings. A local client (no Origin, T59) is not a
    # browser, so it gets no CORS header.
    cors = {"Access-Control-Allow-Origin": origin} if origin is not None else {}

    # 2. Path. The query string, if any, plays no part.
    route = path.split("?", 1)[0]
    routes = (SCAN_PATH, SCAN_FILE_PATH) + ((REFRESH_PATH,) if refresh_now else ())
    if route not in routes:
        return _error(404, "not found")

    # 3. Method. OPTIONS is the browser's CORS preflight; it carries no body and
    # needs no policy, so it is answered here.
    if method == "OPTIONS":
        return 204, {
            **cors,
            "Access-Control-Allow-Methods": ALLOW_METHODS,
            "Access-Control-Allow-Headers": ALLOW_HEADERS,
        }, b""
    if method != "POST":
        return _error(405, "method not allowed")

    # T79: before the policy check: a refresh is how a newer policy arrives, and
    # before the first one it is harmless (Sync.refresh_now). The body is ignored.
    if route == REFRESH_PATH and refresh_now is not None:
        refresh_now()
        return _json(202, {"status": "refreshing"}, cors)

    # 4. Policy: without one we don't know which categories count.
    policy = get_policy()
    if policy is None:
        return _error(503, "no policy yet", cors)

    if route == SCAN_FILE_PATH:
        # 5. Size, before the file is read at all.
        if len(body) > MAX_FILE_BYTES:
            return _error(413, "file too large", cors)
        # 6. Text out of the file (T12). It never raises; "not scanned" means the
        # file type is unknown or the reader gave up.
        result = file_text(body, lower.get("x-file-name"))
        matches = (_policy_matches(result.text, policy, tier2, get_fingerprints(), get_hash_key(),
                                   tier3)
                   if result.scanned else [])
        answer: dict[str, Any] = {
            "matches": count_by_category(matches),
            "scanned": result.scanned,
        }
        # 7. An image with policy matches gets a painted copy (A85); an image
        # without matches gets null. Other kinds have no such field.
        if result.kind == "image":
            answer["redacted_image"] = (
                _redacted_image(body, policy, tier2, redact_image_fn, tier3) if matches
                else None
            )
        return _json(200, answer, cors)

    # /scan
    # 5. Size of the whole JSON body.
    if len(body) > MAX_TEXT_BYTES:
        return _error(413, "text too large", cors)
    # 6. Parse. A bad body gets a fixed message: the JSON error would quote it.
    try:
        payload = json.loads(body)  # bytes: UTF-8/16/32 detected; bad bytes raise ValueError
    except ValueError:
        return _error(400, "body must be JSON", cors)
    if not isinstance(payload, dict) or not isinstance(payload.get("text"), str):
        return _error(400, "text must be a string", cors)
    text = payload["text"]

    # 7. Scan, then mask only the policy's categories (A46) with the A62 tokens.
    matches = _policy_matches(text, policy, tier2, get_fingerprints(), get_hash_key(), tier3)
    return _json(200, {
        "matches": count_by_category(matches),
        "masked_text": mask_text(text, matches),
    }, cors)


class LocalScanHandler(BaseHTTPRequestHandler):
    """The socket layer: read the request, call handle(), write the answer.

    serve_localscan() makes a subclass with extension_ids, local_clients, get_policy,
    get_fingerprints, get_hash_key and file_text filled in. Kept at module level so its settings (timeout) are testable.
    """

    timeout = REQUEST_TIMEOUT  # A76, see REQUEST_TIMEOUT

    # Filled in by serve_localscan(). staticmethod so a function stored here is not
    # turned into a bound method.
    extension_ids: frozenset[str] = frozenset()
    local_clients: bool = False  # T59: allow requests with no Origin
    get_policy: Callable[[], dict | None] = staticmethod(lambda: None)
    get_fingerprints: Callable[[], dict | None] = staticmethod(lambda: None)
    get_hash_key: Callable[[], str | None] = staticmethod(lambda: None)
    file_text: FileTextFn | None = None
    tier2: Tier2 | None = None
    tier3: Tier3 | None = None  # T73
    redact_image_fn: RedactImageFn | None = None
    refresh_now: Callable[[], None] | None = None  # T79

    def _respond(self) -> None:
        # Origin must appear exactly once (single_header, T9 review). Every other
        # header goes to handle() as it came.
        origin = single_header(self.headers, "Origin")
        req_headers = {name: value for name, value in self.headers.items()
                       if name.lower() != "origin"}
        if origin is not None:
            req_headers["Origin"] = origin

        # A refused host or origin gets its 403 before the body is read (T9 review, T22a):
        # we read nothing a caller we refuse sends. Its body is still on the socket,
        # so the connection is closed instead of reused. A repeated Origin is
        # refused even with local_clients (T59): it is not "no Origin". The Host
        # must appear exactly once and be loopback (T59 fix round, DNS rebinding);
        # handle() checks it again.
        repeated_origin = origin is None and self.headers.get_all("Origin") is not None
        host = single_header(self.headers, "Host")
        if (host is None or not _host_allowed(host) or repeated_origin
                or not _origin_allowed(origin, set(self.extension_ids),
                                       self.local_clients)):
            self.close_connection = True
            self._send(_error(403, "forbidden"))
            return

        path = self.path.split("?", 1)[0]
        limit = MAX_FILE_BYTES if path == SCAN_FILE_PATH else MAX_TEXT_BYTES
        try:
            body = read_body(self.headers, self.rfile, limit)
        except BadRequest:
            # The body's end is unknown, so the connection can't carry another
            # request. The origin is already allowed (checked above): 400 with CORS (A76).
            self.close_connection = True
            cors = {"Access-Control-Allow-Origin": origin} if origin is not None else {}
            answer = _error(400, "bad request", cors)
        except OSError:
            # Includes TimeoutError (A76 timeout) and a reset: the client is gone.
            # Close quietly, no traceback (T9 review).
            self.close_connection = True
            return
        else:
            if len(body) > limit:
                # The rest of the body is still on the socket: don't reuse it.
                self.close_connection = True
            try:
                answer = handle(
                    self.command, self.path, req_headers, body,
                    extension_ids=set(self.extension_ids), get_policy=self.get_policy,
                    file_text=self.file_text,  # type: ignore[arg-type]  # set by serve_localscan
                    tier2=self.tier2, redact_image_fn=self.redact_image_fn,
                    local_clients=self.local_clients,
                    get_fingerprints=self.get_fingerprints, get_hash_key=self.get_hash_key,
                    tier3=self.tier3, refresh_now=self.refresh_now,
                )
            except Exception as exc:  # noqa: BLE001 - a bug must not kill the handler
                # Only the class: the message could quote the request.
                logger.warning("local scan failed: %s", type(exc).__name__)
                answer = _error(500, "internal error")
        self._send(answer)

    def _send(self, answer: Response) -> None:
        status, headers, payload = answer
        try:
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(payload)
        except OSError:
            # The client went away (timeout or reset) while we answered: nothing to
            # do, no traceback (T9 review).
            self.close_connection = True

    # Every method goes through handle(), which answers 405 for the wrong one.
    do_GET = do_POST = do_OPTIONS = do_PUT = do_DELETE = do_PATCH = _respond

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - base class name
        pass  # no request log (A68): the request line holds the path and query


def serve_localscan(
    *,
    extension_ids: set[str],
    get_policy: Callable[[], dict | None],
    file_text: FileTextFn | None = None,
    tier2: Tier2 | None = None,
    redact_image_fn: RedactImageFn | None = None,
    local_clients: bool = False,
    get_fingerprints: Callable[[], dict | None] = lambda: None,
    get_hash_key: Callable[[], str | None] = lambda: None,
    tier3: Tier3 | None = None,
    refresh_now: Callable[[], None] | None = None,
) -> ThreadingHTTPServer:
    """Start the scan API on 127.0.0.1:8897 in a background thread, like pac.serve_pac.

    get_policy is called on every request. file_text=None uses extract.files.file_text
    (T12). tier2: the one Tier2 loaded at start (A80), or None for tier 1 only;
    tier3 the same for the one Tier3 (T73).
    redact_image_fn=None uses extract.image_redact.redact_image_matches (A85). The caller stops it with .shutdown(). local_clients (T59): also
    allow requests with no Origin. get_fingerprints / get_hash_key (T56, A146): called
    on every request, e.g. Sync.fingerprints and Sync.hash_key. Starting it is T15 (A67: not at all when no
    extension id is given, unless --local-clients is on, T59). refresh_now (T79):
    Sync.refresh_now, for POST /refresh-policy; None leaves that path out (404).
    """
    if file_text is None:
        # Imported here, not at the top: extract.files is only needed when the
        # server really runs, and handle() and its tests don't depend on it.
        from .extract.files import file_text as default_file_text

        file_text = default_file_text

    # A subclass of LocalScanHandler with this server's settings. type() rather than
    # a class statement: inside a class body, "get_policy = staticmethod(get_policy)"
    # would not see this function's argument.
    handler = type("Handler", (LocalScanHandler,), {
        "extension_ids": frozenset(extension_ids),
        "local_clients": local_clients,
        "get_policy": staticmethod(get_policy),
        "get_fingerprints": staticmethod(get_fingerprints),
        "get_hash_key": staticmethod(get_hash_key),
        "file_text": staticmethod(file_text),
        "tier2": tier2,
        "tier3": tier3,
        "redact_image_fn": staticmethod(redact_image_fn) if redact_image_fn else None,
        "refresh_now": staticmethod(refresh_now) if refresh_now else None,
    })

    server = ThreadingHTTPServer((LOCALSCAN_HOST, LOCALSCAN_PORT), handler)
    threading.Thread(target=server.serve_forever, name="panopticon-localscan", daemon=True).start()
    return server
