"""traffic-gen: replays labelled prompts through the Panopticon proxy (T25, A99, A103).

What it does: sends each prompt in prompts.jsonl, one every few seconds, as
`POST https://<host>/v1/chat` (the hosts of the fictional AI tools, T77, E174; all served by mock-ai) through the agent's proxy on 127.0.0.1:8899, sees
whether the proxy stopped it, and logs precision and recall when a pass ends. Then
it starts the next pass, so the dashboard's live feed keeps moving (architecture
doc, interface row 13 and the traffic-gen row).

Why it is built this way:
- Standard library only, so the image is python:3.12-slim with nothing installed.
- load_prompts, outcome, metrics and run_once are pure: the tests call them, with
  a fake send() in place of the network. The network part (send_through_proxy,
  wait_for_proxy, main) runs only under `if __name__ == "__main__":`.
- 127.0.0.1:8899 works because Compose puts this container in agent-headless's
  network namespace (network_mode "service:agent-headless", A99), so the proxy can
  keep listening on loopback only (A2).
- It trusts only the mitmproxy CA from the demo-mitm-ca volume (A101), not the
  usual CA list: every HTTPS answer it gets must have come through the proxy.
- The policy mode is not read from the server. It is the environment variable
  PANOPTICON_MODE, default "block", and only "block" is supported: in block mode a
  403 is the one thing traffic-gen can see (warn passes unchanged; a redacted
  prompt still gets mock-ai's 200). Limitation, stated in the T25 report.
- Prompt text is never logged: only its number in the file, the status and the
  outcome.
"""
import http.client
import json
import logging
import os
import socket
import ssl
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

logger = logging.getLogger("traffic-gen")

# A2: the agent's proxy, on loopback in the shared network namespace (A99). Sure (decided).
PROXY_HOST, PROXY_PORT = "127.0.0.1", 8899
PROXY_URL = f"http://{PROXY_HOST}:{PROXY_PORT}"

# The hosts traffic-gen rotates through, one per prompt (T77, E174): mock-ai and its network
# aliases in docker-compose.yaml, which are the domains of the demo tools in the server catalog.
TARGET_HOSTS = os.environ.get("TARGET_HOSTS", "mock-ai").split()

# mock-ai's chat route (demo/mock-ai/server.py CHAT_PATH; Compose service name as host).
# The first host's URL; the default of send_through_proxy.
TARGET_URL = f"https://{TARGET_HOSTS[0]}/v1/chat"

# mitmproxy's CA certificate in the demo-mitm-ca volume. File name from mitmproxy's
# certs.py (CONF_BASENAME "mitmproxy" + "-ca-cert.pem"; venv source, 12.3.1). The
# folder is where docker-compose.yaml mounts the volume. Sure (source).
CA_FILE = Path(os.environ.get("MITM_CA_FILE", "/mitm/mitmproxy-ca-cert.pem"))

# The policy mode traffic-gen judges against (see the docstring). Ours.
MODE = os.environ.get("PANOPTICON_MODE", "block")

PROMPTS_FILE = Path(__file__).resolve().parent / "prompts.jsonl"

# Seconds between two prompts ("one every few seconds", architecture doc). Ours.
SEND_EVERY = 5.0
# Seconds between two checks while waiting for the CA file and the proxy. Ours.
WAIT_EVERY = 2.0
# Timeout for one request. The proxy answers a block at once; mock-ai at once. Ours.
HTTP_TIMEOUT = 10.0

# The status the agent answers a blocked request with (agent proxy_addon.py, refuse:
# http.Response.make(403, ...)). Sure (source).
BLOCKED_STATUS = 403
# The status of a prompt that went through to mock-ai (server.py reply: 200). Sure (source).
PASSED_STATUS = 200


# --- pure part ---


def target_url(number: int, hosts: list[str]) -> str:
    """The chat URL for prompt number `number` (0-based): the hosts in turn (T77, E174)."""
    return f"https://{hosts[number % len(hosts)]}/v1/chat"


def load_prompts(path: Path) -> list[dict]:
    """prompts.jsonl: one JSON object per line, {"text": str, "expect": [category, ...]}.

    Blank lines are skipped. "expect" lists the DLP categories the prompt holds
    (contract dlp_category values); an empty list is a clean prompt.
    """
    prompts: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            prompts.append(json.loads(line))
    return prompts


def outcome(status: int, expect: list[str], mode: str) -> str:
    """Was a prompt stopped when it should have been? "tp" | "fp" | "tn" | "fn" | "error".

    Block mode: stopped means the proxy answered 403, passed means mock-ai's 200.
    A prompt with categories should be stopped (tp if it was, fn if not); a clean
    one should pass (tn if it did, fp if not). Any other status (a 502 from the
    proxy while mock-ai is down, a 404, a 500) says nothing about the agent's
    decision, so it is "error" (T25 review). Other modes can't be judged from the
    status alone.
    """
    if mode != "block":
        raise ValueError("only mode 'block' is supported")
    if status not in (BLOCKED_STATUS, PASSED_STATUS):
        return "error"
    stopped = status == BLOCKED_STATUS
    should_stop = len(expect) > 0
    if should_stop:
        return "tp" if stopped else "fn"
    return "fp" if stopped else "tn"


def metrics(outcomes: list[str]) -> dict:
    """Counts, precision and recall. None where the division would be by zero.

    precision = tp / (tp + fp): of the prompts stopped, how many should have been.
    recall    = tp / (tp + fn): of the prompts that should be stopped, how many were.
    """
    counts = {name: outcomes.count(name) for name in ("tp", "fp", "tn", "fn")}
    tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
    precision = tp / (tp + fp) if tp + fp > 0 else None
    recall = tp / (tp + fn) if tp + fn > 0 else None
    return {**counts, "precision": precision, "recall": recall}


def run_once(prompts: list[dict], send: Callable[[str], int | None], mode: str) -> dict:
    """One pass: send every prompt in order, judge each answer, return metrics().

    send(text) returns the HTTP status, or None if no answer came (proxy down,
    timeout, broken response). Such a prompt, and one whose status outcome()
    calls "error", is left out of the metrics and counted in "errors", since it
    says nothing about the agent's decision.
    """
    outcomes: list[str] = []
    errors = 0
    for number, prompt in enumerate(prompts, start=1):
        status = send(prompt["text"])
        if status is None:
            errors += 1
            logger.info("prompt %d: no answer", number)
            continue
        result = outcome(status, prompt["expect"], mode)
        if result == "error":
            errors += 1
        else:
            outcomes.append(result)
        logger.info("prompt %d: status %d -> %s", number, status, result)
    return {**metrics(outcomes), "errors": errors}


# --- network part (only run in the container) ---


def make_opener(ca_file: Path) -> urllib.request.OpenerDirector:
    """urllib through the proxy, trusting only the mitmproxy CA.

    ProxyHandler({"https": ...}) makes urllib send CONNECT <host>:443 to the proxy
    and then do TLS to that host inside the tunnel, checking the certificate against
    the given context with the URL's host name (mock-ai or an alias; (urllib.request docs and source,
    HTTPSConnection.set_tunnel). Sure (docs); not run against mitmproxy here.
    """
    context = ssl.create_default_context(cafile=str(ca_file))
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({"https": PROXY_URL}),
        urllib.request.HTTPSHandler(context=context),
    )


def send_through_proxy(opener: urllib.request.OpenerDirector, text: str,
                       url: str = TARGET_URL) -> int | None:
    """POST one prompt as a JSON chat body to `url`. Returns the status, or None on no answer."""
    body = json.dumps({"messages": [{"role": "user", "content": text}]}).encode("utf-8")
    request = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/json"})
    try:
        with opener.open(request, timeout=HTTP_TIMEOUT) as response:
            return response.status
    except urllib.error.HTTPError as exc:  # a 403 or 404 is an answer, not a failure
        return exc.code
    # http.client.HTTPException (BadStatusLine, IncompleteRead, ...) is not an
    # OSError, and urllib wraps only OSError from sending the request in URLError,
    # not errors from reading the answer (urllib/request.py do_open; T25 review,
    # checked in the venv's Python source). Sure (source).
    except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
        # Only the class: a message could carry the URL or other details.
        logger.warning("request failed (%s)", type(exc).__name__)
        return None


def proxy_is_up() -> bool:
    """True if something accepts a TCP connection on the proxy port."""
    try:
        with socket.create_connection((PROXY_HOST, PROXY_PORT), timeout=WAIT_EVERY):
            return True
    except OSError:
        return False


def wait_for_proxy(ca_file: Path) -> None:
    """Wait until mitmproxy has written its CA file and listens on 8899.

    mitmproxy writes the CA files into its confdir when it starts (addons/
    tlsconfig.py configure -> certs.CertStore.from_store; venv source, 12.3.1).
    """
    while not (ca_file.exists() and proxy_is_up()):
        logger.info("waiting for the agent's proxy and its CA file")
        time.sleep(WAIT_EVERY)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    prompts = load_prompts(PROMPTS_FILE)
    wait_for_proxy(CA_FILE)
    opener = make_opener(CA_FILE)

    sent = 0  # prompts sent so far; picks the next host (T77, E174)

    def send_slowly(text: str) -> int | None:
        nonlocal sent
        time.sleep(SEND_EVERY)
        url = target_url(sent, TARGET_HOSTS)
        sent += 1
        return send_through_proxy(opener, text, url)

    while True:
        result = run_once(prompts, send_slowly, MODE)
        logger.info("pass done: precision=%s recall=%s tp=%d fp=%d tn=%d fn=%d errors=%d",
                    result["precision"], result["recall"], result["tp"], result["fp"],
                    result["tn"], result["fn"], result["errors"])


if __name__ == "__main__":
    main()
