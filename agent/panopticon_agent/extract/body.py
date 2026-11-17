"""Text out of a request body: the text that dlp.scan() reads.

What it does: JSON bodies are walked and every string value and number is
collected; form bodies (application/x-www-form-urlencoded) are URL-decoded
field by field; a string that is itself JSON (Gemini's f.req is JSON inside a
string inside a form) is walked too. Everything else is returned as it is.
body_pieces() returns those strings one by one (tier 2 reads each on its own,
A113); body_text() is the same strings joined with "\\n" (tier 1 and redaction).

Why a generic walk: ChatGPT, Claude and Gemini change their internal web APIs
often. Collecting every string, instead of reading messages[].content.parts[]
or prompt by name, keeps working when a field moves (architecture doc,
"Getting text out of a request"). Decoding the JSON also fixes B14: a JSON
escape like \\n becomes a real line break, so it no longer glues an "n" onto
the key or email right after it.

Why the depth limit: json.loads and a recursive walk both hit Python's
recursion limit on deeply nested input (10,000 "[" raise RecursionError).
The nesting is measured first without recursion, and a body deeper than
MAX_JSON_DEPTH is scanned as raw text: safer than scanning nothing.

Pure and standard library only. The body is never logged (AGENTS.md: raw
content never leaves the machine).
"""
import json
from typing import Any
from urllib.parse import unquote_plus

# Ours (T6a card): JSON nested deeper than this is read as plain text instead.
# Real chat payloads nest well under 20 (ChatGPT: messages -> [] -> {} ->
# content -> parts -> [], about 5); unverified for every provider.
MAX_JSON_DEPTH = 20


def _media_type(content_type: str) -> str:
    """'application/json; charset=utf-8' -> 'application/json'."""
    return content_type.split(";", 1)[0].strip().lower()


def _is_json_type(media_type: str) -> bool:
    # application/json, and any structured "+json" type (RFC 6839, 3.1),
    # e.g. application/vnd.api+json. Sure.
    return media_type == "application/json" or media_type.endswith("+json")


def _too_deep(text: str, limit: int) -> bool:
    """True if brackets in `text` nest deeper than `limit`. No recursion.

    A48: one plain pass over the characters, so the time grows linearly
    with the body on any input. (The regex used before went quadratic on an
    unclosed quote followed by many \\" escapes: 3.3 s on a 63 KB body.)
    Brackets inside a JSON string are text, not nesting, so they are
    skipped; a backslash inside a string escapes the next character, so \\"
    does not end the string (JSON string grammar, RFC 8259, 7. Sure).
    An unclosed string just runs to the end: such text is not valid JSON,
    and json.loads rejects it afterwards.
    """
    depth = 0
    in_string = False
    after_backslash = False
    for char in text:
        if in_string:
            if after_backslash:
                after_backslash = False  # this character is escaped
            elif char == "\\":
                after_backslash = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char in "[{":
            depth += 1
            if depth > limit:
                return True
        elif char in "]}":
            depth -= 1
    return False


def _parse_json(text: str, depth_left: int) -> tuple[bool, Any]:
    """(True, value) if `text` is JSON nesting at most `depth_left` deep, else (False, None)."""
    if _too_deep(text, depth_left):
        return False, None
    try:
        # A48: numbers are kept as their exact text from the body. Turning
        # them into int/float would round 4111111111111111.123456783 to
        # 4111111111111111.0, turn 4111111111111111e500 into inf, and fail on
        # an integer over Python's 4300-digit limit (3.11+). Sure: these are
        # json.loads parameters since Python 3.1, checked by hand.
        return True, json.loads(text, parse_int=str, parse_float=str)
    except ValueError:
        # json.JSONDecodeError is a ValueError. Sure.
        return False, None


def _walk(value: Any, depth: int, out: list[str]) -> None:
    """Append every string and number in `value` to `out`, in document order.

    `depth` is how many lists/objects enclose `value`. It never exceeds
    MAX_JSON_DEPTH because _parse_json checks the nesting before parsing.
    """
    if isinstance(value, dict):
        # Keys are left out: they are field names, not user text (card).
        for item in value.values():
            _walk(item, depth + 1, out)
    elif isinstance(value, list):
        for item in value:
            _walk(item, depth + 1, out)
    elif isinstance(value, str):
        _collect_string(value, depth, out)
    elif isinstance(value, bool) or value is None:
        # true, false and null carry no user text (card).
        return
    elif isinstance(value, float):
        # Numbers arrive as strings (A48, parse_int/parse_float above) and go
        # through the string branch. Only NaN, Infinity and -Infinity, which
        # Python's json accepts as an extension, still arrive as float.
        out.append(str(value))


def _collect_string(text: str, depth: int, out: list[str]) -> None:
    """Add a string, or, if it holds JSON (Gemini's f.req), the strings inside it.

    The inner JSON shares the depth limit with what encloses it. If it is not
    JSON, or nests too deep, the string itself is kept as plain text.
    """
    # A48: leading whitespace (" {...}") doesn't stop it from being JSON;
    # json.loads skips it too.
    if text.lstrip().startswith(("[", "{")):
        ok, inner = _parse_json(text, MAX_JSON_DEPTH - depth)
        if ok:
            # Not depth + 1: `inner` is a list or dict, and _walk adds 1 itself.
            _walk(inner, depth, out)
            return
    out.append(text)


def _form_pieces(body: str) -> list[str]:
    """URL-decode each form value ("+" is a space); a value that is JSON is walked.

    A48: a body sent as a form but holding JSON (curl -d '{...}' without -H
    sends this type) is walked as JSON. A segment without "=" keeps its
    text: it is user text, not a field name.
    """
    out: list[str] = []
    if body.lstrip().startswith(("[", "{")):
        ok, parsed = _parse_json(body, MAX_JSON_DEPTH)
        if ok:
            _walk(parsed, 0, out)
            return out

    # Fields are separated by "&" (WHATWG URL standard,
    # application/x-www-form-urlencoded parsing. Sure).
    for segment in body.split("&"):
        if not segment:
            continue  # "a=1&&b=2": nothing between the two "&"
        name, equals, value = segment.partition("=")
        # "name=value": keep the value, leave the field name out like a JSON
        # key. No "=": the whole segment is the text.
        text = value if equals else name
        # A48: through the string rule, so only text starting with [ or { is
        # tried as JSON; "4111111111111111.123456783" stays exact text.
        _collect_string(unquote_plus(text), 0, out)
    return out


def body_pieces(content_type: str, body: str) -> list[str]:
    """Return the strings to scan from a request body with this Content-Type, one by one.

    JSON: every string value and number, in document order (a leading UTF-8 BOM
    is ignored, A121); [body] if it is not valid JSON or nests deeper than MAX_JSON_DEPTH.
    Form: every decoded value (or segment without "="); a form body that is JSON
    is walked as JSON.
    Anything else (text/plain, multipart, no type): [body]. Multipart is T12.

    Why the pieces are kept apart (T23, A113): tier 2 (Presidio) reads the words
    around a name, so it must see each string on its own. On the joined text it
    read "user\\nSummarise the Q3 ..." and took "Summarise" for a name (smoke run,
    Mon 16 Nov).
    """
    media_type = _media_type(content_type)
    if _is_json_type(media_type):
        # A121 (B36): a UTF-8 BOM in front of the JSON is not part of it (RFC 8259,
        # 8.1: a parser MAY ignore one), but json.loads rejects "\ufeff". read_body
        # drops it already (utf-8-sig); this covers text handed over with it. Sure.
        ok, parsed = _parse_json(body.removeprefix("\ufeff"), MAX_JSON_DEPTH)
        if not ok:
            return [body]
        out: list[str] = []
        _walk(parsed, 0, out)
        return out
    if media_type == "application/x-www-form-urlencoded":
        return _form_pieces(body)
    return [body]


def body_text(content_type: str, body: str) -> str:
    """Return the text to scan from a request body: body_pieces joined with "\\n".

    Tier 1, the snippet, the hash and redaction read this one text (A113: it is
    exactly what it was before body_pieces existed).
    """
    return "\n".join(body_pieces(content_type, body))
