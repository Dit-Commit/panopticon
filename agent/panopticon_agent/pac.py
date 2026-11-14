"""Serves proxy.pac on 127.0.0.1:8898, generated from the AI domain list, and registers it as the system auto-proxy URL.
Dev run: python -m panopticon_agent.pac
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAC_HOST = "127.0.0.1"
PAC_PORT = 8898
PROXY = "127.0.0.1:8899"

def build_pac(policy: dict) -> str:
    """Turn the policy's ai_tool_domains into PAC file"""
    domains = sorted({d for ds in policy["ai_tool_domains"].values() for d in ds})
    target = f"PROXY {PROXY}"
    if policy["fail_mode"] == "open":
        target += "; DIRECT"    # if the proxy is down, go direct (uninspected)
    return(
        "function FindProxyForURL(url, host) {\n"
                f"  var ai = {json.dumps(domains)};\n"
                "  for (var i = 0; i < ai.length; i++) {\n"
                f'    if (host === ai[i] || dnsDomainIs(host, "." + ai[i])) return "{target}";\n'
                "  }\n"
                '  return "DIRECT";\n'
                "}\n"
    )

def serve_pac(policy:dict)-> ThreadingHTTPServer:
    """Start a tiny web server that answers GET /proxy.pac. Runs in a background thread"""
    pac = build_pac(policy).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.split("?")[0] != "/proxy.pac":
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ns-proxy-autoconfig")
            self.send_header("Content-Length",str(len(pac)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(pac)

        def log_message(self, *args): # keep the terminal quit
            pass

    server = ThreadingHTTPServer((PAC_HOST, PAC_PORT),Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server

if __name__ == "__main__":
    policy_file = Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json"
    policy = json.loads(policy_file.read_text())
    serve_pac(policy)
    print(f"PAC at http://{PAC_HOST}:{PAC_PORT}/proxy.pac  (Ctrl+C to stop)")
    threading.Event().wait()          # sleep forever
