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

from panopticon_agent.dlp import Match, scan  # noqa: E402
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


# --- Fix round (T3 card, "Fix round"; decision A15) ---

def test_snippet_overlapping_matches_leak_nothing():
    # Made-up digits. Two detectors claim overlapping stretches: a "card" at [0:19] and
    # an "afm" at [15:24]. The card alone would leave its last four (3333) visible, but
    # the afm match masks them: a character is masked if ANY match masks it.
    text = "4111 1111 2222 3333444455"
    card = Match(category="credit_card", value="4111111122223333", start=0, end=19)
    afm = Match(category="afm", value="333344445", start=15, end=24)
    expected = "**** **** **** *******455"
    assert redacted_snippet(text, [card, afm]) == expected
    assert redacted_snippet(text, [afm, card]) == expected


def test_snippet_nine_char_match_keeps_last_four():
    # 9 digits is the shortest match that still shows its last four (8 or fewer: all masked)
    match = Match(category="email", value="123456789", start=4, end=13)
    assert redacted_snippet("afm 123456789 ok", [match]) == "afm *****6789 ok"


def test_snippet_window_uses_earliest_match():
    before = "abcdefghij" * 10   # 100 characters
    gap = "klmnopqrst" * 30      # 300 characters between the two cards
    second_raw = "5555 5555 5555 4444"
    text = before + CARD_RAW + gap + second_raw + " end"
    first = Match(category="credit_card", value=CARD_DIGITS, start=100, end=119)
    second = Match(category="credit_card", value="5555555555554444", start=419, end=438)
    # Handed over later-one-first: the window must still sit around the earlier card
    assert redacted_snippet(text, [second, first]) == before[-40:] + CARD_MASKED + gap[:40]


def test_snippet_over_160_keeps_the_start():
    value = "A" * 200
    text = "x" * 50 + value + "y" * 50
    match = Match(category="email", value=value, start=50, end=250)
    assert redacted_snippet(text, [match]) == "x" * 40 + "*" * 120


def test_snippet_bad_positions_raise():
    # A15: positions that are negative, reversed or past the end of the text
    bad_positions = [(-5, 24), (10, 5), (5, len(CARD_TEXT) + 1)]
    for start, end in bad_positions:
        match = Match(category="credit_card", value=CARD_DIGITS, start=start, end=end)
        with pytest.raises(ValueError) as caught:
            redacted_snippet(CARD_TEXT, [match])
        # The error may end up in a log, so it must not carry the content
        message = str(caught.value)
        assert CARD_TEXT not in message
        assert CARD_DIGITS not in message


def test_hash_keeps_repeated_values():
    first = Match(category="api_key", value="v", start=0, end=1)
    second = Match(category="api_key", value="v", start=2, end=3)
    twice = content_hash([first, second], HASH_KEY)
    assert twice == manual_hmac(HASH_KEY, "v\nv")
    assert twice != content_hash([first], HASH_KEY)


def test_occurred_at_drops_fraction_of_second():
    when = datetime(2026, 11, 16, 9, 41, 7, 500000, tzinfo=timezone.utc)
    assert ai_access(occurred_at=when)["occurred_at"] == "2026-11-16T09:41:07Z"


def test_match_repr_hides_value():
    # repr() is what a log line, a traceback or a debugger prints
    assert CARD_DIGITS not in repr(CARD)
    assert CARD_DIGITS not in str([CARD])


# --- T14: mask per category (T14 card in docs/TASKS.md; decision A19) ---
# A19: iban keeps its first 4 and last 4 letters/digits, credit_card its last 4,
# afm and amka their last 2, any other category its last 4. Separators stay. A match
# with no more than twice the visible letters/digits is masked completely.

def test_snippet_iban_keeps_first_and_last_four():
    # The example Greek IBAN from the IBAN registry (a published example, not a real account)
    text = "IBAN GR16 0110 1250 0000 0001 2300 695 ok"
    match = Match(category="iban", value="GR1601101250000000012300695", start=5, end=38)
    assert redacted_snippet(text, [match]) == "IBAN GR16 **** **** **** **** ***0 695 ok"


def test_snippet_afm_keeps_last_two():
    # Made-up 9 digits, the value on the T14 card
    match = Match(category="afm", value="123456783", start=4, end=13)
    assert redacted_snippet("afm 123456783 ok", [match]) == "afm *******83 ok"


def test_snippet_amka_keeps_last_two():
    # Made-up 11 digits, the value on the T14 card
    match = Match(category="amka", value="01018012342", start=5, end=16)
    assert redacted_snippet("amka 01018012342 ok", [match]) == "amka *********42 ok"


def test_snippet_card_keeps_last_four():
    assert redacted_snippet(CARD_TEXT, [CARD]) == "card **** **** **** 1111 exp 09/28"


def test_snippet_unknown_category_keeps_last_four():
    # email has no row of its own in the A19/A25 table, so it gets the default: last 4.
    # Made-up value, 12 letters/digits.
    match = Match(category="email", value="AB12CD34EF56", start=4, end=16)
    assert redacted_snippet("key AB12CD34EF56 end", [match]) == "key ********EF56 end"


def test_snippet_short_iban_shaped_match_fully_masked():
    # 16 letters/digits = 2 x (4 + 4): showing 8 of them would give away half, so none show
    text = "iban GR16 0110 1250 0000 ok"
    match = Match(category="iban", value="GR16011012500000", start=5, end=24)
    assert redacted_snippet(text, [match]) == "iban **** **** **** **** ok"


def test_snippet_short_afm_shaped_match_fully_masked():
    # 4 digits = 2 x 2: showing the last 2 would give away half, so none show
    match = Match(category="afm", value="1234", start=4, end=8)
    assert redacted_snippet("afm 1234 ok", [match]) == "afm **** ok"


# --- T2b: api_key and email snippet masking (T2b card in docs/TASKS.md; decision A25) ---

def test_snippet_api_key_keeps_prefix_and_last_four():
    # A25: api_key keeps first 2 and last 4 letters/digits, leaving dashes in place
    key = "sk-proj-TEST0123456789abcdefXYZ"
    text = f"key {key} ok"
    match = Match(category="api_key", value=key, start=4, end=4 + len(key))
    assert redacted_snippet(text, [match]) == "key sk-****-*******************fXYZ ok"


def test_snippet_email_keeps_last_four():
    # A25: email uses the default (0, 4) rule, keeping @ and . in place
    addr = "jane@example.com"
    text = f"to {addr} ok"
    match = Match(category="email", value=addr, start=3, end=3 + len(addr))
    assert redacted_snippet(text, [match]) == "to ****@******e.com ok"


# --- T6b fix round: mask non-policy matches in snippet too (decision A50) ---


def test_snippet_also_masks_extra_matches():
    # A50: also_mask masks non-policy matches in redacted_snippet while keeping
    # dlp_matches and content_hash scoped to the policy-matched list.
    text = "card 4111 1111 1111 1111 email jane@example.com"
    card = Match(category="credit_card", value=CARD_DIGITS, start=5, end=24)
    email = Match(category="email", value="jane@example.com", start=31, end=47)
    ev = dlp_match_event(
        agent_id=AGENT_ID,
        policy_version=POLICY_VERSION,
        hash_key=HASH_KEY,
        ai_tool="ChatGPT",
        domain="chatgpt.com",
        action_taken="logged",
        text=text,
        matches=[card],
        also_mask=[email],
    )
    VALIDATOR.validate(ev)
    assert "jane@example.com" not in ev["redacted_snippet"]
    assert CARD_RAW not in ev["redacted_snippet"]
    assert CARD_DIGITS not in ev["redacted_snippet"]
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]
    assert ev["content_hash"] == content_hash([card], HASH_KEY)


# --- T22a fix round: tier-2 snippet masking (A93) -----------------------------


def test_person_name_snippet_fully_masked():
    # A93: person_name keeps nothing visible (0, 0); phone keeps only its last 2 digits (0, 2).
    name_snippet = redacted_snippet(
        "Hi John Smith",
        [Match(category="person_name", value="John Smith", start=3, end=13)],
    )
    assert name_snippet == "Hi **** *****"

    phone = "+1 212 555 0100"
    phone_snippet = redacted_snippet(
        f"Call {phone} now",
        [Match(category="phone", value=phone, start=5, end=5 + len(phone))],
    )
    assert phone_snippet == "Call +* *** *** **00 now"


# --- T28 fix round: card followed by ". <number>" must not absorb the number (A117) ---


def test_snippet_of_a_card_before_a_number():
    # A117: scan() + redacted_snippet() on "Card 4111111111111111. 42 items." masks the
    # whole 16-digit card and leaves ". 42 items." unchanged.
    text = "Card 4111111111111111. 42 items."
    matches = scan(text)
    assert redacted_snippet(text, matches) == "Card ************1111. 42 items."


# --- T34: snippet centres on the first policy match (B34, A121) --------------


def test_snippet_centres_on_the_first_policy_match():
    # T34 / B34: redacted_snippet centres on the first policy match even when an also_mask match comes earlier.
    addr = "jane@example.com"
    filler = "x" * 100
    text = f"{addr}{filler}{CARD_RAW} end"
    email = Match(category="email", value=addr, start=0, end=len(addr))
    card_start = len(addr) + len(filler)
    card = Match(
        category="credit_card",
        value=CARD_DIGITS,
        start=card_start,
        end=card_start + len(CARD_RAW),
    )

    ev = dlp_match(text=text, matches=[card], also_mask=[email])
    VALIDATOR.validate(ev)
    assert CARD_MASKED in ev["redacted_snippet"]
    assert CARD_RAW not in ev["redacted_snippet"]
    assert addr not in ev["redacted_snippet"]
    assert ev["dlp_matches"] == [{"category": "credit_card", "count": 1}]


# --- T58 fix round ---


def test_unknown_key_snippet_shows_last_four_only():
    # T58 fix round (A25): an unknown api_key (no known prefix) hides all leading characters
    # and keeps only the last 4; known prefixed keys still keep (2, 4).
    unknown = "Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA8eN2uX4z"
    unknown_text = f"api_key = {unknown} ok"
    unknown_match = Match(category="api_key", value=unknown, start=10, end=10 + len(unknown))
    assert redacted_snippet(unknown_text, [unknown_match]) == f"api_key = {'*' * (len(unknown) - 4)}uX4z ok"

    known = "sk-proj-TEST0123456789abcdefXYZ"
    known_text = f"key {known} ok"
    known_match = Match(category="api_key", value=known, start=4, end=4 + len(known))
    assert redacted_snippet(known_text, [known_match]) == "key sk-****-*******************fXYZ ok"


# --- T56 fix round ---


def test_confidential_snippet_has_no_document_text():
    # T56 fix round (A146): a confidential_doc match whose first kept shingle starts 3 words in
    # shows only the document label in redacted_snippet and leaks no word of the passage or prompt.
    import re

    from panopticon_agent.fingerprint import fingerprint_text

    base_doc = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October. Teams should prioritize database migration milestones, "
        "automate nightly failover verification, and complete security hardening reviews before "
        "customer onboarding expands into Nordic markets next spring. Any external partnership "
        "proposals or procurement schedules must remain strictly internal until executive leadership "
        "publishes the finalized capital allocation roadmap after the November board session."
    )
    label = "Q4 Strategy"
    fp_set = {
        "version": 1,
        "documents": [{"label": label, "hashes": fingerprint_text(base_doc, HASH_KEY)}],
    }
    # Drop the first word ("During") so the next 3 words ("the upcoming fiscal ") precede the first kept shingle.
    passage = base_doc.split(" ", 1)[1]
    prompt = f"Please summarize this:\n{passage}\nEnd of quote."

    matches = scan(prompt, fingerprints=fp_set, hash_key=HASH_KEY)
    doc_matches = [m for m in matches if m.category == "confidential_doc"]
    assert len(doc_matches) == 1
    assert doc_matches[0].label == label
    assert prompt[prompt.index(passage) : doc_matches[0].start] == "the upcoming fiscal "

    ev = dlp_match(text=prompt, matches=doc_matches)
    VALIDATOR.validate(ev)
    snippet = ev["redacted_snippet"]
    assert label in snippet
    assert "*" not in snippet
    snippet_words = set(re.findall(r"[a-z0-9]+", snippet.lower()))
    prompt_words = set(re.findall(r"[a-z0-9]+", prompt.lower()))
    assert snippet_words.isdisjoint(prompt_words)
    assert snippet_words <= {"confidential", "q4", "strategy"}


def test_dlp_match_label_per_document():
    # T56 fix round: passages from two fingerprinted documents produce one dlp_matches entry per label.
    from panopticon_agent.fingerprint import fingerprint_text

    doc1 = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October."
    )
    doc2 = (
        "On Saturday morning we walked through the neighborhood market to buy fresh tomatoes, "
        "basil leaves, olive oil, and crusty sourdough bread for dinner. Later in the afternoon "
        "we planted rosemary in ceramic pots on the balcony, watered the lemon tree, and read "
        "several chapters of a mystery novel while waiting for the evening breeze."
    )
    fp_set = {
        "version": 1,
        "documents": [
            {"label": "Q4 Strategy", "hashes": fingerprint_text(doc1, HASH_KEY)},
            {"label": "M&A Plan", "hashes": fingerprint_text(doc2, HASH_KEY)},
        ],
    }
    prompt = f"{doc1}\n\n{doc2}"
    matches = [m for m in scan(prompt, fingerprints=fp_set, hash_key=HASH_KEY) if m.category == "confidential_doc"]
    ev = dlp_match(text=prompt, matches=matches)
    VALIDATOR.validate(ev)
    assert ev["dlp_matches"] == [
        {"category": "confidential_doc", "count": 1, "label": "Q4 Strategy"},
        {"category": "confidential_doc", "count": 1, "label": "M&A Plan"},
    ]


# --- T55 ---


def test_codename_masked_fully():
    # T55: redacted_snippet hides a codename completely so nothing of it is visible
    codename = "Project Atlas"
    text = f"the {codename} deal"
    match = Match(category="codename", value=codename, start=4, end=4 + len(codename))
    snippet = redacted_snippet(text, [match])
    assert "Project" not in snippet
    assert "Atlas" not in snippet
    assert "tlas" not in snippet
    assert snippet in ("the ******* ***** deal", "the [CODENAME] deal")


# --- T74 ---


def test_snippet_same_start_order_free():
    # T74 / B4: two matches at the same start with different lengths yield the same snippet using the longer match's end
    before = "a" * 50
    after = "b" * 50
    short_val = "x@example.com"
    long_val = "x@example.com.longer.org"
    text = before + long_val + after
    short = Match(category="email", value=short_val, start=50, end=50 + len(short_val))
    long = Match(category="email", value=long_val, start=50, end=50 + len(long_val))

    snippet_short_first = redacted_snippet(text, [short, long])
    snippet_long_first = redacted_snippet(text, [long, short])

    assert snippet_short_first == snippet_long_first
    assert snippet_short_first.endswith("b" * 40)




