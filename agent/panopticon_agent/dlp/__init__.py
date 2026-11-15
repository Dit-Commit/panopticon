"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio."""

import re
from dataclasses import dataclass, field

from .validators import card_ok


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
