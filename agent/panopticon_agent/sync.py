"""Talking to the server: register once, heartbeat, pull a changed policy, send event batches.

What it does, in the order one tick() runs:
1. Register (POST /api/agents/register) if there is no token yet. The answer (agent_id,
   token, hash_key, policy_version) is saved to one state file; the token goes to the
   OS keyring instead when there is one (T53, below).
2. Heartbeat (POST /api/agents/{agent_id}/heartbeat) when one is due: right after a
   start or a register, then every heartbeat_seconds of the cached policy (else 30),
   and at the next tick after refresh_now() (T79: the try page's Save).
3. Policy pull (GET /api/agents/{agent_id}/policy) when there is no cached policy yet,
   or the heartbeat answer names a policy_version different from the cached one that
   was not already tried (A129, below).
4. Fingerprint fetch (GET /api/agents/{agent_id}/fingerprints, T56) when the cached
   policy's fingerprints_version is different from the set in memory and was not
   already tried, the same rule as the policy pull (A129). The set lives in memory
   only and is fetched again after a restart (A146). Its hash index is built here, on
   the sync thread, so scan() on the proxy thread gets it ready (A146).
5. outbox.flush(self.send): the outbox (outbox.py, T4) sends one batch if one is due,
   through send() below.

Why it is built this way:
- Standard library urllib, no HTTP package (A34): a few JSON calls need no library.
- tick() only does what is due and returns (A35). The thread that calls it every second
  belongs to T13, so the tests drive it with a fake clock and no threads.
- HTTP goes through a `transport` function; tests pass a fake one, so no test opens a
  real connection (AGENTS.md, "Tests").
- Server calls never use a proxy (A38): backlog B1 plans HTTPS_PROXY for CLI tools,
  which would otherwise send our own sync through our own mitmproxy.
- One state file, mode 0600, written via temp file + rename (A33): no new dependency,
  and a crash never leaves half a file.
- The token in the OS keyring (T53): macOS `security`, Linux `secret-tool` when it is
  installed; no new dependency. Once the keyring holds the token (checked by reading it
  back), state.json keeps `"token": null`. No keyring, or any keyring error: the token
  stays in state.json as before (A33). The token reaches the command only on stdin,
  never in argv, which `ps` shows (A138). A token already in state.json moves to the
  keyring at the next start.
- Everything from the server or the state file is checked before it is used (A40):
  register answer and state file (one check for both), heartbeat answer, policy
  (A37, A40), and the 200 answer to an event batch (B20).
- Two clocks (B25, A123): `now` (wall-clock time) for sent_at in the heartbeat;
  `monotonic` (time.monotonic) for every "when is the next attempt due". A wall clock
  can step back (NTP, a manual change); with it, a step back of an hour would pause
  heartbeats, policy pulls and register retries for an hour. A monotonic clock never
  goes back. The outbox keeps its own wall clock (outbox.py).
- The policy is pulled when the announced version is *different*, not only higher
  (A129, B24): after a server database reset to v1, an agent with a cached v5 must
  take v1. Each announced version is pulled for once: a successful pull (a 200 with a
  policy that passes A37/A40) marks the announced version tried, whatever version the
  answer carried, so a server that announces 6 but serves 5 is not asked again on
  every heartbeat. A failed pull (no answer, 401, 5xx, an invalid policy) marks
  nothing, so the next heartbeat tries again. The tried version lives only in memory:
  forgotten on register and on restart, never saved to the state file.
  The contract (heartbeat.schema.json) still says "higher" until Evgenii's contract
  change ("higher" -> "different", A129) lands.
- On a 401 the token is dropped and the agent registers again REGISTER_RETRY
  seconds later (A36, A40).
- Privacy (AGENTS.md): no log line holds the token, the hash_key, a response body or
  an exception message; only status codes, URLs paths we built, and exception class names.

Server status (T5 card, checked Sun 15 Nov): only register exists in server/main.go.
Heartbeat, policy and events are written from contract/openapi.yaml and are
contract only, unverified against the server.
"""

import getpass
import json
import logging
import os
import platform
import re
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

from panopticon_agent.fingerprint import build_index
from panopticon_agent.outbox import BatchRejected, EventQueue

logger = logging.getLogger(__name__)

# Source: contract/openapi.yaml, `servers` (local dev URL). Sure. T13 passes the real one.
SERVER_URL_DEFAULT = "http://localhost:3000"

# Must match ^\d+\.\d+\.\d+$ (register-request.schema.json, agent_version). Sure.
AGENT_VERSION = "0.1.0"

# Seconds between heartbeats until a policy gives heartbeat_seconds.
# Source: openapi.yaml heartbeat ("Every heartbeat_seconds (30)") and
# examples/policy-effective.json. Sure.
HEARTBEAT_DEFAULT = 30

# Seconds between failed register attempts. Our own number (T5 card).
REGISTER_RETRY = 30.0

# Seconds one HTTP request may take. Our own number (T5 card).
HTTP_TIMEOUT = 10.0

# hash_key is 64 lowercase hex characters.
# Source: register-response.schema.json, hash_key "pattern": "^[0-9a-f]{64}$". Sure.
_HASH_KEY_RE = re.compile(r"^[0-9a-f]{64}$")

# agent_id is a lowercase UUID.
# Source: common.schema.json, $defs/uuid "pattern". Sure.
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

# A kept fingerprint hash: 16 lowercase hex characters, and the set's limits.
# Source: contract/schemas/fingerprints.schema.json ($defs/set). Sure.
_FINGERPRINT_RE = re.compile(r"^[0-9a-f]{16}$")
FINGERPRINT_MAX_DOCUMENTS = 500
FINGERPRINT_MAX_HASHES = 20_000
FINGERPRINT_MAX_LABEL = 120

# The token has at least 32 characters.
# Source: register-response.schema.json, token "minLength": 32. Sure.
_TOKEN_MIN_LEN = 32

# T53: where the token lives in the OS keyring. Our own names.
KEYRING_SERVICE = "panopticon-agent"
_KEYRING_LABEL = "Panopticon agent token"
# Seconds one keyring command may take. Our own number: a locked keychain could
# otherwise hang tick(). Unverified how long a real unlock prompt takes.
KEYRING_TIMEOUT = 5.0
# Characters a token may have to be sent through `security -i`. That mode reads a
# command line and splits it on spaces; quoting rules are not documented (unverified),
# so a token with other characters simply stays in state.json. Real tokens are
# expected to be URL-safe (base64url or hex), which this covers. Unverified against
# server/main.go.
_KEYRING_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9._~+/=-]+$")

# Keys a policy must have before we use it (A37).
# Source: contract/schemas/policy.schema.json, $defs/effective "required". Sure
# (copied on Sun 15 Nov; if the schema gains a required key, add it here).
POLICY_REQUIRED_KEYS = (
    "policy_version",
    "mode",
    "fail_mode",
    "allowed_ai_tools",
    "blocked_ai_tools",
    "dlp_categories",
    "ai_tool_domains",
    "heartbeat_seconds",
    "coach_message",
)

# Allowed values in a policy (A40).
# Source: policy.schema.json $defs/effective (heartbeat_seconds "minimum": 30,
# "maximum": 300) and common.schema.json ($defs/policy_mode, $defs/fail_mode). Sure.
HEARTBEAT_MIN = 30
HEARTBEAT_MAX = 300
POLICY_MODES = ("monitor", "warn", "redact", "block")
FAIL_MODES = ("open", "closed")
# Codenames: policy.schema.json $defs/keyword_list (T55 fix round). Sure.
KEYWORDS_MAX = 200
KEYWORD_MIN_LEN = 2
KEYWORD_MAX_LEN = 64
# A host in ai_tool_domains: common.schema.json $defs/domain ("pattern": "^[a-z0-9.-]+$";
# fullmatch, so a trailing newline doesn't slip past "$"). An empty, mixed-case or
# spaced host would make a PAC entry that never matches, or matches every host (B91,
# T74). Sure (source).
DOMAIN_PATTERN = re.compile(r"[a-z0-9.-]+")

# Length limits from the contract; longer values are cut so the body still validates.
# Source: register-request.schema.json (hostname 128, os_version 64, os_user 254) and
# heartbeat.schema.json (detail 200). Sure.
_HOSTNAME_MAX = 128
_OS_VERSION_MAX = 64
_OS_USER_MAX = 254
_DETAIL_MAX = 200


class SendFailed(Exception):
    """Retryable: the outbox keeps the batch and backs off (network error, 401, 429, 5xx, malformed 200)."""


# (method, url, json body or None, bearer token or None) -> (status, parsed JSON or None).
# Raises only for "no answer at all" (connection refused, timeout).
# The body is a dict, except for POST /api/events, whose body is a JSON array of events
# (events-batch.schema.json, $defs/request "type": "array").
Transport = Callable[[str, str, dict | list | None, str | None], tuple[int, Any]]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect (A39).

    urllib's default handler follows a 3xx and sends our headers on, Authorization:
    Bearer included, so a redirect to another host would leak the token. The contract
    has no redirects. When redirect_request returns None, urllib raises HTTPError with
    the 3xx status instead of following it (urllib/request.py, http_error_302; Python
    docs, HTTPRedirectHandler.redirect_request. Sure). http_transport turns that into
    (status, body), and send() treats it as SendFailed like any other non-200.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def make_opener() -> urllib.request.OpenerDirector:
    """The urllib opener for server calls:
    - an empty ProxyHandler, so no proxy is used whatever HTTPS_PROXY / HTTP_PROXY or
      the system settings say (A38);
    - a redirect handler that refuses every redirect (A39).

    build_opener() leaves out its own default ProxyHandler (which reads those settings)
    and its default HTTPRedirectHandler when we pass a handler of that class ourselves
    (urllib.request docs, build_opener; checked by test_opener_ignores_proxy_settings
    and test_opener_does_not_follow_redirects).
    """
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _parse_json(raw: bytes) -> Any:
    """The parsed JSON body, or None when it is empty or not JSON."""
    if not raw:
        return None
    try:
        return json.loads(raw)
    except ValueError:  # JSONDecodeError and UnicodeDecodeError are both ValueErrors
        return None


def http_transport(
    method: str, url: str, body: dict | list | None, token: str | None
) -> tuple[int, Any]:
    """The real transport: one JSON request with urllib, no proxy, HTTP_TIMEOUT seconds.

    Any HTTP status comes back as (status, parsed body or None). No answer at all
    (connection refused, DNS, timeout) raises, as urllib does (URLError / OSError).
    """
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    if token is not None:
        request.add_header("Authorization", f"Bearer {token}")

    try:
        with make_opener().open(request, timeout=HTTP_TIMEOUT) as response:
            return response.status, _parse_json(response.read())
    except urllib.error.HTTPError as err:
        # urllib raises for 4xx/5xx, but those are answers: hand back the status.
        with err:
            return err.code, _parse_json(err.read())


def os_name(system: str) -> str:
    """platform.system() -> the contract's os value (common.schema.json, $defs/os)."""
    names = {"Darwin": "macos", "Windows": "windows", "Linux": "linux"}
    if system not in names:
        # The contract knows only these three; the agent doesn't run anywhere else.
        raise ValueError(f"unsupported OS: {system}")
    return names[system]


def _default_identity() -> dict:
    """The register body for this machine, from socket/platform/getpass."""
    system = platform.system()
    if system == "Darwin":
        # platform.release() on macOS is the Darwin kernel version (e.g. 24.0.0);
        # mac_ver() gives the macOS version (e.g. 15.1). Python docs, platform. Sure.
        os_version = platform.mac_ver()[0]
    else:
        os_version = platform.release()
    return {
        "kind": "agent",
        "hostname": socket.gethostname()[:_HOSTNAME_MAX],
        "os": os_name(system),
        "os_version": os_version[:_OS_VERSION_MAX],
        "agent_version": AGENT_VERSION,
        "os_user": getpass.getuser()[:_OS_USER_MAX],
    }


def _is_int(value: Any) -> bool:
    """True for an int that isn't a bool (JSON true would otherwise pass as 1)."""
    return isinstance(value, int) and not isinstance(value, bool)


def _is_version(value: Any) -> bool:
    """A policy_version: an int >= 1 (contract: "type": "integer", "minimum": 1)."""
    return _is_int(value) and value >= 1


def _is_str_list(value: Any) -> bool:
    """A list whose items are all strings (an empty list counts)."""
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _valid_credentials(body: Any) -> bool:
    """A40: the register answer, and the state file, both hold these four values.
    One check for both, so a state file can never hold what register would refuse:
    - agent_id: a UUID (common.schema.json, $defs/uuid pattern); it goes into URLs,
      so "../other" or "" must never get through;
    - token: a string of at least 32 characters (register-response.schema.json);
    - hash_key: 64 lowercase hex characters (register-response.schema.json);
    - policy_version: an int >= 1.
    fullmatch, not match: with match, "$" also accepts a trailing newline."""
    return (
        isinstance(body, dict)
        and isinstance(body.get("agent_id"), str) and bool(_UUID_RE.fullmatch(body["agent_id"]))
        and isinstance(body.get("token"), str) and len(body["token"]) >= _TOKEN_MIN_LEN
        and isinstance(body.get("hash_key"), str) and bool(_HASH_KEY_RE.fullmatch(body["hash_key"]))
        and _is_version(body.get("policy_version"))
    )


def _valid_policy(body: Any) -> bool:
    """A40 (extends A37): a policy is used only when every value has the shape T6 and
    policy.decide() rely on. Ranges and enums from policy.schema.json $defs/effective and
    common.schema.json. bool never counts as an int (_is_int)."""
    if not isinstance(body, dict):
        return False
    if not all(key in body for key in POLICY_REQUIRED_KEYS):
        return False
    if not _is_version(body["policy_version"]):
        return False
    # 30-300 s. Also stops a huge number (10**400) that float() can't convert.
    seconds = body["heartbeat_seconds"]
    if not (_is_int(seconds) and HEARTBEAT_MIN <= seconds <= HEARTBEAT_MAX):
        return False
    if body["mode"] not in POLICY_MODES or body["fail_mode"] not in FAIL_MODES:
        return False
    for key in ("allowed_ai_tools", "blocked_ai_tools", "dlp_categories"):
        if not _is_str_list(body[key]):
            return False
    # Tool name -> a non-empty list of hostnames. The PAC file is built from it.
    domains = body["ai_tool_domains"]
    if not isinstance(domains, dict):
        return False
    for tool, hosts in domains.items():
        if not isinstance(tool, str) or not _is_str_list(hosts) or len(hosts) == 0:
            return False
        # T74 (B91): every host as the contract allows it, so pac.py can use it as given.
        if not all(DOMAIN_PATTERN.fullmatch(host) for host in hosts):
            return False
    # T24 (A95): optional; missing or null = no list, else a list of strings. Its
    # entries are only compared with names (mcp_scan._is_allowed), so their length
    # (1-253 in the schema) is not checked here.
    mcp_list = body.get("allowed_mcp_servers")
    if mcp_list is not None and not _is_str_list(mcp_list):
        return False
    # T55 fix round: optional; missing or null = no codenames, else
    # policy.schema.json $defs/keyword_list (at most 200 distinct strings of 2-64
    # characters). A string here would be read as single letters by
    # dlp.keywords, and a non-string item fails every scan.
    keywords = body.get("keywords")
    if keywords is not None and not _valid_keywords(keywords):
        return False
    return isinstance(body["coach_message"], str)


def _valid_keywords(value: Any) -> bool:
    """policy.schema.json $defs/keyword_list: a list of at most KEYWORDS_MAX distinct
    strings, each KEYWORD_MIN_LEN to KEYWORD_MAX_LEN characters."""
    return (
        _is_str_list(value)
        and len(value) <= KEYWORDS_MAX
        and len(set(value)) == len(value)
        and all(KEYWORD_MIN_LEN <= len(item) <= KEYWORD_MAX_LEN for item in value)
    )


def _clean_approved_alternative(policy: dict) -> dict:
    """B29 (A123): approved_alternative is optional and must be a non-empty string
    (a tool name; minLength 1 in common.schema.json) or null (policy.schema.json).
    Anything else, including "" and a string of only whitespace (B69), becomes None
    with one warning, and the rest of the policy is still used: refusing the whole
    policy over an optional display field would stop every policy update. The value
    is never logged.
    Returns the policy itself when it is fine, else a copy with the field set to None."""
    if "approved_alternative" not in policy:
        return policy
    value = policy["approved_alternative"]
    if value is None or (isinstance(value, str) and value.strip()):
        return policy
    if isinstance(value, str):
        logger.warning("policy: approved_alternative is an empty string; using null")
    else:
        logger.warning("policy: approved_alternative is a %s, not a string or null; using null",
                       type(value).__name__)
    return dict(policy, approved_alternative=None)


def _valid_fingerprints(body: Any) -> bool:
    """T56 (as A40): a fetched fingerprint set is used only when it has the shape of
    fingerprints.schema.json $defs/set: version an int >= 1, at most 500 documents, each
    a label of 1-120 characters and at most 20,000 hashes of 16 lowercase hex."""
    if not isinstance(body, dict) or not _is_version(body.get("version")):
        return False
    documents = body.get("documents")
    if not isinstance(documents, list) or len(documents) > FINGERPRINT_MAX_DOCUMENTS:
        return False
    for doc in documents:
        if not isinstance(doc, dict):
            return False
        label, hashes = doc.get("label"), doc.get("hashes")
        if not (isinstance(label, str) and 1 <= len(label) <= FINGERPRINT_MAX_LABEL):
            return False
        if not isinstance(hashes, list) or len(hashes) > FINGERPRINT_MAX_HASHES:
            return False
        # fullmatch: "$" in match() also accepts a trailing "\n"
        if not all(isinstance(h, str) and _FINGERPRINT_RE.fullmatch(h) for h in hashes):
            return False
    return True


def _valid_batch_answer(body: Any) -> bool:
    """B20: the 200 body to POST /api/events, checked before the outbox deletes the batch.
    Shape from events-batch.schema.json, $defs/response."""
    if not isinstance(body, dict):
        return False
    if not (_is_int(body.get("accepted")) and _is_int(body.get("duplicates"))):
        return False
    rejected = body.get("rejected")
    if not isinstance(rejected, list):
        return False
    return all(isinstance(item, dict) and "event_id" in item for item in rejected)


# --- OS keyring (T53, A138) ---
# Only the command name and the exception class are ever logged: stderr and argv of a
# failed command are dropped, since stderr could echo what it was given.


def _keyring_command() -> str | None:
    """'security' on macOS, 'secret-tool' on Linux, if the command is installed; else None."""
    system = platform.system()
    if system == "Darwin" and shutil.which("security"):
        return "security"
    if system == "Linux" and shutil.which("secret-tool"):
        return "secret-tool"
    return None


def _run_keyring(argv: list[str], stdin: str) -> str | None:
    """Run one keyring command. Its stdout on exit code 0, else None.

    Output that is not valid UTF-8 is decoded with replacement characters, so it never
    raises; a mangled token then fails the read-back check and stays in state.json.
    """
    try:
        result = subprocess.run(
            argv,
            input=stdin,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=KEYRING_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError, UnicodeError) as exc:
        logger.warning("keyring: %s failed (%s)", argv[0], type(exc).__name__)
        return None
    if result.returncode != 0:
        logger.warning("keyring: %s exited with %d", argv[0], result.returncode)
        return None
    return result.stdout if isinstance(result.stdout, str) else ""


def keyring_get(command: str, account: str) -> str | None:
    """The token stored for this agent_id, or None. The token comes back on stdout."""
    if command == "security":
        # find-generic-password -w prints only the password (man security). Sure.
        argv = ["security", "find-generic-password", "-s", KEYRING_SERVICE, "-a", account, "-w"]
    else:
        # secret-tool lookup prints the secret (man secret-tool). Sure.
        argv = ["secret-tool", "lookup", "service", KEYRING_SERVICE, "account", account]
    out = _run_keyring(argv, "")
    if out is None:
        return None
    token = out.rstrip("\r\n")
    return token or None


def keyring_set(command: str, account: str, token: str) -> bool:
    """Store the token, then read it back. True only if the read-back matches, so the
    token never leaves state.json on a write that did not really happen (`security -i`
    may exit 0 even when the command inside it failed; unverified, hence the check)."""
    if command == "security":
        if not _KEYRING_SAFE_TOKEN_RE.match(token):
            logger.warning("keyring: token has characters security -i can't take; kept in state file")
            return False
        # A138: `security -i` reads the command from stdin, so the token is not in argv.
        # -U updates an existing item (man security). Sure.
        argv = ["security", "-i"]
        stdin = f"add-generic-password -U -s {KEYRING_SERVICE} -a {account} -w {token}\n"
    else:
        # secret-tool store reads the secret from stdin (man secret-tool). Sure that it
        # reads stdin; unverified whether a trailing newline would be kept, so none is sent.
        argv = ["secret-tool", "store", "--label", _KEYRING_LABEL,
                "service", KEYRING_SERVICE, "account", account]
        stdin = token
    if _run_keyring(argv, stdin) is None:
        return False
    if keyring_get(command, account) != token:
        logger.warning("keyring: %s read-back did not match; kept in state file", command)
        return False
    return True


class Sync:
    """The agent's link to the server. T13's thread calls tick() about once a second."""

    def __init__(
        self,
        *,
        server_url: str,
        state_path: str | Path,
        outbox: EventQueue,
        transport: Transport = http_transport,
        now: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        identity: dict | None = None,
        health: Callable[[], tuple[str, str | None]] = lambda: ("ok", None),
        enroll_code: str | None = None,
    ) -> None:
        self._server = server_url.rstrip("/")
        self._state_path = Path(state_path)
        self._outbox = outbox
        self._transport = transport
        self._now = now  # wall clock, only for sent_at; tests pass a fake one
        # B25 (A123): the clock for scheduling; never steps back. Tests pass a fake one.
        self._monotonic = monotonic
        # The register body. Built lazily from this machine only when not given.
        self._identity = identity
        self._health = health  # () -> ("ok" | "degraded", detail or None)
        # D3: the deployment's enrollment code, sent with register when set. Never logged.
        self._enroll_code = enroll_code or None

        self._agent_id: str | None = None
        self._token: str | None = None
        # T53: the token the OS keyring is known to hold for this agent_id (written and
        # read back), so it is not written again on every state save.
        self._keyring_token: str | None = None
        self._hash_key: str | None = None
        self._policy: dict | None = None
        # The version of the cached policy; before the first pull, the one register named.
        self._policy_version: int | None = None
        # A129: the last announced policy_version a pull succeeded for, whatever version
        # that pull returned. Memory only: forgotten on register and on restart.
        self._tried_version: int | None = None
        # T56: the fingerprint set in use (checked by _valid_fingerprints) and, as A129,
        # the last fingerprints_version a fetch succeeded for (a 404 counts: no set).
        # Memory only: fetched again after a restart or a register.
        self._fingerprints: dict | None = None
        self._fingerprints_tried: int | None = None

        # Earliest times (on the monotonic clock) for the next register and heartbeat
        # attempt. 0.0 here would not mean "at once" on a monotonic clock, whose start
        # point is undefined (Python docs, time.monotonic); so both start at -inf.
        self._next_register = float("-inf")
        self._next_heartbeat = float("-inf")
        # T79: set by refresh_now() (from the local scan API's thread), read and cleared
        # by tick() on the sync thread. A plain bool, no lock: a request that lands
        # between tick's read and its clear is lost, and the agent then waits for the
        # normal heartbeat, as it did before T79. Worst case is the old behaviour.
        self._refresh_requested = False

        self._load_state()

    # --- read-only view for the rest of the agent ---

    @property
    def agent_id(self) -> str | None:
        return self._agent_id

    @property
    def hash_key(self) -> str | None:
        return self._hash_key

    @property
    def policy(self) -> dict | None:
        """The cached effective policy, or None before the first pull. Until T6 wires it
        in, the example policy stays the fallback (A10)."""
        return self._policy

    @property
    def fingerprints(self) -> dict | None:
        """The document fingerprint set for dlp.scan(fingerprints=...), or None (T56)."""
        return self._fingerprints

    # --- the loop body (A35) ---

    def refresh_now(self) -> None:
        """T79: make the next tick() heartbeat (and so pull a changed policy) at once,
        instead of waiting up to heartbeat_seconds. Called by POST /refresh-policy on the
        local scan API after the try page saves settings. It only makes the agent ask the
        server sooner: the policy still comes from the server and is checked as always.
        Before register it changes nothing (register is followed by a heartbeat anyway)."""
        self._refresh_requested = True

    def tick(self) -> None:
        """Do whatever is due: register, heartbeat (+ policy), then one outbox flush."""
        now = self._monotonic()  # scheduling only (B25); sent_at reads self._now

        if self._token is None:
            if now < self._next_register:
                return  # waiting REGISTER_RETRY after a failed attempt
            if not self._register(now):
                return
            # Heartbeat at once after a register, so the policy arrives quickly.
            self._next_heartbeat = now

        # T79: a refresh request makes the heartbeat due now; cleared before it runs, so
        # a request that arrives during this heartbeat is served by the next tick.
        refresh, self._refresh_requested = self._refresh_requested, False
        if refresh or now >= self._next_heartbeat:
            announced = self._heartbeat()
            if announced is not None:
                self._pull_policy(announced)
            # T56: after the pull, so a new fingerprints_version is fetched in the same tick.
            if self._token is not None:
                self._fetch_fingerprints()
            # Scheduled after the pull (A40), so a new heartbeat_seconds applies at once.
            self._next_heartbeat = now + self._heartbeat_interval()

        # Only with a token: without one send() can only fail, and every failure
        # would push the queued events further back (outbox backoff).
        if self._token is not None:
            self._outbox.flush(self.send)

    # --- register ---

    def _register(self, now: float) -> bool:
        """POST /api/agents/register (exists in server/main.go:54). True when saved."""
        if self._identity is None:
            self._identity = _default_identity()
        body = dict(self._identity)
        if self._enroll_code:
            body["enroll_code"] = self._enroll_code

        try:
            status, answer = self._transport("POST", f"{self._server}/api/agents/register", body, None)
        except Exception as exc:
            self._next_register = now + REGISTER_RETRY
            logger.warning("register: no answer (%s); retry in %.0f s", type(exc).__name__, REGISTER_RETRY)
            return False

        if status != 201 or not _valid_credentials(answer):
            self._next_register = now + REGISTER_RETRY
            # Status only: the body could carry a token.
            logger.warning("register failed (status %d); retry in %.0f s", status, REGISTER_RETRY)
            return False

        self._agent_id = answer["agent_id"]
        self._token = answer["token"]
        self._hash_key = answer["hash_key"]
        # A129: a new registration starts with no version tried, so the next heartbeat
        # pulls again for an announced version that differs from the cached one.
        self._tried_version = None
        self._fingerprints_tried = None
        if self._policy is None:
            # No policy yet: remember the server's version; the heartbeat pulls the policy.
            self._policy_version = answer["policy_version"]
        self._save_state()
        logger.info("registered as agent %s", self._agent_id)
        return True

    # --- heartbeat (contract only, unverified against the server) ---

    def _heartbeat_interval(self) -> float:
        """heartbeat_seconds of the cached policy, else HEARTBEAT_DEFAULT. A cached
        policy has passed _valid_policy, so the value is an int from 30 to 300 (A40)."""
        if self._policy is not None:
            return float(self._policy["heartbeat_seconds"])
        return float(HEARTBEAT_DEFAULT)

    def _heartbeat(self) -> int | None:
        """POST /api/agents/{agent_id}/heartbeat. Returns the server's policy_version
        when a pull is needed, else None."""
        status_word, detail = self._health()
        body: dict[str, Any] = {
            "status": status_word,
            # UTC with Z, no fraction (common.schema.json, timestamp: pattern Z$).
            "sent_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(self._now())),
            "queue_depth": self._outbox.pending_count(),
        }
        if detail is not None:
            body["detail"] = detail[:_DETAIL_MAX]

        url = f"{self._server}/api/agents/{self._agent_id}/heartbeat"
        try:
            status, answer = self._transport("POST", url, body, self._token)
        except Exception as exc:
            logger.warning("heartbeat: no answer (%s)", type(exc).__name__)
            return None

        if status == 401:
            self._drop_token("heartbeat")
            return None
        # The answer's policy_version must be an int >= 1 (heartbeat.schema.json; A40).
        if status != 200 or not isinstance(answer, dict) or not _is_version(answer.get("policy_version")):
            logger.warning("heartbeat failed (status %d)", status)
            return None

        server_version = answer["policy_version"]
        # No policy at all yet: always pull.
        if self._policy is None or self._policy_version is None:
            return server_version
        # A129 (B24): pull when the announced version is different from ours (lower too,
        # after a server database reset), unless a pull already succeeded for this
        # announced version. heartbeat.schema.json still says "higher" until the
        # contract change from A129 lands.
        if server_version != self._policy_version and server_version != self._tried_version:
            return server_version
        return None

    # --- policy pull (contract only, unverified against the server) ---

    def _pull_policy(self, announced: int) -> None:
        """GET /api/agents/{agent_id}/policy; use it only if it passes A37.
        `announced` is the version the heartbeat named. A successful pull marks it tried
        (A129), whatever version the answer carries; every failure below returns first."""
        url = f"{self._server}/api/agents/{self._agent_id}/policy"
        try:
            status, answer = self._transport("GET", url, None, self._token)
        except Exception as exc:
            logger.warning("policy pull: no answer (%s)", type(exc).__name__)
            return

        if status == 401:
            self._drop_token("policy pull")
            return
        if status != 200:
            logger.warning("policy pull failed (status %d)", status)
            return
        if not _valid_policy(answer):
            # The old policy stays (A37, A40). No body in the log.
            logger.warning("policy pull: answer is not a valid effective policy; keeping the old one")
            return

        self._policy = _clean_approved_alternative(answer)
        self._policy_version = answer["policy_version"]
        self._tried_version = announced
        self._save_state()
        logger.info("policy version %d in use", self._policy_version)

    # --- fingerprint fetch (T56; contract only, unverified against the server) ---

    def _fetch_fingerprints(self) -> None:
        """GET /api/agents/{agent_id}/fingerprints when the cached policy's
        fingerprints_version differs from the set in memory and was not already tried
        (A129's rule). No version in the policy (missing, null or not an int >= 1): no
        set. A 404 means the server has none for this policy: no set, version tried.
        Any other failure marks nothing, so the next heartbeat tries again and the old
        set stays in use."""
        wanted = self._policy.get("fingerprints_version") if self._policy is not None else None
        if not _is_version(wanted):
            # Tried is cleared too, so the same version announced again later is fetched.
            self._fingerprints = None
            self._fingerprints_tried = None
            return
        have = self._fingerprints["version"] if self._fingerprints is not None else None
        if wanted == have or wanted == self._fingerprints_tried:
            return

        url = f"{self._server}/api/agents/{self._agent_id}/fingerprints"
        try:
            status, answer = self._transport("GET", url, None, self._token)
        except Exception as exc:
            logger.warning("fingerprint fetch: no answer (%s)", type(exc).__name__)
            return
        if status == 401:
            self._drop_token("fingerprint fetch")
            return
        if status == 404:
            self._fingerprints = None
            self._fingerprints_tried = wanted
            logger.info("no fingerprints for this policy (404)")
            return
        if status != 200:
            logger.warning("fingerprint fetch failed (status %d)", status)
            return
        if not _valid_fingerprints(answer):
            # The old set stays. No body in the log.
            logger.warning("fingerprint fetch: answer is not a valid fingerprint set; keeping the old one")
            return
        # A146: the hash index is built here on the sync thread, before the set is
        # handed out, so the first scan() on the proxy thread doesn't build it.
        build_index(answer)
        self._fingerprints = answer
        self._fingerprints_tried = wanted
        logger.info("fingerprints version %d in use (%d documents)",
                    answer["version"], len(answer["documents"]))

    # --- send, handed to outbox.flush (A28; contract only, unverified against the server) ---

    def send(self, batch: list[dict]) -> dict:
        """POST /api/events. Returns the checked 200 body; raises BatchRejected for a 400
        (A31) and SendFailed for anything to retry (B20)."""
        if self._token is None:
            raise SendFailed("not registered")

        try:
            status, answer = self._transport("POST", f"{self._server}/api/events", batch, self._token)
        except Exception as exc:
            # Our own message, not the transport's: that one could carry a URL or body.
            raise SendFailed(f"no answer ({type(exc).__name__})") from None

        if status == 200:
            if not _valid_batch_answer(answer):
                logger.warning("events: 200 answer does not match the contract; will retry")
                raise SendFailed("malformed 200 answer")
            return answer
        if status == 400:
            raise BatchRejected("400")
        if status == 401:
            self._drop_token("events")
            raise SendFailed("401")
        raise SendFailed(f"status {status}")

    # --- token and state file (A33, A36) ---

    def _drop_token(self, where: str) -> None:
        """A36: forget the token and register again (same hostname and os_user, so the
        server keeps the agent_id, per openapi.yaml).
        A40: wait REGISTER_RETRY first. Without the wait, a server that always answers
        401 would get a register and a heartbeat every second, and events would never go."""
        self._token = None
        self._next_register = self._monotonic() + REGISTER_RETRY
        logger.warning("%s: 401, registering again in %.0f s", where, REGISTER_RETRY)

    def _load_state(self) -> None:
        """Read the state file if there is one. Credentials that pass the same check as a
        register answer (A40) mean registered: no register call. Anything else: the file
        is ignored and the agent registers again."""
        if not self._state_path.exists():
            return
        try:
            state = json.loads(self._state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            # Treated as "no state": the agent registers again. No content logged.
            logger.warning("state file unreadable (%s); registering again", type(exc).__name__)
            return
        # T53: "token": null means the token is in the OS keyring. Read it back before
        # the A40 check; no keyring or no item there: the check fails and the agent
        # registers again.
        in_keyring = False
        if (
            isinstance(state, dict)
            and state.get("token") is None
            and isinstance(state.get("agent_id"), str)
            and _UUID_RE.match(state["agent_id"])
        ):
            command = _keyring_command()
            token = keyring_get(command, state["agent_id"]) if command else None
            if token is not None:
                state = {**state, "token": token}
                in_keyring = True
        # A40: the same check as a register answer. An empty token, a hash_key that
        # isn't hex or an agent_id that isn't a UUID would otherwise count as registered.
        if not _valid_credentials(state):
            logger.warning("state file has invalid values; registering again")
            return

        self._agent_id = state["agent_id"]
        self._token = state["token"]
        self._hash_key = state["hash_key"]
        self._policy_version = state["policy_version"]
        rewrite = False
        if in_keyring:
            self._keyring_token = self._token
        elif _keyring_command():
            # T53: a token still in state.json (saved before T53, or after a keyring
            # error) moves to the keyring now; _save_state() stores it and drops it.
            rewrite = True
        # The cached policy gets the same check as a pulled one (A40). A bad one is
        # left out; the first heartbeat then pulls a fresh one.
        policy = state.get("policy")
        if _valid_policy(policy):
            self._policy = _clean_approved_alternative(policy)
            self._policy_version = policy["policy_version"]
            if self._policy is not policy:
                # B69: write the cleaned policy back, so state.json doesn't keep the
                # bad value until the next save. Only when cleaning changed something.
                rewrite = True
        elif policy is not None:
            logger.warning("cached policy in the state file is invalid; pulling a new one")
        if rewrite:
            try:
                self._save_state()
            except OSError as exc:
                # The cleaned policy and the token are still used from memory.
                logger.warning("could not rewrite the state file (%s)", type(exc).__name__)

    def _save_state(self) -> None:
        """Write the whole state to a temp file in the same folder, mode 0600, then
        rename it over the old one: a crash leaves the old file or the new one, never
        half a file (os.replace is atomic on one filesystem; Python docs. Sure).
        T53: the token goes to the OS keyring first when there is one; state.json then
        holds "token": null. Any keyring error keeps it in state.json (A33)."""
        token_for_file = self._token
        if self._token is not None and self._agent_id is not None:
            if self._keyring_token == self._token:
                token_for_file = None
            else:
                command = _keyring_command()
                if command and keyring_set(command, self._agent_id, self._token):
                    self._keyring_token = self._token
                    token_for_file = None
        state = {
            "agent_id": self._agent_id,
            "token": token_for_file,
            "hash_key": self._hash_key,
            "policy_version": self._policy_version,
            "policy": self._policy,
        }
        folder = self._state_path.parent
        folder.mkdir(parents=True, exist_ok=True)
        # mkstemp creates the file readable and writable by its owner only (0600;
        # Python docs, tempfile.mkstemp). chmod again to make it explicit.
        fd, tmp_name = tempfile.mkstemp(dir=folder, prefix=".state-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as tmp:
                json.dump(state, tmp)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, self._state_path)
        except BaseException:
            # Don't leave a stray temp file (with the token in it) behind.
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
