"""mitmproxy addon on 127.0.0.1:8899. Hooks: http_connect, request, websocket_message. Decrypts AI domains only.

Dev run:  mitmdump --listen-host 127.0.0.1 -p 8899 --flow-detail 0 -s panopticon_agent/proxy_addon.py
"""
import json
from pathlib import Path
from urllib.parse import unquote_plus

from mitmproxy import http

from panopticon_agent.dlp import find_cards
from panopticon_agent.policy import decide

# Temporary: the example policy from the contract. Later sync.py downloads the real one.
POLICY_FILE = Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json"
POLICY = json.loads(POLICY_FILE.read_text())


def tool_for_host(host: str, policy: dict) -> str | None:
    """'chatgpt.com' -> 'ChatGPT'. None if the host isn't an AI tool."""
    for tool, domains in policy["ai_tool_domains"].items():
        for d in domains:
            if host == d or host.endswith("." + d):
                return tool
    return None


def block(flow: http.HTTPFlow, reason: str) -> None:
    """Answer the request ourselves, so it never reaches the AI server."""
    flow.response = http.Response.make(
        403,
        json.dumps({"error": f"Blocked by Panopticon: {reason}"}),
        {"Content-Type": "application/json"},
    )


class PanopticonAddon:
    def http_connect(self, flow: http.HTTPFlow) -> None:
        """Called when a client asks to open a tunnel (CONNECT host:443), before any TLS.
        Blocked tools are refused here, so we never even connect to them."""
        host = flow.request.pretty_host
        tool = tool_for_host(host, POLICY)
        if tool is None:
            return

        if decide(POLICY, tool, []) == "blocked":
            print(f"[{tool}] CONNECT {host} -> blocked at connect")
            flow.response = http.Response.make(403, b"Blocked by Panopticon")

    def request(self, flow: http.HTTPFlow) -> None:
        """Called by mitmproxy for every request, before it is sent to the server."""
        host = flow.request.pretty_host
        tool = tool_for_host(host, POLICY)
        if tool is None:
            return                  # not AI: leave it

        # Only requests with a body can contain a prompt
        if flow.request.method not in ("POST", "PUT", "PATCH"):
            return                  # GET = loading the page, nothing to scan

        body = flow.request.get_text(strict=False) or ""

        # Web forms are URL-encoded ("4111+1111" / "%20"): decode them first
        if "x-www-form-urlencoded" in flow.request.headers.get("content-type", ""):
            body = unquote_plus(body)

        categories = ["credit_card"] if find_cards(body) else []

        action = decide(POLICY, tool, categories)
        print(f"[{tool}] {flow.request.method} {host}{flow.request.path} -> {action}")

        if action == "blocked":
            block(flow, f"{tool} / {categories or 'tool not allowed'}")
        # "warned" and "logged": let it through for now (tray notification comes later)
        # "redacted": needs masking which does not exist now

addons = [PanopticonAddon()]
