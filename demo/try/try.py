"""try: the "Try it" page for the Compose demo (T70, T71, T79).

What it does: serves index.html on :3200 and a few JSON endpoints. A visitor types
a text (or drops a file) and sees what the real agent in agent-headless does with
it, with nothing installed on the laptop, and can change that agent's policy
next to it:

- POST /api/try       {"text": str}                -> the classify() answer,
                                                      plus masked_text and elapsed_ms (T71)
- POST /api/try-file  raw file bytes, X-File-Name  -> the classify() answer, plus elapsed_ms
- GET  /api/settings        -> the Demo Workstation policy and demo-linux-01's status (T71)
- PUT  /api/settings        {field: value, ...}    -> saves those fields, answers as GET;
                               then asks the agent to pull the policy now (T79, below)
- POST /api/settings/reset  -> puts back the demo default (A105), answers as GET
- GET  /api/demo-mode       -> {"show_demo": bool|null}: the server's GET /api/demo-mode; null if
                               the server did not answer (the page then shows no notice)

Each try (a) asks the agent's local scan API on 127.0.0.1:8897 (/scan or
/scan-file) which categories are in it, and (b) sends it through the agent's
proxy on 127.0.0.1:8899 to https://mock-ai/v1/chat, as a chat prompt (the same
JSON as traffic-gen) or a multipart upload. mock-ai echoes what it received
(server.py, "received", with "truncated" when cut), so the page can tell blocked, redacted, passed and clean
apart. T72: the agent now puts the real values back into the AI's answer, so the
plain "received" comes back restored too; what the AI really saw is read from
"received_b64" (base64, which the agent's unredact never touches), and a redacted
text try also gets "answer": mock-ai's "reply_echo" as it reached us, values back in. The proxy's events reach the server as demo-linux-01 like traffic-gen's.

Why it is built this way:
- Standard library only, so the image is python:3.12-slim with nothing installed.
- classify() and the try routes of handle() are pure: handle() gets scan, send,
  scan_file and send_file as arguments, so the tests run every rule without a
  socket. The settings routes call the server with urllib (_server_call), which
  the tests replace with a fake server. Nothing runs at import.
- The settings change only the employee override "Demo Workstation" (A105, the
  policy demo-linux-01 gets), never the default or a department (T71 card, row 1).
  Every save sends a full update_request with expected_version (the version the
  browser loaded, so a stale tab gets a 409), keeping the fields the page doesn't
  edit; allowed_mcp_servers is left out, so the server keeps it. Only fields the Go
  server's PUT /api/policies/{id} accepts are sent (server/internal/contract/
  dashboard.go PolicyFields; it refuses unknown fields): never keywords or tenants,
  which the contract schema has but the server does not (T71 fix round).
- With DASHBOARD_LOGIN=on the server answers 401. Then (and only then) _server_call signs in
  with POST /api/login (TRY_DASHBOARD_USER / TRY_DASHBOARD_PASSWORD, by default the public demo
  reviewer account), keeps the session cookie in memory under a lock, and retries once. The
  password is never logged or put in an error; with login off no login call is made.
- 127.0.0.1:8897 and :8899 work because Compose puts this container in
  agent-headless's network namespace (network_mode "service:agent-headless", A99),
  like traffic-gen, so the agent's listeners stay on loopback (A2). The scan API
  answers us because agent-headless runs with --local-clients (A133: no Origin,
  Host 127.0.0.1).
- This server listens on 0.0.0.0:3200 inside that namespace: Docker's port
  publishing reaches a container through its network interface, not its loopback
  (T70 card, row 1). Compose publishes it on the host as 127.0.0.1:3200 only.
- It trusts only the mitmproxy CA (A101), like traffic-gen: every HTTPS answer
  must have come through the proxy.
- T79: after the server accepts a save (PUT or reset), try calls the agent's
  POST 127.0.0.1:8897/refresh-policy, so the agent pulls the new policy at its next
  sync tick (about a second) instead of its next heartbeat (up to 30 s). Best effort:
  a failed refresh is logged by class or status and the save still answers 200; the
  page then waits for "applied" as before. It only makes the agent ask the server
  sooner; it can't change the policy.
- T79: a clean try (nothing found) reads the Demo Workstation policy; when it has no
  data categories at all, the message says nothing was checked instead of "Nothing
  sensitive found". If the server can't be read, the usual message stays.
- Privacy (T70 card, row 6; T71 card, row 9): no text, file name, file content,
  value, coach message or keyword is ever logged, here or in an error. Log lines
  carry sizes, statuses, results and the names of changed settings only, and the
  request line (which holds the path) is switched off (log_message).
"""
import base64
import http.client
import json
import logging
import os
import re
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Callable, Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

logger = logging.getLogger("try")

# T70 card row 1: listens inside agent-headless's namespace; Compose publishes
# 127.0.0.1:3200:3200 on agent-headless. Ours.
HOST, PORT = "0.0.0.0", 3200

# The agent's listeners, on loopback in the shared namespace (A2, A99). Sure (decided).
SCAN_URL = "http://127.0.0.1:8897/scan"
SCAN_FILE_URL = "http://127.0.0.1:8897/scan-file"
REFRESH_URL = "http://127.0.0.1:8897/refresh-policy"  # T79 (localscan.REFRESH_PATH)
PROXY_URL = "http://127.0.0.1:8899"

# mock-ai's chat route, as traffic-gen (demo/mock-ai/server.py CHAT_PATH). Sure (source).
TARGET_URL = "https://mock-ai/v1/chat"

# mitmproxy's CA in the demo-mitm-ca volume, as traffic-gen (gen.py CA_FILE). Sure (source).
CA_FILE = Path(os.environ.get("MITM_CA_FILE", "/mitm/mitmproxy-ca-cert.pem"))

PAGE_PATH = Path(__file__).resolve().parent / "index.html"

# Size limits. Ours. Both must fit mock-ai's MAX_BODY (11_000_000 bytes read, server.py,
# T74) after JSON or multipart wrapping, and the text also the scan API's 1 MiB /scan body
# (localscan.MAX_TEXT_BYTES; B80: that limit is on the JSON body, not the text).
# JSON escaping can at most double a text of quotes and newlines; control characters
# escape longer (\u00XX), so a text full of them can still be cut. Unverified edge.
# Other non-ASCII goes as UTF-8 (T75, ensure_ascii=False): 2-4 bytes, not 6-12.
# The file cap is the agent's own (extract.files.MAX_FILE_BYTES, localscan's /scan-file
# limit, 10 MiB; T74, B98). Sure (source).
MAX_TEXT_BYTES = 400_000
MAX_FILE_BYTES = 10 * 1024 * 1024
# The longest body the socket layer reads at all; anything longer is 413 unread. A file
# of MAX_FILE_BYTES comes as the raw body, so this is that plus room (T74). Ours.
MAX_REQUEST_BYTES = MAX_FILE_BYTES + 1024 * 1024

# Timeout for one call to the agent. Tier 2 and file extraction can take seconds
# (proxy_addon T33 notes up to 6-19 s for built bodies). Ours.
HTTP_TIMEOUT = 30.0
# T79: the refresh call only sets a flag in the agent and answers at once, over
# loopback; a Save must not hang on it. Ours.
REFRESH_TIMEOUT = 2.0

# The proxy's block status (proxy_addon refuse: 403). Sure (source).
BLOCKED_STATUS = 403
# A coach message longer than this is cut on the page. Ours.
MAX_MESSAGE_CHARS = 500

ERROR_HINT = ("No answer from the agent's proxy: is agent-headless running? "
              "(docker compose ps; docker compose logs agent-headless)")

# The dashboard API, by its Compose service name (docker-compose.yaml sets it for
# try, T71). Sure (decided).
SERVER_URL = os.environ.get("SERVER_URL", "http://server:8080")
# The dashboard login (DASHBOARD_LOGIN=on): used only when a call gets a 401. The defaults are
# the PUBLIC demo reviewer account (.env.example); no policy route needs more than a login.
SESSION_COOKIE = "panopticon_session"  # server/internal/api/session.go. Sure (source).
LOGIN_HINT = ("Couldn't sign in to the dashboard API: set TRY_DASHBOARD_USER / "
              "TRY_DASHBOARD_PASSWORD.")
# The demo agent and its policy (A105, server/seed/demo.sql). Sure (source).
DEMO_HOSTNAME = "demo-linux-01"
DEMO_SCOPE, DEMO_SCOPE_NAME = "employee", "Demo Workstation"
# The catalog name of mock-ai (server migration 009, A102). Sure (source).
MOCK_AI = "Mock AI"

# Enums the server checks (server/internal/contract/event.go policyModes, failModes).
# A fail_mode of None is "company default" (inherit). Sure (source).
MODES = ("monitor", "warn", "redact", "block")
FAIL_MODES = ("open", "closed")
# The categories the page offers: tier 1, Presidio's person_name, phone and address,
# GLiNER's codename (tier 3) and confidential_doc (document fingerprints), all in the
# server's dlpCategories (event.go, PR #17; T77). source_code (also known there) is
# not offered: the agent has no detector for it. Sure (source).
TIER1 = ["iban", "credit_card", "afm", "amka", "api_key", "email"]
PAGE_CATEGORIES = (*TIER1, "person_name", "phone", "address", "codename", "confidential_doc")
# Coach message: at most 280 characters (contract, server dashboard.go, database
# VARCHAR(280); T71 fix round). Sure (source).
MAX_COACH_CHARS = 280
# "Reset to demo default": the policy as server/seed/demo.sql writes it (A105), with
# fail closed (T71 card, row 2). Sure (source).
DEMO_DEFAULT = {
    "mode": "block",
    "dlp_categories": TIER1,
    "fail_mode": "closed",
    "coach_message": "Demo policy: sensitive data to AI tools is blocked on this workstation.",
}

# What PUT /api/settings takes. version: the policy version the browser loaded, sent
# as expected_version. keywords is not here: the server has no such field, so a body
# that sends it gets 400 like any unknown setting (T74, B99).
SETTINGS_FIELDS = ("version", "mode", "fail_mode", "dlp_categories", "coach_message",
                   "block_mock_ai")
# The fields of a PUT /api/settings body that change the policy (what the log names).
POLICY_SETTINGS = ("mode", "fail_mode", "dlp_categories", "coach_message", "block_mock_ai")

Response = tuple[int, dict[str, str], bytes]
# A scan gives the /scan answer {"matches", "masked_text"} or just the matches list.
ScanFn = Callable[[str], list[dict] | dict]
# A send gives (status, received, truncated); handle() also takes (status, received),
# read as truncated=False, and (status, received, truncated, answer) (T72).
Sent = (tuple[int | None, str | None, bool, str | None] | tuple[int | None, str | None, bool]
        | tuple[int | None, str | None])
SendFn = Callable[[str], Sent]
ScanFileFn = Callable[[bytes, str | None], list[dict]]
SendFileFn = Callable[[bytes, str | None], Sent]


# --- pure part ---


def coach_message(body: str | None) -> str:
    """The message of a 403 from the proxy.

    A JSON request gets the T47 shape {"error": {"message": ..., "type":
    "panopticon_blocked"}}; any other request (a multipart upload) gets the
    message as plain text (proxy_addon refuse). Sure (source).
    """
    if not body:
        return "Blocked by the company policy."
    try:
        data = json.loads(body)
        message = data["error"]["message"]
        if isinstance(message, str) and message:
            return message[:MAX_MESSAGE_CHARS]
    except (ValueError, TypeError, KeyError):
        pass
    return body[:MAX_MESSAGE_CHARS]


def classify(sent: str, status: int | None, ai_received: str | None,
             categories: list[dict], truncated: bool = False) -> dict:
    """What happened to one try (T70 card, row 3). Pure.

    sent: the text the visitor sent. status: the proxy's answer, None if none came.
    ai_received: the 403 body when blocked, else what mock-ai says it received.
    categories: the scan API's matches, [{"category", "count"}].
    truncated: mock-ai cut its echo (server.py MAX_ECHO_CHARS); see _unchanged().

    - blocked:  403; the coach message from the T47 body.
    - redacted: 200 and mock-ai received something other than what was sent
                (the proxy masked values in place); shows what it received.
    - passed:   200, unchanged, categories found: logged or warned, per the policy.
    - clean:    200, unchanged, no categories.
    - error:    no answer, any other status (it says nothing about the DLP), or a
                200 whose echo could not be read (nothing to compare with).
    """
    base = {"categories": categories}
    if status is None:
        return {**base, "result": "error", "message": ERROR_HINT}
    if status == BLOCKED_STATUS:
        return {**base, "result": "blocked", "message": coach_message(ai_received)}
    if status != 200:
        return {**base, "result": "error",
                "message": f"The proxy answered HTTP {status}. " + ERROR_HINT}
    if ai_received is None:
        return {**base, "result": "error",
                "message": "The AI site's answer could not be read. " + ERROR_HINT}
    if not _unchanged(sent, ai_received, truncated):
        return {**base, "result": "redacted", "ai_received": ai_received,
                "message": "The agent masked the sensitive values; this is what the AI site received."}
    if categories:
        return {**base, "result": "passed",
                "message": "Sensitive data found but sent unchanged: logged or warned, per the policy."}
    return {**base, "result": "clean", "message": "Nothing sensitive found; sent unchanged."}


# T79 card row 3: a clean try under a policy with no data categories checked nothing.
NO_CATEGORIES_MESSAGE = ("No data categories are switched on, so nothing was checked; "
                         "sent unchanged.")


def _no_categories() -> bool:
    """True when the Demo Workstation policy on the server has an empty dlp_categories.

    False when it has some, or when it can't be read (then the usual clean message stays:
    we only say "nothing was checked" when we know it).
    """
    try:
        record = _demo_record()
    except ServerError:
        return False
    return record is not None and record.get("dlp_categories") == []


def _honest_clean(answer: dict) -> dict:
    """T79: a clean answer under a policy with no data categories says so."""
    if answer.get("result") == "clean" and _no_categories():
        answer["message"] = NO_CATEGORIES_MESSAGE
    return answer


def _json(status: int, payload: dict) -> Response:
    return status, {"Content-Type": "application/json"}, json.dumps(payload).encode("utf-8")


def _error(status: int, message: str) -> Response:
    # Fixed strings only: nothing from the request comes back in an error.
    return _json(status, {"error": message})


def _unchanged(sent: str, ai_received: str, truncated: bool) -> bool:
    """Whether mock-ai received what was sent.

    Not truncated: the whole text must match, so a short echo is a change.
    Truncated (mock-ai echoes at most 4000 characters, server.py MAX_ECHO_CHARS):
    the echo must be the start of what was sent, after dropping its last character,
    which the cut may have split (half of a surrogate pair from a JSON \\uXXXX
    escape, or a byte sequence decoded with errors replaced). A masked value inside
    the echo still shows as a difference (the "[REDACTED:...]" token starts where the
    value did); one masked only further in is not seen, so a long text can show
    "passed" instead of "redacted" (T70 report).
    """
    if not truncated:
        return ai_received == sent
    return sent.startswith(ai_received[:-1])


def _sent_parts(answer: Sent) -> tuple[int | None, str | None, bool]:
    """A send's answer as (status, received, truncated); a 2-tuple is not truncated,
    a 4-tuple's answer (T72) is read by handle() itself."""
    if len(answer) >= 3:
        return answer[0], answer[1], answer[2]  # type: ignore[misc]
    status, received = answer[0], answer[1]
    return status, received, False


def handle(method: str, path: str, headers: Mapping[str, str], body: bytes, *,
           scan: ScanFn, send: SendFn, scan_file: ScanFileFn, send_file: SendFileFn) -> Response:
    """The answer to one request: (status, headers, body).

    GET / -> index.html; POST /api/try -> scan + send + classify;
    POST /api/try-file -> scan_file + send_file + classify; the try routes are pure
    apart from those four calls. GET/PUT /api/settings and POST /api/settings/reset
    -> the Demo Workstation policy on the server (_server_call). Anything else 404.
    Bad input is refused before anything is scanned, sent or saved.
    """
    route = path.split("?", 1)[0]
    lower = {k.lower(): v for k, v in headers.items()}

    if method == "GET" and route in ("/", "/index.html"):
        return 200, {"Content-Type": "text/html; charset=utf-8"}, PAGE_PATH.read_bytes()

    if method == "POST" and route == "/api/try":
        try:
            data = json.loads(body)
        except ValueError:
            return _error(400, "body is not JSON")
        text = data.get("text") if isinstance(data, dict) else None
        if not isinstance(text, str) or not text.strip():
            return _error(400, "text is missing or empty")
        if len(text.encode("utf-8")) > MAX_TEXT_BYTES:
            return _error(413, "text too large")
        started = time.monotonic()
        categories, masked_text = _scan_parts(scan(text))
        sent_answer = send(text)
        status, ai_received, truncated = _sent_parts(sent_answer)
        answer = _honest_clean(classify(text, status, ai_received, categories, truncated))
        # T72: on a redacted try, the AI's answer as it reached us (values put back).
        if answer["result"] == "redacted" and len(sent_answer) == 4 \
                and isinstance(sent_answer[3], str):
            answer["answer"] = sent_answer[3]
        answer["masked_text"] = masked_text
        answer["elapsed_ms"] = _elapsed_ms(started)
        logger.info("text try: %d bytes, status %s -> %s",
                    len(text.encode("utf-8")), status, answer["result"])
        return _json(200, answer)

    if method == "POST" and route == "/api/try-file":
        if not body:
            return _error(400, "file is empty")
        if len(body) > MAX_FILE_BYTES:
            return _error(413, "file too large")
        # The page sends the name URL-encoded (header values are Latin-1). Kept only to
        # pass on: the agent's upload event carries it (contract), the log never does.
        file_name = urllib.parse.unquote(lower.get("x-file-name") or "") or None
        started = time.monotonic()
        categories = scan_file(body, file_name)
        status, ai_received, truncated = _sent_parts(send_file(body, file_name))
        sent = body.decode("utf-8", errors="replace")
        answer = _honest_clean(classify(sent, status, ai_received, categories, truncated))
        answer["elapsed_ms"] = _elapsed_ms(started)
        logger.info("file try: %d bytes, status %s -> %s", len(body), status, answer["result"])
        return _json(200, answer)

    if route == "/api/settings" and method == "GET":
        return get_settings()
    if route == "/api/settings" and method == "PUT":
        try:
            data = json.loads(body)
        except ValueError:
            return _error(400, "body is not JSON")
        problem = check_settings(data)
        if problem:
            return _error(400, problem)
        return put_settings(data)
    if route == "/api/demo-mode" and method == "GET":
        return get_demo_mode()
    if route == "/api/settings/reset" and method == "POST":
        return put_settings({**DEMO_DEFAULT, "block_mock_ai": False})

    return _error(404, "not found")


def _elapsed_ms(started: float) -> int:
    """Whole milliseconds since started (time.monotonic())."""
    return int((time.monotonic() - started) * 1000)


def _scan_parts(answer: list[dict] | dict) -> tuple[list[dict], str | None]:
    """(matches, masked_text) from a scan: the /scan answer or just its matches."""
    if isinstance(answer, dict):
        matches = answer.get("matches")
        masked = answer.get("masked_text")
        return (matches if isinstance(matches, list) else [],
                masked if isinstance(masked, str) else None)
    return answer, None


# --- settings: the Demo Workstation policy (T71) ---


def check_settings(data: object) -> str | None:
    """Why a PUT /api/settings body is refused, or None if it is fine. Pure.

    Only SETTINGS_FIELDS; each one optional. The message names the field, never
    its value.
    """
    if not isinstance(data, dict):
        return "body must be a JSON object"
    unknown = [key for key in data if key not in SETTINGS_FIELDS]
    if unknown:
        return "unknown setting"
    if "version" in data:
        version = data["version"]
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            return "version must be a positive whole number"
    if "mode" in data and data["mode"] not in MODES:
        return "mode must be one of " + ", ".join(MODES)
    if "fail_mode" in data and data["fail_mode"] is not None and data["fail_mode"] not in FAIL_MODES:
        return "fail_mode must be open, closed or null (company default)"
    if "dlp_categories" in data:
        cats = data["dlp_categories"]
        if not isinstance(cats, list) or any(c not in PAGE_CATEGORIES for c in cats):
            return "dlp_categories has an unknown category"
    if "coach_message" in data and data["coach_message"] is not None:
        message = data["coach_message"]
        if not isinstance(message, str):
            return "coach_message must be text"
        if len(message) > MAX_COACH_CHARS:
            return f"coach message is longer than {MAX_COACH_CHARS} characters"
    if "block_mock_ai" in data and not isinstance(data["block_mock_ai"], bool):
        return "block_mock_ai must be true or false"
    return None


def update_request(record: dict, changes: dict) -> dict:
    """The full update_request for PUT /api/policies/{id}: the record's editable
    fields with the changes on top. Pure.

    Only the fields the Go server accepts (PolicyFields): keywords and tenants are
    never sent, and allowed_mcp_servers is left out (the server keeps it).
    expected_version is the browser's version when it sent one, else the record's.
    dlp_categories are de-duplicated, in order. block_mock_ai adds or removes
    "Mock AI" in blocked_ai_tools and leaves the other tools alone; a list left
    empty goes back to null (inherit), as the seed had it.
    """
    request = {
        "expected_version": changes.get("version", record["version"]),
        "mode": record.get("mode"),
        "fail_mode": record.get("fail_mode"),
        "allowed_ai_tools": record.get("allowed_ai_tools"),
        "blocked_ai_tools": record.get("blocked_ai_tools"),
        "dlp_categories": record.get("dlp_categories"),
        "coach_message": record.get("coach_message"),
        "approved_alternative": record.get("approved_alternative"),
    }
    for key in ("mode", "fail_mode"):
        if key in changes:
            request[key] = changes[key]
    if "dlp_categories" in changes:
        request["dlp_categories"] = list(dict.fromkeys(changes["dlp_categories"]))
    if "coach_message" in changes:
        # An empty message means "none": null, so the policy above applies.
        request["coach_message"] = changes["coach_message"] or None
    if "block_mock_ai" in changes:
        tools = [t for t in (request["blocked_ai_tools"] or []) if t != MOCK_AI]
        if changes["block_mock_ai"]:
            tools.append(MOCK_AI)
        request["blocked_ai_tools"] = tools or None
    return request


def settings_view(record: dict, agent: dict | None) -> dict:
    """What GET /api/settings answers: the policy fields the page shows, its version,
    and demo-linux-01's status and policy_version (None if it never registered). Pure.

    keywords is never in it, even when the record has it: the page doesn't edit it
    and the Go server has no such field (T74, B99).

    applied: the agent reports the record's version (T71 card, row 4).
    """
    blocked = record.get("blocked_ai_tools") or []
    policy = {
        "id": record["id"],
        "version": record["version"],
        "updated_at": record.get("updated_at"),
        "mode": record.get("mode"),
        "fail_mode": record.get("fail_mode"),
        "dlp_categories": record.get("dlp_categories"),
        "coach_message": record.get("coach_message"),
        "block_mock_ai": MOCK_AI in blocked,
    }
    agent_view = None if agent is None else {
        "hostname": agent.get("hostname"),
        "status": agent.get("status"),
        "policy_version": agent.get("policy_version"),
        "last_seen": agent.get("last_seen"),
    }
    applied = agent is not None and agent.get("policy_version") == record["version"]
    return {"policy": policy, "agent": agent_view, "applied": applied}


class ServerError(Exception):
    """The server answered with an error status, or not at all (status None)."""

    def __init__(self, status: int | None) -> None:
        super().__init__(f"server answered {status}")
        self.status = status


_session_lock = threading.Lock()
_session_cookie: str | None = None  # "name=value" of the dashboard session; guarded by the lock


def _raw_call(method: str, path: str, payload: dict | None = None,
              cookie: str | None = None) -> tuple[object, str | None]:
    """One HTTP call to SERVER_URL: (parsed JSON answer, the session cookie it set or None).

    Raises ServerError on an error status or no answer. Direct, never through a proxy.
    The timeout goes as a positional argument, as OpenerDirector.open takes it.
    """
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if cookie:
        headers["Cookie"] = cookie
    request = urllib.request.Request(SERVER_URL.rstrip("/") + path, data=data, method=method,
                                     headers=headers)
    try:
        with _DIRECT.open(request, None, HTTP_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8"))
            new_cookie = None
            for header in response.headers.get_all("Set-Cookie") or []:
                pair = header.split(";", 1)[0].strip()
                if pair.startswith(SESSION_COOKIE + "="):
                    new_cookie = pair
            return body, new_cookie
    except urllib.error.HTTPError as exc:
        raise ServerError(exc.code) from None
    except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError) as exc:
        logger.warning("server call failed (%s)", type(exc).__name__)
        raise ServerError(None) from None


def _login() -> str | None:
    """POST /api/login with the env credentials; the session cookie, or None. Caller holds the lock."""
    user = os.environ.get("TRY_DASHBOARD_USER", "reviewer")
    password = os.environ.get("TRY_DASHBOARD_PASSWORD", "reviewer-demo")
    try:
        _, cookie = _raw_call("POST", "/api/login", {"username": user, "password": password})
    except ServerError as exc:
        logger.warning("dashboard sign-in failed (status %s)", exc.status)
        return None
    logger.info("signed in to the dashboard API" if cookie else "dashboard sign-in set no cookie")
    return cookie


class LoginError(ServerError):
    """A 401 that signing in did not fix (a ServerError with status 401 and its own message)."""


def _server_call(method: str, path: str, payload: dict | None = None) -> object:
    """One call to the dashboard API at SERVER_URL; the parsed JSON answer.

    Raises ServerError on an error status or no answer. On a 401 it signs in once (shared
    cookie, in memory) and retries once; with login off no login call is ever made.
    """
    global _session_cookie
    with _session_lock:
        cookie = _session_cookie
    try:
        return _raw_call(method, path, payload, cookie)[0]
    except ServerError as exc:
        if exc.status != 401:
            raise
    with _session_lock:
        if _session_cookie == cookie:  # nobody else renewed it meanwhile
            _session_cookie = _login()
        cookie = _session_cookie
    if cookie is None:
        raise LoginError(401)
    try:
        return _raw_call(method, path, payload, cookie)[0]
    except ServerError as exc:
        if exc.status == 401:
            raise LoginError(401) from None
        raise


def _demo_record() -> dict | None:
    """The Demo Workstation employee override from GET /api/policies, or None."""
    records = _server_call("GET", "/api/policies")
    for record in records if isinstance(records, list) else []:
        if (isinstance(record, dict) and record.get("scope") == DEMO_SCOPE
                and record.get("scope_name") == DEMO_SCOPE_NAME):
            return record
    return None


def _demo_agent() -> dict | None:
    """demo-linux-01 from GET /api/agents, or None (not registered yet)."""
    agents = _server_call("GET", "/api/agents")
    for agent in agents if isinstance(agents, list) else []:
        if isinstance(agent, dict) and agent.get("hostname") == DEMO_HOSTNAME:
            return agent
    return None


NO_DEMO_POLICY = ("The Demo Workstation policy is not on the server. Is the server "
                  "running with SEED_DEMO=true?")


def _server_error(exc: ServerError) -> Response:
    """A ServerError as the page's answer (T71 card, row 3)."""
    if isinstance(exc, LoginError):
        return _error(401, LOGIN_HINT)
    if exc.status in (401, 403):
        return _error(exc.status, "The server refused this account for the settings.")
    if exc.status == 409:
        return _error(409, "Someone else changed the policy in the meantime: reload and try again.")
    if exc.status is None:
        return _error(502, "The server did not answer. Is the server container running?")
    return _error(502, f"The server answered HTTP {exc.status}.")


def get_settings() -> Response:
    """GET /api/settings: the Demo Workstation policy and the agent's status."""
    try:
        record = _demo_record()
        if record is None:
            return _error(503, NO_DEMO_POLICY)
        return _json(200, settings_view(record, _demo_agent()))
    except ServerError as exc:
        return _server_error(exc)


def get_demo_mode() -> Response:
    """GET /api/demo-mode: whether the dashboard shows demo data. Never an error.

    Tries from this page count as demo data, so with show_demo false they don't appear
    in the dashboard. Any failure or odd answer is show_demo null: the page says nothing.
    """
    try:
        data = _server_call("GET", "/api/demo-mode")
    except ServerError:
        return _json(200, {"show_demo": None})
    flag = data.get("show_demo") if isinstance(data, dict) else None
    return _json(200, {"show_demo": flag if isinstance(flag, bool) else None})


def put_settings(changes: dict) -> Response:
    """Save checked changes to the Demo Workstation policy; answer as GET.

    Reads the record first, so the unedited fields are the server's current ones;
    expected_version is the browser's version when it sent one (a stale tab gets
    the server's 409). Logs only which fields changed and the status.
    """
    changed = ", ".join(sorted(k for k in changes if k in POLICY_SETTINGS)) or "nothing"
    try:
        record = _demo_record()
        if record is None:
            return _error(503, NO_DEMO_POLICY)
        saved = _server_call("PUT", f"/api/policies/{record['id']}",
                             update_request(record, changes))
        logger.info("settings saved: %s", changed)
        refresh_agent()  # T79: the agent pulls it now, not at its next heartbeat
        if not isinstance(saved, dict) or "version" not in saved:
            saved = _demo_record() or record
        return _json(200, settings_view(saved, _demo_agent()))
    except ServerError as exc:
        logger.info("settings not saved: %s, server status %s", changed, exc.status)
        return _server_error(exc)


def refresh_agent() -> None:
    """T79: POST /refresh-policy on the agent's local scan API (no Origin: a local client,
    A133). Best effort, never raises: a Save the server accepted stays accepted. Logs
    the status or the exception class only.
    """
    request = urllib.request.Request(REFRESH_URL, data=b"", method="POST")
    try:
        with _DIRECT.open(request, None, REFRESH_TIMEOUT) as response:
            logger.info("agent refresh: %s", response.status)
    except urllib.error.HTTPError as exc:
        logger.warning("agent refresh answered %s", exc.code)
    # Any other error, whatever its class: the refresh only saves waiting time, so
    # nothing about it may fail the save. The page still waits for "applied".
    except Exception as exc:  # noqa: BLE001
        logger.warning("agent refresh failed (%s)", type(exc).__name__)


# --- network part (only run in the container) ---


def make_opener(ca_file: Path) -> urllib.request.OpenerDirector:
    """urllib through the proxy, trusting only the mitmproxy CA (as traffic-gen)."""
    context = ssl.create_default_context(cafile=str(ca_file))
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({"https": PROXY_URL}),
        urllib.request.HTTPSHandler(context=context),
    )


# Straight to the scan API, never through a proxy (an HTTP_PROXY in the
# environment would otherwise be used for 127.0.0.1 too).
_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _post(opener: urllib.request.OpenerDirector, url: str, body: bytes,
          headers: dict[str, str]) -> tuple[int | None, str | None]:
    """POST and return (status, body as text), or (None, None) on no answer."""
    request = urllib.request.Request(url, data=body, method="POST", headers=headers)
    try:
        with opener.open(request, timeout=HTTP_TIMEOUT) as response:
            return response.status, response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:  # a 403 is an answer, not a failure
        return exc.code, exc.read().decode("utf-8", errors="replace")
    # As traffic-gen: HTTPException is not an OSError; log the class name only.
    except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
        logger.warning("request failed (%s)", type(exc).__name__)
        return None, None


def _matches(status: int | None, body: str | None) -> list[dict]:
    """The "matches" of a scan API answer; [] when it failed (logged by status only)."""
    if status != 200 or body is None:
        logger.warning("scan API answered %s", status)
        return []
    try:
        matches = json.loads(body).get("matches", [])
    except (ValueError, AttributeError):
        return []
    return matches if isinstance(matches, list) else []


def scan_text(text: str) -> dict:
    """POST /scan on the agent's local scan API: {"matches", "masked_text"}.

    No Origin header: a local client (A133). On a failed scan, no matches and no
    masked text.
    """
    body = json.dumps({"text": text}).encode("utf-8")
    status, answer = _post(_DIRECT, SCAN_URL, body, {"Content-Type": "application/json"})
    masked = None
    if status == 200 and answer is not None:
        try:
            value = json.loads(answer).get("masked_text")
            masked = value if isinstance(value, str) else None
        except (ValueError, AttributeError):
            pass
    return {"matches": _matches(status, answer), "masked_text": masked}


def scan_file_bytes(data: bytes, file_name: str | None) -> list[dict]:
    """POST /scan-file with the raw bytes and the optional X-File-Name.

    The name goes percent-encoded, as the page and try.sh send it to us: header
    values are Latin-1 (http.client), so a Greek name would raise otherwise. The
    scan API sniffs the file's bytes, not its name (extract/files.py).
    """
    headers = {"Content-Type": "application/octet-stream"}
    if file_name:
        headers["X-File-Name"] = urllib.parse.quote(_safe_name(file_name), safe="")
    return _matches(*_post(_DIRECT, SCAN_FILE_URL, data, headers))


def _received(status: int | None, body: str | None) -> tuple[str | None, bool]:
    """On a 200, mock-ai's ("received", "truncated"); otherwise (the body as is, False)
    (the 403 message). An unreadable 200 gives (None, False).

    T72: "received_b64" is read first when it is there. The agent puts the real values
    back into the plain "received" on the way in (it is part of the answer), but not
    into base64, so only the base64 copy still shows what the AI saw.
    """
    if status != 200 or body is None:
        return body, False
    try:
        data = json.loads(body)
        received, truncated = data.get("received"), data.get("truncated")
        b64 = data.get("received_b64")
        if isinstance(b64, str):
            received = base64.b64decode(b64, validate=True).decode("utf-8", errors="replace")
    except (ValueError, AttributeError):  # binascii.Error is a ValueError
        return None, False
    return (received if isinstance(received, str) else None), truncated is True


def _reply_echo(status: int | None, body: str | None) -> str | None:
    """T72: mock-ai's "reply_echo" ("You wrote: " + the echoed body) as it reached us,
    i.e. with the values the agent put back; None when there is none."""
    if status != 200 or body is None:
        return None
    try:
        echo = json.loads(body).get("reply_echo")
    except (ValueError, AttributeError):
        return None
    return echo if isinstance(echo, str) else None


def send_text(opener: urllib.request.OpenerDirector,
              text: str) -> tuple[int | None, str | None, bool]:
    """The text as a chat prompt (traffic-gen's JSON) through the proxy.

    Returns (status, received, truncated). On a 200, received is the prompt as
    mock-ai received it: the "content" of the echoed JSON, where a redacting proxy
    has masked the values; truncated is mock-ai's flag (its echo was cut).
    """
    return send_text_answer(opener, text)[:3]  # type: ignore[return-value]


# T72: what the page shows before the prompt in "Answer you got back" (mock-ai's own words).
_ECHO_PREFIX = "You wrote: "


def send_text_answer(opener: urllib.request.OpenerDirector,
                     text: str) -> tuple[int | None, str | None, bool, str | None]:
    """send_text, plus the AI's answer as it reached us (T72): mock-ai's "reply_echo"
    with the prompt taken out of its JSON, "You wrote: <prompt>", or None."""
    # T75: plain UTF-8 (ensure_ascii=False), as a browser sends it; the agent also
    # handles the escaped "\uXXXX" form some clients send (redact.py, form 3).
    body = json.dumps({"messages": [{"role": "user", "content": text}]},
                      ensure_ascii=False).encode("utf-8")
    status, answer = _post(opener, TARGET_URL, body, {"Content-Type": "application/json"})
    received, truncated = _received(status, answer)
    if status == 200 and received is not None:
        received = _prompt_content(received)
    echo = _reply_echo(status, answer)
    if echo is not None and echo.startswith(_ECHO_PREFIX):
        echo = _ECHO_PREFIX + _prompt_content(echo[len(_ECHO_PREFIX):])
    return status, received, truncated, echo


# The start of the JSON send_text() writes, as json.dumps writes it. Sure (Python docs:
# default separators ", " and ": "; ensure_ascii does not change them). A redacting proxy keeps it (it masks values only).
_PROMPT_PREFIX = '{"messages": [{"role": "user", "content": "'


def _prompt_content(echo: str) -> str:
    """The prompt text inside mock-ai's echo of send_text()'s JSON.

    A whole echo is parsed as JSON. One cut at 4000 characters isn't valid JSON, so
    the string after _PROMPT_PREFIX is decoded up to the cut: a JSON escape is at most
    12 characters (a \\uXXXX surrogate pair), so at most 12 characters are dropped
    from the end until it decodes. Anything else is shown as it came.
    """
    try:
        return json.loads(echo)["messages"][0]["content"]
    except (ValueError, TypeError, KeyError, IndexError):
        pass
    if not echo.startswith(_PROMPT_PREFIX):
        return echo
    rest = echo[len(_PROMPT_PREFIX):]
    for cut in range(0, 13):
        try:
            value = json.loads('"' + rest[:len(rest) - cut] + '"')
        except ValueError:
            continue
        return value if isinstance(value, str) else echo
    return echo


def _safe_name(file_name: str) -> str:
    """A file name safe in a header: no quotes, backslashes or control characters."""
    return re.sub(r'[\x00-\x1f\x7f"\\]', "_", file_name)[:200] or "upload"


def send_file_bytes(opener: urllib.request.OpenerDirector, data: bytes,
                    file_name: str | None) -> tuple[int | None, str | None, bool]:
    """The file as a multipart/form-data upload (field "file") through the proxy.

    Returns (status, received, truncated). On a 200, received is the file part as
    mock-ai received it (decoded as UTF-8, errors replaced, at most what the
    4000-character echo holds), found between our own boundary lines, so handle()
    can compare it with what was sent; truncated is mock-ai's flag.
    """
    boundary = "try-" + uuid.uuid4().hex
    name = _safe_name(file_name or "upload")
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
            f"filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").encode("utf-8")
    tail = f"\r\n--{boundary}--\r\n".encode("utf-8")
    status, answer = _post(opener, TARGET_URL, head + data + tail,
                           {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    received, truncated = _received(status, answer)
    if status == 200 and received is not None:
        start = received.find("\r\n\r\n")
        if start != -1:
            part = received[start + 4:]
            end = part.find(f"\r\n--{boundary}--")
            received = part if end == -1 else part[:end]
    return status, received, truncated


class Handler(BaseHTTPRequestHandler):
    """Reads the body, asks handle(), writes the answer. Nothing about the request is logged."""

    _opener: urllib.request.OpenerDirector | None = None
    timeout = 60  # seconds a silent client may hold a thread (socketserver). Ours.

    def _handle(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length < 0:
            answer = _error(400, "bad Content-Length")
        elif length > MAX_REQUEST_BYTES:
            answer = _error(413, "too large")
            self.close_connection = True  # the body is left unread
        else:
            body = self.rfile.read(length)
            opener = self._get_opener()
            answer = handle(
                self.command, self.path, dict(self.headers.items()), body,
                scan=scan_text,
                send=lambda text: (send_text_answer(opener, text) if opener
                                   else (None, None, False)),
                scan_file=scan_file_bytes,
                send_file=lambda data, name: (send_file_bytes(opener, data, name)
                                              if opener else (None, None, False)),
            )
        status, headers, out = answer
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(out)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(out)

    # PUT is the settings save (T71); without it http.server answers 501 before handle() runs.
    do_GET = do_POST = do_PUT = _handle

    @classmethod
    def _get_opener(cls) -> urllib.request.OpenerDirector | None:
        """The proxy opener, made once mitmproxy has written its CA file (as
        traffic-gen waits for it). Until then a try gets "error", but the page is
        already served. Two threads may both make one at first; either is fine."""
        if cls._opener is None and CA_FILE.exists():
            cls._opener = make_opener(CA_FILE)
        return cls._opener

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - base class name
        # http.server logs the request line, which holds the path, to stderr. Off.
        return


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    logger.info("listening on %s:%d", HOST, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
