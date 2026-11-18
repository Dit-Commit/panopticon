"""Replace sensitive values with a token: in extracted text, and in a raw request body (A62).

Two jobs, both pure (standard library only, no I/O):

- mask_text(text, matches): the text the matches point into, with each match
  replaced by "[REDACTED:<category>]" ("[CONFIDENTIAL]" for a passage copied from a
  fingerprinted document, A146). The local scan API (T9) returns this to the
  browser extension.
- redact_body(body, text, matches): the decoded request body with each matched
  value replaced by the same token. The proxy (T7b) sends this upstream in
  `redact` mode.

Why redact_body searches for values instead of using positions: the matches point
into the *extracted* text (body_text: JSON strings unescaped, form fields
URL-decoded), and those positions don't map back to the raw body. So each matched
value is looked up in the body in the forms it can take there and replaced
everywhere. The proxy then scans the rewritten body again; anything left over
counts as a failed scan and fail_mode decides (A62). A value that can't be found
at all raises RedactFailed, which the proxy also treats as a failed scan.

Forms tried, in order (A70 dropped the third, JSON-escaped form from the T7a card):
1. raw: the value as it appears in the text (a plain JSON string, a text body).
2. urllib.parse.quote_plus(raw): a field of an application/x-www-form-urlencoded
   body, where a space is "+" and "@" is "%40".

Digit boundaries (A121, B54): a value that starts or ends with a digit is replaced
only where it is not glued to another digit on that side, the same boundary the
detectors use (dlp, A117: zero-width characters next to a digit count as part of the
number). So in "4111111111111111 and 41111111111111112" only the first, the card the
detector found, is replaced; the longer number is not cut into "[REDACTED:...]2". A
value found only glued to digits raises RedactFailed (fail_mode decides, A62).

Error messages (RedactFailed, ValueError) carry only categories and numbers, never
any part of the text or a matched value, because an error can end up in a log.
"""

import urllib.parse

from .dlp import ZERO_WIDTH, Match

# The replacement for a matched value. Fixed by A62; T7b and T9 must agree on it.
REDACT_TOKEN = "[REDACTED:{category}]"

# The replacement for a passage copied from a fingerprinted document (A146). No label:
# the AI tool doesn't need to learn which document it was.
CONFIDENTIAL_TOKEN = "[CONFIDENTIAL]"


class RedactFailed(Exception):
    """A matched value can't be found in the body. The message never contains the value."""


def token(category: str) -> str:
    """The token that replaces a value of this category: "[REDACTED:credit_card]";
    "[CONFIDENTIAL]" for confidential_doc (A146)."""
    if category == "confidential_doc":
        return CONFIDENTIAL_TOKEN
    return REDACT_TOKEN.format(category=category)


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


def _merged_spans(text: str, matches: list[Match]) -> list[tuple[int, int, str]]:
    """The matches as (start, end, category) spans, sorted, with overlaps merged.

    Two matches can partly overlap (A27 keeps both). Masking them one by one would
    leave a piece of one behind, so overlapping spans become one span with the
    category of the match that starts first. Same start: the longer one counts as
    first (the order drop_overlaps uses, A27). Spans that only touch are kept apart.
    """
    for match in matches:
        _check_positions(text, match)

    ordered = sorted(matches, key=lambda m: (m.start, -m.end))
    spans: list[tuple[int, int, str]] = []
    for match in ordered:
        if spans and match.start < spans[-1][1]:
            # Overlaps the previous span: stretch it, keep its category.
            start, end, category = spans[-1]
            spans[-1] = (start, max(end, match.end), category)
        else:
            spans.append((match.start, match.end, match.category))
    return spans


def mask_text(text: str, matches: list[Match]) -> str:
    """The text with each match replaced by token(category). No matches: text unchanged.

    Works from the last span to the first, so replacing one span (which changes the
    length) doesn't move the positions of the spans before it.
    """
    result = text
    for start, end, category in reversed(_merged_spans(text, matches)):
        result = result[:start] + token(category) + result[end:]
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


def _replace_unglued(body: str, form: str, replacement: str) -> tuple[str, int]:
    """Replace each occurrence of `form` in body that is not glued to a digit (A121).

    Only the sides of `form` that are digits are checked: "a@b.com" is replaced
    anywhere, "4111111111111111" not inside "41111111111111112". Returns the new body
    and how many occurrences were replaced.
    """
    check_left = form[:1].isdecimal()
    check_right = form[-1:].isdecimal()
    parts: list[str] = []
    replaced = 0
    pos = 0  # end of the part of body already copied into parts
    start = body.find(form)
    while start != -1:
        end = start + len(form)
        glued = (check_left and _glued(body, start - 1, -1)) or \
                (check_right and _glued(body, end, +1))
        if glued:
            # Part of a longer number: leave it and look further on, one character on,
            # so an occurrence that overlaps this one is still seen.
            start = body.find(form, start + 1)
            continue
        parts.append(body[pos:start])
        parts.append(replacement)
        replaced += 1
        pos = end
        start = body.find(form, end)
    parts.append(body[pos:])
    return "".join(parts), replaced


def redact_body(body: str, text: str, matches: list[Match]) -> str:
    """The body with every occurrence of each matched value replaced by its token.

    body: the decoded request body (proxy_addon.read_body). text: body_text() of it,
    which the matches point into. Raises RedactFailed if a value is in neither form
    in the body, or only glued to other digits (A121). No matches: the body unchanged.
    """
    # One entry per distinct value: the same card twice in the text is one value,
    # and _replace_unglued() below already replaces every occurrence of it.
    values: dict[str, str] = {}
    for start, end, category in _merged_spans(text, matches):
        values.setdefault(text[start:end], category)

    # Longest value first: if a short value also appears inside a longer one
    # elsewhere (an AFM that is part of an IBAN), replacing the short one first
    # would break the longer one, which then could not be found.
    result = body
    for raw in sorted(values, key=len, reverse=True):
        category = values[raw]
        # The forms the value can take in the raw body (module docstring, A70).
        forms = [
            raw,                            # as in the text: JSON string, plain text
            urllib.parse.quote_plus(raw),   # form-encoded field: " " -> "+", "@" -> "%40"
        ]
        # The first form found at a place not glued to a digit (A121) is replaced
        # there, at every such place.
        for form in forms:
            result, replaced = _replace_unglued(result, form, token(category))
            if replaced:
                break
        else:
            # Only the category and the length: never the value or the body.
            raise RedactFailed(
                f"a {category} value ({len(raw)} characters) was not found in the body"
            )
    return result
