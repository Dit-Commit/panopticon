"""ΤΟ ΜΟΝΟ αρχείο που αλλάζεις για να συνδέσεις το DLP της ομάδας.

scan(text) πρέπει να επιστρέφει πάντα αυτό το σχήμα:
    {"matches": [{"category": "iban", "value": "GR16..."}, ...],
     "masked": "το κείμενο με τις τιμές μασκαρισμένες"}

Ποιο DLP χτυπάμε (TARGET), με env var REDTEAM_TARGET ή `run.py --target`:
    team          ΕΠΙΛΟΓΗ Α: το πραγματικό agent/panopticon_agent/dlp (default)
    reference     ΕΠΙΛΟΓΗ Β: ο μικρός detector μετά τον γύρο 1 (decode + homoglyphs)
    reference-v0  ΕΠΙΛΟΓΗ Β: ο μικρός detector όπως ήταν πριν από κάθε fix (γύρος 0)
"""
import base64
import os
import re
import sys
import unicodedata
import urllib.parse
from pathlib import Path

TARGETS = ("team", "reference", "reference-v0")
TARGET = os.environ.get("REDTEAM_TARGET", "team")

# Τα ονόματα κατηγοριών του team DLP -> τα ονόματα που περιμένει το harness (data contract).
# Ό,τι δεν είναι εδώ περνάει όπως είναι (iban, credit_card, api_key, email, amka).
_TEAM_CATEGORY = {"afm": "national_id"}

_AGENT_DIR = Path(__file__).resolve().parent.parent / "agent"


def scan(text: str) -> dict:
    if TARGET == "team":
        return _team_scan(text)
    if TARGET == "reference":
        return _reference_scan(text, normalize)
    if TARGET == "reference-v0":
        return _reference_scan(text, normalize_v0)
    raise ValueError(f"άγνωστο target {TARGET!r}, διάλεξε ένα από {TARGETS}")


# ===== ΕΠΙΛΟΓΗ Α: το DLP της ομάδας (tier 1: regex + checksum) =====

def _team_scan(text: str) -> dict:
    if str(_AGENT_DIR) not in sys.path:
        sys.path.insert(0, str(_AGENT_DIR))
    # dlp.scan(text) -> list[Match(category, value, start, end)]
    # redact.mask_text(text, matches) -> κείμενο με "[REDACTED:<category>]" στη θέση κάθε τιμής
    from panopticon_agent.dlp import scan as team_scan
    from panopticon_agent.redact import mask_text

    result = team_scan(text)
    return {
        "matches": [{"category": _TEAM_CATEGORY.get(m.category, m.category), "value": m.value}
                    for m in result],
        "masked": mask_text(text, result),
    }


# ---------------------------------------------------------------------------
# ΕΠΙΛΟΓΗ Β: μικρός tier-1 detector. Αντιγράφει τη λογική του Panopticon:
# normalize -> regex -> checksum. Είναι επίτηδες ατελής. Ο mutator θα σου δείξει πού.
# ---------------------------------------------------------------------------

_ZERO_WIDTH = re.compile("[​‌‍﻿]")
_SEP_IN_DIGITS = re.compile(r"(?<=[0-9A-Z])[ \-.](?=[0-9A-Z])")


def normalize_v0(text: str) -> str:
    """Γύρος 0: ο αρχικός normalizer του οδηγού."""
    t = unicodedata.normalize("NFKC", text)      # φτιάχνει τα fullwidth ψηφία
    t = _ZERO_WIDTH.sub("", t)                   # αφαιρεί αόρατους χαρακτήρες
    for _ in range(3):                           # κολλάει "GR16 0110 1250" -> "GR1601101250"
        t = _SEP_IN_DIGITS.sub("", t)
    return t


# --- Γύρος 1 (βήμα 6 του οδηγού): URL decode, Base64 decode, ομοιόγλυφοι ---

_HOMOGLYPH_BACK = str.maketrans({"Ο": "0", "l": "1", "Α": "A", "Ε": "E",
                                 "I": "1", "O": "0"})
_B64 = re.compile(r"[A-Za-z0-9+/]{24,}={0,2}")


def _decode_layers(t: str) -> str:
    """URL-decode, και κάθε μεγάλο Base64 token το αποκωδικοποιεί και το κολλάει δίπλα."""
    t = urllib.parse.unquote(t)
    extra = []
    for m in _B64.finditer(t):
        try:
            extra.append(base64.b64decode(m.group(0) + "==").decode("utf-8"))
        except Exception:
            pass
    return t + " " + " ".join(extra)


def normalize(text: str) -> str:
    """Γύρος 1: ό,τι κάνει ο v0, συν decode layers και αντίστροφο homoglyph mapping."""
    t = _decode_layers(text)
    t = unicodedata.normalize("NFKC", t)
    t = _ZERO_WIDTH.sub("", t)
    for _ in range(3):
        t = _SEP_IN_DIGITS.sub("", t)
    t = _SEP_IN_DIGITS.sub("", t.translate(_HOMOGLYPH_BACK))
    return t


def _iban_ok(s: str) -> bool:
    moved = s[4:] + s[:4]
    return int("".join(str(int(c, 36)) for c in moved)) % 97 == 1


def _luhn_ok(s: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(s)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def _afm_ok(s: str) -> bool:
    total = sum(int(d) * (2 ** (8 - i)) for i, d in enumerate(s[:8]))
    return (total % 11) % 10 == int(s[8])


_PATTERNS = [
    ("iban",        re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b"), _iban_ok),
    ("credit_card", re.compile(r"\b[2-6]\d{12,18}\b"),             _luhn_ok),
    ("national_id", re.compile(r"\b\d{9}\b"),                      _afm_ok),
    ("api_key",     re.compile(r"\bsk-(?:ant-)?[A-Za-z0-9_\-]{20,}"), lambda s: True),
]


def _mask(value: str) -> str:
    return "*" * (len(value) - 4) + value[-4:]


def _reference_scan(text: str, normalizer=normalize) -> dict:
    t = normalizer(text)
    matches, masked = [], t
    for category, pattern, valid in _PATTERNS:
        for m in pattern.finditer(t):
            v = m.group(0)
            if valid(v):
                matches.append({"category": category, "value": v})
                masked = masked.replace(v, _mask(v))
    return {"matches": matches, "masked": masked}


if __name__ == "__main__":
    sample = "Το IBAN είναι GR16 0110 1250 0000 0001 2300 695 και η κάρτα 4111111111111111"
    for TARGET in TARGETS:
        print(f"[{TARGET}]", scan(sample))
