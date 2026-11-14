"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio."""

import re

from .validators import card_ok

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
