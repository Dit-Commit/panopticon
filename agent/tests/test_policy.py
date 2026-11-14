import json
from pathlib import Path

from panopticon_agent.policy import decide

POLICY = json.loads(
    (Path(__file__).resolve().parents[2] / "contract/examples/policy-effective.json").read_text()
)

# In this example: mode = "warn", fail_mode = "closed", DeepSeek is blocked,
# dlp_categories = iban, credit_card, afm, amka, api_key

def test_blocked_tool():
    assert decide(POLICY, "DeepSeek", []) == "blocked"

def test_sensitive_data_follows_mode():
    assert decide(POLICY, "ChatGPT", ["iban"]) == "warned"

def test_scan_failed_with_closed_fail_mode():
    assert decide(POLICY, "Claude", [], scan_failed = True) == "blocked"

def test_category_not_in_policy_is_ignored():
    assert decide(POLICY, "ChatGPT", ["email"]) == "logged"

def test_nothing_found():
    assert decide(POLICY, "ChatGPT", []) == "logged"



def test_every_mode():
    p = dict(POLICY)
    for mode, action in [("monitor", "logged"), ("warn", "warned"),
                         ("redact", "redacted"), ("block", "blocked")]:
        p["mode"] = mode
        assert decide(p, "ChatGPT", ["iban"]) == action
