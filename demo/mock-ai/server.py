"""mock-ai: a fake AI endpoint for the Compose demo (T25, A101, A103).

What it does: answers `POST /v1/chat` with a fixed reply, plus the request body
it received ("received" and "truncated", T70), and everything else with 404, over HTTPS on port
443 inside its own container. traffic-gen sends its
labelled prompts here through the Panopticon proxy (agent-headless), so the real
proxy and DLP code see real HTTPS traffic (architecture doc, interface row 13).
The "Try it" page (demo/try, T70) reads "received_b64" to show what a redacting proxy
let through, and "reply_echo" to show the answer the user got back after the agent
put the real values back (T72); traffic-gen ignores the body of the answer.

Why it is built this way:
- Standard library only, so the image is python:3.12-slim with nothing installed.
- reply() is a pure function: the tests call it directly, and the HTTPS server
  around it is a thin layer started only under `if __name__ == "__main__":`.
- It logs sizes only, never a body, a path or a header: the prompts carry
  (published, fake) sensitive values, and the rule is the same as the agent's
  (agent/AGENTS.md, "Data and privacy"). http.server's own request line, which
  holds the path, is switched off (log_message below).
- TLS with a self-signed certificate made by `openssl` at first start (A101), so
  the interception path is real and no key or certificate is in git. The
  certificate goes into CERT_DIR (the demo-certs volume), where agent-headless
  reads it through --upstream-ca (A100). The private key stays in this
  container's own filesystem (KEY_DIR), not in the volume: the agent only needs
  the certificate to check mock-ai.
- Scope for Wed 18 Nov was text prompts only (A103). The try page on :3200 came with
  T70 as its own service (demo/try); still no ChatGPT-shaped path and no fake
  tenant switch (architecture doc, later).
"""
import base64
import json
import logging
import os
import ssl
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

logger = logging.getLogger("mock-ai")

# The one route (T25 card: "POST /v1/chat -> 200 canned text; else 404"). Ours.
CHAT_PATH = "/v1/chat"

# The fixed answer. Visibly generic (architecture doc: "keep it visibly generic").
CANNED_REPLY: dict = {
    "model": "mock-ai",
    "reply": "This is a canned answer from the demo mock-ai service.",
}

# Listens on every interface of its own container, on the HTTPS port: other
# containers reach it as https://mock-ai (Compose service name). A2's loopback
# rule is for the desktop agent's listeners, not for this demo server. Ours.
HOST, PORT = "0.0.0.0", 443

# Where the certificate goes (the demo-certs volume, mounted here by Compose) and
# its file name, which the agent's --upstream-ca points at (T25 card). Ours.
CERT_DIR = Path(os.environ.get("MOCK_AI_CERT_DIR", "/certs"))
CERT_NAME = "mock-ai.pem"

# Where the private key goes: this container's own filesystem, not the volume. Ours.
KEY_DIR = Path(os.environ.get("MOCK_AI_KEY_DIR", "/var/lib/mock-ai"))
KEY_NAME = "mock-ai-key.pem"

# The certificate's names: the Compose service name plus its network aliases, which are the
# host names traffic-gen asks for, so mitmproxy's host name check passes. One container
# answers for several fictional AI tools (T77, E174); Compose sets MOCK_AI_HOSTS to the list,
# separated by spaces. The first one is the CN. Ours.
CERT_HOSTS = os.environ.get("MOCK_AI_HOSTS", "mock-ai").split()
CERT_DAYS = 365  # long enough for the hackathon and the judging after it. Ours.

# T70: the most characters of the body echoed back in "received". Enough for a
# prompt and the start of a file on the "Try it" page; keeps the answer small. Ours.
MAX_ECHO_CHARS = 4000

# The biggest request body read. The try page sends files up to 10 MiB (the agent's
# MAX_FILE_BYTES, T74/B98), so 11 MB leaves room for that; it also stops a wrong
# Content-Length from making us read forever. Ours.
MAX_BODY = 11_000_000


def reply(method: str, path: str, body: bytes) -> tuple[int, dict]:
    """The answer to one request: (HTTP status, JSON body). Logs sizes only.

    The body is not parsed: the canned answer doesn't depend on it. A chat answer
    also carries "received", the body as UTF-8 (errors replaced), at most
    MAX_ECHO_CHARS characters, and "truncated", True only when that cut it (T70), so
    the "Try it" page knows whether a short echo is a change or a cut. It goes back
    to the caller only; the log still gets the size alone.

    T72 adds two fields. "reply_echo" is "You wrote: " + the same text: an answer that
    carries the placeholders, so the agent puts the real values back into it on the way
    in. "received_b64" is the same text, base64: the agent's unredact step doesn't
    touch it (no placeholder in base64), so the try page can still show what the AI
    really saw.
    """
    # Drop a query string before comparing; it is never logged either.
    route = path.split("?", 1)[0]
    if method == "POST" and route == CHAT_PATH:
        logger.info("chat request: %d bytes in", len(body))
        text = body.decode("utf-8", errors="replace")
        echo = text[:MAX_ECHO_CHARS]
        return 200, {**CANNED_REPLY, "received": echo,
                     "received_b64": base64.b64encode(echo.encode("utf-8")).decode("ascii"),
                     "reply_echo": "You wrote: " + echo,
                     "truncated": len(text) > MAX_ECHO_CHARS}
    logger.info("unknown route: %d bytes in", len(body))
    return 404, {"error": "not found"}


def openssl_command(key_path: Path, cert_path: Path, hosts: list[str] | None = None) -> list[str]:
    """The openssl command that makes a self-signed key and certificate (A101, T77).

    `hosts` are the names the certificate is valid for (default CERT_HOSTS): the CN is the
    first, subjectAltName lists all of them (T77, E174).

    - `req -x509` writes a self-signed certificate instead of a request. A
      self-signed certificate in the trusted file is its own trust anchor, so the
      same file serves as the CA mitmproxy trusts. Checked on Evgenii's Mac: this
      command with LibreSSL 3.3.6 (no basicConstraints added), then one handshake
      with mitmproxy's own client context and host-name check (pyOpenSSL on
      OpenSSL 4.0.3): host mock-ai accepted, any other host refused. Not checked
      with the openssl inside the image (Debian, 3.x).
    - `-addext subjectAltName=DNS:<host>,...`: TLS clients check the host name
      against subjectAltName, not the CN (RFC 6125). -addext needs OpenSSL 1.1.1
      or newer (openssl-req man page); Debian bookworm and trixie ship 3.x.
    - `-nodes`: the key is not encrypted, so the server starts without a
      passphrase. Deprecated in OpenSSL 3 in favour of -noenc but still accepted
      (openssl-req man page). Sure (docs).
    """
    hosts = hosts or CERT_HOSTS
    return [
        "openssl", "req", "-x509",
        "-newkey", "rsa:2048", "-nodes",
        "-keyout", str(key_path),
        "-out", str(cert_path),
        "-days", str(CERT_DAYS),
        "-subj", f"/CN={hosts[0]}",
        "-addext", f"subjectAltName={','.join('DNS:' + h for h in hosts)}",
    ]


def ensure_certificate(cert_dir: Path, key_dir: Path) -> tuple[Path, Path]:
    """Make the key and certificate once, at first start (A101). Returns (cert, key).

    Both are made again if either is missing: a key kept from an old container
    can't match a new certificate, and the other way round. A new container (after
    `docker compose down` or a rebuild) has no key, so it makes a new pair and
    replaces the certificate in the volume; the agent then needs a restart to read
    it (mitmproxy caches the loaded file, see __main__.py proxy_options).
    """
    cert_path = cert_dir / CERT_NAME
    key_path = key_dir / KEY_NAME
    if cert_path.exists() and key_path.exists():
        return cert_path, key_path

    cert_dir.mkdir(parents=True, exist_ok=True)
    key_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    # mkdir's mode is ignored when the folder already exists (and is masked by the
    # umask when it doesn't; Python docs, Path.mkdir), so set it every time (T74, B59).
    key_dir.chmod(0o700)
    # Written to a temporary name and then renamed, so the agent never reads a
    # half-written certificate (os.replace is atomic on one filesystem; Python docs).
    # mkstemp picks a fresh name in the same folder, so two starts at once never write
    # the same temporary file (T74, B59); openssl then writes over the empty file.
    fd, tmp_name = tempfile.mkstemp(prefix=CERT_NAME + ".", suffix=".tmp", dir=cert_dir)
    os.close(fd)
    tmp_cert = Path(tmp_name)
    try:
        # check=True: a failed openssl stops the server instead of serving without TLS.
        # Its output is not captured or logged; it holds nothing secret, just noise.
        subprocess.run(openssl_command(key_path, tmp_cert), check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        key_path.chmod(0o600)   # the key: this container's root only
        tmp_cert.chmod(0o644)   # the certificate is public: anyone may read it
        os.replace(tmp_cert, cert_path)
    finally:
        # Gone after os.replace; left behind only when something above failed.
        tmp_cert.unlink(missing_ok=True)
    logger.info("new self-signed certificate written to the certificate folder")
    return cert_path, key_path


class Handler(BaseHTTPRequestHandler):
    """Reads the body, asks reply(), writes JSON. Nothing about the request is logged."""

    def _handle(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        body = self.rfile.read(min(max(length, 0), MAX_BODY))
        status, data = reply(self.command, self.path, body)
        out = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_PUT = do_DELETE = _handle

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - base class name
        # http.server logs "<client> - - [time] "POST /path HTTP/1.1" 200" to stderr
        # by default (http.server docs, log_request). The path can carry data, so off.
        return


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cert_path, key_path = ensure_certificate(CERT_DIR, KEY_DIR)
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(certfile=cert_path, keyfile=key_path)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    logger.info("listening on %s:%d (HTTPS)", HOST, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
