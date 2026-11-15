"""Text out of a request body: the text that dlp.scan() reads.

What it does: JSON bodies are walked and every string value and number is
collected; form bodies (application/x-www-form-urlencoded) are URL-decoded
field by field; a string that is itself JSON (Gemini's f.req is JSON inside a
string inside a form) is walked too. Everything else is returned as it is.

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
import re
from typing import Any
from urllib.parse import parse_qsl

# Ours (T6a card): JSON nested deeper than this is read as plain text instead.
# Real chat payloads nest well under 20 (ChatGPT: messages -> [] -> {} ->
# content -> parts -> [], about 5); unverified for every provider.
MAX_JSON_DEPTH = 20

# The tokens that matter when measuring nesting: a whole JSON string (skipped,
# so a "[" inside text does not count) or one bracket. The string pattern is
# the usual "unrolled" form: runs of plain characters, then an escape, then
# more plain characters. Sure: follows the JSON string grammar (RFC 8259, 7).
_DEPTH_TOKEN = re.compile(r'"[^"\\]*(?:\\.[^"\\]*)*"|[\[\]{}]', re.DOTALL)


def _media_type(content_type: str) -> str:
    """'application/json; charset=utf-8' -> 'application/json'."""
    return content_type.split(";", 1)[0].strip().lower()


def _is_json_type(media_type: str) -> bool:
    # application/json, and any structured "+json" type (RFC 6839, 3.1),
    # e.g. application/vnd.api+json. Sure.
    return media_type == "application/json" or media_type.endswith("+json")


def _too_deep(text: str, limit: int) -> bool:
    """True if brackets in `text` nest deeper than `limit`. No recursion.

    An unterminated string is not matched by _DEPTH_TOKEN, so brackets inside
    it are counted: this can only over-count, and such text is not valid JSON
    anyway.
    """
    depth = 0
    for token in _DEPTH_TOKEN.finditer(text):
        char = token.group()
        if char in "[{":
            depth += 1
            if depth > limit:
                return True
        elif char in "]}":
            depth -= 1
        # Anything else is a string: skipped.
    return False


def _parse_json(text: str, depth_left: int) -> tuple[bool, Any]:
    """(True, value) if `text` is JSON nesting at most `depth_left` deep, else (False, None)."""
    if _too_deep(text, depth_left):
        return False, None
    try:
        return True, json.loads(text)
    except ValueError:
        # json.JSONDecodeError is a ValueError. So is an integer longer than
        # Python's int/str digit limit (4300 digits, Python 3.11+). Sure.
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
        # true, false and null carry no user text (card). bool is checked
        # before int because bool is a subclass of int in Python.
        return
    elif isinstance(value, (int, float)):
        # A card number typed as a JSON number is still a card number.
        out.append(str(value))


def _collect_string(text: str, depth: int, out: list[str]) -> None:
    """Add a string, or, if it holds JSON (Gemini's f.req), the strings inside it.

    The inner JSON shares the depth limit with what encloses it. If it is not
    JSON, or nests too deep, the string itself is kept as plain text.
    """
    if text.startswith(("[", "{")):
        ok, inner = _parse_json(text, MAX_JSON_DEPTH - depth)
        if ok:
            _walk(inner, depth, out)
            return
    out.append(text)


def _form_text(body: str) -> str:
    """URL-decode each form value ("+" is a space); a value that is JSON is walked."""
    out: list[str] = []
    # keep_blank_values keeps "x=" as an empty value instead of dropping it;
    # field names are left out like JSON keys.
    for _name, value in parse_qsl(body, keep_blank_values=True):
        ok, parsed = _parse_json(value, MAX_JSON_DEPTH)
        if ok:
            _walk(parsed, 0, out)
        else:
            out.append(value)
    return "\n".join(out)


def body_text(content_type: str, body: str) -> str:
    """Return the text to scan from a request body with this Content-Type.

    JSON: every string value and number, joined with "\\n"; the body unchanged
    if it is not valid JSON or nests deeper than MAX_JSON_DEPTH.
    Form: every decoded value, joined with "\\n".
    Anything else (text/plain, multipart, no type): the body unchanged.
    Multipart is T12.
    """
    media_type = _media_type(content_type)
    if _is_json_type(media_type):
        ok, parsed = _parse_json(body, MAX_JSON_DEPTH)
        if not ok:
            return body
        out: list[str] = []
        _walk(parsed, 0, out)
        return "\n".join(out)
    if media_type == "application/x-www-form-urlencoded":
        return _form_text(body)
    return body
