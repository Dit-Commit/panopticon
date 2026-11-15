"""Tests for proxy_addon.tool_for_host(): which AI tool a host belongs to (T1, A8)."""
import json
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
