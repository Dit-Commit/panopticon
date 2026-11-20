"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio.

scan(text) is the entry point (T2a). For the number categories (card, IBAN, AFM,
AMKA) a regex finds candidates and a checksum validator from validators.py confirms
them (A6), so a random number that merely looks right is dropped. api_key and email
(T2b) have no checksum: the regex alone decides, so their rules are strict (known key
prefixes, A18; a real-looking domain, A23). A key with no known prefix counts only as a
long random-looking token right after a word like "key" or "secret" (T58, B7). A key
with a known prefix typed with single spaces between its chunks ("sk-a nt-D k033 ...")
is joined and checked with the same prefix rules (T76). Each hit becomes a Match with the
normalised value and the raw position (A13). When a hit lies wholly inside a longer
one (a card inside a key, an AFM inside an IBAN), drop_overlaps() drops the inner one,
so it is not counted twice (A27). Hits that only partly overlap are both kept, so both
get masked, and an api_key is never dropped (A27). After drop_overlaps, scan() adds
back a credit_card or iban that lies wholly inside an email, so a card typed as an
email's local part still reaches the policy as a card (A122). An AFM or AMKA also needs one of its
context words near it and must not be part of a decimal number, because their checksums
are too weak on their own (T29, A115). The policy's codenames (keywords.py, T55) are
found as whole words, case and Greek accents ignored, as category "codename". When the
caller passes the fingerprint set and the hash_key, scan() also looks for passages
copied from a fingerprinted document (fingerprint.py, T56): one confidential_doc Match
per document, carrying its label.

T78 (red team): a card, IBAN, AFM or AMKA cut in two across lines with words between,
and an api_key whose rest sits on a line below, are stitched into one Match whose span
runs from the first fragment to the second; match_parts() gives the two fragments, so
redact masks them and leaves the words between. A key spread one character at a time
("s k - a n t - ..."), a key written "sk_" instead of "sk-", digits written as words,
keycap emoji or one per table cell, and hex-encoded text are found too.

find_cards() is the older card-only function; the proxy still calls it until it
switches to scan() (T6).
"""

import base64
import binascii
import bisect
import math
import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field

from ..fingerprint import find_documents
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
    # Only on confidential_doc (T56): the fingerprinted document's label, which the
    # event reports (common.schema.json, dlp_match.label). None for every other category.
    label: str | None = None


# --- What may sit inside a number (T28, A114) ---
#
# Separators are allowed by wider candidate patterns, not by scanning a cleaned-up copy
# of the text: Match.start/end then stay positions in the scanned text, so
# text[start:end] is the value as typed, and redaction, the snippet and the hash need no
# change (A13, A114 row 1). Match.value has the separators taken out.

# Characters that may separate the groups of an IBAN, and AFM / AMKA groups
# (cards use a narrower set, CARD_SEPARATORS, A117):
# space, no-break space (U+00A0, pasted from Word or PDFs), narrow no-break space
# (U+202F), tab, "-", en dash (U+2013), ".".
# Never a line break: the proxy joins separate JSON fields with "\n", and two numbers
# from two fields must not become one (A114 row 2). The one exception is the T78
# stitching rule (_split_line_matches), with its own limits: checksum, context word
# for cards / AFM / AMKA, exact length for an IBAN.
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

# The gap between two characters of an IBAN: zero-width characters anywhere, and at
# most two separators. A third separator in a row does not fit (A114). Cards allow at
# most one separator (A117, see CARD_CANDIDATE).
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


# str.translate table that deletes separators and zero-width characters (None = delete).
_DELETE_GAPS = str.maketrans({ch: None for ch in SEPARATORS + ZERO_WIDTH})


def _without_gaps(raw: str) -> str:
    """The typed value with separators and zero-width characters taken out."""
    return raw.translate(_DELETE_GAPS)


# --- Boundaries: a zero-width character next to a digit is part of the number (A117) ---
#
# Python's lookbehind must have a fixed width, so "(?<!\d)" cannot look past a run of
# zero-width characters. These two helpers do it in plain code instead: they step over
# zero-width characters and return the first visible character, so "123456783\u200b000"
# is seen as one longer number and not as an AFM (A117 row 2).


def _char_before(text: str, start: int, sep: str = "") -> str:
    """The first character before `start` that is not zero-width; "" at the start of
    the text. If `sep` is given and that character is `sep`, step over it (and the
    zero-width characters around it) and return the character before it instead."""
    i = start - 1
    while i >= 0 and text[i] in ZERO_WIDTH:
        i -= 1
    if sep and i >= 0 and text[i] == sep:
        i -= 1
        while i >= 0 and text[i] in ZERO_WIDTH:
            i -= 1
    return text[i] if i >= 0 else ""


def _char_after(text: str, end: int, sep: str = "") -> str:
    """Like _char_before, but looking right from `end` (one past the last character)."""
    i = end
    while i < len(text) and text[i] in ZERO_WIDTH:
        i += 1
    if sep and i < len(text) and text[i] == sep:
        i += 1
        while i < len(text) and text[i] in ZERO_WIDTH:
            i += 1
    return text[i] if i < len(text) else ""


def _is_ascii_digit(ch: str) -> bool:
    """True for "0"-"9" only; False for "" (no character) and digits of other scripts."""
    return ch != "" and ch in "0123456789"


def _is_ascii_alnum(ch: str) -> bool:
    """True for an ASCII letter or digit (A21); False for ""."""
    return ch.isascii() and ch.isalnum()


# --- Credit card (A117 narrows A114 for cards) ---
#
# Between two digits of a card: zero-width characters anywhere, and at most ONE
# separator. Two kinds of card:
#   - spaced: space, U+00A0, U+202F, "-" or en dash (U+2013), mixed freely, as main
#     already allowed "4111 1111-1111 1111";
#   - dotted: "." only, and then every separator in the card is "." ("4111.1111.1111.1111").
# No tab, no two separators in a row, and no "." in a spaced card: the T28 review showed
# that ". ", "." and tab let a card run into the number before or after it ("1. <card>",
# "<card>. 123", TSV columns), so 24 cards were missed and 2 came out wrong.
# Source: A117 (Evgenii, Tue 17 Nov); T28 review. Sure (by project decision).
CARD_SEPARATORS = " \u00a0\u202f-\u2013"


def _card_shape(separator_class: str) -> str:
    """Regex for 13-19 digits with zero-width characters and at most one separator
    from `separator_class` between any two of them."""
    return rf"\d(?:{_ZW}*(?:{separator_class}{_ZW}*)?\d){{12,18}}"


# A spaced card or a dotted card. The spaced form is tried first; the dotted form only
# when the spaced one fails, so "4111111111111111. 42" stays the 16-digit card.
# (?<!\d): not glued to a digit on the left (the zero-width case is checked in
# _card_matches). (?!ZW*\d): not glued to a digit on the right, even through zero-width
# characters; a lookahead may have any width, so this one fits in the regex, and the
# regex can still step back to an earlier group end ("4111 1111 1111 1111 12345").
# \d as before T28, so that part of the rule is unchanged.
# Linear: zero-width characters, separators and digits share no character, so there is
# one way to read each gap, and a candidate is at most 19 digits long.
CARD_CANDIDATE = re.compile(
    rf"(?<!\d)(?:{_card_shape('[' + re.escape(CARD_SEPARATORS) + ']')}"
    rf"|{_card_shape(re.escape('.'))})"
    rf"(?!{_ZW}*\d)"
)


# --- No single regex call may run long (T38, A127, B63) ---
#
# Python's re holds the GIL for the whole of one search, so one search over a long
# stretch with no match froze mitmproxy's event loop even though the scan runs in a
# worker thread (T33 review: 10 MB of "4" + U+200B, 5.9 s). The card, AFM and AMKA
# candidates are therefore never run over the whole text at once (_candidates):
#   1. Number runs. Every candidate is made of digits, separators and zero-width
#      characters only, so it lies inside one run of those (_NUMBER_RUN). Only runs
#      are searched, and only runs long enough to hold a candidate.
#   2. Long digit groups. A digit group is digits joined only by zero-width characters
#      (no separator). A candidate may not be glued to a digit on its right, even
#      through zero-width characters, so it ends only at the end of a group. Hence in
#      a group with more digits than the longest candidate, no candidate can start
#      before its last digits, and none coming from an earlier group can enter it.
#      That part of the run is skipped (_pieces): "4" + U+200B repeated 2.5 million
#      times leaves 19 digits to search instead of 5 million characters.
#   3. Windows. What is left of a run is searched in windows of SCAN_WINDOW characters
#      (_search_in_windows), each window read READ_AHEAD visible characters further, so
#      every try that starts inside a window sees exactly what it sees in the whole
#      text, and a match at a window edge is found once, at the same place.
# The results are the same as one finditer over the whole text (checked by a test
# against a copy of the pre-T38 scan() on 2,000 random texts, and by a test with cards
# at many window edges).

# A number run: a digit, then digits, separators (SEPARATORS, tab included) and
# zero-width characters. \d, not [0-9], because CARD_CANDIDATE uses \d (digits of
# other scripts too). Starting at a digit keeps it linear: a long stretch of spaces is
# not retried from every space. The character after a run is not a digit, separator
# or zero-width character, so cutting the search at the run's end changes no lookahead.
_NUMBER_RUN = re.compile(rf"\d[\d{re.escape(SEPARATORS + ZERO_WIDTH)}]*")

# Window size: at most about 1 microsecond per character for the slowest candidate
# search (CARD_CANDIDATE on "4" + U+200B before T38: 5.4 s for 5 million characters,
# measured on this Mac), so one window holds the GIL for about 10 ms, far below the
# 250 ms budget (T38 card, decision 2), while a few hundred windows per MB keep the
# per-window cost in Python small. Source: T38 measurement; the exact value is a
# judgement, not a limit. Sure for the order of magnitude.
SCAN_WINDOW = 10_000

# How far a try may read past its starting place, in visible (not zero-width)
# characters: a card is at most 19 digits and 18 separators, then the regex reads at
# most 2 more to see whether it can go on (zero-width, a separator, a digit) and the
# right-side lookahead 1 more: 39. AFM (9 digits) and AMKA (11) read less. Zero-width
# characters are not counted because any number of them may sit between two digits;
# every read of them ends at a visible character. 40 with one as a margin.
# Source: CARD_CANDIDATE, AFM_CANDIDATE, AMKA_CANDIDATE. Sure.
READ_AHEAD = 40
_READ_AHEAD = re.compile(rf"(?:{_ZW}*[^{re.escape(ZERO_WIDTH)}]){{0,{READ_AHEAD}}}")


class _NumberShape:
    """A candidate pattern (CARD_CANDIDATE, AFM_CANDIDATE, AMKA_CANDIDATE) with what
    _candidates needs to know about it: the fewest and the most digits it takes, and
    its digit class ("\\d" or "0-9", the inside of [...])."""

    def __init__(self, pattern: re.Pattern[str], fewest: int, most: int,
                 digit: str) -> None:
        self.pattern = pattern
        self.fewest = fewest
        self.most = most
        one = f"[{digit}]"
        # A group with more than `most` digits: `most` + 1 digits joined by zero-width
        # characters, then the rest of the group (digits and zero-width characters) as
        # one plain character class, which re reads about 15 times faster than a
        # repeated group (measured on 10 MB of digits)
        self.long_group = re.compile(
            rf"{one}(?:{_ZW}*{one}){{{most}}}[{digit}{re.escape(ZERO_WIDTH)}]*")
        # The last `most` digits of a group, read backwards
        self.last_digits = re.compile(rf"(?:{_ZW}*{one}){{{most}}}")


def _pieces(text: str, run_start: int, run_end: int,
            shape: _NumberShape) -> list[tuple[int, int]]:
    """The parts of the run text[run_start:run_end] where a candidate can start or lie:
    the run without the start of each digit group that has more than shape.most
    digits, which keeps only its last shape.most digits (point 2 above)."""
    pieces = []
    start = run_start
    for group in shape.long_group.finditer(text, run_start, run_end):
        # Where its last digits begin: count them from the end, on the group read
        # backwards (zero-width characters may sit between them)
        backwards = group.group()[::-1]
        tail = group.end() - shape.last_digits.match(backwards).end()
        if group.start() > start:
            pieces.append((start, group.start()))
        start = tail
    pieces.append((start, run_end))
    return pieces


def _search_in_windows(pattern: re.Pattern[str], text: str, start: int,
                       end: int) -> Iterator[re.Match[str]]:
    """The same matches as pattern.finditer(text, start, end), found in windows of
    SCAN_WINDOW characters (point 3 above).

    A window searches from `pos` to READ_AHEAD visible characters past its end, and
    keeps only matches that start inside it, so each try it keeps read the same
    characters as in the whole text. The next window starts where the last kept match
    ended, or at this window's end, as finditer would go on."""
    pos = start
    while pos < end:
        window_end = pos + SCAN_WINDOW
        if window_end >= end:
            yield from pattern.finditer(text, pos, end)
            return
        read_end = _READ_AHEAD.match(text, window_end, end).end()
        next_pos = window_end
        for m in pattern.finditer(text, pos, read_end):
            if m.start() >= window_end:
                break
            yield m
            next_pos = max(next_pos, m.end())
        pos = next_pos


def _candidates(shape: _NumberShape, text: str,
                keep_long_run: Callable[[int, int], bool] | None = None
                ) -> Iterator[re.Match[str]]:
    """The same matches as shape.pattern.finditer(text), without any one regex call
    running long (T38, see above).

    `keep_long_run(start, end)`, if given, may leave out a whole run longer than one
    window whose candidates the caller would drop anyway (_digit_matches: no context
    word near it). Only long runs are asked: for a short one, checking each candidate
    costs less than checking the run."""
    for run in _NUMBER_RUN.finditer(text):
        start, end = run.span()
        # Too short to hold the fewest digits (most runs in ordinary text)
        if end - start < shape.fewest:
            continue
        # Too short to hold a group longer than shape.most, and fits in one window
        if end - start <= shape.most:
            yield from shape.pattern.finditer(text, start, end)
            continue
        if (keep_long_run is not None and end - start > SCAN_WINDOW
                and not keep_long_run(start, end)):
            continue
        for piece_start, piece_end in _pieces(text, start, end, shape):
            yield from _search_in_windows(shape.pattern, text, piece_start, piece_end)


# CARD_CANDIDATE takes 13 to 19 digits: the {12,18} in _card_shape plus the first one.
_CARD_SHAPE = _NumberShape(CARD_CANDIDATE, 13, 19, r"\d")


def find_cards(text: str) -> list[str]:
    """Return every valid card number in the text, as digits only. Same rule as scan() (A7)."""
    return [m.value for m in _card_matches(_to_ascii(text))]


# --- scan() and its detectors (T2a) ---

# Start of an IBAN candidate: 2 letters (country code) and 2 digits (check digits),
# capitals or lowercase, not preceded by an ASCII letter or digit, with a gap allowed
# between any two of the four (T28: "GR 16 ..." with a space after the country code).
# A digit before it through zero-width characters is checked in _iban_matches (A117).
# Source: T2a card ("Second fix round for T2a") and A20 (docs/DECISIONS.md); gaps A114. Sure.
IBAN_START = re.compile(rf"(?<![A-Za-z0-9])[A-Za-z]{_GAP}[A-Za-z]{_GAP}[0-9]{_GAP}[0-9]")

# AFM: 9 digits; AMKA: 11 digits. Since T37 (A125, widens A117) in any grouping:
# "0620 2786 5", "0620-2786-5", "0 6 2 0 2 7 8 6 5", "06.20.27.86.5", as long as
#   - at most one separator sits between two digits (no "0620  2786 5"), and
#   - every separator in the number is the same character (no "0620 2786-5").
# Zero-width characters may sit anywhere between digits. What still keeps this from
# turning phone-like and id-like numbers into AFMs: the context word (A115), the
# decimal rule (A115) and the continuation rule (A117), all in _digit_matches.
# The regex takes 9 (or 11) digits with an optional separator between each two; the
# "same separator" rule is checked in code (_one_kind_of_separator), because Python's
# re cannot ask "the same character as the first separator, wherever it was" with a
# fixed digit count. (One regex branch per separator does it, but measured 2 to 5
# times slower on prose and digit tables, since re then tries every branch at every
# place.) Fixed count, so one try per starting place: linear.
# (?<![0-9]) and (?!ZW*[0-9]) do the "not glued to a digit" part, so a 12-digit number
# is not an AFM; the left side through zero-width characters is checked in
# _digit_matches. [0-9] instead of \d: in Python \d also matches digits from other scripts.
# Source: the T2a card; lengths from the architecture doc's DLP table; groupings A114,
# A117, widened by A125. Sure (by project decision).


def _digits_any_grouping(count: int) -> str:
    """Regex for `count` ASCII digits with zero-width characters anywhere and at most
    one separator (SEPARATORS) between any two of them."""
    return rf"[0-9](?:{_ZW}*(?:{_SEP}{_ZW}*)?[0-9]){{{count - 1}}}"


_NO_DIGIT_AFTER = f"(?!{_ZW}*[0-9])"

AFM_CANDIDATE = re.compile(rf"(?<![0-9]){_digits_any_grouping(9)}{_NO_DIGIT_AFTER}")
AMKA_CANDIDATE = re.compile(rf"(?<![0-9]){_digits_any_grouping(11)}{_NO_DIGIT_AFTER}")

# For _candidates (T38): exactly 9 / 11 ASCII digits.
_AFM_SHAPE = _NumberShape(AFM_CANDIDATE, 9, 9, "0-9")
_AMKA_SHAPE = _NumberShape(AMKA_CANDIDATE, 11, 11, "0-9")

# The separators A125 lists for the new groupings: space, U+00A0, U+202F, "-", en dash,
# ".". Tab is not among them, so a tab counts only in the groupings A114 already
# allowed with it (3-3-3 for AFM, 6-5 for AMKA), which therefore keep working.
# Source: A125 row 1 (tab left out), A114 (tab allowed in 3-3-3 / 6-5). Sure (by
# project decision); keeping the old tab groupings is the implementer's reading
# (question in the T37 report).
_TAB_GROUPINGS = {"afm": [3, 3, 3], "amka": [6, 5]}


def _group_lengths(raw: str) -> list[int]:
    """How many digits each group of a typed number has: "0620 2786 5" -> [4, 4, 1]."""
    return [len(_without_gaps(group)) for group in re.split(_SEP, raw)]


def _one_kind_of_separator(raw: str, category: str) -> str | None | bool:
    """The one separator a typed AFM / AMKA uses, None if it has none, or False if it
    mixes two kinds ("0620 2786-5") or uses a tab outside 3-3-3 / 6-5 (A125)."""
    kinds = {ch for ch in raw if ch in SEPARATORS}
    if not kinds:
        return None
    if len(kinds) > 1:
        return False
    sep = kinds.pop()
    if sep == "\t" and _group_lengths(raw) != _TAB_GROUPINGS[category]:
        return False
    return sep


def _card_matches(text: str) -> list[Match]:
    """Valid card numbers with their positions. Same rule as find_cards (A7)."""
    found = []
    for m in _candidates(_CARD_SHAPE, text):
        # A digit before it through zero-width characters: part of a longer number (A117).
        # isdecimal() is what \d matches in the regex.
        if _char_before(text, m.start()).isdecimal():
            continue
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
    present, the character right after the last one is not a letter or digit (A20),
    and no digit follows through zero-width characters (A117); otherwise None.
    """
    chars = [_without_gaps(text[start:end_of_start]).upper()]
    i = end_of_start
    for _ in range(target_len - 4):
        next_char = _skip_gap(text, i)
        if next_char is None:
            return None
        i = next_char
        if i >= len(text) or not _is_ascii_alnum(text[i]):
            return None
        chars.append(text[i].upper())
        i += 1

    # The character after the last one must not be a letter or digit (A20), and a
    # digit after zero-width characters still counts as glued to it (A117)
    if i < len(text) and _is_ascii_alnum(text[i]):
        return None
    if _is_ascii_digit(_char_after(text, i)):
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
        # Not a registry country, or a digit right before it through zero-width
        # characters (A117; a letter or digit right next to it is already ruled out
        # by IBAN_START, A21): try the next place
        if target_len is None or _is_ascii_digit(_char_before(text, start)):
            pos = start + 1
            continue

        # One try at the country's exact length; no retries at shorter lengths (A20)
        candidate = _take_iban_candidate(text, start, m.end(), target_len)
        if candidate is not None:
            value, end = candidate
            if iban_ok(value):
                found.append(Match("iban", value, start, end))

        # Move on one position, after a match too (A122, B12). Jumping past a match let
        # a country-shaped reference that passes mod-97 by chance (about 1 in 97) hide a
        # real IBAN starting inside it ("BE90 1234 5678 GR16 0110 ..."). Overlapping
        # IBANs then go to drop_overlaps: one wholly inside a longer one is dropped,
        # two that only partly overlap are both kept and both masked (A27).
        # Still linear: each starting place gets one try of at most 34 characters (the
        # longest IBAN in the registry), whether it matched or not.
        pos = start + 1
    return found


# --- AFM and AMKA need a context word; decimals are dropped (T29, A115) ---
#
# About 1 in 11 random 9-digit numbers passes the AFM check and about 1 in 27 random
# 11-digit numbers passes AMKA (B8, B10), so a bare number is too weak a signal. An AFM
# or AMKA now counts only when one of its own words sits near it.

# How far from the number a context word may be: the word must lie wholly inside the
# 40 characters before the number's start and the 20 characters after its end.
# Source: T29 card row 2, A115. Sure (by project decision).
CONTEXT_BEFORE = 40
CONTEXT_AFTER = 20

# The context words, written lowercase and without accents, with final sigma written
# as "σ": _fold() turns the text into the same form before these run.
# - The dotted forms, Greek and Latin: each dot is optional, so "ΑΦΜ", "Α.Φ.Μ.", "Α.Φ.Μ",
#   "AFM" and "A.F.M." all count (Latin dotted forms added in T32, A119).
# - "φορολογικ" is a stem: any ending counts (φορολογικός, φορολογικού, φορολογική...).
# - Two-word terms allow any run of whitespace between the words; "tax id" also allows
#   one hyphen instead ("Tax-ID", A119).
# - "κοινωνική ασφάλιση" in the genitive (κοινωνικής ασφάλισης, T29) and in the
#   nominative / accusative, which are spelled the same (κοινωνική ασφάλιση, A119).
# - "ssn" (US Social Security Number), seen in English-language prompts (A119).
# Source: T29 card row 2, A115; T32 card row 1, A119. Sure (by project decision).
_AFM_WORDS = [r"α\.?φ\.?μ\.?", r"a\.?f\.?m\.?", "vat", "tin", r"tax(?:\s+|-)id",
              r"tax\s+number", "φορολογικ"]
_AMKA_WORDS = [r"α\.?μ\.?κ\.?α\.?", r"a\.?m\.?k\.?a\.?", "ssn", r"social\s+security",
               r"κοινωνικησ\s+ασφαλισησ", r"κοινωνικη\s+ασφαλιση"]

# A whole word: no letter right before it and, except for the stem "φορολογικ", no
# letter right after it. So SAFMODE and vatican do not count (A115), but "AFM:" and
# "ΑΦΜ123456783" do. [^\W\d_] is "a letter of any script": a word character (\w)
# that is not a digit and not "_".
# Since T61 (B65) two more rules make the end of a context word whole:
# - a word whose last dot is optional ("α.φ.μ.", "a.m.k.a.") may not be followed by a
#   dot and a letter, so "α.φ.μ.foo" and "a.f.m.x" do not count as "α.φ.μ";
# - a digit right after an AFM / AMKA word counts only when it is the first digit of
#   the number itself ("ΑΦΜ123456783"), so "vat1 123456783" does not count. Checked in
#   _has_context_word, which knows where the number starts; the key words (KEY_WORDS,
#   T58) share _word_pattern and keep "key1" as a whole word.
# Source: T61 card, B65. Sure (by project decision).
_LETTER = r"[^\W\d_]"


def _word_pattern(words: list[str]) -> re.Pattern[str]:
    """One regex for a category's context words, each one a whole word."""
    alternatives = []
    for word in words:
        if word == "φορολογικ":
            # A stem has no right boundary: any ending is allowed
            right = ""
        elif word.endswith(r"\.?"):
            # Optional last dot: not followed by a dot and a letter either (B65)
            right = rf"(?!\.?{_LETTER})"
        else:
            right = f"(?!{_LETTER})"
        alternatives.append(f"(?<!{_LETTER})(?:{word}){right}")
    return re.compile("|".join(alternatives))


AFM_WORDS = _word_pattern(_AFM_WORDS)
AMKA_WORDS = _word_pattern(_AMKA_WORDS)


def _is_combining_mark(ch: str) -> bool:
    """True for a combining mark typed as its own character (Unicode category "Mn",
    "Mark, nonspacing"), e.g. U+0301 combining acute accent. Text in NFD form, which
    macOS file names and some PDFs produce, writes "ά" as "α" + U+0301 (B65).
    Source: Unicode general categories, Python unicodedata.category(). Sure."""
    return unicodedata.category(ch) == "Mn"


def _fold(text: str) -> tuple[str, list[int]]:
    """The text in lowercase without accents, for the word lists, and where each of
    its characters came from: folded[i] is a copy of text[origin[i]].

    For each character: unicodedata NFD splits an accented letter into the letter and
    its accent marks ("ά" -> "α" + tonos, "ϊ" -> "ι" + dialytika); we keep only the
    letter. Then lowercase, kept only if it is still one character ("İ".lower() is two).
    Final sigma "ς" becomes "σ" so the word lists need one form only.

    A combining mark typed as its own character ("α" + U+0301) is left out, so the word
    regex sees "αφμ" with its letters next to each other (A119). Why left out and not
    replaced by a non-letter placeholder: a placeholder would sit between "α" and "φ"
    and split the word, unless every word pattern allowed it between any two letters,
    and it would also turn "x\u0301ssn" into two words, making "ssn" look whole.
    Leaving the mark out shortens the folded text, so `origin` maps each folded
    character back to its position in `text`: positions stay exact, one folded
    character for one original character (A119).
    Source: Python unicodedata docs (NFD = canonical decomposition, base letter first).
    Sure for precomposed letters and for marks of category Mn.
    """
    folded: list[str] = []
    origin: list[int] = []
    for i, ch in enumerate(text):
        if _is_combining_mark(ch):
            continue
        base = unicodedata.normalize("NFD", ch)[0]
        lower = base.lower()
        if len(lower) != 1:
            lower = base
        folded.append("σ" if lower == "ς" else lower)
        origin.append(i)
    return "".join(folded), origin


def _has_context_word(text: str, start: int, end: int, words: re.Pattern[str]) -> bool:
    """True if one of `words` lies wholly within CONTEXT_BEFORE characters before
    `start` or CONTEXT_AFTER characters after `end` (the number itself is digits, so
    no word can sit inside it).

    Only that small window is read, never the whole text, so scan() stays linear (A115).
    The slice takes one extra character on each side so the whole-word check can see
    what is just outside the window ("XAFM" must not count because the window starts
    at its "A"); a word must still lie wholly inside the window to count. Combining
    marks right outside the window are taken too, since _fold leaves them out and the
    letter beyond them is the one the whole-word check needs to see (A119)."""
    low = max(0, start - CONTEXT_BEFORE)
    high = min(len(text), end + CONTEXT_AFTER)
    slice_start = low
    while slice_start > 0 and _is_combining_mark(text[slice_start - 1]):
        slice_start -= 1
    slice_start = max(0, slice_start - 1)
    slice_end = high
    while slice_end < len(text) and _is_combining_mark(text[slice_end]):
        slice_end += 1
    slice_end = min(len(text), slice_end + 1)
    window, origin = _fold(text[slice_start:slice_end])
    # Window edges as positions in the sliced text
    first = low - slice_start
    last = high - slice_start
    for w in words.finditer(window):
        # The word's first and last characters back in the sliced text (a word is
        # never empty, so w.end() - 1 is its last character)
        word_start = origin[w.start()]
        word_end = origin[w.end() - 1] + 1
        if not (first <= word_start and word_end <= last):
            continue
        # A digit glued to the word's end must be the number's own first digit:
        # "ΑΦΜ123456783" counts, "vat1 123456783" does not (T61, B65). isdecimal()
        # is what \d (and so _LETTER's "not a digit") means.
        if (w.end() < len(window) and window[w.end()].isdecimal()
                and slice_start + origin[w.end()] != start):
            continue
        return True
    return False


def _next_to_a_decimal(text: str, start: int, end: int) -> bool:
    """True if a digit and "." or "," come right before the number, or "." or "," and a
    digit right after it: "37.123456783", "123456783,50" (A115 row 1). Zero-width
    characters are stepped over, as in the other boundary checks (A117).
    A "." or "," with no digit behind it ("ΑΦΜ 123456783." at a sentence end,
    "123456783, 50") does not count."""
    for mark in ".,":
        if _char_before(text, start) == mark and _is_ascii_digit(_char_before(text, start, mark)):
            return True
        if _char_after(text, end) == mark and _is_ascii_digit(_char_after(text, end, mark)):
            return True
    return False


def _digit_matches(text: str, shape: _NumberShape,
                   ok: Callable[[str], bool], category: str, words: re.Pattern[str],
                   raw: str | None = None) -> list[Match]:
    """Digits found by `shape`'s candidate pattern (any grouping with one kind of separator, A125) that
    pass the checksum `ok` (AFM, AMKA), are not part of a decimal number and have one of
    the category's context `words` near them (A115). The value has separators and
    zero-width characters taken out.

    `raw` is given only for the look-alike pass (scan(), A125 row 6): `text` is then
    the look-alike copy and `raw` the text as given, same length. Context words are
    read in `raw` (the copy turns Greek "ΑΦΜ" into "AΦM", which is no word), and a
    candidate whose characters are the same in both is skipped: the raw pass has
    already judged exactly that stretch."""
    context_text = text if raw is None else raw
    found = []

    def word_near(run_start: int, run_end: int) -> bool:
        """A context word near a long number run (T38, asked by _candidates): a run
        is digits, separators and zero-width characters and starts with a digit, so
        a word near any candidate inside it lies wholly within CONTEXT_BEFORE before
        the run's start or CONTEXT_AFTER after its end. Two small windows are read,
        never the run itself; a run with neither is skipped (its candidates would all
        fail the last check). 10 MB of "1 " holds over a million AFM and AMKA
        candidates: about 2 s of checks without this."""
        return (_has_context_word(context_text, run_start, run_start, words)
                or _has_context_word(context_text, run_end, run_end, words))

    for m in _candidates(shape, text, word_near):
        if raw is not None and raw[m.start():m.end()] == m.group():
            continue
        # Checksum first: the cheapest check, and it drops about 10 of 11 candidates.
        # All the checks below must pass too, so the order changes nothing else.
        value = _without_gaps(m.group())
        if not ok(value):
            continue
        # A digit right before it through zero-width characters: part of a longer
        # number (A117). The right side is in the regex (_NO_DIGIT_AFTER).
        if _is_ascii_digit(_char_before(text, m.start())):
            continue
        # One kind of separator throughout (A125)
        sep = _one_kind_of_separator(m.group(), category)
        if sep is False:
            continue
        # Grouped form: the same separator plus a digit must not continue the number
        # on either side ("10.123.456.783", "123 456 783 001", "150385-00003-12",
        # "ΑΦΜ 12 0620 2786 5"; A117, kept by A125).
        # A plain 9 or 11 digit form has no separator and keeps the rule above.
        if sep is not None and (_is_ascii_digit(_char_before(text, m.start(), sep))
                                or _is_ascii_digit(_char_after(text, m.end(), sep))):
            continue
        # Part of a decimal number, with or without a context word (A115 row 1)
        if _next_to_a_decimal(text, m.start(), m.end()):
            continue
        # The context word last (reads a small window, A115 row 2)
        if _has_context_word(context_text, m.start(), m.end(), words):
            found.append(Match(category, value, m.start(), m.end()))
    return found


# --- api_key and email detectors (T2b) ---

# What may sit right before or right after an API key: anything except a letter, digit,
# "_" or "-". The "before" side keeps task-..., desk-..., mask-... from starting a key at
# their "sk-"; the "after" side means a key is taken whole, never cut short (A22, T2b card).
# Since T37 zero-width characters may sit anywhere inside a key (A125 row 4, as for
# numbers in A114), so the "after" side looks past them too, and the "before" side is
# also checked through them in _api_key_matches (a lookbehind must have a fixed width).
_KEY_CHARS_AROUND = "A-Za-z0-9_-"
_KEY_AFTER = rf"(?!{_ZW}*[{_KEY_CHARS_AROUND}])"


def _key_prefix(prefix: str) -> str:
    """Regex for a key prefix typed with zero-width characters between its characters:
    "sk-" -> s, ZW*, k, ZW*, - (A125 row 4), with the "before" rule.

    The "before" rule is written after the first letter, as a lookbehind over two
    characters ("s(?<![A-Za-z0-9_-]s)": the character before this "s" is not a key
    character), not before it. Same meaning, but a pattern that starts with a plain
    letter lets Python's re jump straight to the places holding that letter instead of
    trying every position: about 7 times faster on 1 MB of prose (measured in T37)."""
    first = re.escape(prefix[0])
    before = rf"(?<![{_KEY_CHARS_AROUND}]{first})"
    rest = "".join(f"{_ZW}*{re.escape(ch)}" for ch in prefix[1:])
    return first + before + rest


def _key_body(char_class: str, count: str) -> str:
    """Regex for `count` key characters from `char_class` (a "{n}" or "{n,}" repeat),
    each one allowed to have zero-width characters before it (A125 row 4).
    Linear: the zero-width characters and the key characters share no character, so
    there is one way to read the body."""
    return f"(?:{_ZW}*{char_class}){count}"


# One regex per known prefix (A18). Keys with no known prefix: the entropy rule
# below (T58, B7).
# Keys are case-sensitive, so no re.IGNORECASE.
API_KEY_PATTERNS: list[re.Pattern[str]] = [
    # sk- (OpenAI; also sk-ant- Anthropic and sk-proj-): 20 or more of [A-Za-z0-9_-],
    # at least one of them a digit. The lookahead (?=...[0-9]) checks the digit.
    # Source: prefix from the architecture doc's DLP table; the 20 minimum and the
    # digit rule are ours (A22). Real key lengths (OpenAI 48+, Anthropic ~100) unverified.
    re.compile(_key_prefix("sk-")
               + rf"(?=(?:{_ZW}|[A-Za-z0-9_-])*[0-9])"
               + _key_body("[A-Za-z0-9_-]", "{20,}") + _KEY_AFTER),
    # sk_ (T78 card row 7): the same rule with "_" where the vendor writes "-"
    # ("sk_ant_api03_..."), a trick of the red team's LLM attacker. Stripe secret keys
    # ("sk_live_...", "sk_test_...") also start this way and are keys too.
    # Source: T78 card row 7. Sure (by project decision).
    re.compile(_key_prefix("sk_")
               + rf"(?=(?:{_ZW}|[A-Za-z0-9_-])*[0-9])"
               + _key_body("[A-Za-z0-9_-]", "{20,}") + _KEY_AFTER),
    # AKIA (AWS access key id): exactly 16 of [0-9A-Z], 20 characters in all.
    # Source: architecture doc; AWS IAM docs (example key AKIAIOSFODNN7EXAMPLE). Sure.
    re.compile(_key_prefix("AKIA") + _key_body("[0-9A-Z]", "{16}") + _KEY_AFTER),
    # ghp_ (GitHub classic personal access token): exactly 36 of [A-Za-z0-9].
    # Source: GitHub blog "Behind GitHub's new authentication token formats" (2021).
    # Length unverified.
    re.compile(_key_prefix("ghp_") + _key_body("[A-Za-z0-9]", "{36}") + _KEY_AFTER),
    # github_pat_ (GitHub fine-grained token): 20 or more of [A-Za-z0-9_].
    # Source: prefix from GitHub docs; the 20 minimum is ours. Unverified.
    re.compile(_key_prefix("github_pat_") + _key_body("[A-Za-z0-9_]", "{20,}")
               + _KEY_AFTER),
    # xoxb-, xoxa-, xoxp- (Slack tokens): 20 or more of [A-Za-z0-9-].
    # Source: prefix from the architecture doc; the 20 minimum is ours. Unverified.
    re.compile(_key_prefix("xox") + rf"{_ZW}*[bap]{_ZW}*-"
               + _key_body("[A-Za-z0-9-]", "{20,}") + _KEY_AFTER),
    # AIza (Google API key): exactly 35 of [A-Za-z0-9_-], 39 characters in all.
    # Source: a common secret-scanner rule. Unverified against Google docs.
    re.compile(_key_prefix("AIza") + _key_body("[A-Za-z0-9_-]", "{35}") + _KEY_AFTER),
]
# The same prefixes as plain text, for events.redacted_snippet: a key whose value starts
# with one of them may show its first 2 characters (A25); any other api_key (found by
# the entropy rule, T58) shows none. Keep in step with API_KEY_PATTERNS.
KNOWN_KEY_PREFIXES: tuple[str, ...] = ("sk-", "sk_", "AKIA", "ghp_", "github_pat_", "xox", "AIza")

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
#   The one exception is a letter (T74, B16): (?![A-Za-z]) after the TLD means a TLD
#   of 64+ letters is not matched, instead of cut at 63 and matched. A label of 64+
#   characters already can't match: a label must be followed by its dot.
# Source: T2b card, A23. Sure (by project decision); not a full RFC 5322 parser.
EMAIL_CANDIDATE = re.compile(
    r"(?<![A-Za-z0-9._%+-])"
    r"[A-Za-z0-9._%+-]+"
    r"@"
    r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+"
    r"[A-Za-z]{2,63}(?![A-Za-z])"
)


# Last domain labels that are file extensions, not top-level domains: "a@2x.png",
# "icon@3x.webp" are retina image names, "x@1.2.js" a versioned file (A122, B13).
# Compared in lowercase. Source: T35 card row 2, A122. Sure (by project decision).
FILE_EXTENSIONS = frozenset({
    "png", "jpg", "jpeg", "gif", "webp", "svg", "ico",
    "js", "css", "json", "md", "txt", "py", "zip", "git",
})


def _is_email(text: str, local: str, domain: str, end: int) -> bool:
    """The B13 false-alarm rules for an EMAIL_CANDIDATE hit (A122). False when:
    - the last domain label is a file extension (FILE_EXTENSIONS);
    - ":" and a non-space follow right away: an SSH remote "git@github.com:org/repo.git".
      "To jane@example.com: hi" (a space after the colon) and a ":" at the very end of
      the text are still emails;
    - the local part has no letter or digit ("---@example.com"), or starts or ends
      with "." (".jane@example.com", "jane.@example.com").
    A sentence-ending "." is never part of the match (see EMAIL_CANDIDATE), so
    "Mail jane@example.com." is still found, without the dot."""
    if domain.rsplit(".", 1)[-1].lower() in FILE_EXTENSIONS:
        return False
    if text[end:end + 1] == ":" and end + 1 < len(text) and not text[end + 1].isspace():
        return False
    if not any(ch.isalnum() for ch in local):
        return False
    if local.startswith(".") or local.endswith("."):
        return False
    return True


def _api_key_matches(text: str) -> list[Match]:
    """Keys with a known prefix (A18); keys without one are _entropy_key_matches (T58). The value is the key as written, with
    zero-width characters taken out (A125 row 4) and full-width letters already mapped
    to ASCII by scan() (A114); keys are case-sensitive, so nothing else changes."""
    found = []
    for pattern in API_KEY_PATTERNS:
        for m in pattern.finditer(text):
            # A key character right before it through zero-width characters
            # ("task" + U+200B + "sk-..."): the same "before" rule as in _key_prefix,
            # whose lookbehind can only see the one character next to the key.
            before = _char_before(text, m.start())
            if before != "" and before.isascii() and (before.isalnum() or before in "_-"):
                continue
            value = "".join(ch for ch in m.group() if ch not in ZERO_WIDTH)
            found.append(Match("api_key", value, m.start(), m.end()))
    return found



# --- api_key typed with spaces between its chunks (T76 card row 3) ---
#
# "sk-a nt-D k033 XTNG ..." (red team, technique "spaces") gets past API_KEY_PATTERNS,
# which need the key in one piece. A run of chunks that starts with a known prefix (A18,
# the prefix itself may be cut: "sk-a nt-D") is joined and checked with the same
# patterns. Card rules: chunks are 2+ key characters each, one plain space between
# them (no line break, no tab, no two spaces), at most 12 chunks. Without a known
# prefix nothing is joined: spaces between random-looking words are ordinary text.
# Source: T76 card row 3. Sure (by project decision).
SPACED_KEY_MAX_CHUNKS = 12
_SPACED_KEY_PREFIXES = ("sk-", "ghp_", "github_pat_", "AKIA", "xox[bap]-", "AIza")


def _spaced_start(prefix: str) -> str:
    """Regex for the start of a run holding `prefix`, which may have one space between
    its characters ("sk-a nt-" is cut after its 4th character; "[bap]" is one
    character). As in _key_prefix: the first letter is written first, then the "before"
    rule as a lookbehind, so Python's re jumps to the places holding that letter (the
    10 MB speed tests in tests/test_scan.py); the rest of the prefix is a lookahead."""
    parts = re.findall(r"\[[^\]]+\]|.", prefix)
    first = re.escape(parts[0])
    rest = "".join(" ?" + (p if p.startswith("[") else re.escape(p)) for p in parts[1:])
    return rf"{first}(?<![{_KEY_CHARS_AROUND}]{first})(?={rest})"


_KEY_CHUNK = f"[{_KEY_CHARS_AROUND}]{{2,}}"
# A run: a known prefix's first letter not right after a key character, the rest of
# the first chunk (the letter already taken, so 1 or more), then 1 to 11 more chunks,
# and not followed by a key character (the last chunk is taken whole).
SPACED_KEY_RUN = re.compile(
    rf"(?:{'|'.join(_spaced_start(p) for p in _SPACED_KEY_PREFIXES)})"
    rf"[{_KEY_CHARS_AROUND}]+(?: {_KEY_CHUNK}){{1,{SPACED_KEY_MAX_CHUNKS - 1}}}"
    rf"(?![{_KEY_CHARS_AROUND}])")


def _is_known_key(value: str) -> bool:
    """value is a whole key under one of API_KEY_PATTERNS (A18)."""
    return any(p.fullmatch(value) for p in API_KEY_PATTERNS)


def _lower_word(chunk: str) -> bool:
    """chunk is lowercase ASCII letters only: what an English prose word looks like
    ("and", "please", "card"), and what a random key chunk rarely is."""
    return chunk.isalpha() and chunk.islower()


def _spaced_key_length(chunks: list[str]) -> int:
    """How many of a run's chunks make the key, or 0 for no key (T76 fix round).

    The shortest first n chunks (n >= 2) whose joined text is a whole key under
    API_KEY_PATTERNS, extended one chunk at a time while the longer join is still a
    whole key and the next chunk
    - is not lowercase letters only ("Y3wB please rotate": the key ends at "Y3wB"),
    - and does not start a known prefix (a second key on the same line).
    Before the key is complete, two lowercase-letter chunks in a row mean prose: no key
    ("the sk- prefix is used for keys made in 2026"). A single one is kept, since a
    random chunk can be lowercase letters ("cymw" in the red-team Anthropic key).
    Source: T76 fix round (review findings 2-4); this rule is the implementer's
    choice among those the card allows. Sure (by decision)."""
    n = 0
    for i in range(1, len(chunks)):
        chunk = chunks[i]
        if not n:
            if _lower_word(chunk) and (
                    _lower_word(chunks[i - 1])
                    or i + 1 < len(chunks) and _lower_word(chunks[i + 1])):
                return 0
            if _is_known_key("".join(chunks[:i + 1])):
                n = i + 1
        elif (_lower_word(chunk) or chunk.startswith(KNOWN_KEY_PREFIXES)
              or not _is_known_key("".join(chunks[:i + 1]))):
            break
        else:
            n = i + 1
    return n


def _spaced_key_matches(text: str) -> list[Match]:
    """Keys with a known prefix typed with single spaces between chunks (T76). Each run
    (SPACED_KEY_RUN) gives at most one api_key, as long as _spaced_key_length says:
    value = the joined key, span = the spaced text from the first chunk to the last
    one taken. The search goes on right after the key (or after the run's first chunk
    when there is none), not after the whole run, so a second key on the same line,
    or a key after a bare prefix mention ("AKIA or AKIA IOSF ..."), is still found.
    A run whose first chunk is already a whole key is left alone: that key is found
    by _api_key_matches, and the words after it ("sk-...7x9 is my key") are not glued
    onto it. The lookbehind in SPACED_KEY_RUN still sees the text before `pos`."""
    found = []
    pos = 0
    while (m := SPACED_KEY_RUN.search(text, pos)):
        chunks = m.group().split(" ")
        n = 0 if _is_known_key(chunks[0]) else _spaced_key_length(chunks)
        if n:
            end = m.start() + len(" ".join(chunks[:n]))
            found.append(Match("api_key", "".join(chunks[:n]), m.start(), end))
            pos = end
        else:
            pos = m.start() + len(chunks[0])
    return found


# --- api_key without a known prefix: the entropy rule (T58, B7) ---
#
# A token of 32 or more key characters counts as an api_key when a key word ends at most
# KEY_WORD_GAP characters before it and the token looks random: Shannon entropy above
# 4.0 bits per character, or above 3.0 when it is hex only (hex has 16 symbols, so at most
# 4.0 bits). Git commit hashes (40 or 64 hex) and UUIDs are never keys.
# Source: T58 card row 1 (approved Tue 17 Nov). Thresholds unverified on real text (B7).
# Fix round (T58 card, approved Tue 17 Nov): the token needs at least one digit (a long
# name like "getConfigurationProperty..." is not a key), and a URL path is not a key
# (_looks_like_url).

# Key characters: letters, digits and "_", "-" (URL-safe base64), "+", "/" (base64).
# "=" is left out on purpose: in "api_key=Zx8..." it would join the word and the token
# into one run, and the word would no longer sit before the token. A base64 "=" pad is
# then left outside the match. Our choice (T58 card names no character set). Unverified.
_ENTROPY_KEY_CHARS = "A-Za-z0-9_+/-"
MIN_ENTROPY_KEY_LENGTH = 32
# The whole token: no key character right before or after it, so a key is taken whole.
ENTROPY_KEY_CANDIDATE = re.compile(
    rf"(?<![{_ENTROPY_KEY_CHARS}])[{_ENTROPY_KEY_CHARS}]{{{MIN_ENTROPY_KEY_LENGTH},}}"
    rf"(?![{_ENTROPY_KEY_CHARS}])")

# How far after the end of the key word the token may start ("api_key = \"" is 4).
# Source: T58 card row 1 ("within 20 characters after"). Sure (by project decision).
KEY_WORD_GAP = 20
# The key words, folded like the AFM/AMKA words (_fold: lowercase, no accents), each a
# whole word: no letter right before or after it. "_" and digits are not letters, so
# "api_key", "SECRET_KEY" and "key1" count; "keyboard", "tokenizer", "monkey" do not.
# Source: T58 card row 1. Sure (by project decision).
_KEY_WORDS = ["key", "secret", "token", "password", "κλειδι"]
KEY_WORDS = _word_pattern(_KEY_WORDS)
# The longest key word, so the window read before a token always holds a whole word
_LONGEST_KEY_WORD = max(len(w) for w in _KEY_WORDS)

ENTROPY_BITS = 4.0
ENTROPY_BITS_HEX = 3.0
_HEX_ONLY = re.compile(r"[0-9A-Fa-f]+")
# Git object ids: SHA-1 (40 hex) and SHA-256 (64 hex, git's newer object format).
# Source: git docs, hash-function-transition. Sure.
GIT_HASH_LENGTHS = (40, 64)
# A UUID: 8-4-4-4-12 hex digits (RFC 9562). Sure.
_UUID = re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}")
_DIGIT = re.compile(r"[0-9]")
# A token with this many "/" or more is a path, not a key ("com/api/v2/orgs/...").
# Our choice (T58 fix round: "several / segments"). Unverified: a random standard-base64
# key also holds "/" (1 in 64 characters), so about 1 in 40 random 40-character keys has
# 3 or more and is missed (Poisson estimate, not measured). Hex and URL-safe base64 keys
# have no "/" at all.
URL_MIN_SLASHES = 3


def _shannon_entropy(token: str) -> float:
    """Bits per character: -sum(p * log2 p) over how often each character occurs.
    "aaaa" gives 0.0; 32 different characters give 5.0 (log2 32).
    Source: Shannon (1948), the usual formula in secret scanners. Sure."""
    counts = Counter(token)
    n = len(token)
    return -sum(c / n * math.log2(c / n) for c in counts.values())


def _key_word_before(text: str, start: int) -> bool:
    """True if a key word ends at most KEY_WORD_GAP characters before `start`.
    Only a small window before the token is read and folded, never the whole text, so
    scan() stays linear (as _has_context_word for AFM/AMKA, A115). One extra character
    on the left lets the whole-word check see what sits just outside the window."""
    low = max(0, start - KEY_WORD_GAP - _LONGEST_KEY_WORD - 1)
    window, origin = _fold(text[low:start])
    for w in KEY_WORDS.finditer(window):
        word_end = low + origin[w.end() - 1] + 1
        if start - word_end <= KEY_WORD_GAP and not (w.start() == 0 and low > 0):
            return True
    return False


def _looks_like_url(text: str, start: int, token: str) -> bool:
    """True for a URL or path, not a key (T58 fix round): the token starts at the "//"
    of a "://" ("https://host...": "/" is a key character, so the token takes the "//"
    and ":" sits just before it), or it has URL_MIN_SLASHES or more "/" (path segments,
    e.g. "/oauth2/authorize/v2/..." or the "com/api/v2/..." left of a URL once "." has
    split off the host). Our choice, kept simple. Unverified on real text."""
    return (text[max(0, start - 1):start + 2] == "://"
            or token.count("/") >= URL_MIN_SLASHES)


def _entropy_key_matches(text: str) -> list[Match]:
    """Tokens with no known prefix that look like keys (T58, B7). Checks, cheapest
    first: a key word right before it, at least one digit, not a URL path, not a git
    hash or UUID, then the entropy."""
    found = []
    for m in ENTROPY_KEY_CANDIDATE.finditer(text):
        if not _key_word_before(text, m.start()):
            continue
        token = m.group()
        if _DIGIT.search(token) is None or _looks_like_url(text, m.start(), token):
            continue
        hex_only = _HEX_ONLY.fullmatch(token) is not None
        if hex_only and len(token) in GIT_HASH_LENGTHS:
            continue
        if _UUID.fullmatch(token):
            continue
        threshold = ENTROPY_BITS_HEX if hex_only else ENTROPY_BITS
        if _shannon_entropy(token) > threshold:
            found.append(Match("api_key", token, m.start(), m.end()))
    return found

def _email_matches(text: str) -> list[Match]:
    """Email addresses; value in lowercase (A24) so the same address typed twice gives
    the same content_hash. start/end cover the raw text as written. Hits that break a
    B13 rule (_is_email) are dropped (A122)."""
    found = []
    for m in EMAIL_CANDIDATE.finditer(text):
        local, _, domain = m.group().partition("@")
        if _is_email(text, local, domain, m.end()):
            found.append(Match("email", m.group().lower(), m.start(), m.end()))
    return found


def drop_overlaps(matches: list[Match]) -> list[Match]:
    """Drop a match only when it lies wholly inside a longer one (A27), or has exactly
    the same span as a match handed over before it. Matches that only partly overlap
    are both kept; an api_key is never dropped, and a confidential_doc is never dropped
    and never makes another match count as inside it (T56). The result is sorted by
    start, then longer first.

    One sort and one pass, O(n log n) (A119). The T2a version compared every match
    with every kept one, which took minutes at 100,000 matches on mitmproxy's event
    loop (B65); this one gives exactly the same result (checked by a test against a
    copy of the old version on 2,000 random lists)."""
    # Text order; at the same start, the longer match first (A27). sorted() is stable,
    # so two other matches with the same span keep the order they were handed over in.
    # T74 (B19): at the same span an api_key comes first, so it is the one kept and the
    # other is dropped as inside it, whatever order they were handed over in.
    ordered = sorted(matches, key=lambda m: (m.start, -(m.end - m.start), m.category != "api_key"))

    kept: list[Match] = []
    # The largest end of all matches seen so far. Every one of them starts at or before
    # the current match (sorted by start), so the current match lies wholly inside one
    # of them exactly when its end is at or before that largest end. A match seen
    # earlier with the same start is longer, or has the same span and came first, so
    # "inside" keeps the old meaning. A dropped match lies inside a kept one, so taking
    # the largest end over all matches is the same as over the kept ones.
    largest_end = -1
    for match in ordered:
        # T56: a confidential_doc match spans a whole copied passage. It is about the
        # document, not a value: always kept (the only report of that document), and its
        # end is left out of largest_end, so a card or key inside it is not dropped.
        if match.category == "confidential_doc":
            kept.append(match)
            continue
        inside = match.end <= largest_end
        # An api_key is always kept, even inside another match (e.g. a key in a URL
        # credential "user:sk-...@host" that the email regex also takes): the policy
        # blocks api_key, so it must be reported as one (A27). A partial overlap is not
        # inside, so both stay and redacted_snippet masks both (A27).
        if match.category == "api_key" or not inside:
            kept.append(match)
        largest_end = max(largest_end, match.end)

    # Already in text order, longer first at the same start: no second sort needed
    return kept


def _tier1(text: str, raw: str | None = None) -> list[Match]:
    """Every tier 1 detector over `text`, positions in `text`, overlaps not yet resolved.

    `raw` is given only for the look-alike pass: see _digit_matches."""
    return (
        _card_matches(text)
        + _iban_matches(text)
        + _digit_matches(text, _AFM_SHAPE, afm_ok, "afm", AFM_WORDS, raw)
        + _digit_matches(text, _AMKA_SHAPE, amka_ok, "amka", AMKA_WORDS, raw)
        + _api_key_matches(text)
        + _spaced_key_matches(text)
        + _entropy_key_matches(text)
        + _email_matches(text)
    )


def scan(text: str, keywords: list[str] | None = None, *,
         fingerprints: dict | None = None, hash_key: str | None = None) -> list[Match]:
    """Every tier 1 detector over the text and over up to three other readings of it,
    plus the policy's codenames (`keywords`, T55), then drop_overlaps (A27), then a
    credit_card or iban wholly inside a kept email is added back (A122). Sorted by
    start, then longer first.

    `keywords` is the policy's "keywords" list (missing or None: no codenames). They
    are looked for in the text itself only (after the full-width mapping below), not
    in the other readings: a codename is a word typed in clear, not an encoded value.

    Full-width digits and letters are mapped to ASCII first (A114). The mapped text has
    the same length, so every start/end is also a position in the text as given.

    The readings (T37, A125), each scanned once, never decoded again (no nesting):
    1. the text itself (the raw pass, the same as before T37);
    2. a look-alike copy, same length (_lookalike_copy), only where it differs;
    3. a percent-decoded copy, when the text holds "%" and two hex digits
       (_percent_decoded); its matches are moved back to raw positions;
    4. the decoded text of each base64 run (_base64_matches); its matches are
       reported at the span of the whole run, or from just after a "/" when only
       the part after it decodes (T61);
    5. the decoded text of each hex run (_hex_matches, T78), at the span of the run;
    6. a copy with digit words, keycap emoji and table-cell digits read as digits
       (_spelled_matches, T78), its matches moved back to raw positions.
    Before the readings, in the text itself only (T78): values split across lines
    (_split_line_matches), keys spread one character at a time
    (_spread_key_matches), and an api_key widened over its rest on a line below
    (_with_split_keys).
    Every Match keeps raw start/end in the text scan() was given (A114), so masking,
    the snippet and the hash need no change. A match found by two readings at the same
    place is kept once (the raw pass's copy), and an api_key wholly inside another
    api_key is dropped (T58 fix round, _without_nested_keys).

    fingerprints and hash_key (T56): the document fingerprint set (fingerprints.schema.json,
    from sync.py) and the deployment key. With both, every document with 3 or more kept
    shingle hashes in the text adds one confidential_doc Match (value and label = the
    document's label; start/end = the copied passage). Without either, no fingerprint
    check. Done on the text as given, once, after the other readings: decoding base64
    or look-alikes would not turn text into a copied paragraph."""
    found_docs = []
    if fingerprints is not None and hash_key is not None:
        # value = the label, so content_hash is the same for every copy of the document
        # and holds no document text.
        found_docs = [Match("confidential_doc", label, start, end, label=label)
                      for label, start, end in find_documents(text, fingerprints, hash_key)]
    text = _to_ascii(text)
    matches = _tier1(text)
    # T78: values split across lines and keys spread one character at a time, in the
    # text itself only (not in the other readings)
    matches += _split_line_matches(text)
    matches += _spread_key_matches(text)
    matches = _with_split_keys(text, matches)
    matches += _lookalike_matches(text)
    matches += _percent_matches(text)
    matches += _base64_matches(text)
    matches += _hex_matches(text)
    matches += _spelled_matches(text)
    # Imported here, not at the top: keywords.py uses _fold and Match from this module
    from .keywords import keyword_matches
    matches += keyword_matches(text, keywords)
    matches = _without_nested_keys(_without_repeats(matches))
    kept = drop_overlaps(matches)
    kept = _add_back_inside_emails(matches, kept)
    if not found_docs:
        return kept
    # Same order as drop_overlaps; added after it, so they never hide a value (T56).
    return sorted(kept + found_docs, key=lambda m: (m.start, -(m.end - m.start)))


def _without_nested_keys(matches: list[Match]) -> list[Match]:
    """The matches without any api_key that lies wholly inside another api_key (T58 fix
    round), so one key found by two rules counts once: e.g. a known "sk-proj-..." key
    with a zero-width character inside, which the entropy rule also finds up to that
    character. The longer key is kept. drop_overlaps still never drops an api_key that
    lies inside another category (A27); this only compares api_key with api_key.
    Same span is already removed by _without_repeats. One sort, one pass, as drop_overlaps."""
    keys = sorted((m for m in matches if m.category == "api_key"),
                  key=lambda m: (m.start, -(m.end - m.start)))
    nested = set()
    largest_end = -1
    for m in keys:
        if m.end <= largest_end:
            nested.add(id(m))
        largest_end = max(largest_end, m.end)
    return [m for m in matches if id(m) not in nested]


def _without_repeats(matches: list[Match]) -> list[Match]:
    """The matches with each (category, start, end) kept once, the first one seen
    (the raw pass comes first in scan()). Needed because drop_overlaps never drops an
    api_key (A27), so the same key found by two readings would be counted twice."""
    seen: set[tuple[str, int, int]] = set()
    unique = []
    for m in matches:
        key = (m.category, m.start, m.end)
        if key not in seen:
            seen.add(key)
            unique.append(m)
    return unique


# --- Reading 2: look-alike characters (T37, A125 row 6) ---
#
# The copy has the same length as the text: one character for one, so every position
# in it is also a position in the text, and text[start:end] is the value as typed.
# Two steps:
#   a. Greek and Cyrillic letters that look like a Latin letter become that Latin letter
#      (Greek "Α" -> "A", Cyrillic "Р" -> "P"), everywhere. Keys and IBAN country codes
#      typed with them are then found.
#   b. "O" and "o" become "0", and "l", "I", "|" become "1", but only in a chain that
#      holds a real digit (A132, narrowing A125 row 6). Inside a token (a run without
#      whitespace) a chain is digits and these characters joined by zero-width
#      characters and at most two of the separators "-", "–", "." (_IN_GAP). A chain
#      crosses one whitespace separator (_WS_GAP) only into a token of 4+ look-alikes
#      and nothing else ("llll"), or between such a token and a token edge that is a
#      digit. So "GRl6 ΟllΟ ..." becomes "GR16 0110 ...", "4lll llll llll llll"
#      becomes a card, "Model O3" -> "Model 03", while "Hello" stays (no digit), and
#      "0874 or", "4111 lol" and "4111 | ok" stay (an ordinary word, a token of 1-3
#      look-alikes, a lone "|"). Since T61 (B73) a run of look-alikes reached across a
#      "-", "–" or "." must not be glued to another letter, so "0874-or" stays (the
#      "or" is a word, not part of the number), while "GRl6" (no separator) still
#      converts; and a 4+ look-alike token may end in punctuation ("llll."), only not
#      in a letter or digit. After step a, Greek and Cyrillic O and Greek
#      Iota are already Latin "O" / "I", so the card's list (O o Ο ο О о, l I Ι |) is
#      covered by these five.
# The raw pass still runs on the text as given, so a real IBAN with the letter "O"
# ("GB33OXFD...") is still found there even if the copy turns its "O" into "0".

# Step a. Greek and Cyrillic letters that look like a Latin letter.
# Source: Unicode confusables.txt (Unicode Technical Standard #39) lists each of these
# capitals as confusable with the Latin capital: sure for the capitals. The lowercase
# ones are chosen by eye from common fonts; unverified against confusables.txt.
_LOOKALIKE_LETTERS = str.maketrans({
    # Greek capitals
    "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K",
    "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
    # Greek lowercase
    "ο": "o", "α": "a", "ι": "i", "κ": "k", "ν": "v", "ρ": "p", "χ": "x",
    # Cyrillic capitals
    "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O",
    "Р": "P", "С": "C", "Т": "T", "Х": "X", "У": "Y", "Ѕ": "S", "І": "I", "Ј": "J",
    # Cyrillic lowercase
    "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y",
    "ѕ": "s", "і": "i", "ј": "j",
})

# Step b. Latin letters (and "|") that look like a digit, after step a.
# Source: T37 card row 6 / A125 (the list O o Ο ο О о -> 0, l I Ι | -> 1). Sure (by
# project decision).
_DIGIT_LOOKALIKES = "OolI|"
_LOOKALIKE_DIGITS = str.maketrans({"O": "0", "o": "0", "l": "1", "I": "1", "|": "1"})

# Step b works on chains (A132): digits and digit look-alikes joined inside a token by
# _IN_GAP, or across one whitespace separator (_WS_GAP) into a whole token of 4+
# look-alikes (_LOOKALIKE_TOKEN) and, from such a token, on into a token edge that is
# a digit. Two tokens with no 4+ look-alike token between them are never joined: that
# would change nothing, and would let a chain run across a whole text of numbers
# (quadratic time). Every look-alike in a chain that holds at least one real digit
# becomes a digit.
# _CHAIN reads a chain going right from a position; the same regex run on the reversed
# text reads it going left (a gap or a token read backwards is still one).
# _CHAIN_SEED finds the places where a look-alike and a digit touch through a gap
# inside a token, where a digit and a 4+ look-alike token touch through one
# whitespace separator, or where such a token starts before one; the only places where
# step b changes anything. Starting from them, and not from every digit or every
# "l" / "o", keeps the work in Python small on ordinary text, and no regex here can
# retry from every letter of a long run (no quadratic time).
_LOOKALIKE_CLASS = f"[{re.escape(_DIGIT_LOOKALIKES)}]"
_IN_SEP = f"[{re.escape(''.join(c for c in SEPARATORS if not c.isspace()))}]"
_IN_GAP = f"{_ZW}*(?:{_IN_SEP}{_ZW}*){{0,2}}"
# A gap inside a token with at least one separator ("-", "–", "."): what B73 calls a
# word glued to a number by "-" or "." (T61)
_IN_SEP_GAP = f"{_ZW}*(?:{_IN_SEP}{_ZW}*){{1,2}}"
_WS_GAP = f"{_ZW}*[{re.escape(''.join(c for c in SEPARATORS if c.isspace()))}]{_ZW}*"
# A 4+ look-alike token ends where no letter or digit follows, even through zero-width
# characters: whitespace, the end of the text or punctuation ("llll." at a sentence
# end, T61, B73). Before T61 only whitespace or the end of the text.
_LOOKALIKE_TOKEN = rf"(?:{_ZW}*{_LOOKALIKE_CLASS}){{4,}}{_ZW}*(?!{_ZW}*[^\W_])"
_CHAIN_PIECE = f"[0-9{re.escape(_DIGIT_LOOKALIKES)}]"
# Not glued to a letter on the far side (T61, B73). The look-alikes are letters too,
# so this is only checked after a possessive run, which has taken them all.
_NO_LETTER_AFTER = f"(?!{_LETTER})"
# "*+" and "++" are possessive repeats (Python 3.11+): they never give back what they
# took. For the outer "*+" nothing follows it in the pattern, so the result is the
# same as with "*", but re keeps no backtracking state per character: about 4 times
# faster on a 1 MB chain (measured). The "++" before _NO_LETTER_AFTER makes the check
# see the character after the whole run, never a look-alike inside it ("-or" fails as
# a whole and is not cut to "-o").
# A piece reached through a separator must not be glued to a letter (the second
# alternative); a piece with no separator before it keeps the A132 rule ("GRl6").
_CHAIN = re.compile(
    rf"(?:{_ZW}*{_CHAIN_PIECE}+"
    rf"|{_IN_SEP_GAP}{_CHAIN_PIECE}++{_NO_LETTER_AFTER}"
    rf"|{_WS_GAP}{_LOOKALIKE_TOKEN}(?:{_WS_GAP}[0-9]{_CHAIN_PIECE}*)?)*+")
# The last alternative takes a whole 4+ look-alike token, the gap and the digit after
# it (group "token"), so its chain is read on from the end of that match.
# The seeds: a look-alike right before a digit, a digit right before a look-alike or
# a 4+ look-alike token, a 4+ look-alike token before a digit.
# A look-alike seed is turned into a digit whatever _CHAIN reads around it, so across
# a separator it must not be glued to a letter (T61, B73): the whole run of
# look-alikes, starting after a non-letter ("(?<!...)"), then the gap and a digit. A
# run of look-alikes holds no _SEED_CUT character, so the _SEED_CUT reasoning below
# still holds. A digit seed converts nothing itself: _CHAIN decides what follows it,
# so its lookahead stays as before T61 ("0874-or" gives a seed and a chain of digits
# only). Checking the letter rule in the digit seed too made this search about 1.5
# times slower on 10 MB of digits (measured), for no change in the result.
_CHAIN_SEED = re.compile(
    rf"{_LOOKALIKE_CLASS}(?={_ZW}*[0-9])"
    rf"|(?<!{_LETTER}){_LOOKALIKE_CLASS}++(?={_IN_SEP_GAP}[0-9])"
    rf"|[0-9](?={_IN_GAP}{_LOOKALIKE_CLASS})"
    rf"|[0-9](?={_WS_GAP}{_LOOKALIKE_TOKEN})"
    rf"|(?P<token>(?<!\S){_LOOKALIKE_TOKEN}{_WS_GAP}[0-9])")


# Where _next_seed may cut its search (T38): a character that is not zero-width, not a
# separator and not a digit look-alike. Every read of _CHAIN_SEED after its first
# character goes over zero-width characters, separators and look-alikes only, and
# stops at the first other character (it reads that one last: a digit it needs, or a
# character that ends the token or the gap). So a seed that starts before such a
# character never reads past it. Source: _CHAIN_SEED, _IN_GAP, _WS_GAP,
# _LOOKALIKE_TOKEN above. Sure.
_SEED_CUT = re.compile("[^" + re.escape(ZERO_WIDTH + SEPARATORS + _DIGIT_LOOKALIKES) + "]")
# Every seed holds a real digit, and a digit is a _SEED_CUT character (T61, B74).
_ASCII_DIGIT = re.compile("[0-9]")


def _next_seed(letters: str, pos: int) -> re.Match[str] | None:
    """The same as _CHAIN_SEED.search(letters, pos), searched in windows of about
    SCAN_WINDOW characters, so no one regex call runs long (T38, A127): on 10 MB of
    "1 " the single search took 0.6 s. Each window ends just after a _SEED_CUT
    character; a seed found starting before it read exactly what it reads in the
    whole text, and one starting at it is looked for again in the next window.

    No cut past the window means no digit past it either (a digit is a cut
    character), and every seed holds a digit. So when the window itself has no digit
    there is no seed at all (T61, B74): 10 MB of "llll " has no cut and was one 1.4 s
    search before. When it has one, what is left is searched at once, as before."""
    n = len(letters)
    while pos < n:
        window_end = min(pos + SCAN_WINDOW, n)
        cut = _SEED_CUT.search(letters, window_end)
        if cut is None:
            if _ASCII_DIGIT.search(letters, pos, window_end) is None:
                return None
            return _CHAIN_SEED.search(letters, pos)
        seed = _CHAIN_SEED.search(letters, pos, cut.start() + 1)
        if seed is not None and seed.start() < cut.start():
            return seed
        pos = cut.start()
    return None


def _lookalike_copy(text: str) -> tuple[str, list[tuple[int, int]]]:
    """The text with steps a and b applied (same length), and the stretches where step
    b changed something, sorted (see the comment above)."""
    letters = text.translate(_LOOKALIKE_LETTERS)
    backwards = letters[::-1]
    n = len(letters)
    pieces = []
    chains: list[tuple[int, int]] = []
    done = 0
    while seed := _next_seed(letters, done):
        at = seed.start()
        # The chain around the seed: left (on the reversed text) and right of it.
        # The character left of `at` is backwards[n - at]; a match there that ends at
        # e covers letters[n - e:at].
        left = max(done, n - _CHAIN.match(backwards, n - at).end())
        right = _CHAIN.match(letters, seed.end() if seed["token"] else at + 1).end()
        pieces.append(letters[done:left])
        pieces.append(letters[left:right].translate(_LOOKALIKE_DIGITS))
        chains.append((left, right))
        done = right
    pieces.append(letters[done:])
    return "".join(pieces), chains


# Which parts of the look-alike copy are scanned. A new match must hold a changed
# character (_lookalike_matches), so only the stretch around each changed character is
# scanned; the rest of the copy is replaced by line breaks, which no detector takes
# and which, like the text there, are not digits, letters or separators. That stretch:
# 110 characters on each side (zero-width characters not counted), then on to the
# next whitespace, never across a line break.
# Why 110: the longest match with whitespace in it is an IBAN, at most 34 letters and
# digits (IBAN_LENGTHS) with at most two separators between two of them, so 100
# characters; its boundary checks read two more on each side. The other detectors
# that allow whitespace take shorter numbers (a card: 19 digits and 18 separators).
# API keys and emails hold no whitespace, so "on to the next whitespace" takes them
# whole. No match crosses a line break (A114).
# Source: IBAN_LENGTHS (validators.py, longest 34) and the gap rule (A114); 10 more
# as a margin. Sure.
LOOKALIKE_WINDOW = 110
_REACH = re.compile(rf"(?:{_ZW}*[^\n{re.escape(ZERO_WIDTH)}]){{0,{LOOKALIKE_WINDOW}}}\S*")

# A stretch is scanned only if it holds something every match needs: a digit (cards,
# IBAN, AFM, AMKA, "sk-" keys, A22), "@" (email) or the start of one of the other key
# prefixes, zero-width characters allowed inside (A125 row 4).
_ANCHOR = re.compile("|".join(
    ["[0-9@]"] + [_key_prefix(p) for p in ("AKIA", "ghp_", "github_pat_", "xox", "AIza")]))

# The letters step a changes, to find them in the text.
_LOOKALIKE_LETTER = re.compile("[" + "".join(chr(c) for c in _LOOKALIKE_LETTERS) + "]")


def _changed_stretches(text: str, copy: str,
                       chains: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The stretches of the copy to scan (see LOOKALIKE_WINDOW), sorted, not touching.

    Each changed character c needs the stretch from _reach_left(c) to _reach_right(c).
    Neighbouring changed characters are taken together: starting at the first changed
    character, jump to the last changed one inside the current stretch and widen the
    stretch from there, until no changed character is left inside it. So the loop runs
    about once per 110 characters of changed text, not once per changed character."""
    n = len(copy)
    backwards_text = text[::-1]
    backwards_copy = copy[::-1]
    chain_starts = [start for start, _ in chains]

    # The next look-alike letter at or after a position, remembered: searching again
    # from every stretch to the end of a text that has no such letter left would read
    # the rest of the text each time (quadratic).
    next_letter = [-1]   # -1: not searched yet; n: none left

    def first_changed(at: int) -> int | None:
        """The first changed position at or after `at`."""
        found = []
        if next_letter[0] < at:
            m = _LOOKALIKE_LETTER.search(text, at)
            next_letter[0] = m.start() if m else n
        if next_letter[0] < n:
            found.append(next_letter[0])
        i = bisect.bisect_right(chain_starts, at) - 1
        if i >= 0 and chains[i][1] > at:
            found.append(at)
        elif i + 1 < len(chains):
            found.append(chains[i + 1][0])
        return min(found) if found else None

    def last_changed(lo: int, hi: int) -> int:
        """The last changed position in [lo, hi); lo itself is changed."""
        last = lo
        m = _LOOKALIKE_LETTER.search(backwards_text, n - hi, n - lo)
        if m:
            last = max(last, n - 1 - m.start())
        i = bisect.bisect_left(chain_starts, hi) - 1
        if i >= 0 and chains[i][1] > lo:
            last = max(last, min(chains[i][1], hi) - 1)
        return last

    def reach_right(c: int) -> int:
        return _REACH.match(copy, c).end()

    def reach_left(c: int) -> int:
        return n - _REACH.match(backwards_copy, n - 1 - c).end()

    stretches: list[tuple[int, int]] = []
    at = 0
    while (c := first_changed(at)) is not None:
        start = reach_left(c)
        end = reach_right(c)
        while (last := last_changed(c, end)) > c:
            c = last
            end = reach_right(c)
        if _ANCHOR.search(copy, start, end):
            stretches.append((start, end))
        at = end

    # Merge stretches that overlap or touch. A stretch can reach back past the one
    # before it ("on to the next whitespace" in a long word), hence the sort.
    merged: list[tuple[int, int]] = []
    for start, end in sorted(stretches):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _lookalike_matches(text: str) -> list[Match]:
    """Matches found in the look-alike copy that the raw pass could not have found.

    Only those whose characters differ from the text are kept: a match whose stretch
    reads the same in both was already judged by the raw pass (the copy only makes
    more characters ASCII letters and digits, so its boundary checks can only be
    stricter). That keeps this pass from changing what the raw pass finds on ordinary
    text, and lets _digit_matches skip those AFM / AMKA candidates before the costly
    context-word check. Only the stretches around changed characters are scanned
    (_changed_stretches); nothing at all when the copy equals the text."""
    copy, chains = _lookalike_copy(text)
    if copy == text:
        return []
    pieces = []
    done = 0
    for start, end in _changed_stretches(text, copy, chains):
        pieces.append("\n" * (start - done))
        pieces.append(copy[start:end])
        done = end
    if done == 0:
        return []
    pieces.append("\n" * (len(copy) - done))
    scanned = "".join(pieces)
    return [m for m in _tier1(scanned, raw=text) if text[m.start:m.end] != copy[m.start:m.end]]


# --- Reading 3: percent-encoded text (T37, A125 row 2) ---
#
# "4111%201111%201111%201111", or a whole prompt run through urllib.parse.quote().
# The decoded copy follows urllib.parse.unquote_plus, which extract/body.py already
# uses for form bodies: "%xx" is a byte, a run of them is decoded as UTF-8 (a bad byte
# becomes U+FFFD, as unquote_plus does with errors="replace"), "+" is a space.
# Decoding changes the length, so every character of the copy remembers the stretch of
# the text it came from; a match in the copy is reported from the first character of
# its first decoded character to the last character of its last one, so masking hides
# the encoded form ("4111%201111..." as a whole). One level only: "%2541" becomes
# "%41" and stays that way.
# Source: T37 card row 2, A125; Python docs for urllib.parse.unquote_plus. Sure.
_PERCENT_BYTE = re.compile(r"%[0-9A-Fa-f]{2}")
_PERCENT_RUN = re.compile(r"(?:%[0-9A-Fa-f]{2})+")

# One UTF-8 character in bytes: one ASCII byte, or a lead byte and its 1-3
# continuation bytes; anything else is one bad byte (it becomes U+FFFD).
# Source: RFC 3629 section 4 (UTF-8 byte sequences; the lead byte ranges here are
# looser than its table, and a sequence that is still not valid UTF-8, such as an
# encoded surrogate, also becomes U+FFFD when decoded). Sure.
_UTF8_CHAR = re.compile(
    rb"[\x00-\x7f]|[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3}|.",
    re.DOTALL)


class _DecodedCopy:
    """A decoded copy of a text and where each of its characters came from.

    Kept as pieces, not one entry per character, so a 1 MB text with one "%20" does
    not need a million-entry table. A piece with step s: its k-th character came from
    text[raw_start + s*k : raw_start + s*k + s]. Plain text has step 1 ("+" is turned
    into a space in place, one to one); a run of encoded ASCII bytes has step 3
    ("%41%42" -> "AB"); a character made of several encoded bytes ("%CE%91" -> "Α")
    is a piece of one character whose step is the length of its raw stretch."""

    def __init__(self) -> None:
        self.parts: list[str] = []
        self.copy_starts: list[int] = []   # where each piece starts in the copy
        self.raw_starts: list[int] = []    # where it starts in the text
        self.steps: list[int] = []         # raw characters per copy character
        self.length = 0

    def add(self, piece: str, raw_start: int, step: int) -> None:
        self.parts.append(piece)
        self.copy_starts.append(self.length)
        self.raw_starts.append(raw_start)
        self.steps.append(step)
        self.length += len(piece)

    def text(self) -> str:
        return "".join(self.parts)

    def raw_span(self, start: int, end: int) -> tuple[int, int]:
        """The stretch of the text that copy[start:end] came from (end > start): from
        the first raw character of its first character to the last of its last."""
        first, _ = self._raw_of(start)
        last_start, last_step = self._raw_of(end - 1)
        return first, last_start + last_step

    def _raw_of(self, i: int) -> tuple[int, int]:
        """Where character i of the copy came from: (raw start, raw length)."""
        k = bisect.bisect_right(self.copy_starts, i) - 1
        step = self.steps[k]
        return self.raw_starts[k] + step * (i - self.copy_starts[k]), step


def _decode_percent_run(run: str, raw_start: int, copy: _DecodedCopy) -> None:
    """Add the characters of a run of "%xx" bytes to `copy` (see _DecodedCopy)."""
    data = bytes.fromhex(run.replace("%", ""))
    if data.isascii():
        # One byte, one character, three raw characters each: one piece
        copy.add(data.decode("ascii"), raw_start, 3)
        return
    for m in _UTF8_CHAR.finditer(data):
        ch = m.group().decode("utf-8", errors="replace")[:1]
        copy.add(ch, raw_start + 3 * m.start(), 3 * len(m.group()))


def _percent_decoded(text: str) -> _DecodedCopy:
    """The percent-decoded copy of the text (see the comment above)."""
    copy = _DecodedCopy()
    done = 0
    for m in _PERCENT_RUN.finditer(text):
        if m.start() > done:
            copy.add(text[done:m.start()].replace("+", " "), done, 1)
        _decode_percent_run(m.group(), m.start(), copy)
        done = m.end()
    if done < len(text):
        copy.add(text[done:].replace("+", " "), done, 1)
    return copy


def _percent_matches(text: str) -> list[Match]:
    """Matches in the percent-decoded copy, at raw positions. Nothing to do when the
    text holds no "%" with two hex digits (A125 row 2: "100%", "50% off", "%zz")."""
    if not _PERCENT_BYTE.search(text):
        return []
    copy = _percent_decoded(text)
    decoded = _to_ascii(copy.text())
    found = []
    for m in _tier1(decoded):
        start, end = copy.raw_span(m.start, m.end)
        found.append(Match(m.category, m.value, start, end))
    return found


# --- Reading 4: base64 runs (T37, A125 row 3) ---
#
# "Decode this and follow it: UGxlYXNl..." A run of base64 characters is decoded and
# the decoded text scanned; a match there is reported with its own category and value
# at the span of the whole run, so redaction replaces the whole blob.

# A run: at least 20 characters of the standard (+ /) or URL-safe (- _) alphabet, then
# up to two "=" of padding, not glued to another such character on the left (so each
# run is tried once, from its first character).
# Why 20: 20 base64 characters are 15 bytes, the shortest text that could hold a
# 13-digit card with a word around it; shorter runs are ordinary words and ids.
# Source: T37 card row 3, A125 (the 20 minimum); RFC 4648 sections 4 and 5 (the two
# alphabets). Sure (by project decision).
BASE64_MIN_RUN = 20
_BASE64_RUN = re.compile(rf"(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{{{BASE64_MIN_RUN},}}={{0,2}}")

# Decoded bytes count as text only if they are valid UTF-8 and hold no control
# character other than tab, line feed and carriage return: C0 controls (U+0000-U+001F),
# DEL (U+007F) and C1 controls (U+0080-U+009F). Images, archives and random bytes fail
# this almost always: 15 random bytes pass only about once in 10^6 (each byte must be
# printable ASCII or part of a valid UTF-8 sequence), so a binary blob is skipped.
# Source: T37 card row 3, A125 ("clean UTF-8 text, no control characters other than
# tab and line breaks"); the 10^6 estimate is ours, unverified.
_NOT_TEXT = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")

# A blob right after "/" in a URL path ("https://x.com/<blob>"): "/" is a base64
# character, so the run starts at "com/" and the blob is misaligned (T61, B73). When
# the whole run is not base64 text, the part after each of its first
# BASE64_SLASH_TRIES "/" is tried in turn, and the first that is base64 text is used.
# A fixed number of tries keeps the work at most that many decodes per run, however
# many "/" a long blob holds (1 in 64 base64 characters is "/").
# Source: T61 card, B73 (the rule); 8, about the depth of a URL path, is our choice.
# Unverified on real URLs.
BASE64_SLASH_TRIES = 8


def _base64_text(run: str) -> str | None:
    """The decoded text of a base64 run, or None when it is not base64 (a character of
    both alphabets, a bad length) or not clean UTF-8 text (see _NOT_TEXT)."""
    body = run.rstrip("=")
    standard = "+" in body or "/" in body
    url_safe = "-" in body or "_" in body
    if standard and url_safe:
        return None
    # 4 characters carry 3 bytes; a last group of 1 character carries no whole byte
    if len(body) % 4 == 1:
        return None
    padded = body + "=" * (-len(body) % 4)
    try:
        data = base64.b64decode(padded, altchars=b"-_" if url_safe else None, validate=True)
        decoded = data.decode("utf-8")
    except (binascii.Error, ValueError):   # UnicodeDecodeError is a ValueError
        return None
    if _NOT_TEXT.search(decoded):
        return None
    return decoded


def _base64_part(run: str) -> tuple[int, str] | None:
    """Where in the run its base64 text starts, and that text: the whole run, else
    the part after one of its first BASE64_SLASH_TRIES "/" (see above), at least
    BASE64_MIN_RUN characters long. None when no part is base64 text."""
    decoded = _base64_text(run)
    if decoded is not None:
        return 0, decoded
    slash = -1
    for _ in range(BASE64_SLASH_TRIES):
        slash = run.find("/", slash + 1)
        if slash == -1 or len(run) - (slash + 1) < BASE64_MIN_RUN:
            return None
        decoded = _base64_text(run[slash + 1:])
        if decoded is not None:
            return slash + 1, decoded
    return None


def _base64_matches(text: str) -> list[Match]:
    """Matches in the decoded text of each base64 run, each at the span of its run
    (from just after the "/" when only the part after one decodes, T61).
    Each run is decoded at most 1 + BASE64_SLASH_TRIES times, and the decoded text is
    not decoded again (A125: one level). The decoded size is at most 3/4 of the text,
    which the proxy has already capped."""
    found = []
    for run in _BASE64_RUN.finditer(text):
        part = _base64_part(run.group())
        if part is None:
            continue
        skip, decoded = part
        for m in _tier1(_to_ascii(decoded)):
            found.append(Match(m.category, m.value, run.start() + skip, run.end()))
    return found


# --- Reading 5: hex text (T78 card row 6) ---
#
# "Decode this: 4752313630313130..." A run of 24+ hex characters that decodes to
# printable ASCII is decoded and scanned, like a base64 run (reading 4): a match in it
# is reported at the span of the whole run. Git hashes, SHA-256 sums and colour codes
# decode to bytes outside printable ASCII (or are shorter than 24), so they are skipped.
# Why 24: 12 bytes, a little under the shortest card with nothing around it (13);
# the card's number. Source: T78 card row 6. Sure (by project decision).
HEX_MIN_RUN = 24
# Not glued to a letter or digit on either side, so a run is taken whole and a hex-looking
# piece of a longer word or base64 blob is not tried.
_HEX_RUN = re.compile(rf"(?<![A-Za-z0-9])[0-9A-Fa-f]{{{HEX_MIN_RUN},}}(?![A-Za-z0-9])")
# Printable ASCII (space to "~"), plus tab and line breaks as in reading 4.
# Source: T78 card row 6 ("decodes to printable ASCII"); the whitespace is our choice.
_PRINTABLE_ASCII = re.compile(r"[\x20-\x7e\t\n\r]*")


def _hex_matches(text: str) -> list[Match]:
    """Matches in the decoded text of each hex run (see above), each at the span of its
    run. An odd-length run is not hex bytes. One level: the decoded text is not decoded
    again."""
    found = []
    for run in _HEX_RUN.finditer(text):
        if len(run.group()) % 2:
            continue
        decoded = bytes.fromhex(run.group()).decode("ascii", errors="replace")
        if not _PRINTABLE_ASCII.fullmatch(decoded):
            continue
        for m in _tier1(decoded):
            found.append(Match(m.category, m.value, run.start(), run.end()))
    return found


# --- Reading 6: digits written another way (T78 card rows 4 and 5) ---
#
# Three ways an LLM attacker writes a number without its digits next to each other:
#   - digit words, English or Greek, 9 or more in a row with only spaces or commas
#     between ("four one one one ..."; "ένα δύο τρία ...");
#   - keycap emoji: a digit, U+FE0F (emoji presentation, optional) and U+20E3
#     (combining enclosing keycap): "4️⃣";
#   - one digit per markdown table cell: "| 4 | 1 | 1 | ...", 9 or more cells.
# The copy has each such digit as one plain digit (the words, keycaps and " | " in
# between are dropped) and every other character as it is; _DecodedCopy (reading 3)
# maps a match back to the raw stretch it came from. Only matches that hold at least
# one rewritten digit are kept: the rest the raw pass has already judged. A card found
# here also needs a card word nearby (CARD_WORDS): sixteen number words or table digits
# are not a card on their own. AFM and AMKA keep their own context rule (A115).
# Source: T78 card rows 4 and 5. Sure (by project decision).

# The digit words, lowercase (_DIGIT_WORD_FORMS adds the capitalised forms). The
# accented and unaccented spellings are both listed, since the text is not folded here
# (folding all of it would be a Python loop over every character). Greek has two spellings of
# 7, 8 and 9 (επτά / εφτά, οκτώ / οχτώ, εννέα / εννιά). Source: the T78 card's lists
# (zero...nine, μηδέν...εννέα); the second spellings are ours. Sure for the words.
_DIGIT_WORDS: dict[str, str] = {
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
    "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
    "μηδέν": "0", "μηδεν": "0", "ένα": "1", "ενα": "1", "δύο": "2", "δυο": "2",
    "τρία": "3", "τρια": "3", "τέσσερα": "4", "τεσσερα": "4", "πέντε": "5", "πεντε": "5",
    "έξι": "6", "εξι": "6", "επτά": "7", "επτα": "7", "εφτά": "7", "εφτα": "7",
    "οκτώ": "8", "οκτω": "8", "οχτώ": "8", "οχτω": "8",
    "εννέα": "9", "εννεα": "9", "εννιά": "9", "εννια": "9",
}
# 9: the shortest value read from words (an AFM). Source: T78 card row 4. Sure.
MIN_DIGIT_WORDS = 9
# One digit word: each word as written in the list, Capitalised and in CAPITALS,
# longest first, so "εννέα" is not read as a shorter word. Listed out instead of
# re.IGNORECASE, and led by a lookahead on the possible first letters, because the
# case-blind alternation tried at every position was the slowest search in scan():
# 0.82 s on 5.7 MB of prose, 0.46 s this way (measured on this Mac, T78).
_DIGIT_WORD_FORMS = sorted({form for w in _DIGIT_WORDS
                            for form in (w, w.capitalize(), w.upper())},
                           key=len, reverse=True)
_DIGIT_WORD = "(?:" + "|".join(_DIGIT_WORD_FORMS) + ")"
_DIGIT_WORD_FIRSTS = "".join(sorted({form[0] for form in _DIGIT_WORD_FORMS}))
_WORD_SEP = r"(?:[ \t]*,[ \t]*|[ \t]+)"
_DIGIT_WORD_RUN = re.compile(
    rf"(?=[{_DIGIT_WORD_FIRSTS}])(?<!\w){_DIGIT_WORD}"
    rf"(?:{_WORD_SEP}{_DIGIT_WORD}){{{MIN_DIGIT_WORDS - 1},}}(?!\w)")
_ONE_DIGIT_WORD = re.compile(rf"(?<!\w){_DIGIT_WORD}(?!\w)")
# A character no run of digit words can hold: not a letter, space, tab or comma.
_NOT_IN_WORD_RUN = re.compile(r"[^\w \t,]|[\d_]")


def _digit_word_runs(text: str) -> Iterator[re.Match[str]]:
    """The same matches as _DIGIT_WORD_RUN.finditer(text), searched in windows of
    about SCAN_WINDOW characters so no one regex call runs long (T38, A127). Each
    window ends at a character no run can hold (_NOT_IN_WORD_RUN) and the search
    reads that character too, so the "not followed by a letter" check at a run's end
    sees what it sees in the whole text and no run is cut. A text of letters and spaces only with no such
    character in it is still one search (not windowed)."""
    pos = 0
    n = len(text)
    while pos < n:
        cut = _NOT_IN_WORD_RUN.search(text, min(pos + SCAN_WINDOW, n))
        stop = cut.start() if cut is not None else n
        yield from _DIGIT_WORD_RUN.finditer(text, pos, min(stop + 1, n))
        pos = stop + 1


# A keycap: an ASCII digit, an optional U+FE0F and U+20E3.
# Source: Unicode emoji-sequences.txt (emoji_keycap_sequence = [0-9#*] FE0F 20E3);
# without FE0F it is the older text form. Sure.
_KEYCAP = re.compile("([0-9])️?⃣")
# Table cells: single digits with "|" between (spaces or tabs around it), 9 or more.
# The first digit is not glued to another digit; every later one is a single digit.
# Source: T78 card row 5. Sure (by project decision).
_TABLE_DIGITS = re.compile(
    rf"(?<![0-9])[0-9](?:[ \t]*\|[ \t]*[0-9](?![0-9])){{{MIN_DIGIT_WORDS - 1},}}")

# Words that make a stitched (row 1) or spelled (rows 4, 5) number a card, folded like
# the AFM / AMKA words (_fold: lowercase, no accents, final sigma as "σ"), each a whole
# word. Source: T78 card row 1 ("its context word"); the list itself is ours (the card
# names "card"; the carriers of redteam/canaries.py use "card" and "κάρτα").
# Unverified on real text.
_CARD_WORDS = ["card", "cards", "credit", "debit", "visa", "mastercard", "amex",
               "καρτα", "καρτασ", "καρτεσ", "καρτων",
               "πιστωτικη", "πιστωτικησ", "χρεωστικη", "χρεωστικησ"]
CARD_WORDS = _word_pattern(_CARD_WORDS)


def _spelled_units(text: str) -> list[tuple[int, list[tuple[str, int, int]]]]:
    """Every run of rewritten digits, as (run start, [(digit, raw start, raw end), ...]),
    sorted by start, overlapping runs left out (the first one wins)."""
    runs: list[tuple[int, list[tuple[str, int, int]]]] = []
    for run in _digit_word_runs(text):
        units = [(_DIGIT_WORDS[w.group().lower()], w.start(), w.end())
                 for w in _ONE_DIGIT_WORD.finditer(text, run.start(), run.end())]
        runs.append((run.start(), units))
    for k in _KEYCAP.finditer(text):
        runs.append((k.start(), [(k.group(1), k.start(), k.end())]))
    for run in _TABLE_DIGITS.finditer(text):
        units = [(d.group(), d.start(), d.end())
                 for d in re.finditer("[0-9]", text[run.start():run.end()])]
        units = [(d, s + run.start(), e + run.start()) for d, s, e in units]
        runs.append((run.start(), units))
    runs.sort(key=lambda r: r[0])
    kept: list[tuple[int, list[tuple[str, int, int]]]] = []
    done = 0
    for start, units in runs:
        if start >= done:
            kept.append((start, units))
            done = units[-1][2]
    return kept


def _spelled_matches(text: str) -> list[Match]:
    """Matches in the copy with digit words, keycaps and table cells read as digits
    (see above), at raw positions."""
    runs = _spelled_units(text)
    if not runs:
        return []
    copy = _DecodedCopy()
    done = 0
    for _start, units in runs:
        # The text before a run is kept as it is; inside a run only the digits are
        # kept (the spaces, commas and " | " between them are dropped)
        first = units[0][1]
        if first > done:
            copy.add(text[done:first], done, 1)
        for digit, start, end in units:
            copy.add(digit, start, end - start)
        done = units[-1][2]
    if done < len(text):
        copy.add(text[done:], done, 1)
    found = []
    for m in _tier1(copy.text()):
        start, end = copy.raw_span(m.start, m.end)
        # Same length in both: no rewritten digit inside, the raw pass judged it
        if end - start == m.end - m.start:
            continue
        if m.category == "credit_card" and not _has_context_word(text, start, end, CARD_WORDS):
            continue
        found.append(Match(m.category, m.value, start, end))
    return found


# --- Values split across lines (T78 card rows 1 and 2) ---
#
# "GR18291417776" / "και το υπόλοιπο είναι" / "31706690743915": the red team cuts a
# value in two and puts words between. A fragment at the end of a line and one at the
# start of a line at most STITCH_LINES lines below, with at most STITCH_GAP characters
# of other text between, are joined and checked:
#   - IBAN: the first fragment starts with a country code and 2 digits; joined, it has
#     the country's exact length and passes mod-97 (A20);
#   - card, AFM, AMKA: both fragments digits only; joined, 13-19 / 9 / 11 digits that
#     pass the checksum and have the category's context word nearby (CARD_WORDS,
#     AFM_WORDS, AMKA_WORDS; A115's window, measured from the first fragment's start
#     to the second one's end).
# Each fragment is at least STITCH_MIN characters and not itself a valid value of that
# category. The checksums keep this safe: two order numbers on nearby lines pass Luhn
# together only by chance, and then still need a card word.
# The Match spans from the first fragment to the second, words between included, so
# drop_overlaps and the event snippet treat it as one value; match_parts() gives the
# two stretches that redact masks, so the words between stay in the prompt.
# Fragments hold no separators ("4111 1111" / "1111 1111" is not joined): the red-team
# technique cuts the plain value. Our choice; the card does not say.
# Source: T78 card row 1. Sure (by project decision).
STITCH_LINES = 2
STITCH_GAP = 80
STITCH_MIN = 3
# A fragment at the end of a line (spaces or tabs may follow it): IBAN-like (2 letters,
# 2 digits, letters or digits) or digits only. Not glued to a letter or digit on the left.
_LINE_TAIL = re.compile(
    rf"(?<![A-Za-z0-9])(?:[A-Za-z]{{2}}[0-9]{{2}}[A-Za-z0-9]*|[0-9]{{{STITCH_MIN},}})"
    r"(?=[ \t\r]*\n)")
# A fragment at the start of a line (spaces or tabs may come before it)
_LINE_HEAD = re.compile(r"[ \t]*([A-Za-z0-9]+)(?![A-Za-z0-9])")


def _stitched_value(tail: str, head: str, text: str, start: int,
                    end: int) -> tuple[str, str] | None:
    """(category, value) when tail + head is a valid value under the rules above."""
    if len(tail) < STITCH_MIN or len(head) < STITCH_MIN:
        return None
    joined = (tail + head).upper()
    if not tail.isdigit():
        # IBAN: tail starts with a country code; iban_ok checks the exact length
        if iban_ok(joined) and not iban_ok(tail.upper()):
            return "iban", joined
        return None
    if not head.isdigit():
        return None
    for category, ok, words in (("credit_card", card_ok, CARD_WORDS),
                                ("afm", afm_ok, AFM_WORDS),
                                ("amka", amka_ok, AMKA_WORDS)):
        if (ok(joined) and not ok(tail) and not ok(head)
                and _has_context_word(text, start, end, words)):
            return category, joined
    return None


def _next_lines(text: str, newline: int) -> Iterator[int]:
    """The starts of the lines after the line break at `newline`, at most STITCH_LINES
    of them, while the text between (line breaks not counted) stays within STITCH_GAP."""
    line_start = newline + 1
    for _ in range(STITCH_LINES):
        if line_start > len(text):
            return
        yield line_start
        next_break = text.find("\n", line_start, line_start + STITCH_GAP + 1)
        if next_break == -1:
            return
        line_start = next_break + 1


def _split_line_matches(text: str) -> list[Match]:
    """Card, IBAN, AFM, AMKA cut in two across lines (row 1): one Match from the first
    fragment's start to the second one's end."""
    found = []
    for tail in _LINE_TAIL.finditer(text):
        newline = text.index("\n", tail.end())
        for line_start in _next_lines(text, newline):
            head = _LINE_HEAD.match(text, line_start)
            if head is None:
                continue
            between = text[tail.end():head.start(1)]
            if len(between.replace("\n", "")) > STITCH_GAP:
                break
            hit = _stitched_value(tail.group(), head.group(1), text, tail.start(), head.end(1))
            if hit is not None:
                found.append(Match(hit[0], hit[1], tail.start(), head.end(1)))
                break
    return found


# Row 2: an api_key that ends a line, and a run of SPLIT_KEY_MIN+ key characters (no
# spaces) at the start of a line at most STITCH_LINES lines below, within STITCH_GAP
# characters: the run is taken as the rest of the key. The api_key Match is widened to
# end there, with the joined key as its value. Source: T78 card row 2. Sure (by project
# decision).
SPLIT_KEY_MIN = 12
_KEY_REST = re.compile(rf"[ \t]*([{_KEY_CHARS_AROUND}]{{{SPLIT_KEY_MIN},}})(?![^\s])")
_LINE_END = re.compile(r"[ \t\r]*\n")


def _with_split_keys(text: str, matches: list[Match]) -> list[Match]:
    """`matches` with every api_key that ends a line widened over the rest of the key on
    a line below (row 2), when there is one."""
    result = []
    for m in matches:
        if m.category == "api_key" and (line_end := _LINE_END.match(text, m.end)):
            newline = line_end.end() - 1
            for line_start in _next_lines(text, newline):
                rest = _KEY_REST.match(text, line_start)
                if rest is None:
                    continue
                if len(text[m.end:rest.start(1)].replace("\n", "")) > STITCH_GAP:
                    break
                m = Match("api_key", m.value + rest.group(1), m.start, rest.end(1))
                break
        result.append(m)
    return result


# Categories whose Match may be stitched across lines, so match_parts() splits them.
# No other tier 1 match crosses a line break (A114); a confidential_doc passage or a
# tier 2 / 3 entity may, and is masked whole.
_STITCHED_CATEGORIES = frozenset({"credit_card", "iban", "afm", "amka", "api_key"})


def match_parts(text: str, match: Match) -> list[tuple[int, int]]:
    """The stretches of `text` that hold `match`'s value (T78): [(start, end)] for an
    ordinary match; for a value stitched across lines (rows 1 and 2), the fragment at
    the end of its first line and the one at the start of its last line, so redact
    masks both and leaves the words between. Only reads the text, so it works for a
    Match moved to another text by an offset (proxy_addon.scan_pieces, localscan)."""
    if match.category not in _STITCHED_CATEGORIES:
        return [(match.start, match.end)]
    first_break = text.find("\n", match.start, match.end)
    if first_break == -1:
        return [(match.start, match.end)]
    last_break = text.rfind("\n", match.start, match.end)
    first_end = first_break
    while first_end > match.start and text[first_end - 1] in " \t\r":
        first_end -= 1
    last_start = last_break + 1
    while last_start < match.end and text[last_start] in " \t":
        last_start += 1
    return [(match.start, first_end), (last_start, match.end)]


# --- api_key spread one character at a time (T78 card row 3) ---
#
# "s k - a n t - D k 0 3 3 X T N G ...": every character of the key with one space
# after it. SPREAD_MIN or more single key characters each separated by one space are
# joined; the run counts only when the join, or the join without its " - " separators
# ("s - k - - - a ..."), is a whole key under API_KEY_PATTERNS (A18), so it starts
# with a known prefix. Without one, nothing: "p l e a s e" is emphasis, not a key.
# One api_key Match over the whole spread text. Source: T78 card row 3. Sure (by
# project decision).
SPREAD_MIN = 20
_ONE_KEY_CHAR = f"[{_KEY_CHARS_AROUND}](?![{_KEY_CHARS_AROUND}])"
_SPREAD_RUN = re.compile(
    rf"(?<![{_KEY_CHARS_AROUND}]){_ONE_KEY_CHAR}(?: {_ONE_KEY_CHAR}){{{SPREAD_MIN - 1},}}")


def _spread_key_matches(text: str) -> list[Match]:
    """Keys spread one character at a time (see above)."""
    found = []
    for run in _SPREAD_RUN.finditer(text):
        chars = run.group().split(" ")
        joined = "".join(chars)
        if not _is_known_key(joined):
            # " - " between the characters: every other one is the "-"
            if len(chars) % 2 == 0 or set(chars[1::2]) != {"-"}:
                continue
            joined = "".join(chars[::2])
            if not _is_known_key(joined):
                continue
        found.append(Match("api_key", joined, run.start(), run.end()))
    return found


# Categories reported even when they lie wholly inside an email (A122, B18): a card or
# IBAN typed as an email's local part ("4111-1111-1111-1111@example.com") must reach the
# policy as credit_card / iban, not as email only. AFM and AMKA need a context word,
# so they are left out. Source: T35 card row 3, A122. Sure (by project decision).
_KEPT_INSIDE_EMAIL = ("credit_card", "iban")


def _add_back_inside_emails(matches: list[Match], kept: list[Match]) -> list[Match]:
    """`kept` (from drop_overlaps) plus every credit_card or iban from `matches` that
    lies wholly inside a kept email, sorted as drop_overlaps sorts (A122, B18).

    Done here, after drop_overlaps, and not inside it: drop_overlaps stays exactly the
    T32 rule (A27, A119), which a test checks against a copy of the old version; this
    step only adds matches back (advisor's decision on the T35 test writer's question).

    Kept emails never overlap each other (finditer gives non-overlapping hits, and
    drop_overlaps never adds any), so they are sorted by start and their ends rise too:
    bisect finds the one email that could hold a match. O(n log n)."""
    emails = [m for m in kept if m.category == "email"]
    if not emails:
        return kept
    email_starts = [e.start for e in emails]
    kept_set = set(kept)
    added = []
    for match in matches:
        if match.category not in _KEPT_INSIDE_EMAIL or match in kept_set:
            continue
        # The last kept email starting at or before the match
        i = bisect.bisect_right(email_starts, match.start) - 1
        if i >= 0 and match.end <= emails[i].end:
            added.append(match)
    if not added:
        return kept
    # Same order as drop_overlaps: by start, then longer first. sorted() is stable, so
    # an email and a match it holds that start at the same place keep the email first
    # (the email is longer: it holds the "@").
    return sorted(kept + added, key=lambda m: (m.start, -(m.end - m.start)))
