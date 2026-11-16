"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio.

scan(text) is the entry point (T2a). For the number categories (card, IBAN, AFM,
AMKA) a regex finds candidates and a checksum validator from validators.py confirms
them (A6), so a random number that merely looks right is dropped. api_key and email
(T2b) have no checksum: the regex alone decides, so their rules are strict (known key
prefixes only, A18; a real-looking domain, A23). Each hit becomes a Match with the
normalised value and the raw position (A13). When a hit lies wholly inside a longer
one (a card inside a key, an AFM inside an IBAN), drop_overlaps() drops the inner one,
so it is not counted twice (A27). Hits that only partly overlap are both kept, so both
get masked, and an api_key is never dropped (A27).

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


# --- What may sit inside a number (T28, A114) ---
#
# Separators are allowed by wider candidate patterns, not by scanning a cleaned-up copy
# of the text: Match.start/end then stay positions in the scanned text, so
# text[start:end] is the value as typed, and redaction, the snippet and the hash need no
# change (A13, A114 row 1). Match.value has the separators taken out.

# Characters that may separate the groups of a card or IBAN, and AFM / AMKA groups:
# space, no-break space (U+00A0, pasted from Word or PDFs), narrow no-break space
# (U+202F), tab, "-", en dash (U+2013), ".".
# Never a line break: the proxy joins separate JSON fields with "\n", and two numbers
# from two fields must not become one (A114 row 2).
# Source: T28 card, A114. Sure (by project decision).
SEPARATORS = " \u00a0\u202f\t-\u2013."

# Zero-width characters, allowed anywhere inside any number and not counted as
# separators: zero-width space (U+200B), zero-width non-joiner (U+200C), zero-width
# joiner (U+200D), byte order mark / zero-width no-break space (U+FEFF).
# Source: T28 card, A114. Sure (by project decision).
ZERO_WIDTH = "\u200b\u200c\u200d\ufeff"

# The same two sets as regex character classes. re.escape turns "-" and "." into
# literal characters inside [...].
_SEP = "[" + re.escape(SEPARATORS) + "]"
_ZW = "[" + re.escape(ZERO_WIDTH) + "]"

# The gap between two characters of a card or IBAN: zero-width characters anywhere,
# and at most two separators. A third separator in a row does not fit, so
# "4111   1111" (three spaces) breaks the number (A114).
# Linear: _ZW and _SEP share no character and neither holds a letter or digit, so
# there is only one way to read any gap.
_GAP = f"{_ZW}*(?:{_SEP}{_ZW}*){{0,2}}"

# Full-width digits and Latin letters (U+FF10-U+FF19, U+FF21-U+FF3A, U+FF41-U+FF5A)
# mapped one to one to ASCII before the patterns run. Each one sits exactly 0xFEE0
# above its ASCII twin (U+FF10 - 0xFEE0 = U+0030 "0"). One character stays one
# character, so positions do not move. NFKC is not used: it can change the length.
# Source: T28 card, A114; offsets from the Unicode "Halfwidth and Fullwidth Forms"
# block. Sure.
_FULLWIDTH_TO_ASCII = {
    code: code - 0xFEE0
    for first, last in ((0xFF10, 0xFF19), (0xFF21, 0xFF3A), (0xFF41, 0xFF5A))
    for code in range(first, last + 1)
}


def _to_ascii(text: str) -> str:
    """Full-width digits and letters to ASCII; same length as the input (A114)."""
    return text.translate(_FULLWIDTH_TO_ASCII)


def _without_gaps(raw: str) -> str:
    """The typed value with separators and zero-width characters taken out."""
    return "".join(ch for ch in raw if ch not in SEPARATORS and ch not in ZERO_WIDTH)


# A digit, then 12-18 more digits, each one after a gap (see _GAP).
# (?<!\d) and (?!\d) mean not glued to other digits. \d as before T28, so this
# part of the rule is unchanged.
CARD_CANDIDATE = re.compile(rf"(?<!\d)\d(?:{_GAP}\d){{12,18}}(?!\d)")

def find_cards(text: str) -> list[str]:
    """Return every valid card number in the text, as digits only. Same rule as scan() (A7)."""
    return [m.value for m in _card_matches(_to_ascii(text))]


# --- scan() and its detectors (T2a) ---

# Start of an IBAN candidate: 2 letters (country code) and 2 digits (check digits),
# capitals or lowercase, not preceded by an ASCII letter or digit, with a gap allowed
# between any two of the four (T28: "GR 16 ..." with a space after the country code).
# Source: T2a card ("Second fix round for T2a") and A20 (docs/DECISIONS.md); gaps A114. Sure.
IBAN_START = re.compile(rf"(?<![A-Za-z0-9])[A-Za-z]{_GAP}[A-Za-z]{_GAP}[0-9]{_GAP}[0-9]")

# AFM: 9 digits, or 3-3-3 with one separator between the groups ("123 456 783").
# AMKA: 11 digits, or 6-5 ("150385-00003": the date of birth, then the rest).
# Other groupings are not candidates: any separator anywhere would make many phone-like
# and id-like numbers candidates for a check that about 1 in 11 random numbers passes
# (A114 row 3). Zero-width characters may sit between any two digits.
# (?<![0-9]) and (?![0-9]) do the "not glued" part, so a 12-digit number is not an AFM.
# [0-9] instead of \d: in Python \d also matches digits from other scripts.
# Source: the T2a card; lengths from the architecture doc's DLP table; groupings A114. Sure.


def _digits(count: int) -> str:
    """Regex for `count` ASCII digits with zero-width characters allowed between them."""
    return f"[0-9](?:{_ZW}*[0-9]){{{count - 1}}}"


# One separator between two groups, zero-width characters allowed on either side
_GROUP_SEP = f"{_ZW}*{_SEP}{_ZW}*"

AFM_CANDIDATE = re.compile(
    rf"(?<![0-9])(?:{_digits(9)}"
    rf"|{_digits(3)}{_GROUP_SEP}{_digits(3)}{_GROUP_SEP}{_digits(3)})(?![0-9])"
)
AMKA_CANDIDATE = re.compile(
    rf"(?<![0-9])(?:{_digits(11)}|{_digits(6)}{_GROUP_SEP}{_digits(5)})(?![0-9])"
)


def _card_matches(text: str) -> list[Match]:
    """Valid card numbers with their positions. Same rule as find_cards (A7)."""
    found = []
    for m in CARD_CANDIDATE.finditer(text):
        digits = _without_gaps(m.group())
        if card_ok(digits):
            # start/end cover the raw text, separators included
            found.append(Match("credit_card", digits, m.start(), m.end()))
    return found


def _skip_gap(text: str, i: int) -> int | None:
    """Index of the first character at or after `i` that is not part of a gap: skips
    zero-width characters and at most two separators (A114). None if a third
    separator follows, so the IBAN is broken there."""
    separators = 0
    while i < len(text):
        if text[i] in ZERO_WIDTH:
            i += 1
        elif text[i] in SEPARATORS:
            separators += 1
            if separators > 2:
                return None
            i += 1
        else:
            break
    return i


def _take_iban_candidate(text: str, start: int, end_of_start: int,
                         target_len: int) -> tuple[str, int] | None:
    """From the IBAN start text[start:end_of_start] (2 letters + 2 digits, gaps allowed),
    take letters/digits up to `target_len` with a gap allowed before each (A20, A114).

    Returns (normalised_uppercase_value, end_index) if all `target_len` characters are
    present and the character right after the last one is not a letter or digit;
    otherwise None.
    """
    chars = [_without_gaps(text[start:end_of_start]).upper()]
    i = end_of_start
    for _ in range(target_len - 4):
        next_char = _skip_gap(text, i)
        if next_char is None:
            return None
        i = next_char
        if i >= len(text) or not (text[i].isascii() and text[i].isalnum()):
            return None
        chars.append(text[i].upper())
        i += 1

    # The character after the last one must not be a letter or digit (A20)
    if i < len(text) and text[i].isascii() and text[i].isalnum():
        return None
    return "".join(chars), i


def _iban_matches(text: str) -> list[Match]:
    """Valid IBANs with their positions; value in capitals with no separators (A20, A114)."""
    found = []
    pos = 0
    while m := IBAN_START.search(text, pos):
        start = m.start()
        country = _without_gaps(m.group())[:2].upper()
        target_len = IBAN_LENGTHS.get(country)
        if target_len is None:
            pos = start + 1
            continue

        # One try at the country's exact length; no retries at shorter lengths (A20)
        candidate = _take_iban_candidate(text, start, m.end(), target_len)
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
    """Digits found by `candidate` that pass the checksum `ok` (AFM, AMKA).
    The value has separators and zero-width characters taken out."""
    found = []
    for m in candidate.finditer(text):
        value = _without_gaps(m.group())
        if ok(value):
            found.append(Match(category, value, m.start(), m.end()))
    return found


# --- api_key and email detectors (T2b) ---

# What may sit right before or right after an API key: anything except a letter, digit,
# "_" or "-". The "before" side keeps task-..., desk-..., mask-... from starting a key at
# their "sk-"; the "after" side means a key is taken whole, never cut short (A22, T2b card).
_KEY_BEFORE = r"(?<![A-Za-z0-9_-])"
_KEY_AFTER = r"(?![A-Za-z0-9_-])"

# One regex per known prefix (A18: known prefixes only, no entropy rule).
# Keys are case-sensitive, so no re.IGNORECASE.
API_KEY_PATTERNS: list[re.Pattern[str]] = [
    # sk- (OpenAI; also sk-ant- Anthropic and sk-proj-): 20 or more of [A-Za-z0-9_-],
    # at least one of them a digit. The lookahead (?=...[0-9]) checks the digit.
    # Source: prefix from the architecture doc's DLP table; the 20 minimum and the
    # digit rule are ours (A22). Real key lengths (OpenAI 48+, Anthropic ~100) unverified.
    re.compile(_KEY_BEFORE + r"sk-(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{20,}" + _KEY_AFTER),
    # AKIA (AWS access key id): exactly 16 of [0-9A-Z], 20 characters in all.
    # Source: architecture doc; AWS IAM docs (example key AKIAIOSFODNN7EXAMPLE). Sure.
    re.compile(_KEY_BEFORE + r"AKIA[0-9A-Z]{16}" + _KEY_AFTER),
    # ghp_ (GitHub classic personal access token): exactly 36 of [A-Za-z0-9].
    # Source: GitHub blog "Behind GitHub's new authentication token formats" (2021).
    # Length unverified.
    re.compile(_KEY_BEFORE + r"ghp_[A-Za-z0-9]{36}" + _KEY_AFTER),
    # github_pat_ (GitHub fine-grained token): 20 or more of [A-Za-z0-9_].
    # Source: prefix from GitHub docs; the 20 minimum is ours. Unverified.
    re.compile(_KEY_BEFORE + r"github_pat_[A-Za-z0-9_]{20,}" + _KEY_AFTER),
    # xoxb-, xoxa-, xoxp- (Slack tokens): 20 or more of [A-Za-z0-9-].
    # Source: prefix from the architecture doc; the 20 minimum is ours. Unverified.
    re.compile(_KEY_BEFORE + r"xox[bap]-[A-Za-z0-9-]{20,}" + _KEY_AFTER),
    # AIza (Google API key): exactly 35 of [A-Za-z0-9_-], 39 characters in all.
    # Source: a common secret-scanner rule. Unverified against Google docs.
    re.compile(_KEY_BEFORE + r"AIza[A-Za-z0-9_-]{35}" + _KEY_AFTER),
]

# Email: local part, "@", one or more labels each followed by a dot, then a top-level
# domain of 2 to 63 letters (A23, no IANA list).
# - Local part: [A-Za-z0-9._%+-]+ (T2b card).
# - A label: letters/digits/dashes, not starting or ending with a dash, at most 63
#   characters: one letter/digit, then optionally up to 61 more and a final letter/digit.
# - (?<![A-Za-z0-9._%+-]): the match may not start right after a local-part character.
#   Without it the regex would retry from every position of a long run with no "@"
#   (quadratic time); with it only the first character of the run is a start, so the
#   run is scanned once (speed test in tests/test_scan.py).
# - A sentence's final "." is left out: after the last label's dot the TLD needs letters,
#   so a trailing "." can't be the end of a match.
# - No right-hand boundary (A26): in "jane@ex.co1" the match is "jane@ex.co", so the
#   address is still found and masked instead of being dropped and left in clear.
# Source: T2b card, A23. Sure (by project decision); not a full RFC 5322 parser.
EMAIL_CANDIDATE = re.compile(
    r"(?<![A-Za-z0-9._%+-])"
    r"[A-Za-z0-9._%+-]+"
    r"@"
    r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+"
    r"[A-Za-z]{2,63}"
)


def _api_key_matches(text: str) -> list[Match]:
    """Keys with a known prefix (A18). The value is the key exactly as written:
    keys are case-sensitive."""
    found = []
    for pattern in API_KEY_PATTERNS:
        for m in pattern.finditer(text):
            found.append(Match("api_key", m.group(), m.start(), m.end()))
    return found


def _email_matches(text: str) -> list[Match]:
    """Email addresses; value in lowercase (A24) so the same address typed twice gives
    the same content_hash. start/end cover the raw text as written."""
    found = []
    for m in EMAIL_CANDIDATE.finditer(text):
        found.append(Match("email", m.group().lower(), m.start(), m.end()))
    return found


def drop_overlaps(matches: list[Match]) -> list[Match]:
    """Drop a match only when it lies wholly inside a longer one already kept (A27).
    Matches that only partly overlap are both kept; an api_key is never dropped.
    The result is sorted by start, then longer first."""
    # Longest first, so the outer match is always kept before anything inside it is
    # checked. Same length: the one that starts first. sorted() is stable, so two with
    # the same length and start keep the order they were handed over in.
    best_first = sorted(matches, key=lambda m: (-(m.end - m.start), m.start))

    kept: list[Match] = []
    for match in best_first:
        # An api_key is always kept, even inside another match (e.g. a key in a URL
        # credential "user:sk-...@host" that the email regex also takes): the policy
        # blocks api_key, so it must be reported as one (A27).
        if match.category == "api_key":
            kept.append(match)
            continue
        # Wholly inside: starts at or after a kept match's start and ends at or before
        # its end (end is one past the last character). A partial overlap is not
        # wholly inside, so both stay and redacted_snippet masks both (A27).
        inside = any(k.start <= match.start and match.end <= k.end for k in kept)
        if not inside:
            kept.append(match)

    # Text order; at the same start, the longer match first (A27)
    return sorted(kept, key=lambda m: (m.start, -(m.end - m.start)))


def scan(text: str) -> list[Match]:
    """Every tier 1 detector over the text, then drop_overlaps (A27).
    Sorted by start, then longer first.

    Full-width digits and letters are mapped to ASCII first (A114). The mapped text has
    the same length, so every start/end is also a position in the text as given."""
    text = _to_ascii(text)
    matches = (
        _card_matches(text)
        + _iban_matches(text)
        + _digit_matches(text, AFM_CANDIDATE, afm_ok, "afm")
        + _digit_matches(text, AMKA_CANDIDATE, amka_ok, "amka")
        + _api_key_matches(text)
        + _email_matches(text)
    )
    return drop_overlaps(matches)
