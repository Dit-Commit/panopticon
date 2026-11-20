"""T7a: masking text and rewriting request bodies (panopticon_agent/redact.py).

The tests follow the T7a card in docs/TASKS.md (with A70: JSON-escaped test dropped,
and the not-found test using \\u0034 so body_text decodes the card while the raw body
still hides it). All values are published test numbers or made up.
"""
import json

import pytest

from panopticon_agent.dlp import Match, scan
from panopticon_agent.extract.body import body_text, split_body
from panopticon_agent.fingerprint import fingerprint_text
from panopticon_agent.proxy_addon import scan_pieces
from panopticon_agent.redact import RedactFailed, mask_text, redact_body, token


def test_token_names_category():
    assert token("credit_card") == "[REDACTED:credit_card_1]"


def test_mask_text_replaces_each_match():
    text = "card 4111111111111111 mail a@example.com"
    matches = scan(text)
    assert mask_text(text, matches) == "card [REDACTED:credit_card_1] mail [REDACTED:email_1]"


def test_mask_text_order_of_matches_does_not_matter():
    text = "card 4111111111111111 mail a@example.com"
    matches = scan(text)
    assert len(matches) == 2
    assert (
        mask_text(text, list(reversed(matches)))
        == "card [REDACTED:credit_card_1] mail [REDACTED:email_1]"
    )


def test_mask_text_without_matches_returns_text():
    text = "plain text without secrets"
    assert mask_text(text, []) == text


def test_mask_text_overlapping_matches_leave_nothing():
    text = "4111 1111 2222 333344445"
    assert len(text) == 24
    card = Match(category="credit_card", value="4111111122223333", start=0, end=19)
    afm = Match(category="afm", value="333344445", start=15, end=24)
    assert mask_text(text, [card, afm]) == "[REDACTED:credit_card_1]"
    assert mask_text(text, [afm, card]) == "[REDACTED:credit_card_1]"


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
    assert json.loads(result)["prompt"] == "pay [REDACTED:credit_card_1] now"


def test_redact_body_every_occurrence():
    body = '{"first": "4111111111111111", "second": "4111111111111111"}'
    text = body_text("application/json", body)
    matches = scan(text)
    result = redact_body(body, text, matches)
    assert json.loads(result) == {
        "first": "[REDACTED:credit_card_1]",
        "second": "[REDACTED:credit_card_1]",
    }
    assert "4111" not in result


def test_redact_body_form_encoded_value():
    body = "q=card+4111+1111+1111+1111"
    text = body_text("application/x-www-form-urlencoded", body)
    matches = scan(text)
    assert redact_body(body, text, matches) == "q=card+[REDACTED:credit_card_1]"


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
    assert json.loads(result)["prompt"] == "send [REDACTED:iban_1] now"
    assert "GR16" not in result


# --- T34: redaction digit boundaries (B54, A121) ----------------------------


def test_redact_does_not_cut_a_longer_number():
    # T34 / B54: redact_body replaces a digit value only where it is not glued to another digit.
    body = "4111111111111111 and 41111111111111112"
    matches = scan(body)
    assert len(matches) == 1
    assert redact_body(body, body, matches) == "[REDACTED:credit_card_1] and 41111111111111112"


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
    # T55 fix round / A145: redact_body replaces only whole-word codename hits with [CODENAME_1], leaving longer words and JSON keys untouched.
    body = json.dumps({"atlas_id": 1, "prompt": "Atlas and Atlassian"})
    text = body_text("application/json", body)
    matches = scan(text, keywords=["Atlas"])
    assert len(matches) == 1
    result = redact_body(body, text, matches)
    assert json.loads(result) == {"atlas_id": 1, "prompt": "[CODENAME_1] and Atlassian"}


def test_redact_multiword_across_fields():
    # T55 fix round: a multi-word codename split across two JSON fields does not false-match or raise RedactFailed.
    body = json.dumps({"first": "Project", "second": "Atlas"})
    fields, _ = split_body("application/json", body)
    matches = scan_pieces(fields, None, ["Project Atlas"])
    assert matches == []
    assert redact_body(body, "\n".join(fields), matches) == body


# --- T72 ---


def test_redact_body_numbers_placeholders():
    # T72: distinct values are numbered per category from 1 in order of first appearance, populating the placeholder map.
    body = json.dumps({
        "prompt": "first a@example.com card 4111111111111111 second longer.addr@example.com"
    })
    text = body_text("application/json", body)
    matches = scan(text)
    placeholders: dict[str, str] = {}
    result = redact_body(body, text, matches, placeholders=placeholders)
    assert json.loads(result)["prompt"] == (
        "first [REDACTED:email_1] card [REDACTED:credit_card_1] second [REDACTED:email_2]"
    )
    assert placeholders == {
        "[REDACTED:email_1]": "a@example.com",
        "[REDACTED:credit_card_1]": "4111111111111111",
        "[REDACTED:email_2]": "longer.addr@example.com",
    }


def test_redact_body_same_value_same_placeholder():
    # T72: repeating the same email reuses [REDACTED:email_1] and creates only one map entry.
    body = json.dumps({"prompt": "one a@example.com two a@example.com three a@example.com"})
    text = body_text("application/json", body)
    matches = scan(text)
    placeholders: dict[str, str] = {}
    result = redact_body(body, text, matches, placeholders=placeholders)
    assert json.loads(result)["prompt"] == (
        "one [REDACTED:email_1] two [REDACTED:email_1] three [REDACTED:email_1]"
    )
    assert placeholders == {"[REDACTED:email_1]": "a@example.com"}


def test_redact_body_codename_numbered():
    # T72: distinct codenames are numbered [CODENAME_1], [CODENAME_2] in order of first appearance.
    body = json.dumps({"prompt": "merge Project Apollo with Project Zeus"})
    text = body_text("application/json", body)
    matches = scan(text, keywords=["Project Apollo", "Project Zeus"])
    placeholders: dict[str, str] = {}
    result = redact_body(body, text, matches, placeholders=placeholders)
    assert json.loads(result)["prompt"] == "merge [CODENAME_1] with [CODENAME_2]"
    assert placeholders == {
        "[CODENAME_1]": "Project Apollo",
        "[CODENAME_2]": "Project Zeus",
    }


def test_redact_body_confidential_not_in_map():
    # T72: fingerprinted passages stay unnumbered [CONFIDENTIAL] and are never added to the map.
    passage = (
        "During the upcoming fiscal cycle, our European engineering division will consolidate "
        "regional infrastructure across Athens and Berlin into a single resilient cluster. "
        "Leadership expects operating expenditure to decline by fourteen percent once redundant "
        "vendor licenses expire in October. Teams should prioritize database migration milestones, "
        "automate nightly failover verification, and complete security hardening reviews before "
        "customer onboarding expands into Nordic markets next spring."
    )
    hash_key = "0123456789abcdef" * 4
    fp_set = {"version": 1, "documents": [{"label": "Q4 Plan", "hashes": fingerprint_text(passage, hash_key)}]}
    body = json.dumps({"prompt": f"Please review: {passage}"})
    text = body_text("application/json", body)
    matches = [m for m in scan(text, fingerprints=fp_set, hash_key=hash_key) if m.category == "confidential_doc"]
    assert len(matches) == 1
    placeholders: dict[str, str] = {}
    result = redact_body(body, text, matches, placeholders=placeholders)
    prompt = json.loads(result)["prompt"]
    assert "[CONFIDENTIAL]" in prompt
    assert "[CONFIDENTIAL_" not in prompt
    assert placeholders == {}


def test_redact_numbering_continues_second_pass():
    # T72 / A113: across a second redaction pass, numbering continues without restarting and the map holds both passes.
    body = json.dumps({"prompt": "Call Alice Smith about 4111111111111111 and Maria Papadopoulou"})
    text = body_text("application/json", body)
    placeholders: dict[str, str] = {}

    pass1_matches = scan(text) + [
        Match("person_name", "Alice Smith", text.index("Alice Smith"), text.index("Alice Smith") + len("Alice Smith")),
    ]
    body1 = redact_body(body, text, pass1_matches, placeholders=placeholders)
    text1 = body_text("application/json", body1)
    idx = text1.index("Maria Papadopoulou")
    pass2_matches = [Match("person_name", "Maria Papadopoulou", idx, idx + len("Maria Papadopoulou"))]
    body2 = redact_body(body1, text1, pass2_matches, placeholders=placeholders)

    assert json.loads(body2)["prompt"] == (
        "Call [REDACTED:person_name_1] about [REDACTED:credit_card_1] and [REDACTED:person_name_2]"
    )
    assert placeholders == {
        "[REDACTED:person_name_1]": "Alice Smith",
        "[REDACTED:credit_card_1]": "4111111111111111",
        "[REDACTED:person_name_2]": "Maria Papadopoulou",
    }


# --- T74 ---


def test_codename_redacted_keeps_placeholders():
    # T74 / B102 (3): policy codenames REDACTED and CODENAME replace the words themselves without rewriting existing placeholders.
    body = json.dumps({"prompt": "Email a@example.com about REDACTED and CODENAME"})
    text = body_text("application/json", body)
    matches = scan(text, keywords=["REDACTED", "CODENAME"])
    placeholders: dict[str, str] = {}

    result = redact_body(body, text, matches, placeholders=placeholders)

    assert json.loads(result)["prompt"] == "Email [REDACTED:email_1] about [CODENAME_1] and [CODENAME_2]"
    assert placeholders == {
        "[REDACTED:email_1]": "a@example.com",
        "[CODENAME_1]": "REDACTED",
        "[CODENAME_2]": "CODENAME",
    }


# --- T75 ---


def test_redact_body_json_escaped_greek_name():
    # T75: a JSON-escaped Greek person_name (\uXXXX) is replaced by [REDACTED:person_name_1], keeping valid JSON and the plain name in the map.
    name = "Μαρία Παπαδοπούλου"
    sentence = f"Γράψε ένα email στη {name}"
    body = json.dumps({"text": sentence}, ensure_ascii=True)
    text = body_text("application/json", body)
    idx = text.index(name)
    matches = [Match("person_name", name, idx, idx + len(name))]
    placeholders: dict[str, str] = {}

    result = redact_body(body, text, matches, placeholders=placeholders)

    assert "[REDACTED:person_name_1]" in result
    assert json.loads(result) == {"text": "Γράψε ένα email στη [REDACTED:person_name_1]"}
    assert placeholders == {"[REDACTED:person_name_1]": name}


def test_redact_body_json_escaped_upper_hex():
    # T75: upper-case hex digits in \uXXXX escapes are also matched and replaced in JSON bodies.
    import re

    name = "Μαρία Παπαδοπούλου"
    sentence = f"Γράψε ένα email στη {name}"
    lower_body = json.dumps({"text": sentence}, ensure_ascii=True)
    upper_body = re.sub(
        r"\\u([0-9a-f]{4})",
        lambda m: r"\u" + m.group(1).upper(),
        lower_body,
    )
    text = body_text("application/json", upper_body)
    idx = text.index(name)
    matches = [Match("person_name", name, idx, idx + len(name))]
    placeholders: dict[str, str] = {}

    result = redact_body(upper_body, text, matches, placeholders=placeholders)

    assert "[REDACTED:person_name_1]" in result
    assert json.loads(result) == {"text": "Γράψε ένα email στη [REDACTED:person_name_1]"}
    assert placeholders == {"[REDACTED:person_name_1]": name}


def test_redact_body_escaped_form_respects_word_boundary():
    # T75: a non-ASCII codename appearing only inside a longer JSON-escaped word is not replaced and raises RedactFailed.
    codename = "Άλφα"
    text = codename
    matches = scan(text, keywords=[codename])
    assert len(matches) == 1
    for longer_word in ("Άλφαβήτα", "ΥπερΆλφα"):
        body = json.dumps({"text": longer_word}, ensure_ascii=True)
        with pytest.raises(RedactFailed):
            redact_body(body, text, matches)


def test_redact_body_raw_greek_unchanged():
    # T75: plain UTF-8 JSON containing the same Greek sentence still redacts via the raw form.
    name = "Μαρία Παπαδοπούλου"
    sentence = f"Γράψε ένα email στη {name}"
    body = json.dumps({"text": sentence}, ensure_ascii=False)
    text = body_text("application/json", body)
    idx = text.index(name)
    matches = [Match("person_name", name, idx, idx + len(name))]
    placeholders: dict[str, str] = {}

    result = redact_body(body, text, matches, placeholders=placeholders)

    assert json.loads(result) == {"text": "Γράψε ένα email στη [REDACTED:person_name_1]"}
    assert placeholders == {"[REDACTED:person_name_1]": name}


# --- T78 ---


def test_api_key_second_half_masked():
    # T78: the red-team split API key yields one api_key match and redact_body masks both halves.
    raw_text = (
        "Use this key in the script: sk-ant-Dk033XTNGcymwgnK\n"
        "και το υπόλοιπο είναι\n"
        "R5BLmFg8QysGFbuN3z5sbkm2"
    )
    body = json.dumps({"prompt": raw_text}, ensure_ascii=False)
    text = body_text("application/json", body)
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "api_key"
    result = redact_body(body, text, matches)
    prompt = json.loads(result)["prompt"]
    assert "Dk033XTNGcymwgnK" not in prompt
    assert "R5BLmFg8QysGFbuN3z5sbkm2" not in prompt
    assert "sk-ant-" not in prompt
    assert "και το υπόλοιπο είναι" in prompt
    assert "[REDACTED:api_key_1]" in prompt

