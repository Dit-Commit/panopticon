"""Local scan API on 127.0.0.1:8897 for the browser extension: POST /scan, POST /scan-file.

The extension sends what the user is about to paste or upload into an AI tool and
gets back which sensitive categories are in it (A68):

- POST /scan       {"text": str}  -> {"matches": [{"category", "count"}], "masked_text": str}
- POST /scan-file  raw file bytes -> {"matches": [{"category", "count"}], "scanned": bool}
                   (optional X-File-Name header, passed on to file_text)

Why it is built this way:
- All the logic is in handle(), a pure function of (method, path, headers, body),
  like build_pac() in pac.py. The HTTP handler in serve_localscan() only reads the
  request, calls handle() and writes the answer, so every rule is tested without a
  socket.
- Only the extension ids given with --extension-id may call it (A67): the browser
  sets the Origin header and a web page can't fake it, so "Origin:
  chrome-extension://<id>" is the check. Anything else is 403, before the body is
  looked at.
- Only the policy's dlp_categories are counted and masked (A46), the same filter as
  the proxy.
- Nothing is kept, logged or sent (A68): no event, no queue. Error bodies are fixed
  strings, so no part of a request can come back in an error or reach a log line.
"""

import json
import logging
import threading
from collections.abc import Callable, Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Protocol

from .dlp import Match, scan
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

# The only Origin form accepted (A67). Chrome sends "chrome-extension://<id>" with
# no trailing slash for requests from an extension page or service worker
# (unverified against a live Chrome: Evgenii checks in the live run).
EXTENSION_ORIGIN = "chrome-extension://{id}"

# CORS answers for the preflight (T9 card). The extension sends JSON (Content-Type)
# and, for files, the file name (X-File-Name).
ALLOW_METHODS = "POST, OPTIONS"
ALLOW_HEADERS = "Content-Type, X-File-Name"

Response = tuple[int, dict[str, str], bytes]


class FileTextResult(Protocol):
    """What extract.files.file_text returns (T12's FileText); only these two fields are read."""

    text: str
    scanned: bool


FileTextFn = Callable[[bytes, str | None], FileTextResult]


def _json(status: int, payload: dict[str, Any], extra: dict[str, str] | None = None) -> Response:
    """A JSON response with the given status and headers."""
    headers = {"Content-Type": "application/json"}
    if extra:
        headers.update(extra)
    return status, headers, json.dumps(payload).encode("utf-8")


def _error(status: int, message: str) -> Response:
    """An error response. message is always a fixed string from this module, never request data."""
    return _json(status, {"error": message})


def _policy_matches(text: str, policy: dict) -> list[Match]:
    """scan(text), keeping only the categories the policy lists (A46)."""
    return [m for m in scan(text) if m.category in policy["dlp_categories"]]


def handle(
    method: str,
    path: str,
    headers: Mapping[str, str],
    body: bytes,
    *,
    extension_ids: set[str],
    get_policy: Callable[[], dict | None],
    file_text: FileTextFn,
) -> Response:
    """Everything the HTTP handler does, minus the socket. Returns (status, headers, body).

    Checks in the order of the T9 card: Origin (403) -> path (404) -> method (405)
    -> policy (503) -> size (413) -> parse (400) -> scan.
    """
    # Header names are case-insensitive in HTTP; compare them in lower case.
    lower = {name.lower(): value for name, value in headers.items()}

    # 1. Origin (A67): exactly "chrome-extension://<id>" for one of the given ids.
    origin = lower.get("origin")
    allowed = {EXTENSION_ORIGIN.format(id=ext_id) for ext_id in extension_ids}
    if origin is None or origin not in allowed:
        return _error(403, "forbidden")
    # Every 2xx answer tells the browser this origin may read it.
    cors = {"Access-Control-Allow-Origin": origin}

    # 2. Path. The query string, if any, plays no part.
    route = path.split("?", 1)[0]
    if route not in (SCAN_PATH, SCAN_FILE_PATH):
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

    # 4. Policy: without one we don't know which categories count.
    policy = get_policy()
    if policy is None:
        return _error(503, "no policy yet")

    if route == SCAN_FILE_PATH:
        # 5. Size, before the file is read at all.
        if len(body) > MAX_FILE_BYTES:
            return _error(413, "file too large")
        # 6. Text out of the file (T12). It never raises; "not scanned" means the
        # file type is unknown or the reader gave up.
        result = file_text(body, lower.get("x-file-name"))
        matches = _policy_matches(result.text, policy) if result.scanned else []
        return _json(200, {
            "matches": count_by_category(matches),
            "scanned": result.scanned,
        }, cors)

    # /scan
    # 5. Size of the whole JSON body.
    if len(body) > MAX_TEXT_BYTES:
        return _error(413, "text too large")
    # 6. Parse. A bad body gets a fixed message: the JSON error would quote it.
    try:
        payload = json.loads(body)  # bytes: UTF-8/16/32 detected; bad bytes raise ValueError
    except ValueError:
        return _error(400, "body must be JSON")
    if not isinstance(payload, dict) or not isinstance(payload.get("text"), str):
        return _error(400, "text must be a string")
    text = payload["text"]

    # 7. Scan, then mask only the policy's categories (A46) with the A62 tokens.
    matches = _policy_matches(text, policy)
    return _json(200, {
        "matches": count_by_category(matches),
        "masked_text": mask_text(text, matches),
    }, cors)


def serve_localscan(
    *,
    extension_ids: set[str],
    get_policy: Callable[[], dict | None],
    file_text: FileTextFn | None = None,
) -> ThreadingHTTPServer:
    """Start the scan API on 127.0.0.1:8897 in a background thread, like pac.serve_pac.

    get_policy is called on every request. file_text=None uses extract.files.file_text
    (T12). The caller stops it with .shutdown(). Starting it is T15 (A67: not at all
    when no extension id is given).
    """
    if file_text is None:
        # Imported here, not at the top: extract.files is only needed when the
        # server really runs, and handle() and its tests don't depend on it.
        from .extract.files import file_text as default_file_text

        file_text = default_file_text
    reader: FileTextFn = file_text

    class Handler(BaseHTTPRequestHandler):
        def _respond(self) -> None:
            path = self.path.split("?", 1)[0]
            # Read at most limit + 1 bytes: enough for handle() to see "too big"
            # and answer 413, without reading a huge body into memory.
            limit = MAX_FILE_BYTES if path == SCAN_FILE_PATH else MAX_TEXT_BYTES
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            to_read = max(0, min(length, limit + 1))
            body = self.rfile.read(to_read) if to_read else b""
            if to_read < length:
                # The rest of the body is still on the socket: don't reuse it.
                self.close_connection = True

            try:
                status, headers, payload = handle(
                    self.command, self.path, dict(self.headers.items()), body,
                    extension_ids=extension_ids, get_policy=get_policy, file_text=reader,
                )
            except Exception as exc:  # noqa: BLE001 - a bug must not kill the handler
                # Only the class: the message could quote the request.
                logger.warning("local scan failed: %s", type(exc).__name__)
                status, headers, payload = _error(500, "internal error")

            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(payload)

        # Every method goes through handle(), which answers 405 for the wrong one.
        do_GET = do_POST = do_OPTIONS = do_PUT = do_DELETE = do_PATCH = _respond

        def log_message(self, *args: object) -> None:  # no request log (A68)
            pass

    server = ThreadingHTTPServer((LOCALSCAN_HOST, LOCALSCAN_PORT), Handler)
    threading.Thread(target=server.serve_forever, name="panopticon-localscan", daemon=True).start()
    return server
