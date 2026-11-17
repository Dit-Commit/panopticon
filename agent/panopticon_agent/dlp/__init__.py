"""Sensitive-data detection. Tier 1: regex + checksum validators. Tier 2: Presidio.

scan(text) is the entry point (T2a). For the number categories (card, IBAN, AFM,
AMKA) a regex finds candidates and a checksum validator from validators.py confirms
them (A6), so a random number that merely looks right is dropped. api_key and email
(T2b) have no checksum: the regex alone decides, so their rules are strict (known key
prefixes only, A18; a real-looking domain, A23). Each hit becomes a Match with the
normalised value and the raw position (A13). When a hit lies wholly inside a longer
one (a card inside a key, an AFM inside an IBAN), drop_overlaps() drops the inner one,
so it is not counted twice (A27). Hits that only partly overlap are both kept, so both
get masked, and an api_key is never dropped (A27). After drop_overlaps, scan() adds
back a credit_card or iban that lies wholly inside an email, so a card typed as an
email's local part still reaches the policy as a card (A122). An AFM or AMKA also needs one of its
context words near it and must not be part of a decimal number, because their checksums
are too weak on their own (T29, A115).

find_cards() is the older card-only function; the proxy still calls it until it
switches to scan() (T6).
"""

import bisect
import re
import unicodedata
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

# Characters that may separate the groups of an IBAN, and AFM / AMKA groups
# (cards use a narrower set, CARD_SEPARATORS, A117):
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


def _without_gaps(raw: str) -> str:
    """The typed value with separators and zero-width characters taken out."""
    return "".join(ch for ch in raw if ch not in SEPARATORS and ch not in ZERO_WIDTH)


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

# AFM: 9 digits, or 3-3-3 with the same separator twice ("123 456 783", "123.456.783").
# AMKA: 11 digits, or 6-5 ("150385-00003": the date of birth, then the rest).
# Other groupings are not candidates: any separator anywhere would make many phone-like
# and id-like numbers candidates for a check that about 1 in 11 random numbers passes
# (A114 row 3). Zero-width characters may sit between any two digits.
# The group separator is captured as (?P<sep>...) so that (?P=sep) can ask for the same
# one again (A117: "123 456-783" is not an AFM), and so _digit_matches can check that
# the same separator plus a digit does not continue the number on either side (A117:
# "10.123.456.783", an IP address, "123 456 783 001").
# (?<![0-9]) and (?!ZW*[0-9]) do the "not glued to a digit" part, so a 12-digit number
# is not an AFM; the left side through zero-width characters is checked in
# _digit_matches. [0-9] instead of \d: in Python \d also matches digits from other scripts.
# Source: the T2a card; lengths from the architecture doc's DLP table; groupings A114,
# narrowed by A117. Sure.


def _digits(count: int) -> str:
    """Regex for `count` ASCII digits with zero-width characters allowed between them."""
    return f"[0-9](?:{_ZW}*[0-9]){{{count - 1}}}"


# The first separator between two groups, captured, with zero-width characters on
# either side; _SAME_SEP asks for that same character again.
_FIRST_SEP = f"{_ZW}*(?P<sep>{_SEP}){_ZW}*"
_SAME_SEP = f"{_ZW}*(?P=sep){_ZW}*"
_NO_DIGIT_AFTER = f"(?!{_ZW}*[0-9])"

AFM_CANDIDATE = re.compile(
    rf"(?<![0-9])(?:{_digits(9)}"
    rf"|{_digits(3)}{_FIRST_SEP}{_digits(3)}{_SAME_SEP}{_digits(3)}){_NO_DIGIT_AFTER}"
)
AMKA_CANDIDATE = re.compile(
    rf"(?<![0-9])(?:{_digits(11)}|{_digits(6)}{_FIRST_SEP}{_digits(5)}){_NO_DIGIT_AFTER}"
)


def _card_matches(text: str) -> list[Match]:
    """Valid card numbers with their positions. Same rule as find_cards (A7)."""
    found = []
    for m in CARD_CANDIDATE.finditer(text):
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
_LETTER = r"[^\W\d_]"


def _word_pattern(words: list[str]) -> re.Pattern[str]:
    """One regex for a category's context words, each one a whole word."""
    alternatives = []
    for word in words:
        # A stem has no right boundary: any ending is allowed
        right = "" if word == "φορολογικ" else f"(?!{_LETTER})"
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
        if first <= word_start and word_end <= last:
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


def _digit_matches(text: str, candidate: re.Pattern[str], ok: Callable[[str], bool],
                   category: str, words: re.Pattern[str]) -> list[Match]:
    """Digits found by `candidate` that pass the checksum `ok` (AFM, AMKA), are not part
    of a decimal number and have one of the category's context `words` near them (A115).
    The value has separators and zero-width characters taken out."""
    found = []
    for m in candidate.finditer(text):
        # A digit right before it through zero-width characters: part of a longer
        # number (A117). The right side is in the regex (_NO_DIGIT_AFTER).
        if _is_ascii_digit(_char_before(text, m.start())):
            continue
        # Grouped form: the same separator plus a digit must not continue the number
        # on either side ("10.123.456.783", "123 456 783 001", "150385-00003-12"; A117).
        # A plain 9 or 11 digit form has no separator and keeps the rule above.
        sep = m.group("sep")
        if sep is not None and (_is_ascii_digit(_char_before(text, m.start(), sep))
                                or _is_ascii_digit(_char_after(text, m.end(), sep))):
            continue
        # Part of a decimal number, with or without a context word (A115 row 1)
        if _next_to_a_decimal(text, m.start(), m.end()):
            continue
        value = _without_gaps(m.group())
        # Checksum first (cheap), then the context word (reads a small window, A115 row 2)
        if ok(value) and _has_context_word(text, m.start(), m.end(), words):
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
    """Keys with a known prefix (A18). The value is the key exactly as written:
    keys are case-sensitive."""
    found = []
    for pattern in API_KEY_PATTERNS:
        for m in pattern.finditer(text):
            found.append(Match("api_key", m.group(), m.start(), m.end()))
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
    are both kept; an api_key is never dropped. The result is sorted by start, then
    longer first.

    One sort and one pass, O(n log n) (A119). The T2a version compared every match
    with every kept one, which took minutes at 100,000 matches on mitmproxy's event
    loop (B65); this one gives exactly the same result (checked by a test against a
    copy of the old version on 2,000 random lists)."""
    # Text order; at the same start, the longer match first (A27). sorted() is stable,
    # so two matches with the same span keep the order they were handed over in.
    ordered = sorted(matches, key=lambda m: (m.start, -(m.end - m.start)))

    kept: list[Match] = []
    # The largest end of all matches seen so far. Every one of them starts at or before
    # the current match (sorted by start), so the current match lies wholly inside one
    # of them exactly when its end is at or before that largest end. A match seen
    # earlier with the same start is longer, or has the same span and came first, so
    # "inside" keeps the old meaning. A dropped match lies inside a kept one, so taking
    # the largest end over all matches is the same as over the kept ones.
    largest_end = -1
    for match in ordered:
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


def scan(text: str) -> list[Match]:
    """Every tier 1 detector over the text, then drop_overlaps (A27), then a
    credit_card or iban wholly inside a kept email is added back (A122).
    Sorted by start, then longer first.

    Full-width digits and letters are mapped to ASCII first (A114). The mapped text has
    the same length, so every start/end is also a position in the text as given."""
    text = _to_ascii(text)
    matches = (
        _card_matches(text)
        + _iban_matches(text)
        + _digit_matches(text, AFM_CANDIDATE, afm_ok, "afm", AFM_WORDS)
        + _digit_matches(text, AMKA_CANDIDATE, amka_ok, "amka", AMKA_WORDS)
        + _api_key_matches(text)
        + _email_matches(text)
    )
    kept = drop_overlaps(matches)
    return _add_back_inside_emails(matches, kept)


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
