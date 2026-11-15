"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio.

scan(text) is the entry point (T2a). For every tier 1 category a regex finds
candidates and a checksum validator from validators.py confirms them (A6), so a
random number that merely looks right is dropped. Each hit becomes a Match with the
normalised value and the raw position (A13). When two hits cover the same stretch of
text, drop_overlaps() keeps one (A17), so each stretch is counted under one category.

find_cards() is the older card-only function; the proxy still calls it until it
switches to scan() (T6).
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, field

from .validators import IBAN_LENGTHS, afm_ok, amka_ok, card_ok, iban_ok


@dataclass(frozen=True)
class Match:
    """One thing a detector found: what kind, the value, and where it sits in the text (A13).

    events.py turns a list of these plus the text into counts, a masked snippet and
    a keyed hash. value is raw sensitive data: it stays in memory and never goes
    into an event, a log line or the queue. frozen=True so nobody changes it on the way.
    repr=False on value keeps it out of repr(), which is what a log line, a traceback
    or a debugger prints: Match(category='credit_card', start=5, end=24).
    """
    category: str   # a dlp_category from the contract: "credit_card", "iban", ...
    value: str = field(repr=False)  # the matched value as the detector normalises it (card: digits only). Never leaves the machine.
    start: int      # where the match starts in the scanned text
    end: int        # one past its last character: text[start:end] is the raw match


# A digit, then 12-18 more digits, each optionally preceded by a space or dash
# (?<!\d) and (?!\d) mean not glued to other digits

CARD_CANDIDATE = re.compile(r"(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)")

def find_cards(text: str) -> list[str]:
    """Return every valid card number in the text, as digits only"""
    found = []
    for m in CARD_CANDIDATE.finditer(text):
        digits = m.group().replace(" ", "").replace("-","")
        if card_ok(digits):
            found.append(digits)
    return found


# --- scan() and its detectors (T2a) ---

# Start of an IBAN candidate: 2 letters (country code) and 2 digits (check digits),
# capitals or lowercase, not preceded by an ASCII letter or digit.
# Source: T2a card ("Second fix round for T2a") and A20 (docs/DECISIONS.md). Sure.
IBAN_START = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]{2}[0-9]{2}")

# AFM: exactly 9 digits, AMKA: exactly 11 digits, neither glued to another digit.
# (?<![0-9]) and (?![0-9]) do the "not glued" part, so a 12-digit number is not an AFM.
# [0-9] instead of \d: in Python \d also matches digits from other scripts.
# Source: the T2a card; lengths from the architecture doc's DLP table. Sure.
AFM_CANDIDATE = re.compile(r"(?<![0-9])[0-9]{9}(?![0-9])")
AMKA_CANDIDATE = re.compile(r"(?<![0-9])[0-9]{11}(?![0-9])")


def _card_matches(text: str) -> list[Match]:
    """Valid card numbers with their positions. Same rule as find_cards (A7)."""
    found = []
    for m in CARD_CANDIDATE.finditer(text):
        digits = m.group().replace(" ", "").replace("-", "")
        if card_ok(digits):
            # start/end cover the raw text, spaces and dashes included
            found.append(Match("credit_card", digits, m.start(), m.end()))
    return found


def _take_iban_candidate(text: str, start: int, target_len: int) -> tuple[str, int] | None:
    """From `start` (where 2 letters + 2 digits begin), take `target_len` letters/digits
    with at most one space or dash between adjacent characters (A20).

    Returns (normalised_uppercase_value, end_index) if all `target_len` characters are
    present and the character right after the last one is not a letter or digit;
    otherwise None.
    """
    chars = [text[start : start + 4].upper()]
    i = start + 4
    for _ in range(target_len - 4):
        if i < len(text) and text[i] in (" ", "-"):
            i += 1
        if i >= len(text) or not (text[i].isascii() and text[i].isalnum()):
            return None
        chars.append(text[i].upper())
        i += 1

    # The character after the last one must not be a letter or digit (A20)
    if i < len(text) and text[i].isascii() and text[i].isalnum():
        return None
    return "".join(chars), i


def _iban_matches(text: str) -> list[Match]:
    """Valid IBANs with their positions; value in capitals with no spaces or dashes (A20)."""
    found = []
    pos = 0
    while m := IBAN_START.search(text, pos):
        start = m.start()
        country = m.group()[:2].upper()
        target_len = IBAN_LENGTHS.get(country)
        if target_len is None:
            pos = start + 1
            continue

        # One try at the country's exact length; no retries at shorter lengths (A20)
        candidate = _take_iban_candidate(text, start, target_len)
        if candidate is not None:
            value, end = candidate
            if iban_ok(value):
                found.append(Match("iban", value, start, end))
                pos = end
                continue

        pos = start + 1
    return found


def _digit_matches(text: str, candidate: re.Pattern[str], ok: Callable[[str], bool],
                   category: str) -> list[Match]:
    """Runs of digits found by `candidate` that pass the checksum `ok` (AFM, AMKA)."""
    found = []
    for m in candidate.finditer(text):
        # The regex only matches plain digits, so the value is already normalised
        if ok(m.group()):
            found.append(Match(category, m.group(), m.start(), m.end()))
    return found


def drop_overlaps(matches: list[Match]) -> list[Match]:
    """Keep one match per stretch of text (A17): longer wins, tie -> earlier start.
    The result is sorted by start."""
    # Best first: the longest raw stretch (end - start), and on equal length the one
    # that starts first. sorted() is stable, so two with the same length and start
    # keep the order they were handed over in.
    best_first = sorted(matches, key=lambda m: (-(m.end - m.start), m.start))

    kept: list[Match] = []
    for match in best_first:
        # Two stretches overlap when each starts before the other ends.
        # end is one past the last character, so (0, 5) and (5, 10) only touch.
        overlaps = any(match.start < k.end and k.start < match.end for k in kept)
        if not overlaps:
            kept.append(match)

    return sorted(kept, key=lambda m: m.start)


def scan(text: str) -> list[Match]:
    """Every tier 1 detector over the text, then drop_overlaps. Sorted by start."""
    matches = (
        _card_matches(text)
        + _iban_matches(text)
        + _digit_matches(text, AFM_CANDIDATE, afm_ok, "afm")
        + _digit_matches(text, AMKA_CANDIDATE, amka_ok, "amka")
    )
    return drop_overlaps(matches)
