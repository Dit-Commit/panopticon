"""T3: the event builder (panopticon_agent/events.py).

The tests follow the T3 card in docs/TASKS.md, one test per line of its test list.
Decisions they rely on (docs/DECISIONS.md): A11-A13, and the recommendations for
Q-8 (how a match is masked) and Q-9 (how the hash is computed).

All values here are published test numbers or made up. Nothing is real data.
"""
import hashlib
import hmac
import json
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# contract/ is not a Python package, so its folder goes on the path to import validate.py
sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

from panopticon_agent.dlp import Match  # noqa: E402
from panopticon_agent.events import (  # noqa: E402
    ai_access_event,
    content_hash,
    count_by_category,
    dlp_match_event,
    redacted_snippet,
)

VALIDATOR = validator_for("agent-event.schema.json")

# The example answer to "register": gives us an agent_id, a hash_key and a policy_version
REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text())
AGENT_ID = REGISTER["agent_id"]
HASH_KEY = REGISTER["hash_key"]
POLICY_VERSION = REGISTER["policy_version"]

# Visa's published test card, written the way a person types it
CARD_RAW = "4111 1111 1111 1111"
CARD_DIGITS = "4111111111111111"
CARD_MASKED = "**** **** **** 1111"

CARD_TEXT = "card 4111 1111 1111 1111 exp 09/28"
# The card sits at CARD_TEXT[5:24]; value is what the detector hands over (digits only)
CARD = Match(category="credit_card", value=CARD_DIGITS, start=5, end=24)

# Made up, only shaped like an IBAN (all zeros, so not a valid one)
IBAN = Match(category="iban", value="GR0000000000000000000000000", start=30, end=57)


def manual_hmac(key_hex: str, message: str) -> str:
    """The hash written out by hand, as Q-9 recommends: the key is the bytes decoded from hex."""
    return "hmac:" + hmac.new(bytes.fromhex(key_hex), message.encode(), hashlib.sha256).hexdigest()


def ai_access(**changes) -> dict:
    """An ai_access event for ChatGPT; a test passes only the arguments it wants different."""
    args = dict(agent_id=AGENT_ID, policy_version=POLICY_VERSION, ai_tool="ChatGPT",
                domain="chatgpt.com", action_taken="logged")
    args.update(changes)
    return ai_access_event(**args)


def dlp_match(**changes) -> dict:
    """A dlp_match event for one card sent to ChatGPT and blocked."""
    args = dict(agent_id=AGENT_ID, policy_version=POLICY_VERSION, hash_key=HASH_KEY,
                ai_tool="ChatGPT", domain="chatgpt.com", action_taken="blocked",
                text=CARD_TEXT, matches=[CARD])
    args.update(changes)
    return dlp_match_event(**args)


# --- count_by_category ---

def test_counts_group_by_category():
    second_card = Match(category="credit_card", value="5555555555554444", start=60, end=76)
    assert count_by_category([CARD, IBAN, second_card]) == [
        {"category": "credit_card", "count": 2},
        {"category": "iban", "count": 1},
    ]


# --- redacted_snippet ---

def test_snippet_masks_all_but_last_four():
    assert redacted_snippet(CARD_TEXT, [CARD]) == "card **** **** **** 1111 exp 09/28"


def test_snippet_masks_every_match():
    # Two test cards (Visa, Mastercard) with 10 characters between them
    text = "4111 1111 1111 1111 and also 5555 5555 5555 4444"
    matches = [
        Match(category="credit_card", value="4111111111111111", start=0, end=19),
        Match(category="credit_card", value="5555555555554444", start=29, end=48),
    ]
    assert redacted_snippet(text, matches) == "**** **** **** 1111 and also **** **** **** 4444"


def test_snippet_short_match_fully_masked():
    # 8 letters/digits: showing the last 4 would give away half of it
    text = "key AB12CD34 end"
    match = Match(category="api_key", value="AB12CD34", start=4, end=12)
    assert redacted_snippet(text, [match]) == "key ******** end"


def test_snippet_keeps_40_chars_each_side():
    before = "abcdefghij" * 20   # 200 characters
    after = "klmnopqrst" * 20    # 200 characters
    text = before + CARD_RAW + after
    match = Match(category="credit_card", value=CARD_DIGITS, start=200, end=200 + len(CARD_RAW))
    snippet = redacted_snippet(text, [match])
    assert len(snippet) == 40 + len(CARD_RAW) + 40
    assert snippet == before[-40:] + CARD_MASKED + after[:40]


def test_snippet_never_longer_than_160():
    value = "A" * 200
    text = "x" * 50 + value + "y" * 50
    match = Match(category="api_key", value=value, start=50, end=250)
    assert len(redacted_snippet(text, [match])) <= 160


def test_snippet_never_contains_raw_value():
    snippet = redacted_snippet(CARD_TEXT, [CARD])
    assert CARD_TEXT[CARD.start:CARD.end] not in snippet
    # Also not when someone strips the separators back out
    assert CARD.value not in snippet.replace(" ", "").replace("-", "")


# --- content_hash ---

def test_hash_has_contract_format():
    result = content_hash([CARD], HASH_KEY)
    assert result.startswith("hmac:")
    hex_part = result[len("hmac:"):]
    assert len(hex_part) == 64
    assert set(hex_part) <= set("0123456789abcdef")


def test_hash_equals_manual_hmac():
    assert content_hash([CARD], HASH_KEY) == manual_hmac(HASH_KEY, "4111111111111111")


def test_hash_joins_sorted_values_with_newline():
    b = Match(category="api_key", value="b", start=0, end=1)
    a = Match(category="api_key", value="a", start=2, end=3)
    assert content_hash([b, a], HASH_KEY) == manual_hmac(HASH_KEY, "a\nb")


def test_hash_ignores_match_order():
    assert content_hash([CARD, IBAN], HASH_KEY) == content_hash([IBAN, CARD], HASH_KEY)


def test_hash_changes_with_key():
    other_key = "00" * 32   # made up: 32 zero bytes as hex
    assert content_hash([CARD], HASH_KEY) != content_hash([CARD], other_key)


# --- ai_access_event ---

def test_ai_access_event_validates_against_contract():
    errors = [e.message for e in VALIDATOR.iter_errors(ai_access())]
    assert errors == []


def test_ai_access_event_has_empty_dlp_fields():
    event = ai_access()
    assert event["event_type"] == "ai_access"
    assert event["dlp_matches"] == []
    assert event["redacted_snippet"] is None
    assert event["content_hash"] is None


# --- dlp_match_event ---

def test_dlp_match_event_validates_against_contract():
    errors = [e.message for e in VALIDATOR.iter_errors(dlp_match())]
    assert errors == []


def test_dlp_match_event_has_counts_snippet_hash():
    event = dlp_match()
    assert event["dlp_matches"] == count_by_category([CARD])
    assert event["redacted_snippet"] == redacted_snippet(CARD_TEXT, [CARD])
    assert event["content_hash"] == content_hash([CARD], HASH_KEY)


def test_dlp_match_event_has_no_raw_text():
    sent = json.dumps(dlp_match())
    assert CARD_TEXT not in sent
    assert CARD_RAW not in sent
    assert CARD_DIGITS not in sent


# --- event_id and occurred_at (same code path for both event types; checked on ai_access) ---

def test_event_id_is_new_uuid_each_call():
    first = ai_access()["event_id"]
    second = ai_access()["event_id"]
    assert first != second
    for event_id in (first, second):
        # uuid.UUID raises on anything that is not a UUID; str() gives the lowercase dashed form
        assert str(uuid.UUID(event_id)) == event_id


def test_event_id_and_time_can_be_passed():
    event_id = "11111111-2222-4333-8444-555555555555"   # made up
    when = datetime(2026, 11, 16, 9, 41, 7, tzinfo=timezone.utc)
    event = ai_access(event_id=event_id, occurred_at=when)
    assert event["event_id"] == event_id
    assert event["occurred_at"] == "2026-11-16T09:41:07Z"


def test_occurred_at_is_utc_ending_in_z():
    athens = timezone(timedelta(hours=2))
    event = ai_access(occurred_at=datetime(2026, 11, 16, 12, 0, 0, tzinfo=athens))
    assert event["occurred_at"] == "2026-11-16T10:00:00Z"


def test_naive_time_raises():
    with pytest.raises(ValueError):
        ai_access(occurred_at=datetime(2026, 11, 16, 12, 0, 0))


# --- inputs the contract does not allow ---

def test_dlp_match_event_without_matches_raises():
    with pytest.raises(ValueError):
        dlp_match(matches=[])


def test_ai_access_event_rejects_redacted():
    with pytest.raises(ValueError):
        ai_access(action_taken="redacted")
