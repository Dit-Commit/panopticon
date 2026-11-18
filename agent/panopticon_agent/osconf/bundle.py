"""The combined CA bundle for command-line tools (T49, B1).

Tools like curl, Python's requests and Node read one CA file from an environment
variable (`CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, `SSL_CERT_FILE`) or add one
(`NODE_EXTRA_CA_CERTS`). Most of them do not look in the macOS keychain or the
NSS store where T10 trusts our CA, so they get a file of their own.

Why both parts: a variable like `REQUESTS_CA_BUNDLE` *replaces* the tool's CA list.
With only our CA in it, every site that is not an AI host (passed through
untouched, A116) would fail TLS. So the file is the usual public roots plus our CA.

The roots come from certifi, which mitmproxy already depends on (`pip show
mitmproxy`: Requires ... certifi), so no new dependency. Sure (venv metadata).
Only public certificates are read and written here, never the CA's private key.
"""
from pathlib import Path

# The bundle's name in the data folder. Ours (T49 card: "written to the data folder").
BUNDLE_NAME = "ca-bundle.pem"


def default_roots() -> Path:
    """certifi's public root list (the Mozilla roots), shipped with mitmproxy's dependencies."""
    import certifi

    return Path(certifi.where())


def build_bundle(*, data_dir: Path, ca_cert: Path, roots: Path | None = None) -> Path:
    """Write roots + our CA to `<data_dir>/ca-bundle.pem` and return its path.

    Roots first, then our CA: the order does not matter to TLS, but it keeps the
    file easy to read (our certificate is the last one). Rewritten on every
    install, so a new CA or new certifi roots are picked up. Raises OSError if a
    file can't be read or written; the caller turns it into a problem line.
    """
    roots = roots or default_roots()
    # UTF-8, not ASCII: a roots file may carry non-ASCII comments (issuer names).
    roots_pem = roots.read_text(encoding="utf-8").rstrip("\n") + "\n"
    ca_pem = ca_cert.read_text(encoding="utf-8").rstrip("\n") + "\n"
    # Same folder rules as the rest of the agent's data (A53): private, 0700. The
    # tools run as the same user, so they can still read the file.
    data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    bundle = data_dir / BUNDLE_NAME
    bundle.write_text(roots_pem + ca_pem, encoding="utf-8")
    return bundle
