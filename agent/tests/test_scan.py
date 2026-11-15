"""T2a: scan() and drop_overlaps() (panopticon_agent/dlp/__init__.py).

The tests follow the T2a card in docs/TASKS.md. scan(text) runs every checksum
detector (credit_card, iban, afm, amka) and returns Match records with no overlaps
(A17: the longer match stays; on a tie, the one that starts first).

Match.value is the normalised value (digits only; IBAN in capitals without spaces).
start/end point at the raw text, separators included.

Test values: Visa's published test card, the Greek example from the IBAN registry,
and a made-up AFM and AMKA that pass their checks. Nothing is real data.
"""
import time

from panopticon_agent.dlp import Match, drop_overlaps, find_cards, scan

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


# --- drop_overlaps (A17). The values are placeholders; only the positions matter. ---

def test_drop_overlaps_longer_wins():
    long = Match("credit_card", "x", 0, 19)   # 19 characters
    short = Match("afm", "y", 15, 24)         # 9 characters, overlaps the end of the long one
    # The loser is handed over first, so "keep whatever came first in the list" is not enough
    assert drop_overlaps([short, long]) == [long]


def test_drop_overlaps_tie_keeps_earlier():
    earlier = Match("afm", "x", 0, 9)    # 9 characters
    later = Match("afm", "y", 5, 14)     # 9 characters too
    assert drop_overlaps([later, earlier]) == [earlier]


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
    assert [m.category for m in matches] == ["iban", "iban"]
    assert [m.value for m in matches] == [IBAN_VALUE, DE_IBAN_VALUE]


def test_scan_finds_iban_after_code_like_token():
    # "FY26" is 2 letters + 2 digits, so it looks like the start of an IBAN.
    # It fails the checksum, and that must not swallow the real IBAN behind it.
    text = "FY26 GR16 0110 1250 0000 0001 2300 695"
    matches = scan(text)
    assert [m.category for m in matches] == ["iban"]
    assert matches[0].start == 5


def test_scan_finds_lowercase_iban():
    matches = scan("gr16 0110 1250 0000 0001 2300 695")
    assert len(matches) == 1
    assert matches[0].value == IBAN_VALUE   # the value is always in capitals


def test_scan_finds_iban_with_dashes():
    matches = scan("GR16-0110-1250-0000-0001-2300-695")
    assert len(matches) == 1
    assert matches[0].value == IBAN_VALUE


def test_scan_long_capital_text_is_fast():
    # 35,000 characters of capital words after an IBAN-like start. Nothing in it is an
    # IBAN; the point is that looking must not take long (the proxy holds the request
    # while it scans).
    text = "FY26 " + "REPORT " * 5000
    started = time.perf_counter()
    matches = scan(text)
    seconds = time.perf_counter() - started
    assert matches == []
    assert seconds < 1


def test_scan_afm_inside_iban_is_reported_once():
    # Made up: an IBAN-shaped value that passes mod-97 and has the valid AFM 123456783
    # inside it. Both detectors fire; A17 keeps the longer one, the IBAN.
    matches = scan("GB77 WEST 123456783 AB")
    assert matches == [Match("iban", "GB77WEST123456783AB", 0, 22)]
