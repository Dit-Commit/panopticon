"""Tests for proxy_addon.tool_for_host(): which AI tool a host belongs to (T1, A8)."""
import copy
import json
import re
from pathlib import Path

from panopticon_agent.proxy_addon import tool_for_host

POLICY = json.loads(
    (Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json").read_text()
)

# In this example: ChatGPT has chatgpt.com, DeepSeek has chat.deepseek.com,
# Claude has claude.ai, Gemini has gemini.google.com (and not google.com).


def test_exact_domain_matches_tool():
    assert tool_for_host("chatgpt.com", POLICY) == "ChatGPT"


def test_subdomain_matches_tool():
    assert tool_for_host("api.chat.deepseek.com", POLICY) == "DeepSeek"


def test_lookalike_domain_is_not_a_tool():
    # Ends with the domain but not on a "." boundary
    assert tool_for_host("notchatgpt.com", POLICY) is None
    # Starts with the domain but belongs to someone else
    assert tool_for_host("claude.ai.evil.com", POLICY) is None


def test_parent_domain_is_not_a_tool():
    assert tool_for_host("google.com", POLICY) is None


def test_unrelated_host_is_not_a_tool():
    assert tool_for_host("example.com", POLICY) is None


# --- T30: allow_hosts patterns for mitmproxy (A116) ---


def _matches_any(patterns: list[str], host: str) -> bool:
    # mitmproxy/addons/next_layer.py checks allow_hosts with re.search(rex, host, re.IGNORECASE).
    return any(re.compile(p, re.IGNORECASE).search(host) for p in patterns)


def test_allow_patterns_match_domain_and_subdomains() -> None:
    # A116 / T30: every policy domain matches itself, subdomains, and host:port; lookalikes do not.
    from panopticon_agent.proxy_addon import allow_patterns

    patterns = allow_patterns(POLICY)
    for domains in POLICY["ai_tool_domains"].values():
        for d in domains:
            assert _matches_any(patterns, d)
            assert _matches_any(patterns, f"api.{d}")
            assert _matches_any(patterns, f"{d}:443")
            assert not _matches_any(patterns, f"not{d}")
            assert not _matches_any(patterns, f"{d}.evil.com")
            assert not _matches_any(patterns, f"evil{d}")


def test_allow_patterns_escape_dots() -> None:
    # A116 / T30: dots in a policy domain are escaped, so chatgptxcom is not matched.
    from panopticon_agent.proxy_addon import allow_patterns

    policy = copy.deepcopy(POLICY)
    policy["ai_tool_domains"] = {"ChatGPT": ["chatgpt.com"]}
    patterns = allow_patterns(policy)

    assert _matches_any(patterns, "chatgpt.com")
    assert not _matches_any(patterns, "chatgptxcom")
    assert not _matches_any(patterns, "chatgptxcom:443")


def test_allow_patterns_ignore_case_and_trailing_dot_domains() -> None:
    # A47 / A116 / T30: uppercase and trailing dots on a policy domain normalise to lowercase without trailing dot.
    from panopticon_agent.proxy_addon import allow_patterns

    raw_policy = copy.deepcopy(POLICY)
    raw_policy["ai_tool_domains"] = {"ChatGPT": ["ChatGPT.com."]}
    clean_policy = copy.deepcopy(POLICY)
    clean_policy["ai_tool_domains"] = {"ChatGPT": ["chatgpt.com"]}

    patterns = allow_patterns(raw_policy)
    assert patterns == allow_patterns(clean_policy)
    assert _matches_any(patterns, "chatgpt.com")
    assert _matches_any(patterns, "CHATGPT.COM:443")
    assert not _matches_any(patterns, "notchatgpt.com")


def test_allow_patterns_without_policy() -> None:
    # A116 / T30: None, empty domains, or "" produce [NO_HOST_PATTERN], matching no real or ""-like host.
    from panopticon_agent.proxy_addon import NO_HOST_PATTERN, allow_patterns

    no_domains = copy.deepcopy(POLICY)
    no_domains["ai_tool_domains"] = {}
    empty_tool_list = copy.deepcopy(POLICY)
    empty_tool_list["ai_tool_domains"] = {"ChatGPT": []}
    empty_domain = copy.deepcopy(POLICY)
    empty_domain["ai_tool_domains"] = {"ChatGPT": [""]}

    for policy in (None, no_domains, empty_tool_list, empty_domain):
        patterns = allow_patterns(policy)
        assert patterns == [NO_HOST_PATTERN]
        for host in ("chatgpt.com", "chatgpt.com:443", ".", ".:443", ":443"):
            assert not _matches_any(patterns, host)


def test_blocked_tool_domain_stays_in_the_list() -> None:
    # A4 / A116 / T30: a blocked tool's domain stays in allow_patterns so CONNECT still reaches http_connect (403).
    from panopticon_agent.proxy_addon import allow_patterns

    assert "DeepSeek" in POLICY["blocked_ai_tools"]
    patterns = allow_patterns(POLICY)
    assert _matches_any(patterns, "chat.deepseek.com")
    assert _matches_any(patterns, "chat.deepseek.com:443")


def test_allow_patterns_match_a_trailing_dot_host() -> None:
    # A47 / A116 / T30 fix round: a single DNS root trailing dot (before optional :port) matches; double dot or lookalike does not.
    from panopticon_agent.proxy_addon import allow_patterns

    patterns = allow_patterns(POLICY)
    assert _matches_any(patterns, "chatgpt.com.")
    assert _matches_any(patterns, "chatgpt.com.:443")
    assert _matches_any(patterns, "api.chatgpt.com.:443")
    assert not _matches_any(patterns, "chatgpt.com.evil.org:443")
    assert not _matches_any(patterns, "chatgpt.com..:443")
    assert not _matches_any(patterns, "evilchatgpt.com.:443")
