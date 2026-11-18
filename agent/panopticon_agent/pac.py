"""Serves proxy.pac on 127.0.0.1:8898, generated from the AI domain list of the current policy.

The PAC is built again on every GET (A52), from a policy getter, so new AI domains
and a fail_mode change reach the browser without a restart; building it costs
microseconds. With no policy yet the PAC sends everything DIRECT. Setting the PAC as
the system auto-proxy URL is T10 (osconf), not this module.

Dev run (the example policy, A10): python -m panopticon_agent.pac
"""
import json
import logging
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

logger = logging.getLogger(__name__)

# A2: fixed loopback ports. Sure (decided).
PAC_HOST = "127.0.0.1"
PAC_PORT = 8898
PROXY = "127.0.0.1:8899"

# What the browser gets before any policy is known (A51, A52): nothing is proxied.
DIRECT_PAC = (
    "function FindProxyForURL(url, host) {\n"
    '  return "DIRECT";\n'
    "}\n"
)


def build_pac(policy: dict) -> str:
    """Turn the policy's ai_tool_domains into PAC file"""
    domains = sorted({d for ds in policy["ai_tool_domains"].values() for d in ds})
    target = f"PROXY {PROXY}"
    if policy["fail_mode"] == "open":
        target += "; DIRECT"    # if the proxy is down, go direct (uninspected)
    # T60 (B61): "chatgpt.com." (a trailing DNS root dot) is the same name as
    # "chatgpt.com" (A47), so one trailing dot is dropped before comparing; the proxy
    # matches it the same way (proxy_addon.normalise_host, allow_patterns).
    # "chatgpt.com.evil.com." still doesn't match. Checked by evaluating the PAC in
    # node (test_pac_matches_trailing_dot_host); not checked in a real browser.
    # T66 (B78): the host is lowercased first, so "CHATGPT.COM" or "Claude.AI" is
    # proxied too. Browsers pass the host in lower case (URL parsing lowercases ASCII
    # hosts; B78, not checked in a real browser), but a hand-typed or tool-built call
    # may not.
    # Policy domains are lower case (contract example). Checked in node
    # (test_pac_matches_upper_case_host).
    return(
        "function FindProxyForURL(url, host) {\n"
                f"  var ai = {json.dumps(domains)};\n"
                "  var h = host.toLowerCase();\n"
                '  if (h.charAt(h.length - 1) === ".") h = h.slice(0, -1);\n'
                "  for (var i = 0; i < ai.length; i++) {\n"
                f'    if (h === ai[i] || dnsDomainIs(h, "." + ai[i])) return "{target}";\n'
                "  }\n"
                '  return "DIRECT";\n'
                "}\n"
    )


def pac_for(get_policy: Callable[[], dict | None]) -> str:
    """The PAC the server answers with right now: build_pac(policy), or all DIRECT."""
    policy = get_policy()
    return DIRECT_PAC if policy is None else build_pac(policy)


def serve_pac(get_policy: Callable[[], dict | None]) -> ThreadingHTTPServer:
    """Start a tiny web server that answers GET /proxy.pac. Runs in a background thread.

    get_policy is called on every request (A52). The caller stops it with .shutdown().
    """

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path.split("?")[0] != "/proxy.pac":
                self.send_error(404)
                return
            try:
                pac = pac_for(get_policy).encode()
            except Exception as exc:  # noqa: BLE001 - a broken policy must not kill the handler
                # Only the class: the message could quote part of the policy.
                logger.warning("PAC not built: %s", type(exc).__name__)
                self.send_error(500)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ns-proxy-autoconfig")
            self.send_header("Content-Length", str(len(pac)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(pac)

        def log_message(self, *args: object) -> None:  # keep the terminal quiet
            pass

    server = ThreadingHTTPServer((PAC_HOST, PAC_PORT), Handler)
    threading.Thread(target=server.serve_forever, name="panopticon-pac", daemon=True).start()
    return server


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    policy_file = Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json"
    example_policy = json.loads(policy_file.read_text())
    serve_pac(lambda: example_policy)
    logger.info("PAC at http://%s:%d/proxy.pac  (Ctrl+C to stop)", PAC_HOST, PAC_PORT)
    try:
        threading.Event().wait()          # sleep forever
    except KeyboardInterrupt:
        pass
