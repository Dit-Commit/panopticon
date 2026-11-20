"""Tests for pac.build_pac(): the PAC text that sends only AI domains to the proxy (T1, A1, A5)."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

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


# --- T60 ---


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_pac_matches_trailing_dot_host():
    # T60 / B61: FindProxyForURL routes a trailing-dot AI host (and its subdomains) through the proxy, not DIRECT.
    pac = build_pac(POLICY)
    js = (
        "function dnsDomainIs(host, domain) {\n"
        "  return host.length >= domain.length && "
        "host.substring(host.length - domain.length) === domain;\n"
        "}\n"
        + pac
        + "\n"
        'console.log(JSON.stringify({\n'
        '  exact: FindProxyForURL("https://chatgpt.com./", "chatgpt.com."),\n'
        '  sub: FindProxyForURL("https://api.chatgpt.com./", "api.chatgpt.com."),\n'
        '  lookalike: FindProxyForURL("https://notchatgpt.com./", "notchatgpt.com."),\n'
        '  suffix: FindProxyForURL("https://chatgpt.com.evil.com./", "chatgpt.com.evil.com.")\n'
        '}));\n'
    )
    res = subprocess.run(["node", "-e", js], check=True, capture_output=True, text=True)
    outcomes = json.loads(res.stdout)
    assert outcomes["exact"] == "PROXY 127.0.0.1:8899"
    assert outcomes["sub"] == "PROXY 127.0.0.1:8899"
    assert outcomes["lookalike"] == "DIRECT"
    assert outcomes["suffix"] == "DIRECT"


# --- T66 ---


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_pac_matches_upper_case_host():
    # T66 (B78): FindProxyForURL compares hosts case-insensitively so uppercase/mixed-case AI hosts are proxied, not DIRECT.
    pac = build_pac(POLICY)
    js = (
        "function dnsDomainIs(host, domain) {\n"
        "  return host.length >= domain.length && "
        "host.substring(host.length - domain.length) === domain;\n"
        "}\n"
        + pac
        + "\n"
        'console.log(JSON.stringify({\n'
        '  upper: FindProxyForURL("https://CHATGPT.COM/", "CHATGPT.COM"),\n'
        '  mixed: FindProxyForURL("https://Claude.AI/", "Claude.AI"),\n'
        '  sub: FindProxyForURL("https://API.ChatGPT.COM/", "API.ChatGPT.COM"),\n'
        '  upper_dot: FindProxyForURL("https://CHATGPT.COM./", "CHATGPT.COM."),\n'
        '  other: FindProxyForURL("https://EXAMPLE.COM/", "EXAMPLE.COM")\n'
        '}));\n'
    )
    res = subprocess.run(["node", "-e", js], check=True, capture_output=True, text=True)
    outcomes = json.loads(res.stdout)
    assert outcomes["upper"] == "PROXY 127.0.0.1:8899"
    assert outcomes["mixed"] == "PROXY 127.0.0.1:8899"
    assert outcomes["sub"] == "PROXY 127.0.0.1:8899"
    assert outcomes["upper_dot"] == "PROXY 127.0.0.1:8899"
    assert outcomes["other"] == "DIRECT"


# --- T67 ---


def test_pac_tests_skip_without_node() -> None:
    # T67: when shutil.which("node") is None, the two node PAC tests are skipped with a reason rather than failing.
    env = dict(os.environ, PATH="")
    res = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-rs",
            "-q",
            "-k",
            "test_pac_matches_trailing_dot_host or test_pac_matches_upper_case_host",
            __file__,
        ],
        env=env,
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, res.stdout + res.stderr
    assert "2 skipped" in res.stdout
    skip_lines = [line for line in res.stdout.splitlines() if line.startswith("SKIPPED ")]
    assert skip_lines
    assert all(len(line.split(": ", 1)) == 2 and bool(line.split(": ", 1)[1].strip()) for line in skip_lines)
