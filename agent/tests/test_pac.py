"""Tests for pac.build_pac(): the PAC text that sends only AI domains to the proxy (T1, A1, A5)."""
import json
from pathlib import Path

from panopticon_agent.pac import build_pac

POLICY = json.loads(
    (Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json").read_text()
)

# In this example: fail_mode = "closed"; five tools, each with its own domains, no domain shared.
# The proxy address 127.0.0.1:8899 is fixed by A2.


def test_pac_lists_every_ai_domain():
    pac = build_pac(POLICY)
    for domains in POLICY["ai_tool_domains"].values():
        for d in domains:
            # The domains sit in a JSON list inside the PAC text, so each one is quoted
            assert f'"{d}"' in pac


def test_pac_closed_has_no_direct_fallback():
    p = dict(POLICY)
    p["fail_mode"] = "closed"   # same as the example; set here so the test doesn't depend on it
    pac = build_pac(p)
    assert 'return "PROXY 127.0.0.1:8899";' in pac
    assert "; DIRECT" not in pac


def test_pac_open_adds_direct_fallback():
    p = dict(POLICY)
    p["fail_mode"] = "open"
    pac = build_pac(p)
    assert 'return "PROXY 127.0.0.1:8899; DIRECT";' in pac


def test_pac_other_hosts_go_direct():
    lines = build_pac(POLICY).strip().splitlines()
    # Last statement of FindProxyForURL, just before its closing brace
    assert lines[-1] == "}"
    assert lines[-2].strip() == 'return "DIRECT";'


def test_pac_domain_listed_twice_appears_once():
    p = dict(POLICY)
    # dict(POLICY) is a shallow copy: copy the nested dict too, so POLICY stays untouched
    p["ai_tool_domains"] = dict(POLICY["ai_tool_domains"])
    p["ai_tool_domains"]["ChatGPT"] = POLICY["ai_tool_domains"]["ChatGPT"] + ["claude.ai"]
    pac = build_pac(p)
    assert pac.count('"claude.ai"') == 1
