"""Replace sensitive values with a token: in extracted text, and in a raw request body (A62).

Two jobs, both pure (standard library only, no I/O):

- mask_text(text, matches): the text the matches point into, with each match
  replaced by a numbered placeholder "[REDACTED:<category>_<n>]" ("[CODENAME_<n>]"
  for a codename, A145; "[CONFIDENTIAL]", never numbered, for a passage copied from
  a fingerprinted document, A146). The local scan API (T9) returns this to the
  browser extension.
- redact_body(body, text, matches, placeholders): the decoded request body with each
  matched value replaced by the same placeholder. The proxy (T7b) sends this upstream
  in `redact` mode.

Numbered placeholders (T72): each distinct value gets its own number, per category,
from 1 in order of first appearance in the text; the same value again gets the same
placeholder. redact_body writes placeholder -> value into the `placeholders` dict it
is given, so the proxy can put the real values back into the AI's answer
(unredact.py). Numbering continues in the same dict: a second redaction pass (A113)
or a later message on the same WebSocket never reuses a number for another value.
[CONFIDENTIAL] is never in the dict: a document passage is never put back (A146).

Why redact_body searches for values instead of using positions: the matches point
into the *extracted* text (body_text: JSON strings unescaped, form fields
URL-decoded), and those positions don't map back to the raw body. So each matched
value is looked up in the body in the forms it can take there and replaced
everywhere. The proxy then scans the rewritten body again; anything left over
counts as a failed scan and fail_mode decides (A62). A value that can't be found
at all raises RedactFailed, which the proxy also treats as a failed scan.

Forms tried, in order:
1. raw: the value as it appears in the text (a plain JSON string, a text body).
2. urllib.parse.quote_plus(raw): a field of an application/x-www-form-urlencoded
   body, where a space is "+" and "@" is "%40".
3. JSON-escaped (T75, revisits A70): json.dumps(raw)[1:-1] as Python writes it by
   default (ensure_ascii=True), so "Μαρία" is "\\u039c\\u03b1\\u03c1\\u03af\\u03b1".
   Many clients send JSON like this; A70 had dropped this form while no detector
   matched non-ASCII, but tier 2 (Greek names, T57) and tier 3 (T73) now do. Tried
   only when it differs from raw (the value has non-ASCII, '"' or '\\'). The hex
   digits match in either case ("\\u039C" too; JSON allows both, RFC 8259 section 7).
   The placeholder is plain ASCII, so the JSON stays valid.

Digit boundaries (A121, B54): a value that starts or ends with a digit is replaced
only where it is not glued to another digit on that side, the same boundary the
detectors use (dlp, A117: zero-width characters next to a digit count as part of the
number). So in "4111111111111111 and 41111111111111112" only the first, the card the
detector found, is replaced; the longer number is not cut into "[REDACTED:...]2". A
value found only glued to digits raises RedactFailed (fail_mode decides, A62).

Values stitched across lines (T78): a card, IBAN, AFM, AMKA or api_key cut in two
with words between is one Match whose span covers the words too. dlp.match_parts()
gives its two fragments; each is replaced by the same placeholder, which stands for
the two joined, and the words between are left as they are.

Whole words for codenames (T55 fix round): a codename is replaced only where it is a
whole word in the body, the boundary dlp.keywords uses, so with the keyword "Atlas"
neither "Atlassian" nor a JSON key "atlas_id" is touched. An escape right next to it
(JSON "\\n" or "\\u00a0", form "%0A") counts as the character it stands for.

Placeholders already in the body are never touched by a codename (T74, B102 (3)): a codename
"REDACTED" or "CODENAME" is replaced only outside "[REDACTED:email_1]" or
"[CODENAME_1]", whether that placeholder was written by this call, an earlier pass
(A113) or was in the body as sent.

Error messages (RedactFailed, ValueError) carry only categories and numbers, never
any part of the text or a matched value, because an error can end up in a log.
"""

import bisect
import json
import re
import urllib.parse

from .dlp import ZERO_WIDTH, Match, match_parts
from .unredact import PLACEHOLDER

# The replacement for a matched value: A62, numbered by T72 (card row 1). T7b and T9
# must agree on it; unredact.PLACEHOLDER must match both forms.
REDACT_TOKEN = "[REDACTED:{category}_{n}]"
# A codename (T55) is replaced by this instead (A145; numbered, T72).
CODENAME_TOKEN = "[CODENAME_{n}]"
# Categories replaced only where they are a whole word (T55 fix round).
WHOLE_WORD_CATEGORIES = frozenset({"codename"})

# One escape right before (left) or right after (right) a value in the raw body:
# JSON "\n" / "\uXXXX", or a form's "%XX". Used by _word_char_at().
_ESCAPE_BEFORE = re.compile(r"(?:\\u([0-9A-Fa-f]{4})|\\([bfnrt/\"\\])|%([0-9A-Fa-f]{2}))\Z")
_ESCAPE_AFTER = re.compile(r"\\u([0-9A-Fa-f]{4})|\\([bfnrt/\"\\])|%([0-9A-Fa-f]{2})")
_JSON_ESCAPES = {"b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}
_WORD = re.compile(r"\w")

# The replacement for a passage copied from a fingerprinted document (A146). No label:
# the AI tool doesn't need to learn which document it was.
CONFIDENTIAL_TOKEN = "[CONFIDENTIAL]"


class RedactFailed(Exception):
    """A matched value can't be found in the body. The message never contains the value."""


def token(category: str, n: int = 1) -> str:
    """The n-th placeholder of this category: "[REDACTED:credit_card_1]";
    "[CODENAME_1]" for a codename (A145, T72); "[CONFIDENTIAL]" for confidential_doc,
    whatever n (A146)."""
    if category == "confidential_doc":
        return CONFIDENTIAL_TOKEN
    if category == "codename":
        return CODENAME_TOKEN.format(n=n)
    return REDACT_TOKEN.format(category=category, n=n)


def _placeholder(value: str, category: str, placeholders: dict[str, str]) -> str:
    """The placeholder for this value (T72): the one it already has in `placeholders`,
    or the next free number of its category, added to the dict. [CONFIDENTIAL] is
    returned without touching the dict (never put back, A146).

    Numbers of a category are given 1, 2, 3, ... with no gap, so walking them from 1
    finds both the value's own placeholder and the first free one.
    """
    if category == "confidential_doc":
        return CONFIDENTIAL_TOKEN
    n = 1
    while (placeholder := token(category, n)) in placeholders:
        if placeholders[placeholder] == value:
            return placeholder
        n += 1
    placeholders[placeholder] = value
    return placeholder


def _check_positions(text: str, match: Match) -> None:
    """Raise ValueError if a match does not point at a real stretch of the text.

    Same rule as events._check_positions (A15): Python slicing quietly accepts a
    negative or too-large index, so a bad position would leave a value unmasked.
    The message carries only numbers.
    """
    if match.start < 0 or match.start >= match.end or match.end > len(text):
        raise ValueError(
            f"match positions out of range: start={match.start}, end={match.end}, "
            f"text length={len(text)}"
        )


def _merged_spans(text: str, matches: list[Match]) -> list[tuple[int, int, str, str | None]]:
    """The matches as (start, end, category, value) spans, sorted, with overlaps merged.

    Two matches can partly overlap (A27 keeps both). Masking them one by one would
    leave a piece of one behind, so overlapping spans become one span with the
    category of the match that starts first. Same start: the longer one counts as
    first (the order drop_overlaps uses, A27). Spans that only touch are kept apart.

    A value stitched across lines (T78) gives one span per fragment (dlp.match_parts),
    so the words between its fragments are not masked. Its fragments share one
    placeholder: `value` is then the fragments joined, the value the placeholder
    stands for. For any other span `value` is None: the placeholder stands for
    text[start:end].
    """
    for match in matches:
        _check_positions(text, match)

    pieces: list[tuple[int, int, str, str | None]] = []
    for match in matches:
        parts = match_parts(text, match)
        joined = "".join(text[s:e] for s, e in parts) if len(parts) > 1 else None
        pieces += [(s, e, match.category, joined) for s, e in parts]

    ordered = sorted(pieces, key=lambda p: (p[0], -p[1]))
    spans: list[tuple[int, int, str, str | None]] = []
    for start, end, category, joined in ordered:
        if spans and start < spans[-1][1]:
            # Overlaps the previous span: stretch it, keep its category.
            s, e, c, j = spans[-1]
            spans[-1] = (s, max(e, end), c, j)
        else:
            spans.append((start, end, category, joined))
    return spans


def mask_text(text: str, matches: list[Match]) -> str:
    """The text with each match replaced by its numbered placeholder (T72). No
    matches: text unchanged.

    Placeholders are given in text order first (numbered by first appearance), then
    the spans are replaced from the last to the first, so replacing one span (which
    changes the length) doesn't move the positions of the spans before it.
    """
    spans = _merged_spans(text, matches)
    numbering: dict[str, str] = {}
    tokens = [_placeholder(joined if joined is not None else text[start:end], category,
                           numbering)
              for start, end, category, joined in spans]
    result = text
    for (start, end, _category, _joined), placeholder in zip(reversed(spans), reversed(tokens)):
        result = result[:start] + placeholder + result[end:]
    return result


def _glued(body: str, i: int, step: int) -> bool:
    """True if, stepping from position i by `step` (-1 left, +1 right) over zero-width
    characters, the first visible character is a digit (A121; same rule as dlp A117).

    isdecimal() is what the detectors' \\d matches in a str pattern (Python re docs:
    \\d is Unicode category Nd, which is str.isdecimal). Sure.
    """
    while 0 <= i < len(body) and body[i] in ZERO_WIDTH:
        i += step
    return 0 <= i < len(body) and body[i].isdecimal()


def _escaped_char(groups: tuple[str | None, ...]) -> str:
    """The character one _ESCAPE_BEFORE / _ESCAPE_AFTER match stands for.
    A form's %XX is read as one Latin-1 byte: enough to tell a letter or digit
    ("%41") from a space or newline ("%20", "%0A")."""
    hex4, simple, hex2 = groups
    if hex4 is not None:
        return chr(int(hex4, 16))
    if simple is not None:
        return _JSON_ESCAPES.get(simple, simple)
    return chr(int(hex2, 16))


def _word_char_at(body: str, i: int, step: int) -> bool:
    """True if the character next to a value, at position i on the left (step -1) or
    on the right (step +1), is a word character (\\w, as dlp.keywords' boundary).

    An escape there counts as the character it stands for, so "\\nAtlas" in a JSON
    body is a whole word "Atlas" (the "n" belongs to the newline). On the left a
    backslash run of even length is itself escaped, so "\\\\nAtlas" stays glued.
    """
    if step < 0:
        escape = _ESCAPE_BEFORE.search(body, max(0, i - 5), i + 1)
        if escape is not None and escape.group(0).startswith("\\"):
            # The escape's backslash must not itself be escaped: count the run before it.
            run = 0
            j = escape.start() - 1
            while j >= 0 and body[j] == "\\":
                run += 1
                j -= 1
            if run % 2:
                escape = None
    else:
        escape = _ESCAPE_AFTER.match(body, i)
    if escape is not None:
        return bool(_WORD.match(_escaped_char(escape.groups())))
    return 0 <= i < len(body) and bool(_WORD.match(body[i]))


def _escaped_form(raw: str) -> re.Pattern[str] | None:
    """The value as an ensure_ascii JSON string body would hold it (form 3, T75), as a
    pattern whose \\uXXXX hex digits match in either case; None if it equals raw.

    json.dumps writes lower-case hex (CPython's json encoder, checked: "\\u039c").
    Sure. Everything else in the form is matched as it is.
    """
    escaped = json.dumps(raw)[1:-1]
    if escaped == raw:
        return None
    parts = []
    # re.split with a group keeps the escapes: odd items are "\uXXXX".
    for i, piece in enumerate(re.split(r"(\\u[0-9a-f]{4})", escaped)):
        if i % 2:
            parts.append(r"\\u" + "".join(f"[{d}{d.upper()}]" if d.isalpha() else d
                                          for d in piece[2:]))
        else:
            parts.append(re.escape(piece))
    return re.compile("".join(parts))


def _find(body: str, form: str | re.Pattern[str], pos: int) -> tuple[int, int]:
    """(start, end) of the first occurrence of form in body at or after pos; (-1, -1)
    if none. A pattern (form 3, T75) matches the same length as the plain form."""
    if isinstance(form, str):
        start = body.find(form, pos)
        return start, (start + len(form) if start != -1 else -1)
    found = form.search(body, pos)
    return (found.start(), found.end()) if found is not None else (-1, -1)


def _replace_unglued(body: str, form: str | re.Pattern[str], replacement: str,
                     whole_word: bool = False, value: str | None = None) -> tuple[str, int]:
    """Replace each occurrence of `form` in body that is not glued to a digit (A121),
    and, with whole_word, not glued to any word character (codenames, T55 fix round),
    and, with whole_word, not part of a placeholder (T74).

    Only the sides of `form` that are digits are checked for digits: "a@b.com" is
    replaced anywhere, "4111111111111111" not inside "41111111111111112". With
    whole_word, "Atlas" is not replaced inside "Atlassian" or "atlas_id". Returns the
    new body and how many occurrences were replaced. `form` may be a pattern (the
    JSON-escaped form, T75); the same rules apply to it, and `value` (the plain value)
    then says which sides are digits: an escape such as "\\u0391" ends in a digit
    that is not a digit of the value.
    """
    sides = form if isinstance(form, str) else (value or "")
    check_left = sides[:1].isdecimal()
    check_right = sides[-1:].isdecimal()
    # T74 (B102 (3)): for a codename, where the placeholders are in the body; an
    # occurrence that overlaps one is skipped like a glued one. Codenames only (a
    # policy has at most 200): one regex pass over the body per value, which for
    # thousands of distinct emails or cards would be slow, and none of those can be
    # inside a placeholder. Starts and ends, both in body order.
    held = [(m.start(), m.end()) for m in PLACEHOLDER.finditer(body)] if whole_word else []
    held_ends = [end for _start, end in held]
    parts: list[str] = []
    replaced = 0
    pos = 0  # end of the part of body already copied into parts
    start, end = _find(body, form, 0)
    while start != -1:
        glued = (check_left and _glued(body, start - 1, -1)) or \
                (check_right and _glued(body, end, +1))
        if whole_word and not glued:
            glued = _word_char_at(body, start - 1, -1) or _word_char_at(body, end, +1)
        if not glued and held:
            # The first placeholder ending after this start overlaps it if it starts
            # before this end (placeholders never overlap each other).
            k = bisect.bisect_right(held_ends, start)
            glued = k < len(held) and held[k][0] < end
        if glued:
            # Part of a longer number or word: leave it and look further on, one character on,
            # so an occurrence that overlaps this one is still seen.
            start, end = _find(body, form, start + 1)
            continue
        parts.append(body[pos:start])
        parts.append(replacement)
        replaced += 1
        pos = end
        start, end = _find(body, form, end)
    parts.append(body[pos:])
    return "".join(parts), replaced


def redact_body(body: str, text: str, matches: list[Match],
                placeholders: dict[str, str] | None = None) -> str:
    """The body with every occurrence of each matched value replaced by its placeholder.

    body: the decoded request body (proxy_addon.read_body). text: body_text() of it,
    which the matches point into. Raises RedactFailed if a value is in none of the
    three forms in the body, or only glued to other digits (A121), or, for a codename, only
    inside a longer word (T55 fix round). No matches: the body unchanged.

    placeholders (T72): placeholder -> real value, filled in by this call; pass the
    same dict to every pass of one request (A113) so the numbers continue. It is
    changed only when the call succeeds: after RedactFailed it is as it was, so it
    never names a value that did not leave as a placeholder. None: numbered all the
    same, the map is just not kept.
    """
    # One entry per distinct value: the same card twice in the text is one value,
    # and _replace_unglued() below already replaces every occurrence of it.
    # The spans come in text order, so placeholders are numbered by first appearance.
    found = dict(placeholders) if placeholders is not None else {}
    values: dict[str, tuple[str, str]] = {}  # value -> (category, placeholder)
    for start, end, category, joined in _merged_spans(text, matches):
        raw = text[start:end]
        if raw not in values:
            # A fragment of a stitched value (T78) is replaced by the placeholder of
            # the whole value
            value = joined if joined is not None else raw
            values[raw] = (category, _placeholder(value, category, found))

    # Longest value first: if a short value also appears inside a longer one
    # elsewhere (an AFM that is part of an IBAN), replacing the short one first
    # would break the longer one, which then could not be found.
    result = body
    for raw in sorted(values, key=len, reverse=True):
        category, placeholder = values[raw]
        # The forms the value can take in the raw body (module docstring, A70, T75).
        forms: list[str | re.Pattern[str]] = [
            raw,                            # as in the text: JSON string, plain text
            urllib.parse.quote_plus(raw),   # form-encoded field: " " -> "+", "@" -> "%40"
        ]
        escaped = _escaped_form(raw)        # ensure_ascii JSON: "\u039c..." (T75)
        if escaped is not None:
            forms.append(escaped)
        # The first form found at a place not glued to a digit (A121) is replaced
        # there, at every such place.
        whole_word = category in WHOLE_WORD_CATEGORIES
        for form in forms:
            result, replaced = _replace_unglued(result, form, placeholder, whole_word,
                                                value=raw)
            if replaced:
                break
        else:
            # Only the category and the length: never the value or the body.
            raise RedactFailed(
                f"a {category} value ({len(raw)} characters) was not found in the body"
            )
    if placeholders is not None:
        placeholders.update(found)
    return result
