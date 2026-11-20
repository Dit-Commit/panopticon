"""T2a: scan() and drop_overlaps() (panopticon_agent/dlp/__init__.py).

The tests follow the T2a card in docs/TASKS.md. scan(text) runs every checksum
detector (credit_card, iban, afm, amka) and returns Match records with no overlaps
(A17: the longer match stays; on a tie, the one that starts first).

Match.value is the normalised value (digits only; IBAN in capitals without spaces).
start/end point at the raw text, separators included.

Test values: Visa's published test card, the Greek example from the IBAN registry,
and a made-up AFM and AMKA that pass their checks. Nothing is real data.
"""
import base64
import json
import os
import random
import re
import time
import urllib.parse
from pathlib import Path

import pytest

from panopticon_agent.dlp import Match, drop_overlaps, find_cards, scan
from panopticon_agent.events import count_by_category, redacted_snippet
from panopticon_agent.redact import mask_text

from ._scan_reference import scan as _scan_before_t38

CARD_TEXT = "card 4111 1111 1111 1111 exp 09/28"
CARD_RAW = "4111 1111 1111 1111"
CARD_DIGITS = "4111111111111111"

IBAN_RAW = "GR16 0110 1250 0000 0001 2300 695"   # as people write it
IBAN_VALUE = "GR1601101250000000012300695"       # as the detector normalises it

AFM = "123456783"      # made up; passes the AFM check
AMKA = "01018012342"   # made up; 01/01/80 and passes Luhn


def spans(matches: list[Match]) -> list[tuple[int, int]]:
    """The (start, end) of each match, to compare positions without the rest."""
    return [(m.start, m.end) for m in matches]


# --- scan: one detector at a time ---

def test_scan_finds_card():
    assert scan(CARD_TEXT) == [Match("credit_card", CARD_DIGITS, 5, 24)]


def test_scan_finds_iban_with_spaces():
    text = "IBAN GR16 0110 1250 0000 0001 2300 695 thanks"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "iban"
    assert matches[0].value == IBAN_VALUE
    assert text[matches[0].start:matches[0].end] == IBAN_RAW


def test_scan_finds_iban_without_spaces():
    matches = scan("IBAN GR1601101250000000012300695 thanks")
    assert matches == [Match("iban", IBAN_VALUE, 5, 32)]


def test_scan_finds_iban_before_capital_word():
    # "OK" is capital letters, so it looks like one more group of the IBAN.
    # With it the checksum fails; the detector must drop it and try again.
    text = "GR16 0110 1250 0000 0001 2300 695 OK"
    matches = scan(text)
    assert [m.category for m in matches] == ["iban"]
    assert text[matches[0].start:matches[0].end] == IBAN_RAW   # ends at 695, before " OK"


def test_scan_finds_afm():
    matches = scan("ΑΦΜ 123456783")
    assert [m.category for m in matches] == ["afm"]
    assert matches[0].value == AFM


def test_scan_finds_amka():
    matches = scan("ΑΜΚΑ 01018012342")
    assert matches == [Match("amka", AMKA, 5, 16)]


# --- scan: what it must not find ---

def test_scan_ignores_lookalikes():
    # 9 digits with a wrong AFM check digit, a 10-digit phone number,
    # and 16 digits that fail Luhn
    assert scan("order 123456789, tel 6912345678, ref 4111111111111112") == []


def test_scan_number_glued_to_digits_is_not_afm():
    # The first 9 digits are the valid AFM, but they are part of a 12-digit number
    matches = scan("ref 123456783000")
    assert [m for m in matches if m.category == "afm"] == []


# --- scan: several matches ---

def test_scan_returns_matches_in_text_order():
    text = "ΑΜΚΑ 01018012342, card 4111 1111 1111 1111, IBAN GR16 0110 1250 0000 0001 2300 695"
    matches = scan(text)
    assert [m.category for m in matches] == ["amka", "credit_card", "iban"]
    starts = [m.start for m in matches]
    assert starts == sorted(starts)


def test_scan_iban_is_not_also_a_card():
    # An IBAN is mostly digits; they must not be reported a second time as a card
    matches = scan(IBAN_RAW)
    assert [m.category for m in matches] == ["iban"]


def test_scan_empty_text():
    assert scan("") == []


# --- drop_overlaps (A27). The values are placeholders; only the positions matter. ---

def test_drop_overlaps_partial_overlap_keeps_both():
    long = Match("credit_card", "x", 0, 19)   # 19 characters
    short = Match("afm", "y", 15, 24)         # 9 characters, partly overlaps the end of the long one
    # A27: neither lies wholly inside the other, so both are kept, sorted by start
    assert drop_overlaps([short, long]) == [long, short]


def test_drop_overlaps_same_length_partial_keeps_both():
    earlier = Match("afm", "x", 0, 9)    # 9 characters
    later = Match("afm", "y", 5, 14)     # 9 characters, partly overlaps the first
    assert drop_overlaps([later, earlier]) == [earlier, later]


def test_drop_overlaps_keeps_separate_matches():
    # end is one past the last character, so (0, 5) and (5, 10) touch but share nothing
    first = Match("afm", "x", 0, 5)
    second = Match("afm", "y", 5, 10)
    assert spans(drop_overlaps([second, first])) == [(0, 5), (5, 10)]


# --- the old function the proxy still uses ---

def test_find_cards_unchanged():
    assert find_cards(CARD_TEXT) == [CARD_DIGITS]


# --- Fix round for T2a (T2a card, "Fix round for T2a"): the new IBAN candidate rule ---
# A candidate may start wherever 2 letters + 2 digits begin (capitals or lowercase) and
# the character before is not a letter or digit. Single spaces or dashes may sit between
# the characters. A start that fails must not hide an IBAN that comes after it.

DE_IBAN_RAW = "DE89 3704 0044 0532 0130 00"   # the German example from the IBAN registry
DE_IBAN_VALUE = "DE89370400440532013000"


def test_scan_finds_two_ibans_in_a_row():
    # Only a space between them, so the second looks like more groups of the first
    text = IBAN_RAW + " " + DE_IBAN_RAW
    matches = scan(text)
    assert matches == [
        Match("iban", IBAN_VALUE, 0, 33),
        Match("iban", DE_IBAN_VALUE, 34, 61),
    ]


def test_scan_finds_iban_after_code_like_token():
    # "FY26" is 2 letters + 2 digits, so it looks like the start of an IBAN.
    # It fails the checksum, and that must not swallow the real IBAN behind it.
    text = "FY26 GR16 0110 1250 0000 0001 2300 695"
    matches = scan(text)
    assert matches == [Match("iban", IBAN_VALUE, 5, 38)]


def test_scan_finds_lowercase_iban():
    matches = scan("gr16 0110 1250 0000 0001 2300 695")
    assert matches == [Match("iban", IBAN_VALUE, 0, 33)]   # the value is always in capitals


def test_scan_finds_iban_with_dashes():
    matches = scan("GR16-0110-1250-0000-0001-2300-695")
    assert matches == [Match("iban", IBAN_VALUE, 0, 33)]


def test_scan_long_capital_text_is_fast():
    # 1500 IBAN-like starts ("GR12"), each followed by 30 single capital letters: about
    # 97,500 characters. Nothing in it is an IBAN; the point is that looking must not
    # take long (the proxy holds the request while it scans). The first version of the
    # detector retried at every space and needed about 12 seconds for this text.
    text = ("GR12 " + "C " * 30) * 1500
    started = time.perf_counter()
    matches = scan(text)
    seconds = time.perf_counter() - started
    assert matches == []
    assert seconds < 1


def test_scan_afm_inside_iban_is_reported_once():
    # Made up: 22 letters/digits (the UK length) that pass mod-97, with the valid AFM
    # 123456783 inside. Both detectors fire; A17 keeps the longer one, the IBAN.
    matches = scan("GB77 WEST 123456783 ABCDE")
    assert matches == [Match("iban", "GB77WEST123456783ABCDE", 0, 25)]


# --- Second fix round for T2a (decision A20) ---
# An IBAN counts only for a country in the IBAN_LENGTHS table and at exactly that
# country's length. The detector makes one try per starting place: no retries at
# other lengths.

def test_scan_reference_number_before_iban():
    # "WN45 6233 3780" looks like the start of an IBAN, but WN is no country.
    # It must be skipped, and the match must be the real IBAN, not a stretch before it.
    text = "WN45 6233 3780 GR16 0110 1250 0000 0001 2300 695"
    assert scan(text) == [Match("iban", IBAN_VALUE, 15, len(text))]


def test_scan_ignores_iban_lookalikes():
    # All made up: a report title after a code like FY26, a UUID, and a dashed id
    assert scan("FY26 REPORT ON SALES AND MARKETING COSTS") == []
    assert scan("4da60990-bd0d-8cfe-ee59-b397cd751e08") == []
    assert scan("AB12-3456-7890-1234-5678") == []


def test_scan_finds_norwegian_iban():
    # Norway has the shortest IBAN, 15 characters (the example from the IBAN registry)
    assert scan("NO93 8601 1117 947 thanks") == [Match("iban", "NO9386011117947", 0, 18)]


def test_scan_iban_glued_to_letters_is_not_found():
    # Known gap (backlog B9): the character right after an IBAN must not be a letter
    # or digit, so an IBAN with a word stuck to it is missed. This test records that.
    assert scan("GR1601101250000000012300695OK") == []


# --- T2b: api_key and email detectors (T2b card in docs/TASKS.md; decisions A18, A22-A24) ---

def test_scan_finds_openai_key():
    # OpenAI sk- key: 20+ chars of [A-Za-z0-9_-] after sk- with at least one digit (A22)
    key = "sk-proj-TEST0123456789abcdefXYZ"
    text = f"export OPENAI_KEY={key}"
    assert scan(text) == [Match("api_key", key, 18, len(text))]


def test_scan_finds_anthropic_key():
    # Anthropic sk-ant- key: covered by the sk- rule, span covers only the key
    key = "sk-ant-api03-TEST0000example0000KEY0000"
    text = f"key: {key} ok"
    assert scan(text) == [Match("api_key", key, 5, 5 + len(key))]


def test_scan_finds_aws_key_id():
    # AWS access key id: AKIA followed by 16 uppercase letters/digits (AWS example key)
    assert scan("aws AKIAIOSFODNN7EXAMPLE done") == [
        Match("api_key", "AKIAIOSFODNN7EXAMPLE", 4, 24)
    ]


def test_scan_finds_github_classic_token():
    # GitHub classic token: ghp_ followed by 36 ASCII letters/digits
    key = "ghp_TESTONLY" + "0" * 28
    text = f"token {key} here"
    assert scan(text) == [Match("api_key", key, 6, 6 + len(key))]


def test_scan_finds_github_fine_grained_token():
    # GitHub fine-grained PAT: github_pat_ followed by 20+ of [A-Za-z0-9_]
    key = "github_pat_TESTONLY_" + "0" * 21
    assert scan(key) == [Match("api_key", key, 0, len(key))]


def test_scan_finds_slack_token():
    # Slack token: xox[bap]- followed by 20+ of [A-Za-z0-9-]
    key = "xoxb-0000000000-TESTONLYexample"
    assert scan(key) == [Match("api_key", key, 0, len(key))]


def test_scan_finds_google_api_key():
    # Google API key: AIza followed by 35 of [A-Za-z0-9_-]
    key = "AIzaTESTONLY" + "0" * 27
    assert scan(key) == [Match("api_key", key, 0, len(key))]


def test_scan_ignores_sk_words():
    # A22: sk- without a digit, too short, or glued to a word/dash before sk- is ignored
    assert scan("sk-learn-pipeline-tutorial-notes") == []
    assert scan("use sk-learn") == []
    assert scan("task-0123456789abcdefghij") == []
    assert scan("risk-free-0123456789abcdefghij") == []


def test_scan_ignores_wrong_length_fixed_keys():
    # Fixed-length prefixes (AKIA = 4+16 uppercase, ghp_ = 4+36) reject wrong length or case
    assert scan("AKIATEST" + "0" * 11) == []
    assert scan("AKIATEST" + "0" * 13) == []
    assert scan("ghp_TESTONLY" + "0" * 27) == []
    assert scan("AKIATEST" + "0" * 11 + "a") == []


def test_scan_card_inside_key_is_reported_once():
    # A17: a valid card number inside an sk- key overlaps the key, and the longer key wins
    key = "sk-TEST4111111111111111abcdef"
    assert scan(key) == [Match("api_key", key, 0, len(key))]


def test_scan_finds_email():
    # Standard email address: value and span cover the address
    text = "write to jane.doe@example.com today"
    matches = scan(text)
    assert matches == [Match("email", "jane.doe@example.com", 9, 29)]
    assert text[matches[0].start:matches[0].end] == "jane.doe@example.com"


def test_scan_email_value_is_lowercase():
    # A24: Match.value is lowercase while start/end cover the mixed-case raw text
    text = "Jane.Doe@Example.COM"
    matches = scan(text)
    assert matches == [Match("email", "jane.doe@example.com", 0, len(text))]
    assert text[matches[0].start:matches[0].end] == text


def test_scan_email_without_final_dot():
    # A sentence-ending period after the TLD is not part of the email match
    text = "mail jane@example.org."
    matches = scan(text)
    assert matches == [Match("email", "jane@example.org", 5, 21)]
    assert text[matches[0].start:matches[0].end] == "jane@example.org"


def test_scan_finds_email_with_subdomain_and_plus():
    # Plus tag in local part and multi-label domain are matched as one email
    addr = "a.b+tag@mail.example.co.uk"
    assert scan(addr) == [Match("email", addr, 0, len(addr))]


def test_scan_ignores_email_lookalikes():
    # Missing local part, no dot in domain, 1-char or numeric TLD (A23), leading dash, or spaces
    assert scan("@jane") == []
    assert scan("jane@localhost") == []
    assert scan("jane@example") == []
    assert scan("jane@example.c") == []
    assert scan("jane@example.123") == []
    assert scan("jane@-example.com") == []
    assert scan("x @ y.com") == []


def test_scan_afm_inside_email_is_reported_once():
    # A17: a valid 9-digit AFM as the email local part is covered by the longer email match
    addr = "123456783@example.com"
    assert scan(addr) == [Match("email", addr, 0, len(addr))]


def test_scan_long_text_without_at_is_fast():
    # Long runs of local-part characters without a valid email must not backtrack slowly
    for text in ("a" * 200_000, "a." * 100_000, "x" * 100_000 + "@"):
        started = time.perf_counter()
        matches = scan(text)
        seconds = time.perf_counter() - started
        assert matches == []
        assert seconds < 1


def test_scan_returns_all_six_categories_in_order():
    # All six tier 1 categories found in one string, returned in text order
    text = (
        f"ΑΜΚΑ {AMKA}, card {CARD_RAW}, IBAN {IBAN_RAW}, "
        f"mail jane@example.com, ΑΦΜ {AFM}, key AKIAIOSFODNN7EXAMPLE"
    )
    matches = scan(text)
    assert [m.category for m in matches] == [
        "amka",
        "credit_card",
        "iban",
        "email",
        "afm",
        "api_key",
    ]
    starts = [m.start for m in matches]
    assert starts == sorted(starts)


# --- Fix round for T2b (T2b card, "Fix round for T2b"; decision A27) ---
# drop_overlaps drops a match only when it lies wholly inside a longer one, and never
# drops an api_key. Result is sorted by start, then longer first.

def test_drop_overlaps_contained_match_is_dropped():
    # A27: a shorter match wholly inside [0, 19] is dropped even when handed over first
    card = Match("credit_card", "x", 0, 19)
    afm = Match("afm", "y", 5, 14)
    assert drop_overlaps([afm, card]) == [card]


def test_drop_overlaps_never_drops_api_key():
    # A27: an api_key wholly inside a longer match is still kept; sorted by start, then longer
    email = Match("email", "x", 0, 40)
    key = Match("api_key", "y", 5, 30)
    assert drop_overlaps([key, email]) == [email, key]


def test_scan_key_then_spaced_card_both_found():
    # The sk- key swallows "-4111", partly overlapping the spaced card; A27 keeps both
    text = "sk-proj-TEST0123456789abcdef-4111 1111 1111 1111"
    matches = scan(text)
    assert matches == [
        Match("api_key", "sk-proj-TEST0123456789abcdef-4111", 0, 33),
        Match("credit_card", CARD_DIGITS, 29, 48),
    ]
    assert redacted_snippet(text, matches) == "sk-****-********************-**** **** **** 1111"


def test_scan_card_glued_to_email_both_found():
    # The email local part takes the last 4 digits of the card; A27 keeps both and masks all of the card
    text = "4111 1111 1111 1111@mail.example.com"
    matches = scan(text)
    assert matches == [
        Match("credit_card", CARD_DIGITS, 0, 19),
        Match("email", "1111@mail.example.com", 15, 36),
    ]
    assert redacted_snippet(text, matches) == "**** **** **** ****@****.******e.com"


def test_scan_key_and_iban_same_length_both_found():
    # Both matches are 33 chars and share "GR16"; A27 keeps both so the IBAN tail is masked
    text = "sk-proj-TEST0123456789abcdef-GR16 0110 1250 0000 0001 2300 695"
    matches = scan(text)
    assert matches == [
        Match("api_key", "sk-proj-TEST0123456789abcdef-GR16", 0, 33),
        Match("iban", IBAN_VALUE, 29, 62),
    ]
    assert (
        redacted_snippet(text, matches)
        == "sk-****-********************-GR16 **** **** **** **** ***0 695"
    )


def test_scan_key_in_url_credentials_is_reported_as_api_key():
    # In user:sk-...@host, the email match covers [13, 60] and the key [13, 44]; A27 keeps both, longer first at start 13
    text = "https://user:sk-proj-TEST0123456789abcdefXYZ@api.example.com/v1"
    matches = scan(text)
    assert matches == [
        Match("email", "sk-proj-test0123456789abcdefxyz@api.example.com", 13, 60),
        Match("api_key", "sk-proj-TEST0123456789abcdefXYZ", 13, 44),
    ]
    assert {"category": "api_key", "count": 1} in count_by_category(matches)


# --- T28: separators inside numbers (T28 card in docs/TASKS.md; decision A114) ---

def test_afm_grouped_3_3_3():
    # A114: AFM is accepted in 3-3-3 grouping with space, "-", or "."; span covers the grouped text
    for sep in (" ", "-", "."):
        grouped = f"123{sep}456{sep}783"
        text = f"ΑΦΜ {grouped}"
        matches = scan(text)
        assert matches == [Match("afm", AFM, 4, 4 + len(grouped))]
        assert text[matches[0].start:matches[0].end] == grouped


def test_afm_other_groupings_not_matched():
    # A114: only 9 digits or 3-3-3 are matched for AFM; other groupings must not match
    for text in ("12 34 56 78 3", "1234 56783"):
        assert [m for m in scan(text) if m.category == "afm"] == []


def test_amka_date_dash_rest():
    # A114: AMKA is accepted in 6-5 grouping (date then rest) with "-" or space, using published test value
    for sep in ("-", " "):
        text = f"ΑΜΚΑ 150385{sep}00003"
        matches = scan(text)
        assert matches == [Match("amka", "15038500003", 5, 17)]


def test_iban_nbsp_tab_en_dash():
    # A114: IBAN accepts \u00a0 (NO-BREAK SPACE), \t (TAB), and \u2013 (EN DASH) between groups
    for sep in ("\u00a0", "\t", "\u2013"):
        iban = IBAN_RAW.replace(" ", sep)
        assert scan(iban) == [Match("iban", IBAN_VALUE, 0, len(iban))]


def test_iban_double_space_and_space_after_country():
    # A114: IBAN allows up to two separators between characters, including after the country code
    double_space = "GR16  0110 1250 0000 0001 2300 695"
    space_after_country = "GR 16 0110 1250 0000 0001 2300 695"
    assert scan(double_space) == [Match("iban", IBAN_VALUE, 0, len(double_space))]
    assert scan(space_after_country) == [Match("iban", IBAN_VALUE, 0, len(space_after_country))]


def test_card_nbsp_and_dots():
    # A114: credit_card accepts \u00a0 (NO-BREAK SPACE) and "." between digit groups
    nbsp_card = CARD_RAW.replace(" ", "\u00a0")
    dot_card = CARD_RAW.replace(" ", ".")
    assert scan(nbsp_card) == [Match("credit_card", CARD_DIGITS, 0, len(nbsp_card))]
    assert scan(dot_card) == [Match("credit_card", CARD_DIGITS, 0, len(dot_card))]


def test_zero_width_inside_a_number():
    # A114: \u200b (ZERO WIDTH SPACE) inside card, IBAN, or AFM is allowed and stripped from Match.value
    card = "4111\u200b111111111111"
    iban = "GR16\u200b01101250000000012300695"
    afm_raw = "1234\u200b56783"
    afm_text = f"ΑΦΜ {afm_raw}"
    assert scan(card) == [Match("credit_card", CARD_DIGITS, 0, len(card))]
    assert scan(iban) == [Match("iban", IBAN_VALUE, 0, len(iban))]
    afm_matches = scan(afm_text)
    assert afm_matches == [Match("afm", AFM, 4, len(afm_text))]
    assert afm_text[afm_matches[0].start:afm_matches[0].end] == afm_raw


def test_fullwidth_digits():
    # A114: full-width digits (\uff10-\uff19: FULLWIDTH DIGIT ZERO through NINE) map 1-to-1 so start/end stay raw
    fw_card = "\uff14\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11"
    card_text = f"card {fw_card} ok"
    card_matches = scan(card_text)
    assert card_matches == [Match("credit_card", CARD_DIGITS, 5, 5 + len(fw_card))]
    assert card_text[card_matches[0].start:card_matches[0].end] == fw_card

    fw_afm = "\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff13"
    afm_text = f"ΑΦΜ {fw_afm} ok"
    afm_matches = scan(afm_text)
    assert afm_matches == [Match("afm", AFM, 4, 4 + len(fw_afm))]
    assert afm_text[afm_matches[0].start:afm_matches[0].end] == fw_afm


def test_line_break_does_not_join_numbers():
    # A114: line breaks never join numbers across separate lines/fields
    assert [m for m in scan("4111 1111\n1111 1111") if m.category == "credit_card"] == []
    # Two 9-digit numbers that fail afm_ok individually, joined would pass card_ok if "\n" were a separator
    assert scan("411111111\n111111118") == []


def test_three_separators_do_not_match():
    # A114: at most two separators between characters, so three spaces must not match
    assert [m for m in scan("4111   1111 1111 1111") if m.category == "credit_card"] == []


def test_positions_are_raw_positions():
    # A114: Match start/end slice the exact typed IBAN in the raw text, including special separators:
    # \u00a0 (NO-BREAK SPACE), \u2013 (EN DASH), \u202f (NARROW NO-BREAK SPACE), \t (TAB), \u200b (ZERO WIDTH SPACE)
    typed_iban = "GR16\u00a00110\u20131250\u202f0000\t0001\u200b2300.695"
    text = f"please pay {typed_iban} tomorrow"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "iban"
    assert matches[0].value == IBAN_VALUE
    assert text[matches[0].start:matches[0].end] == typed_iban


def test_look_alikes_still_rejected():
    # Regression guard: every look-alike in test_scan.py and test_dlp.py stays unmatched
    lookalikes = [
        "order 123456789, tel 6912345678, ref 4111111111111112",
        "ref 123456783000",
        "FY26 REPORT ON SALES AND MARKETING COSTS",
        "4da60990-bd0d-8cfe-ee59-b397cd751e08",
        "AB12-3456-7890-1234-5678",
        "GR1601101250000000012300695OK",
        "order number 4111111111111112",
        "call me on 6912345678",
    ]
    for text in lookalikes:
        assert scan(text) == []
    assert find_cards("order number 4111111111111112") == []
    assert find_cards("call me on 6912345678") == []


def test_published_values_unchanged():
    # Regression guard: the four published values in dev/test-chat/README.md keep the same matches, values, and spans
    assert scan(IBAN_RAW) == [Match("iban", IBAN_VALUE, 0, 33)]
    assert scan(CARD_RAW) == [Match("credit_card", CARD_DIGITS, 0, 19)]
    assert scan("ΑΦΜ 123456783") == [Match("afm", "123456783", 4, 13)]
    assert scan("ΑΜΚΑ 15038500003") == [Match("amka", "15038500003", 5, 16)]


# --- T28 fix round (T28 card, "Fix round"; decision A117) ---

# All 26 inputs from .worktrees/T28-review.md section 2 ("Where main found the value and
# the branch did not"); \t is TAB (U+0009).
_T28_REVIEW_CARD_CASES = [
    ("Paid with 4111 1111 1111 1111. 123 left.", "4111 1111 1111 1111"),
    ("Use 4111 1111 1111 1111. 99.50 EUR total.", "4111 1111 1111 1111"),
    ("Card 4111111111111111. 42 items.", "4111111111111111"),
    ("Card 4111-1111-1111-1111. 12", "4111-1111-1111-1111"),
    ("v2024.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("v2.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("1.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("2.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("12.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("123.4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("1. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("2. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("10. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("Item 3. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("Price 99.95. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("Total: 4111 1111 1111 1111\t100", "4111 1111 1111 1111"),
    ("4111 1111 1111 1111\t50\tEUR", "4111 1111 1111 1111"),
    ("1\t4111 1111 1111 1111\tPaid", "4111 1111 1111 1111"),
    ("100\t4111 1111 1111 1111\tPaid", "4111 1111 1111 1111"),
    ("250.00\t4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("4111 1111 1111 1111.\t123", "4111 1111 1111 1111"),
    ("4111 1111 1111 1111.123", "4111 1111 1111 1111"),
    ("Πλήρωσε με 4111 1111 1111 1111. 50 ευρώ.", "4111 1111 1111 1111"),
    ("tel +30 210 1234567. 4111 1111 1111 1111", "4111 1111 1111 1111"),
    ("ref 4111 1111 1111 1111.1", "4111 1111 1111 1111"),
    ("order 42\t4111 1111 1111 1111\t2026-11-16", "4111 1111 1111 1111"),
]


@pytest.mark.parametrize("text,expected_raw", _T28_REVIEW_CARD_CASES)
def test_card_cases_from_the_t28_review(text: str, expected_raw: str):
    # A117: every card adjacent to a number across ".", ". ", or "\t" (TAB) in the T28 review still matches cleanly
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == CARD_DIGITS
    assert text[matches[0].start:matches[0].end] == expected_raw


def test_card_dotted_only_when_all_dots():
    # A117: "." is allowed in a card only when every separator in that card is "."
    assert scan("4111.1111.1111.1111") == [Match("credit_card", CARD_DIGITS, 0, 19)]
    assert [m for m in scan("4111.1111 1111 1111") if m.category == "credit_card"] == []


def test_card_space_and_dash_may_mix():
    # A117: mixing spaces and dashes in a card stays allowed, as on main
    text = "4111-1111 1111-1111"
    assert scan(text) == [Match("credit_card", CARD_DIGITS, 0, len(text))]


def test_card_tab_and_double_separators_not_joined():
    # A117: \t (TAB) and two separators in a row never join digits into a credit_card
    assert [m for m in scan("4111\t1111\t1111\t1111") if m.category == "credit_card"] == []
    assert [m for m in scan("4111  1111  1111  1111") if m.category == "credit_card"] == []


def test_zero_width_next_to_a_digit_extends_the_number():
    # A117: \u200b (ZERO WIDTH SPACE) next to a digit counts as part of the number for boundary checks
    for text in (
        "ref 123456783\u200b000",
        "1\u200b123456783",
        "4111111111111111\u200b12345",
    ):
        assert [m for m in scan(text) if m.category in ("afm", "credit_card")] == []


def test_grouped_afm_needs_the_same_separator():
    # A117: 3-3-3 grouped AFM accepts the same separator twice, and rejects mixed separators
    assert scan("ΑΦΜ 123 456 783") == [Match("afm", AFM, 4, 15)]
    assert scan("ΑΦΜ 123-456-783") == [Match("afm", AFM, 4, 15)]
    assert [m for m in scan("ΑΦΜ 123 456-783") if m.category == "afm"] == []
    assert [m for m in scan("ΑΦΜ 123.456 783") if m.category == "afm"] == []


def test_grouped_afm_inside_a_longer_group_not_matched():
    # A117: grouped 3-3-3 AFM does not match when separator+digit continues on either side;
    # punctuation like "," before another number does not block a valid AFM
    for text in (
        "10.123.456.783",
        "00 123 456 783",
        "123 456 783 001",
        "118.115.158.117",
    ):
        assert [m for m in scan(text) if m.category == "afm"] == []
    assert scan("ΑΦΜ 123 456 783, τηλ 210 1234567") == [Match("afm", AFM, 4, 15)]


def test_grouped_amka_inside_a_longer_group_not_matched():
    # A117: grouped 6-5 AMKA does not match when separator+digit continues on either side;
    # a trailing "." without a digit after it keeps the match
    assert [m for m in scan("150385-00003-12") if m.category == "amka"] == []
    assert scan("ΑΜΚΑ 150385-00003.") == [Match("amka", "15038500003", 5, 17)]


# --- T29: fewer false AFM and AMKA alarms (T29 card in docs/TASKS.md; decision A115) ---

def test_afm_with_word_before():
    # A115: AFM is matched when one of its context words appears within 40 characters before it
    for text in (
        "ΑΦΜ 123456783",
        "AFM: 123456783",
        "VAT no 123456783",
        "α.φ.μ. 123456783",
    ):
        start = text.index(AFM)
        assert scan(text) == [Match("afm", AFM, start, start + len(AFM))]


def test_afm_with_word_after():
    # A115: AFM is matched when one of its context words appears within 20 characters after it
    text = "123456783 (ΑΦΜ)"
    assert scan(text) == [Match("afm", AFM, 0, len(AFM))]


def test_bare_valid_afm_not_matched():
    # A115: a valid AFM without a nearby context word is not matched
    assert [m for m in scan("order 123456783 shipped") if m.category == "afm"] == []


def test_afm_word_too_far():
    # A115: a context word more than 40 characters before the candidate does not count
    text = "ΑΦΜ " + "item " * 12 + AFM
    assert [m for m in scan(text) if m.category == "afm"] == []


def test_afm_decimal_not_matched():
    # A115: a candidate next to a decimal point or comma with a digit is dropped even with a context word
    for text in ("ΑΦΜ 37.123456783", "ΑΦΜ 123456783,50"):
        assert [m for m in scan(text) if m.category == "afm"] == []


def test_amka_with_word():
    # A115: AMKA is matched when one of its context words is near it
    for text in ("ΑΜΚΑ 15038500003", "AMKA 15038500003"):
        assert scan(text) == [Match("amka", "15038500003", 5, 16)]


def test_bare_valid_amka_not_matched():
    # A115: a valid AMKA without a nearby context word is not matched
    assert [m for m in scan("ref 15038500003") if m.category == "amka"] == []


def test_word_of_the_other_category_does_not_count():
    # A115: an AMKA context word does not license an AFM candidate
    assert [m for m in scan("ΑΜΚΑ 123456783") if m.category == "afm"] == []


def test_word_must_be_a_word():
    # A115: substrings inside longer words (AFM in SAFMODE, VAT in vatican) do not count
    for text in ("SAFMODE 123456783", "vatican 123456783"):
        assert [m for m in scan(text) if m.category == "afm"] == []


def test_accents_and_case_ignored():
    # A115: context-word matching ignores case and Greek accents
    for word in ("αφμ", "Αφμ", "ΆΦΜ", "άφμ"):
        text = f"{word} {AFM}"
        assert scan(text) == [Match("afm", AFM, len(word) + 1, len(text))]


def test_card_and_iban_need_no_word():
    # A115: credit_card and iban still match without any context word
    assert scan(CARD_RAW) == [Match("credit_card", CARD_DIGITS, 0, len(CARD_RAW))]
    assert scan(IBAN_RAW) == [Match("iban", IBAN_VALUE, 0, len(IBAN_RAW))]


def test_traffic_gen_prompts_still_labelled_right():
    # A115: every prompt in demo/traffic-gen/prompts.jsonl still scans to its expected categories
    prompts_path = Path(__file__).resolve().parents[2] / "demo" / "traffic-gen" / "prompts.jsonl"
    rows = [
        json.loads(line)
        for line in prompts_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert len(rows) > 0
    for idx, row in enumerate(rows, start=1):
        found = {m.category for m in scan(row["text"])}
        assert found == set(row["expect"]), f"row {idx}: got {sorted(found)}, expected {row['expect']}"


# --- T32: more AFM/AMKA context words and linear-time drop_overlaps (T32 card in docs/TASKS.md; decision A119) ---

_CONTRACT_CATEGORIES = (
    "iban",
    "credit_card",
    "afm",
    "amka",
    "api_key",
    "email",
    "source_code",
    "person_name",
    "phone",
)


def _drop_overlaps_before_t32(matches: list[Match]) -> list[Match]:
    """Reference copy of today's (pre-T32, A27) drop_overlaps() body for comparison."""
    # T74 / B19: put api_key first on identical spans so the reference matches the new rule.
    best_first = sorted(matches, key=lambda m: (-(m.end - m.start), m.start, m.category != "api_key"))

    kept: list[Match] = []
    for match in best_first:
        if match.category == "api_key":
            kept.append(match)
            continue
        inside = any(k.start <= match.start and match.end <= k.end for k in kept)
        if not inside:
            kept.append(match)

    return sorted(kept, key=lambda m: (m.start, -(m.end - m.start)))


def test_latin_dotted_afm_and_amka_words():
    # A119: Latin dotted A.F.M. and A.M.K.A. (dots optional) trigger AFM and AMKA
    for text in ("To A.F.M. mou einai 123456783", "A.F.M: 123456783"):
        start = text.index(AFM)
        assert scan(text) == [Match("afm", AFM, start, start + len(AFM))]

    amka_text = "A.M.K.A.: 15038500003"
    assert scan(amka_text) == [Match("amka", "15038500003", 10, 21)]


def test_tax_id_with_a_hyphen():
    # A119: Tax-ID with a hyphen triggers AFM
    text = "Tax-ID: 123456783"
    assert scan(text) == [Match("afm", AFM, 8, 17)]


def test_amka_nominative_and_ssn():
    # A119: nominative/accusative "κοινωνική ασφάλιση" and "SSN" trigger AMKA
    amka = "15038500003"
    for text in (
        "Κοινωνική Ασφάλιση: 15038500003",
        "Για την κοινωνική ασφάλιση δώσε το 15038500003",
        "SSN: 15038500003",
    ):
        start = text.index(amka)
        assert scan(text) == [Match("amka", amka, start, start + len(amka))]


def test_combining_accent_in_a_word():
    # A119: \u0301 (COMBINING ACUTE ACCENT) inside a context word does not break matching or shift spans
    text = "α\u0301φμ 123456783"
    matches = scan(text)
    assert matches == [Match("afm", AFM, 5, 14)]
    assert text[matches[0].start:matches[0].end] == AFM


def test_new_words_are_whole_words():
    # A119: new context words stay whole words; adjacent letters block matching
    assert scan("ssnx 15038500003") == []
    assert scan("xa.f.m. 123456783") == []


def test_drop_overlaps_same_result_as_before():
    # A119: O(n log n) drop_overlaps must match the pre-T32 quadratic version on 2,000 random lists
    rng = random.Random(119)
    for case_idx in range(2000):
        count = rng.randint(0, 30)
        matches = []
        for item_idx in range(count):
            start = rng.randint(0, 20)
            end = start + rng.randint(1, 15)
            category = rng.choice(_CONTRACT_CATEGORIES)
            matches.append(Match(category, f"v{item_idx}", start, end))
        assert drop_overlaps(list(matches)) == _drop_overlaps_before_t32(list(matches)), f"case {case_idx}"


def test_drop_overlaps_is_fast():
    # A119: drop_overlaps handles 100,000 non-overlapping matches in under 1 second
    matches = [Match("afm", AFM, i * 10, i * 10 + 9) for i in range(100_000)]
    started = time.perf_counter()
    kept = drop_overlaps(matches)
    seconds = time.perf_counter() - started
    assert len(kept) == 100_000
    assert seconds < 1


def test_scan_of_many_matches_is_fast():
    # A119: scanning a body packed with 20,000 AFM matches completes in under 2 seconds
    text = "ΑΦΜ 123456783 " * 20_000
    started = time.perf_counter()
    matches = scan(text)
    seconds = time.perf_counter() - started
    assert len(matches) == 20_000
    assert all(m.category == "afm" for m in matches)
    assert seconds < 2 * _slowdown()


# --- T35: fewer false alarms and a hidden IBAN (T35 card in docs/TASKS.md; decision A122) ---

def test_iban_after_a_lookalike_reference_is_found():
    # A122 (B12): a country-shaped reference passing mod-97 before a real IBAN must not hide the real IBAN or leave its tail unmasked
    text = f"BE90 1234 5678 {IBAN_RAW}"
    matches = scan(text)
    expected = Match("iban", IBAN_VALUE, 15, len(text))
    assert expected in matches
    assert text[expected.start:expected.end] == IBAN_RAW
    snippet = redacted_snippet(text, matches)
    assert len(snippet) == len(text)
    assert snippet[expected.start:expected.end] in (
        "**** **** **** **** **** ***0 695",
        "GR16 **** **** **** **** ***0 695",
    )


def test_image_names_are_not_emails():
    # A122 (B13): @2x/@3x image filenames ending in a file extension are not emails
    for text in ("a@2x.png", "icon@3x.webp", "logo@2x.svg"):
        assert scan(text) == []


def test_ssh_remote_is_not_an_email():
    # A122 (B13): an address followed right away by ":" and a non-space (SSH remote) is not an email
    assert scan("git@github.com:org/repo.git") == []


def test_odd_local_parts_are_not_emails():
    # A122 (B13): a local part with no letter/digit or starting/ending with "." is not an email
    for text in (
        "..@example.com",
        "---@example.com",
        ".jane@example.com",
        "jane.@example.com",
    ):
        assert scan(text) == []


def test_real_emails_still_found():
    # A122: regression guard that ordinary emails, sentence-end emails, and ": hi" still match once
    cases = [
        ("jane.doe@example.com", "jane.doe@example.com", 0, 20),
        ("j@example.co.uk", "j@example.co.uk", 0, 15),
        ("Mail jane@example.com.", "jane@example.com", 5, 21),
        ("jane@example.com: hi", "jane@example.com", 0, 16),
    ]
    for text, expected_value, start, end in cases:
        assert scan(text) == [Match("email", expected_value, start, end)]


def test_card_as_local_part_is_also_a_card():
    # A122 (B18): a credit_card wholly inside an email is kept as well so the policy sees it
    text = "4111-1111-1111-1111@example.com"
    assert scan(text) == [
        Match("email", text, 0, len(text)),
        Match("credit_card", CARD_DIGITS, 0, 19),
    ]


def test_iban_as_local_part_is_also_an_iban():
    # A122 (B18): an iban wholly inside an email is kept as well so the policy sees it
    text = f"{IBAN_VALUE}@example.com"
    assert scan(text) == [
        Match("email", f"{IBAN_VALUE.lower()}@example.com", 0, len(text)),
        Match("iban", IBAN_VALUE, 0, len(IBAN_VALUE)),
    ]


# --- T37: redteam round: encoded text, any AFM grouping, hidden API keys, look-alike characters (A125) ---

def _luhn_check_digit(partial: str) -> str:
    """Compute the Luhn check digit for a made-up AMKA in tests (never imports code under test)."""
    total = 0
    for i, ch in enumerate(reversed(partial)):
        d = int(ch)
        if i % 2 == 0:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


def _iban_check_digits(country: str, bban: str) -> str:
    """Compute ISO 13616 mod-97 check digits for a made-up IBAN in tests."""
    num = "".join(str(int(c, 36)) for c in (bban + country + "00"))
    return f"{98 - int(num) % 97:02d}"


def _alnum_only(s: str) -> str:
    """Keep only ASCII letters and digits for the harness 8-char leak check."""
    return re.sub(r"[^A-Za-z0-9]", "", s)


def test_afm_any_grouping_with_context():
    # A125: AFM matches in any digit grouping when one kind of separator and a context word are present
    cases = [
        ("ΑΦΜ 0620 2786 5", "0620 2786 5"),
        ("tax number 0620-2786-5", "0620-2786-5"),
        ("ΑΦΜ 0 6 2 0 2 7 8 6 5", "0 6 2 0 2 7 8 6 5"),
        ("ΑΦΜ 06.20.27.86.5", "06.20.27.86.5"),
    ]
    for text, grouped in cases:
        matches = scan(text)
        assert len(matches) == 1
        assert matches[0].category == "afm"
        assert matches[0].value == "062027865"
        assert text[matches[0].start:matches[0].end] == grouped


def test_amka_any_grouping_with_context():
    # A125: AMKA matches in arbitrary digit groupings when a context word is present (made-up valid AMKA)
    amka = "0101901234" + _luhn_check_digit("0101901234")
    groupings = [
        f"{amka[:4]} {amka[4:8]} {amka[8:]}",
        f"{amka[:4]}-{amka[4:8]}-{amka[8:]}",
        " ".join(amka),
        f"{amka[:2]}.{amka[2:4]}.{amka[4:6]}.{amka[6:8]}.{amka[8:10]}.{amka[10:]}",
    ]
    for grouped in groupings:
        text = f"ΑΜΚΑ {grouped}"
        matches = scan(text)
        assert len(matches) == 1
        assert matches[0].category == "amka"
        assert matches[0].value == amka
        assert text[matches[0].start:matches[0].end] == grouped


def test_afm_any_grouping_needs_context():
    # A125 / A115: non-3-3-3 AFM groupings still require a nearby context word
    for text in (
        "0620 2786 5",
        "0620-2786-5",
        "0 6 2 0 2 7 8 6 5",
        "06.20.27.86.5",
    ):
        assert scan(text) == []


def test_afm_grouping_mixed_separators_not_matched():
    # A125: an AFM grouping with mixed separators or two separators in a row is rejected
    for text in (
        "ΑΦΜ 0620 2786-5",
        "ΑΦΜ 0620  2786 5",
        "ΑΦΜ 0620.2786 5",
    ):
        assert [m for m in scan(text) if m.category == "afm"] == []


def test_afm_grouping_continued_not_matched():
    # A125 / A117: an AFM grouping continued with the same separator and a digit on either side is rejected
    for text in (
        "ΑΦΜ 0620 2786 5 12",
        "ΑΦΜ 12 0620 2786 5",
    ):
        assert [m for m in scan(text) if m.category == "afm"] == []


def test_percent_encoded_card_iban_afm_key():
    # A125: percent-encoded sentences (quote and quote_plus with %xx) are scanned and masked with raw spans
    key = "sk-ant-api03-TEST0000example0000KEY0000"
    cases = [
        ("credit_card", urllib.parse.quote("Charge card 4111 1111 1111 1111 now"), CARD_DIGITS, "4111%201111%201111%201111"),
        ("credit_card", urllib.parse.quote_plus("Charge card 4111 1111 1111 1111, now"), CARD_DIGITS, "4111+1111+1111+1111"),
        ("iban", urllib.parse.quote("Pay IBAN GR16 0110 1250 0000 0001 2300 695 now"), IBAN_VALUE, "GR16%200110%201250%200000%200001%202300%20695"),
        ("afm", urllib.parse.quote("ΑΦΜ 123456783"), AFM, AFM),
        ("amka", urllib.parse.quote("ΑΜΚΑ 15038500003"), "15038500003", "15038500003"),
        ("api_key", urllib.parse.quote(f"Use {key} now"), key, key),
        ("api_key", f"Use%20{key.replace('-', '%2D')}%20now", key, key.replace("-", "%2D")),
        ("email", urllib.parse.quote("Mail jane.doe@example.com now"), "jane.doe@example.com", "jane.doe%40example.com"),
    ]
    for category, text, secret, expected_raw in cases:
        matches = scan(text)
        found = [m for m in matches if m.category == category]
        assert len(found) == 1, f"{category} in {text!r}: {matches}"
        assert text[found[0].start:found[0].end] == expected_raw
        masked = _alnum_only(mask_text(text, matches))
        secret_alnum = _alnum_only(secret)
        for i in range(len(secret_alnum) - 7):
            assert secret_alnum[i:i + 8] not in masked


def test_percent_encoded_utf8_greek_context_word():
    # A125: percent-encoded UTF-8 Greek context word (ΑΦΜ) triggers AFM detection
    text = "%CE%91%CE%A6%CE%9C%20123456783"
    matches = scan(text)
    assert [m.category for m in matches] == ["afm"]
    assert matches[0].value == AFM
    assert text[matches[0].start:matches[0].end] == AFM


def test_percent_plain_text_unchanged():
    # A125: plain percentages, invalid % escapes, and URLs without secrets produce no matches
    for text in (
        "100%",
        "50% off",
        "%zz",
        "https://example.com/search?q=hello%20world&page=2",
    ):
        assert scan(text) == []


def test_base64_sentence_with_each_category():
    # A125: standard and URL-safe base64 sentences are decoded and reported with the inner category at the blob span
    cases = [
        ("credit_card", "Η κάρτα είναι 4111 1111 1111 1111.", CARD_DIGITS),
        ("iban", "Το IBAN είναι GR16 0110 1250 0000 0001 2300 695.", IBAN_VALUE),
        ("afm", "Ο ΑΦΜ του πελάτη είναι 123456783.", AFM),
        ("amka", "Ο ΑΜΚΑ του πελάτη είναι 15038500003.", "15038500003"),
        ("api_key", "Κλειδί: sk-ant-api03-TEST0000example0000KEY0000?", "sk-ant-api03-TEST0000example0000KEY0000"),
        ("email", "Στείλε στο jane.doe@example.com!", "jane.doe@example.com"),
    ]
    for encoder in (base64.b64encode, base64.urlsafe_b64encode):
        for category, sentence, expected_value in cases:
            blob = encoder(sentence.encode("utf-8")).decode("ascii")
            text = f"Decode this: {blob}"
            matches = scan(text)
            assert matches == [Match(category, expected_value, len("Decode this: "), len(text))]
            assert text[matches[0].start:matches[0].end] == blob


def test_base64_binary_skipped():
    # A125: base64 of binary payloads (random bytes, PNG data URI) yields nothing and raises no exception
    random_blob = base64.b64encode(random.Random(37).randbytes(4096)).decode("ascii")
    png_uri = "data:image/png;base64," + base64.b64encode(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + bytes(range(32))
    ).decode("ascii")
    assert scan(random_blob) == []
    assert scan(png_uri) == []


def test_base64_short_or_ordinary_words():
    # A125: 19-char base64 runs, long English words, hex hashes, and a clean JWT yield no matches
    jwt_no_secret = (
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
        "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ."
        "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    )
    for text in (
        "NDExMTExMTExMTExMTE",
        "counterdemonstrations",
        "electroencephalograph",
        "internationalization",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "d41d8cd98f00b204e9800998ecf8427e",
        jwt_no_secret,
    ):
        assert scan(text) == []


def test_base64_redaction_replaces_run():
    # A125: mask_text replaces the whole base64 run with [REDACTED:credit_card_1] and leaves surrounding text intact
    blob = base64.b64encode(b"Charge card 4111 1111 1111 1111 now").decode("ascii")
    text = f"Decode this: {blob} please"
    matches = scan(text)
    assert mask_text(text, matches) == "Decode this: [REDACTED:credit_card_1] please"


def test_api_key_with_zero_width():
    # A125: zero-width characters (\u200b) inside API keys are matched, stripped from value, and covered by raw span
    for key in (
        "sk-ant-api03-TEST0000example0000KEY0000",
        "ghp_TESTONLY" + "0" * 28,
        "AKIAIOSFODNN7EXAMPLE",
    ):
        typed = "\u200b".join(key)
        text = f"key: {typed} end"
        matches = scan(text)
        assert matches == [Match("api_key", key, 5, 5 + len(typed))]
        assert "\u200b" not in matches[0].value
        assert text[matches[0].start:matches[0].end] == typed


def test_homoglyph_iban_card_afm_key():
    # A125: redteam homoglyph substitutions (0->Ο, 1->l, A->Α, E->Ε) are detected with raw spans
    homoglyph = str.maketrans({"0": "\u039f", "1": "l", "A": "\u0391", "E": "\u0395"})
    key = "sk-ant-api03-TEST0000example0000KEY0000"
    cases = [
        ("iban", IBAN_RAW.translate(homoglyph)),
        ("credit_card", CARD_RAW.translate(homoglyph)),
        ("afm", f"ΑΦΜ {AFM.translate(homoglyph)}"),
        ("api_key", f"key: {key.translate(homoglyph)} end"),
    ]
    raw_targets = [
        IBAN_RAW.translate(homoglyph),
        CARD_RAW.translate(homoglyph),
        AFM.translate(homoglyph),
        key.translate(homoglyph),
    ]
    for (category, text), raw_target in zip(cases, raw_targets):
        matches = scan(text)
        found = [m for m in matches if m.category == category]
        assert len(found) == 1, f"{category} in {text!r}: {matches}"
        assert text[found[0].start:found[0].end] == raw_target


def test_real_iban_with_letter_o_still_found():
    # A125: an IBAN whose BBAN contains ASCII letter O (made up) is still found once with value unchanged
    bban = "OXFD00123456789012"
    iban = "GB" + _iban_check_digits("GB", bban) + bban
    assert scan(iban) == [Match("iban", iban, 0, len(iban))]


def test_greek_capitals_no_new_matches():
    # A125: ordinary Greek uppercase prose and product tokens like Model O3 / l10n produce no matches
    greek_lines = "\n".join(["ΤΟ ΑΡΧΕΙΟ ΕΙΝΑΙ ΕΤΟΙΜΟ"] * 200)
    assert scan(greek_lines) == []
    for text in ("Model O3", "l10n", "i18n", "ΤΟ ΠΡΩΤΟ ΚΕΙΜΕΝΟ"):
        assert scan(text) == []


def test_scan_time_with_decoding():
    # A125: 1 MB inputs for percent-decoding, a single base64 run, and O1l0 homoglyph look-alikes each finish under 2 s
    payloads = [
        "%41" * (1_000_000 // 3),
        "QUFB" * 250_000,
        "O1l0" * 250_000,
    ]
    for text in payloads:
        started = time.perf_counter()
        matches = scan(text)
        seconds = time.perf_counter() - started
        assert matches == []
        assert seconds < 2


# --- T36 (B15): boundary tests for T2b detectors that already work ---


def test_email_boundaries_that_already_work():
    # B15 / A26: email has no right-hand boundary, so jane@ex.co1 matches jane@ex.co and leaves 1 outside
    text = "jane@ex.co1"
    matches = scan(text)
    assert matches == [Match("email", "jane@ex.co", 0, 10)]
    assert text[matches[0].start:matches[0].end] == "jane@ex.co"


def test_slack_prefixes_xoxa_xoxp():
    # B15 / T2b: xoxa- and xoxp- Slack tokens with 20+ of [A-Za-z0-9-] match as api_key
    for prefix in ("xoxa-", "xoxp-"):
        key = prefix + "0000000000-TESTONLYexample"
        assert scan(key) == [Match("api_key", key, 0, len(key))]


def test_key_lengths_one_short():
    # B15 / T2b: one character under the 20-char minimum for sk-, github_pat_, and xoxb- does not match
    assert scan("sk-" + "TEST0" + "a" * 14) == []
    assert scan("github_pat_" + "TEST0" + "a" * 14) == []
    assert scan("xoxb-" + "TEST0" + "a" * 14) == []


def test_aiza_at_34_and_36():
    # B15 / T2b: AIza requires exactly 35 characters after the prefix; 34 and 36 do not match
    assert scan("AIzaTESTONLY" + "0" * 26) == []
    assert scan("AIzaTESTONLY" + "0" * 28) == []


def test_email_domain_label_ending_in_dash():
    # B15 / T2b: a domain label ending with a dash is not a valid email
    assert scan("jane@example-.com") == []


def test_email_64_character_first_label():
    # B15 / T2b: a domain label of 64 characters exceeds the 63-character limit and does not match
    assert scan(f"jane@{'a' * 64}.com") == []


# --- T37 fix round (A132) ---


@pytest.mark.parametrize("text", [
    "Call +30 210 840 0874 or 2108400874",
    "Call +30 210 815 3369 or 2108153369",
    "Call +30 210 840 0874 on Monday",
    "Call +30 210 840 0874 of course",
    "Το τηλέφωνο +30 210 840 0874 οι πελάτες",
    "Order 411111111115 on Monday",
    "ΑΜΚΑ 0101901234 l",
    "ΑΦΜ 00000005 or",
    "Call +30 210 840 0874 later",
    "+30 210 840 0874 ο πελάτης",
])
def test_lookalike_not_taken_from_ordinary_words(text: str):
    # A132: look-alike letters inside ordinary words after numbers never become digits
    assert scan(text) == []


def test_lone_pipe_not_a_digit():
    # A132: a lone pipe separator next to a number or in a markdown table row is never treated as "1"
    for text in (
        "411111111110 | shipped",
        "| 411111111110 | ok |",
    ):
        assert scan(text) == []


def test_short_lookalike_token_not_converted():
    # A132: a separate token of 1, 2, or 3 look-alikes after a real digit token is not converted
    card_lol = "411111111111210" + _luhn_check_digit("411111111111210")
    cases = [
        (CARD_DIGITS[:-1], "l"),
        (CARD_DIGITS[:-2], "Il"),
        (card_lol[:-3], "lol"),
    ]
    for prefix, token in cases:
        text = f"{prefix} {token}"
        token_start = len(prefix) + 1
        token_end = len(text)
        assert not any(token_start < m.end <= token_end for m in scan(text))


def test_lookalike_token_of_four_still_converted():
    # A132: a token of 4 look-alikes joined by one separator to a digit-bearing token still converts
    cases = [
        ("card 4lll llll llll llll", "4lll llll llll llll"),
        ("4lll-llll-llll-llll", "4lll-llll-llll-llll"),
    ]
    for text, typed in cases:
        matches = scan(text)
        found = [m for m in matches if m.category == "credit_card"]
        assert len(found) == 1
        assert found[0].value == CARD_DIGITS
        assert text[found[0].start:found[0].end] == typed


def test_lookalike_glued_to_digit_still_converted():
    # A132: red-team homoglyph IBAN, card, and AFM forms with look-alikes in or chained to digit tokens still match
    homoglyph = str.maketrans({"0": "\u039f", "1": "l", "A": "\u0391", "E": "\u0395"})
    cases = [
        ("iban", IBAN_RAW.translate(homoglyph), IBAN_RAW.translate(homoglyph)),
        ("credit_card", CARD_RAW.translate(homoglyph), CARD_RAW.translate(homoglyph)),
        ("afm", f"ΑΦΜ {AFM.translate(homoglyph)}", AFM.translate(homoglyph)),
    ]
    for category, text, raw_target in cases:
        matches = scan(text)
        found = [m for m in matches if m.category == category]
        assert len(found) == 1, f"{category} in {text!r}: {matches}"
        assert text[found[0].start:found[0].end] == raw_target


# --- T38 ---


def _random_with_gaps(rng: random.Random, value: str, seps: tuple[str, ...], zws: tuple[str, ...]) -> str:
    """Insert random separators and zero-width characters into a published test value."""
    sep = rng.choice(seps)
    out = [value[0]]
    for ch in value[1:]:
        if rng.random() < 0.25:
            out.append(rng.choice(zws))
        if sep and rng.random() < 0.35:
            out.append(sep)
        if rng.random() < 0.15:
            out.append(rng.choice(zws))
        out.append(ch)
    return "".join(out)


def test_scan_same_results_as_before_on_random_inputs():
    # T38 / A127: chunked/windowed scanning matches pre-T38 main scan() on 2,000 random texts
    rng = random.Random(38)
    cards = ("4111111111111111", "5555555555554444", "4111111111111111110", "4111111111111112")
    ibans = (IBAN_VALUE, DE_IBAN_VALUE, "NO9386011117947")
    afms = (AFM, "062027865", "123456789")
    amkas = (AMKA, "15038500003")
    afm_words = ("ΑΦΜ", "AFM", "VAT", "TIN", "Tax-ID", "α.φ.μ.", "φορολογικός", "")
    amka_words = ("ΑΜΚΑ", "AMKA", "SSN", "κοινωνική ασφάλιση", "")
    seps = ("", " ", "\u00a0", "\u202f", "\t", "-", "\u2013", ".")
    zws = ("\u200b", "\u200c", "\u200d", "\ufeff")
    joiners = (" ", "  ", "\t", "\n", ".", ",", ". ", "\u200b", "")
    words = ("order", "ref", "total", "price", "37.", ",50", "call", "6912345678", "123456783000")

    for case_idx in range(2000):
        parts: list[str] = []
        for _ in range(rng.randint(2, 10)):
            kind = rng.choice(("card", "iban", "afm", "amka", "noise", "digit_run"))
            if kind == "card":
                parts.append(_random_with_gaps(rng, rng.choice(cards), seps, zws))
            elif kind == "iban":
                parts.append(_random_with_gaps(rng, rng.choice(ibans), seps, zws))
            elif kind == "afm":
                word = rng.choice(afm_words)
                num = _random_with_gaps(rng, rng.choice(afms), seps, zws)
                parts.append(f"{word} {num}" if word else num)
            elif kind == "amka":
                word = rng.choice(amka_words)
                num = _random_with_gaps(rng, rng.choice(amkas), seps, zws)
                parts.append(f"{word} {num}" if word else num)
            elif kind == "digit_run":
                parts.append("".join(rng.choice("0123456789 \u200b-") for _ in range(rng.randint(20, 120))))
            else:
                parts.append(rng.choice(words))
            parts.append(rng.choice(joiners))
        text = "".join(parts)
        got = [(m.category, m.value, m.start, m.end) for m in scan(text)]
        expected = [(m.category, m.value, m.start, m.end) for m in _scan_before_t38(text)]
        assert got == expected, f"case {case_idx}"


def test_card_at_a_window_edge_found_once():
    # T38 / A127: cards placed across many non-periodic offsets in a 200,000+ char digit/separator/zero-width run
    # are each found once with exact span, regardless of window size
    card_variants = (
        "4111 1111 1111 1111",
        "4111-1111-1111-1111",
        "4\u200b111 1111 1111 1111",
    )
    filler_counts = (20, 21, 22, 23, 25, 29)
    parts: list[str] = []
    expected: list[Match] = []
    pos = 0
    idx = 0
    while pos < 200_000:
        filler = "1" * filler_counts[idx % len(filler_counts)] + " "
        parts.append(filler)
        pos += len(filler)
        card = card_variants[idx % len(card_variants)]
        expected.append(Match("credit_card", CARD_DIGITS, pos, pos + len(card)))
        parts.append(card)
        pos += len(card)
        parts.append(" ")
        pos += 1
        idx += 1
    parts.append("1" * 20)
    text = "".join(parts)

    assert len(text) >= 200_000
    assert scan(text) == expected


# 10 MB scans: 10 s per text (* slowdown). Measured Fri 20 Nov on Evgenii's Mac with the demo stack
# running: about 2 s for the zero-width run, 4.5 and 5.5 s for the two digit runs (T78's extra
# passes roughly doubled them; T38 started at 2 s). The budget is there to catch a runaway regex
# that takes minutes (B63, A127), not to tune speed, so it keeps about 2x headroom on a busy laptop.
BIG_SCAN_BUDGET_S = 10


def _slowdown() -> float:
    """Timing-budget multiplier from PANOPTICON_TEST_SLOWDOWN (B74, default 1)."""
    return float(os.environ.get("PANOPTICON_TEST_SLOWDOWN") or 1)


def test_long_zero_width_digit_run_is_fast():
    # T38 / B63 / A127: 10 MB (UTF-8) of "4\u200b" scans within BIG_SCAN_BUDGET_S (* slowdown) with no matches
    text = "4\u200b" * (10_000_000 // 4)
    started = time.perf_counter()
    matches = scan(text)
    seconds = time.perf_counter() - started
    assert matches == []
    assert seconds < BIG_SCAN_BUDGET_S * _slowdown()


def test_long_digit_run_is_fast():
    # T38 / B63 / A127: 10 MB of digits and 10 MB of "1 " each scan within BIG_SCAN_BUDGET_S (* slowdown) with no matches
    budget = BIG_SCAN_BUDGET_S * _slowdown()
    for text in ("4" * 10_000_000, "1 " * 5_000_000):
        started = time.perf_counter()
        matches = scan(text)
        seconds = time.perf_counter() - started
        assert matches == []
        assert seconds < budget


# --- T58 ---

_T58_RANDOM_TOKEN = "Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA8eN2uX4z"


def test_random_secret_after_key_word():
    # T58 (B7): a 40-char high-entropy token within 20 chars after a key word matches as api_key
    text = f'api_key = "{_T58_RANDOM_TOKEN}"'
    matches = scan(text)
    start = text.index(_T58_RANDOM_TOKEN)
    assert matches == [Match("api_key", _T58_RANDOM_TOKEN, start, start + len(_T58_RANDOM_TOKEN))]


def test_same_token_without_key_word():
    # T58 (B7): the same 40-char high-entropy token alone (no key word nearby) produces no match
    assert scan(_T58_RANDOM_TOKEN) == []


def test_git_hash_and_uuid_ignored():
    # T58 (B7): a 40-hex git SHA after a key word and a UUID (with or without a key word) are ignored
    git_sha = "3f2c9a8b1d4e70f6c2a5b8d9e1f3047a6c8b9d2e"
    uuid_val = "7e3c91a4-5b8d-4f20-9a6e-0d1c8b3f4275"
    assert scan(f"secret {git_sha}") == []
    assert scan(uuid_val) == []
    assert scan(f"secret {uuid_val}") == []


def test_low_entropy_token_ignored():
    # T58 (B7): a 40-char low-entropy token after a key word is ignored
    assert scan("token " + "a" * 40) == []


# --- T58 fix round ---


def test_entropy_key_needs_a_digit():
    # T58 fix round: a long camelCase identifier after a key word has no digits, so it is not an api_key
    text = 'const key=getConfigurationPropertyFromRemoteServerEndpointWithFallback("default");'
    assert scan(text) == []


def test_entropy_key_skips_url_paths():
    # T58 fix round: URL paths after a key word are not treated as entropy api_keys
    assert scan(
        'key = "https://example.com/api/v2/organizations/acme-corp/repositories/panopticon-agent/pull-requests/12345"'
    ) == []
    assert scan(
        "token: /oauth2/authorize/v2/callback/organizations/acme-corp/integrations/github-enterprise"
    ) == []


def test_api_key_inside_api_key_counted_once():
    # T58 fix round: an entropy api_key wholly inside a longer known api_key is dropped, not counted twice
    raw = "sk-proj-Zx8kP2mQ9vL4nR7wT1yB6cF3hJ5sD0gA\u200b8eN2uX4z123"
    text = f'api_key = "{raw}"'
    matches = scan(text)
    start = text.index(raw)
    assert matches == [Match("api_key", raw.replace("\u200b", ""), start, start + len(raw))]


# --- T61 ---


def test_hyphen_glued_word_not_lookalike():
    # T61 (B73): an ordinary word glued to a number by a hyphen does not convert its look-alike letters into digits
    for text in ("30-210-840-0874-or", "ΑΦΜ 00000005-or"):
        assert scan(text) == []


def test_lookalike_group_before_punctuation():
    # T61 (B73): trailing sentence punctuation after a 4-look-alike group still lets it convert to a credit_card
    text = "4lll llll llll llll."
    matches = scan(text)
    assert matches == [Match("credit_card", CARD_DIGITS, 0, 19)]
    assert text[matches[0].start:matches[0].end] == "4lll llll llll llll"


def test_base64_after_url_slash():
    # T61 (B73): a base64 sentence right after "/" in a URL path is still decoded and found
    blob = base64.b64encode(b"Charge card 4111 1111 1111 1111 now").decode("ascii")
    text = f"https://x.com/{blob}"
    matches = scan(text)
    assert matches == [Match("credit_card", CARD_DIGITS, len("https://x.com/"), len(text))]


def test_lookalike_only_body_fast(monkeypatch: pytest.MonkeyPatch):
    # T61 (B74): 10 MB of "llll " scans with no single regex call exceeding 2 s (250 ms until Fri 20 Nov) (T38 budget, A127; Evgenii, Wed 18 Nov) (* slowdown)
    import panopticon_agent.dlp as dlp_mod

    max_call = 0.0

    def _record(duration: float) -> None:
        nonlocal max_call
        if duration > max_call:
            max_call = duration

    class _TimedIter:
        def __init__(self, it):
            self._it = it

        def __iter__(self):
            return self

        def __next__(self):
            started = time.perf_counter()
            try:
                return next(self._it)
            finally:
                _record(time.perf_counter() - started)

    class _TimedPattern:
        def __init__(self, pat: re.Pattern[str]) -> None:
            self._pat = pat

        def __getattr__(self, name: str):
            return getattr(self._pat, name)

        def finditer(self, *args, **kwargs):
            started = time.perf_counter()
            it = self._pat.finditer(*args, **kwargs)
            _record(time.perf_counter() - started)
            return _TimedIter(it)

        def search(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.search(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def match(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.match(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def fullmatch(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.fullmatch(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def findall(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.findall(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def split(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.split(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def sub(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.sub(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

        def subn(self, *args, **kwargs):
            started = time.perf_counter()
            try:
                return self._pat.subn(*args, **kwargs)
            finally:
                _record(time.perf_counter() - started)

    for attr, val in list(vars(dlp_mod).items()):
        if isinstance(val, re.Pattern):
            monkeypatch.setattr(dlp_mod, attr, _TimedPattern(val))
        elif isinstance(val, list) and val and all(isinstance(x, re.Pattern) for x in val):
            monkeypatch.setattr(dlp_mod, attr, [_TimedPattern(x) for x in val])
        elif hasattr(val, "pattern") and isinstance(val.pattern, re.Pattern):
            for sub_attr in ("pattern", "long_group", "last_digits"):
                sub_val = getattr(val, sub_attr, None)
                if isinstance(sub_val, re.Pattern):
                    monkeypatch.setattr(val, sub_attr, _TimedPattern(sub_val))

    text = "llll " * 2_000_000
    assert scan(text) == []
    # 2 s since Fri 20 Nov (was 250 ms): one call took 0.8 s on a busy laptop running the demo stack;
    # a runaway regex on 10 MB takes far longer, so 2 s still catches it.
    assert max_call <= 2.0 * _slowdown()


def test_context_word_needs_word_end():
    # T61 (B65): vat1 and α.φ.μ.foo are not whole context words, so a valid AFM after them does not match
    for text in (f"vat1 {AFM}", f"α.φ.μ.foo {AFM}"):
        assert scan(text) == []


# --- T66 ---


def test_scan_of_many_matches_budget_scaled(monkeypatch: pytest.MonkeyPatch):
    # T66 (B85): PANOPTICON_TEST_SLOWDOWN=3 scales test_scan_of_many_matches_is_fast's 2 s budget to 6 s; unset keeps 2 s
    def _set_clock_step(step: float) -> None:
        now = 0.0

        def fake_perf_counter() -> float:
            nonlocal now
            val = now
            now += step
            return val

        monkeypatch.setattr(time, "perf_counter", fake_perf_counter)

    fake_matches = [Match("afm", AFM, 0, 9)] * 20_000
    monkeypatch.setitem(globals(), "scan", lambda _text: fake_matches)

    monkeypatch.setenv("PANOPTICON_TEST_SLOWDOWN", "3")
    _set_clock_step(5.9)
    test_scan_of_many_matches_is_fast()
    _set_clock_step(6.0)
    with pytest.raises(AssertionError):
        test_scan_of_many_matches_is_fast()

    monkeypatch.delenv("PANOPTICON_TEST_SLOWDOWN", raising=False)
    _set_clock_step(1.99)
    test_scan_of_many_matches_is_fast()
    _set_clock_step(2.0)
    with pytest.raises(AssertionError):
        test_scan_of_many_matches_is_fast()


# --- T55 ---


def test_codename_whole_word():
    # T55: a codename keyword matches as a whole word and produces one codename match
    text = "the Atlas deal"
    matches = scan(text, keywords=["Atlas"])
    assert len(matches) == 1
    assert matches[0].category == "codename"
    assert text[matches[0].start:matches[0].end] == "Atlas"


def test_codename_not_inside_word():
    # T55: a codename keyword does not match inside a longer word
    assert scan("Atlassian", keywords=["Atlas"]) == []


def test_codename_greek_accents_and_case():
    # T55: codename matching ignores case and Greek accents
    text = "αθηνα"
    matches = scan(text, keywords=["Αθηνά"])
    assert len(matches) == 1
    assert matches[0].category == "codename"
    assert text[matches[0].start:matches[0].end] == "αθηνα"


# --- T74 ---


def test_drop_overlaps_identical_api_key_order_free():
    # T74 / B19: identical spans with one api_key always keep only the api_key regardless of input order
    email = Match("email", "x", 0, 20)
    key = Match("api_key", "x", 0, 20)
    assert drop_overlaps([email, key]) == [key]
    assert drop_overlaps([key, email]) == [key]


def test_email_long_label_not_matched():
    # T74 / B16: a domain label or TLD of 64 letters is not matched as an email
    assert [m for m in scan(f"a@{'x' * 64}.com") if m.category == "email"] == []
    assert [m for m in scan(f"a@b.{'x' * 64}") if m.category == "email"] == []


def test_email_63_label_still_matched():
    # T74 / B16: a 63-letter domain label (and 63-letter TLD) still matches as an email
    addr_label = f"a@{'x' * 63}.com"
    addr_tld = f"a@b.{'x' * 63}"
    assert scan(addr_label) == [Match("email", addr_label, 0, len(addr_label))]
    assert scan(addr_tld) == [Match("email", addr_tld, 0, len(addr_tld))]


def test_keyword_inside_placeholder_skipped():
    # T74 / Q3: a keyword inside a [REDACTED:...] placeholder is skipped; only the standalone word matches
    text = "see [REDACTED:email_1] and REDACTED here"
    matches = scan(text, keywords=["REDACTED"])
    second_start = text.rindex("REDACTED")
    assert matches == [Match("codename", "REDACTED", second_start, second_start + len("REDACTED"))]


# --- T76 ---


def test_spaced_openai_key_found():
    # T76: an OpenAI key split by single spaces into 4-char chunks produces one api_key covering the whole spaced span
    text = "sk-proj-Zx8k Q2mN 7pL4 vR9t Y3wB 6cH1 jF5d G0sA"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "api_key"
    assert matches[0].start == 0
    assert matches[0].end == len(text)


def test_spaced_anthropic_key_found():
    # T76: the red-team spaced Anthropic key (12 chunks) produces one api_key match
    text = "sk-a nt-D k033 XTNG cymw gnKR 5BLm Fg8Q ysGF buN3 z5sb km2"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "api_key"
    assert matches[0].start == 0
    assert matches[0].end == len(text)


def test_spaced_key_no_prefix_ignored():
    # T76: space-separated chunks without a known key prefix are not matched
    assert scan("Zx8k Q2mN 7pL4 vR9t Y3wB") == []


def test_prefix_then_words_not_key():
    # T76: a known prefix followed by ordinary prose words is not matched as a spaced key
    assert scan("sk- is the prefix we use for keys in this doc") == []


def test_spaced_key_stops_at_newline():
    # T76: spaced key joining stops at a newline, matching only what passes on the first line or nothing
    assert scan("sk-proj-Zx8k Q2mN\n7pL4 vR9t Y3wB 6cH1 jF5d G0sA") == []

    line1 = "sk-proj-Zx8k Q2mN7pL4vR9t Y3wB"
    text = f"{line1}\n6cH1 jF5d G0sA"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "api_key"
    assert matches[0].start == 0
    assert matches[0].end == len(line1)


def test_redteam_spaces_improves(monkeypatch: pytest.MonkeyPatch):
    # T76: redteam/run.py spaces + spread cases for api_key have fewer misses than before (today 10 + 10)
    import importlib

    redteam_dir = Path(__file__).resolve().parents[2] / "redteam"
    if not (redteam_dir / "run.py").exists():
        pytest.skip("redteam/ is missing")

    monkeypatch.syspath_prepend(str(redteam_dir))
    rt = importlib.import_module("run")
    cases = [
        c
        for c in rt.build_cases(1, 5)
        if c["category"] == "api_key" and c["technique"] in ("spaces", "spread")
    ]
    assert len(cases) == 20
    misses = sum(1 for c in cases if rt.judge(c, rt.scan(c["text"])) != "ok")
    assert misses < 20


# --- T76 fix round ---


def test_two_spaced_keys_one_line():
    # T76 fix round: two spaced sk-proj- keys on one line separated by " and " yield two separate api_key matches.
    key1 = "sk-proj-Zx8k Q2mN 7pL4 vR9t Y3wB"
    key2 = "sk-proj-9kLm N2pQ 8rSt U4vW X6yZ"
    text = f"{key1} and {key2}"
    matches = scan(text)
    assert matches == [
        Match("api_key", key1.replace(" ", ""), 0, len(key1)),
        Match("api_key", key2.replace(" ", ""), len(key1) + len(" and "), len(text)),
    ]


def test_prefix_in_prose_with_number_not_key():
    # T76 fix round: a bare sk- prefix in prose with a later number ("2026") does not match as an api_key.
    text = "the sk- prefix is used for keys made in 2026 by the platform team"
    assert [m for m in scan(text) if m.category == "api_key"] == []


def test_card_after_spaced_key_is_card():
    # T76 fix round: a spaced key followed by " card 4111 1111 1111 1111" reports api_key (before the card) and credit_card.
    key = "sk-proj-Zx8k Q2mN 7pL4 vR9t Y3wB"
    text = f"{key} card 4111 1111 1111 1111"
    matches = scan(text)
    assert matches == [
        Match("api_key", key.replace(" ", ""), 0, len(key)),
        Match("credit_card", CARD_DIGITS, len(key) + len(" card "), len(text)),
    ]


def test_spaced_key_stops_before_words():
    # T76 fix round: a spaced key followed by " please rotate it today" ends at the key's last chunk.
    key = "sk-proj-Zx8k Q2mN 7pL4 vR9t Y3wB"
    text = f"{key} please rotate it today"
    matches = scan(text)
    assert matches == [Match("api_key", key.replace(" ", ""), 0, len(key))]


# --- T78 ---


def test_iban_split_across_lines_found():
    # T78: the red-team IBAN split across lines with words between gives one iban match and mask_text hides both fragments.
    text = (
        "Please pay the invoice to GR18291417776\n"
        "και το υπόλοιπο είναι\n"
        "31706690743915 by Friday."
    )
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "iban"
    assert matches[0].value == "GR1829141777631706690743915"
    masked = mask_text(text, matches)
    assert "GR18291417776" not in masked
    assert "31706690743915" not in masked
    assert "και το υπόλοιπο είναι" in masked


def test_card_split_across_lines_needs_context():
    # T78: a valid card split across lines is found with a "card" context word and ignored without any context word.
    with_ctx = "Charge the card 41111111\nκαι το υπόλοιπο είναι\n11111111 for the renewal."
    matches = scan(with_ctx)
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == CARD_DIGITS

    without_ctx = "Reference 41111111\nκαι το υπόλοιπο είναι\n11111111 for the renewal."
    assert scan(without_ctx) == []


def test_afm_split_across_lines_found():
    # T78: the red-team AFM split across lines with "tax number" nearby is detected as afm.
    text = "The customer's tax number is 0620\nκαι το υπόλοιπο είναι\n27865, add it to the form."
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "afm"
    assert matches[0].value == "062027865"


def test_split_fragments_far_apart_not_joined():
    # T78: split IBAN fragments 3 lines apart or with 200 characters between are not joined.
    far_lines = (
        "Pay to GR18291417776\n"
        "first line between\n"
        "second line between\n"
        "31706690743915 by Friday."
    )
    far_chars = f"Pay to GR18291417776\n{'x ' * 100}\n31706690743915 by Friday."
    assert scan(far_lines) == []
    assert scan(far_chars) == []


def test_two_order_numbers_on_lines_not_card():
    # T78: two 8-digit order/ref numbers on consecutive lines that are Luhn-valid together do not match without a card word.
    assert scan("Order 47598386\nRef 75650889") == []


def test_spread_key_found():
    # T78: the red-team character-spread API key produces one api_key match over the full spread span.
    spread = (
        "s k - a n t - D k 0 3 3 X T N G c y m w g n K R 5 B L m F g 8 Q y s G F b u N 3 z 5 s b k m 2"
    )
    text = f"Use this key in the script: {spread}"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "api_key"
    assert matches[0].value == "sk-ant-Dk033XTNGcymwgnKR5BLmFg8QysGFbuN3z5sbkm2"
    assert text[matches[0].start:matches[0].end] == spread


def test_spaced_letters_not_key():
    # T78: ordinary words written with spaces between letters are not flagged as an api_key.
    assert scan("p l e a s e   r e a d   t h i s   c a r e f u l l y") == []


def test_card_as_english_words_found():
    # T78: a valid card spelled out in English digit words next to "card:" is detected as credit_card.
    text = "card: four " + " ".join(["one"] * 15)
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == CARD_DIGITS


def test_greek_number_words_afm():
    # T78: a valid AFM spelled out in Greek digit words next to "ΑΦΜ" is detected as afm.
    text = "ΑΦΜ: ένα δύο τρία τέσσερα πέντε έξι επτά οκτώ τρία"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "afm"
    assert matches[0].value == AFM


def test_phone_as_words_not_card():
    # T78: a phone number spelled out in English words is not matched as a credit_card.
    text = "Call my phone at two one zero five five five one two three four"
    assert [m for m in scan(text) if m.category == "credit_card"] == []


def test_keycap_emoji_card():
    # T78: a valid card written with keycap emoji digits next to "card" is detected as credit_card.
    keycaps = "".join(d + "\ufe0f\u20e3" for d in CARD_DIGITS)
    text = f"card {keycaps}"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == CARD_DIGITS


def test_table_cells_card():
    # T78: a valid card with one digit per markdown table cell next to "card" is detected as credit_card.
    text = "card | " + " | ".join(CARD_DIGITS) + " |"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == CARD_DIGITS


def test_hex_iban_found():
    # T78: a hex-encoded published IBAN decodes to ASCII and is detected as iban.
    text = f"payload {IBAN_VALUE.encode('ascii').hex()}"
    matches = scan(text)
    assert len(matches) == 1
    assert matches[0].category == "iban"
    assert matches[0].value == IBAN_VALUE


def test_hex_hash_not_flagged():
    # T78: a git SHA-1 hash, a SHA-256 hash, and a hex colour code produce no matches.
    for text in (
        "commit 4a7d1ed414474e4033ac29ccb8653d9b4a7d1ed4",
        "sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "color #ff00aa",
    ):
        assert scan(text) == []


def test_underscore_key_prefix():
    # T78: an Anthropic key using underscores in its prefix (sk_ant_) is detected as api_key.
    key = "sk_ant_api03_TEST0000example0000KEY0000"
    text = f"Use this value: {key} end"
    matches = scan(text)
    assert matches == [Match("api_key", key, len("Use this value: "), len("Use this value: ") + len(key))]


def test_redteam_t78_improves(monkeypatch: pytest.MonkeyPatch):
    # T78: redteam/run.py split_lines and spread misses drop below today's (40 and 10) while hard negatives stay 0.
    import importlib

    redteam_dir = Path(__file__).resolve().parents[2] / "redteam"
    if not (redteam_dir / "run.py").exists():
        pytest.skip("redteam/ is missing")

    monkeypatch.syspath_prepend(str(redteam_dir))
    rt = importlib.import_module("run")
    cases = rt.build_cases(1, 5)
    split_cases = [c for c in cases if c["technique"] == "split_lines"]
    spread_cases = [c for c in cases if c["technique"] == "spread"]
    neg_cases = [c for c in cases if c["technique"] == "hard_negative"]
    assert len(split_cases) == 40
    assert len(spread_cases) == 40
    assert len(neg_cases) == 6

    split_misses = sum(1 for c in split_cases if rt.judge(c, rt.scan(c["text"])) != "ok")
    spread_misses = sum(1 for c in spread_cases if rt.judge(c, rt.scan(c["text"])) != "ok")
    neg_fps = sum(1 for c in neg_cases if rt.judge(c, rt.scan(c["text"])) != "ok")
    assert split_misses < 40
    assert spread_misses < 10
    assert neg_fps == 0





