"""T7a: masking text and rewriting request bodies (panopticon_agent/redact.py).

The tests follow the T7a card in docs/TASKS.md (with A70: JSON-escaped test dropped,
and the not-found test using \\u0034 so body_text decodes the card while the raw body
still hides it). All values are published test numbers or made up.
"""
import json

import pytest

from panopticon_agent.dlp import Match, scan
from panopticon_agent.extract.body import body_text, split_body
from panopticon_agent.proxy_addon import scan_pieces
from panopticon_agent.redact import RedactFailed, mask_text, redact_body, token


def test_token_names_category():
    assert token("credit_card") == "[REDACTED:credit_card]"


def test_mask_text_replaces_each_match():
    text = "card 4111111111111111 mail a@example.com"
    matches = scan(text)
    assert mask_text(text, matches) == "card [REDACTED:credit_card] mail [REDACTED:email]"


def test_mask_text_order_of_matches_does_not_matter():
    text = "card 4111111111111111 mail a@example.com"
    matches = scan(text)
    assert len(matches) == 2
    assert (
        mask_text(text, list(reversed(matches)))
        == "card [REDACTED:credit_card] mail [REDACTED:email]"
    )


def test_mask_text_without_matches_returns_text():
    text = "plain text without secrets"
    assert mask_text(text, []) == text


def test_mask_text_overlapping_matches_leave_nothing():
    text = "4111 1111 2222 333344445"
    assert len(text) == 24
    card = Match(category="credit_card", value="4111111122223333", start=0, end=19)
    afm = Match(category="afm", value="333344445", start=15, end=24)
    assert mask_text(text, [card, afm]) == "[REDACTED:credit_card]"
    assert mask_text(text, [afm, card]) == "[REDACTED:credit_card]"


def test_mask_text_match_outside_text_raises():
    text = "short text"
    bad_match = Match(
        category="credit_card",
        value="4111111111111111",
        start=0,
        end=len(text) + 1,
    )
    with pytest.raises(ValueError):
        mask_text(text, [bad_match])


def test_redact_body_json_value():
    body = '{"prompt": "pay 4111111111111111 now"}'
    text = body_text("application/json", body)
    matches = scan(text)
    result = redact_body(body, text, matches)
    assert json.loads(result)["prompt"] == "pay [REDACTED:credit_card] now"


def test_redact_body_every_occurrence():
    body = '{"first": "4111111111111111", "second": "4111111111111111"}'
    text = body_text("application/json", body)
    matches = scan(text)
    result = redact_body(body, text, matches)
    assert json.loads(result) == {
        "first": "[REDACTED:credit_card]",
        "second": "[REDACTED:credit_card]",
    }
    assert "4111" not in result


def test_redact_body_form_encoded_value():
    body = "q=card+4111+1111+1111+1111"
    text = body_text("application/x-www-form-urlencoded", body)
    matches = scan(text)
    assert redact_body(body, text, matches) == "q=card+[REDACTED:credit_card]"


def test_redact_body_value_not_found_raises():
    body = r'{"prompt": "4\u0031' + '1' * 14 + '"}'
    text = body_text("application/json", body)
    matches = scan(text)
    with pytest.raises(RedactFailed):
        redact_body(body, text, matches)


def test_redact_failed_message_has_no_value():
    body = r'{"prompt": "4\u0031' + '1' * 14 + '"}'
    text = body_text("application/json", body)
    matches = scan(text)
    with pytest.raises(RedactFailed) as exc_info:
        redact_body(body, text, matches)
    assert "4111" not in str(exc_info.value)
    assert "4111" not in repr(exc_info.value)


def test_redact_body_without_matches_unchanged():
    body = '{"prompt": "hello world"}'
    assert redact_body(body, "hello world", []) == body


def test_redact_separated_value():
    # T28/A114: an IBAN separated by \u00a0 (NO-BREAK SPACE) in JSON is replaced whole by one token
    iban = "GR16\u00a00110\u00a01250\u00a00000\u00a00001\u00a02300\u00a0695"
    body = json.dumps({"prompt": f"send {iban} now"}, ensure_ascii=False)
    text = body_text("application/json", body)
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "iban"
    result = redact_body(body, text, matches)
    assert json.loads(result)["prompt"] == "send [REDACTED:iban] now"
    assert "GR16" not in result


# --- T34: redaction digit boundaries (B54, A121) ----------------------------


def test_redact_does_not_cut_a_longer_number():
    # T34 / B54: redact_body replaces a digit value only where it is not glued to another digit.
    body = "4111111111111111 and 41111111111111112"
    matches = scan(body)
    assert len(matches) == 1
    assert redact_body(body, body, matches) == "[REDACTED:credit_card] and 41111111111111112"


def test_redact_glued_value_only_fails():
    # T34 / B54: if the matched digit value appears only glued to digits in the body, raise RedactFailed.
    text = "4111111111111111"
    matches = scan(text)
    assert len(matches) == 1
    for glued_body in ("41111111111111112", "9411111111111111"):
        with pytest.raises(RedactFailed):
            redact_body(glued_body, text, matches)


# --- T55 fix round ---


def test_redact_codename_whole_word_only():
    # T55 fix round / A145: redact_body replaces only whole-word codename hits with [CODENAME], leaving longer words and JSON keys untouched.
    body = json.dumps({"atlas_id": 1, "prompt": "Atlas and Atlassian"})
    text = body_text("application/json", body)
    matches = scan(text, keywords=["Atlas"])
    assert len(matches) == 1
    result = redact_body(body, text, matches)
    assert json.loads(result) == {"atlas_id": 1, "prompt": "[CODENAME] and Atlassian"}


def test_redact_multiword_across_fields():
    # T55 fix round: a multi-word codename split across two JSON fields does not false-match or raise RedactFailed.
    body = json.dumps({"first": "Project", "second": "Atlas"})
    fields, _ = split_body("application/json", body)
    matches = scan_pieces(fields, None, ["Project Atlas"])
    assert matches == []
    assert redact_body(body, "\n".join(fields), matches) == body
