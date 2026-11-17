"""Text out of a request body: the text that dlp.scan() reads.

What it does: JSON bodies are walked and every string value and number is
collected; form bodies (application/x-www-form-urlencoded) are URL-decoded
field by field; a string that is itself JSON (Gemini's f.req is JSON inside a
string inside a form) is walked too. multipart/form-data bodies (T46) are
split into their parts, nested multipart parts included: the text fields are the
strings, and the file parts are handed out separately (the proxy reads each file
with extract.files). split_body() gives both from one parse; body_pieces() and
upload_parts() are each half of it. Everything else is returned as it is.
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

Why the part limit (T46 fix round): the email parser costs about 35 us per part
(measured in the venv, Python 3.14: 90,000 empty-ish parts in 4.7 MB took 3.1 s),
and each part is then scanned on its own. A body with more than MAX_MULTIPART_PARTS
parts, counted at every depth, raises TooManyParts, and the proxy treats it as a
failed scan (fail_mode decides), as files.py does with MAX_ZIP_ENTRIES.

Pure and standard library only. The body is never logged (AGENTS.md: raw
content never leaves the machine).
"""
import email.policy
import json
from dataclasses import dataclass
from email.message import Message
from email.parser import BytesParser
from typing import Any
from urllib.parse import unquote_plus

# Ours (T6a card): JSON nested deeper than this is read as plain text instead.
# Real chat payloads nest well under 20 (ChatGPT: messages -> [] -> {} ->
# content -> parts -> [], about 5); unverified for every provider.
MAX_JSON_DEPTH = 20

# Ours (T46 fix round): a multipart body with more parts than this, every depth
# counted, is not scanned (TooManyParts). A browser form sends one part per field
# and per file, so real uploads stay far below it (unverified for every site). At
# this limit a 10 MB body of 999 parts scans within the T38 budget
# (test_many_tiny_parts_fast). Same order as files.MAX_ZIP_ENTRIES (2000).
MAX_MULTIPART_PARTS = 1000


class TooManyParts(Exception):
    """A multipart body has more than MAX_MULTIPART_PARTS parts: it is not scanned."""


def _media_type(content_type: str) -> str:
    """'application/json; charset=utf-8' -> 'application/json'."""
    return content_type.split(";", 1)[0].strip().lower()


def is_json_type(content_type: str) -> bool:
    """True for application/json and any structured "+json" type (RFC 6839, 3.1).

    e.g. "application/vnd.api+json; charset=utf-8". Sure. The one copy of this rule
    (T64, B35): proxy_addon imports it, so the proxy and the extractor agree on which
    bodies are JSON.
    """
    media_type = _media_type(content_type)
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
    sends this type) is walked as JSON. T64 (B33): the strings found in it are
    URL-decoded too, as a form value would be, so "card+4111..." or "%0A"
    inside them is read as "card 4111..." and a line break. redact_body still
    finds such a value: it also looks for the quote_plus form (redact.py, A70).
    A segment without "=" keeps its text: it is user text, not a field name.
    """
    out: list[str] = []
    if body.lstrip().startswith(("[", "{")):
        ok, parsed = _parse_json(body, MAX_JSON_DEPTH)
        if ok:
            _walk(parsed, 0, out)
            return [unquote_plus(piece) for piece in out]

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


@dataclass(frozen=True)
class UploadPart:
    """One file part of a multipart/form-data body (T46)."""
    file_name: str  # as the client sent it (Content-Disposition filename)
    content_type: str  # the part's media type, lower-case, "" when it has none
    data: bytes  # the file's bytes, Content-Transfer-Encoding undone if there was one


def _as_bytes(body: str) -> bytes:
    """The multipart body's bytes again, from the text proxy_addon.read_body made of it.

    read_body decodes a body that is not JSON with mitmproxy's infer_content_encoding:
    for multipart/form-data with no charset that is latin-1 (checked in the venv,
    mitmproxy 12.3.1), which maps every byte to one character, so encoding with
    latin-1 gives back the bytes as sent. Sure. A character above U+00FF means the
    Content-Type named another charset; UTF-8 is the one browsers use (WHATWG HTML,
    "multipart/form-data encoding algorithm": the form's encoding, UTF-8 by default).
    Unverified for other charsets.
    """
    try:
        return body.encode("latin-1")
    except UnicodeEncodeError:
        return body.encode("utf-8")


def _outer_delimiters(content_type: str, data: bytes) -> int:
    """How many delimiter lines of the outer boundary the body holds (cheap, no parse).

    RFC 2046, 5.1.1: a delimiter is "--" + boundary at the start of a line, and the
    boundary must not occur inside the parts, so this counts the top-level parts
    (plus the closing delimiter). Sure. It lets a flat flood of tiny parts be turned
    away before the parser spends seconds on it; nested parts are counted after the
    parse (_leaf_parts).
    """
    header = Message()
    header["Content-Type"] = content_type
    boundary = header.get_boundary()
    if not boundary:
        return 0
    delimiter = b"--" + boundary.encode("latin-1", "replace")
    return data.count(b"\n" + delimiter) + (1 if data.startswith(delimiter) else 0)


def _leaf_parts(message: Message) -> list[Message]:
    """The parts of `message` that hold bytes, in body order, nested multiparts opened.

    A form-data part may itself be multipart/mixed (RFC 7578, 4.3; RFC 2388 used it
    for several files in one field); its files are parts like any other. Every part
    counts toward MAX_MULTIPART_PARTS, the containers too, at every depth. A stack
    instead of recursion: the nesting is as deep as the client makes it.
    """
    leaves: list[Message] = []
    count = 0
    stack = list(reversed(list(message.iter_parts())))
    while stack:
        part = stack.pop()
        count += 1
        if count > MAX_MULTIPART_PARTS:
            raise TooManyParts()
        if part.is_multipart():
            stack.extend(reversed(list(part.iter_parts())))
        else:
            leaves.append(part)
    return leaves


def _multipart(content_type: str, body: str) -> list[Message] | None:
    """The leaf parts of a multipart/form-data body, or None if it doesn't parse as one.

    The stdlib email parser does the splitting (T46 card row 1): it is given the
    request's Content-Type as the one header, then the body. RFC 7578 (form-data)
    uses the MIME multipart syntax of RFC 2046, which this parser reads. Sure.
    policy.HTTP: no line-length limit when headers are written back (Python docs,
    email.policy); we only read. A body with no part at all (no boundary line, or no
    boundary parameter) is None, and the caller scans it as raw text, as before T46.
    Nested multipart parts are opened (_leaf_parts). Raises TooManyParts past
    MAX_MULTIPART_PARTS parts.
    """
    try:
        header = b"Content-Type: " + content_type.encode("latin-1") + b"\r\n\r\n"
    except UnicodeEncodeError:
        return None  # a header with characters no HTTP header holds: not ours to parse
    data = _as_bytes(body)
    # +1: the closing delimiter "--boundary--" is counted too.
    if _outer_delimiters(content_type, data) > MAX_MULTIPART_PARTS + 1:
        raise TooManyParts()
    message = BytesParser(policy=email.policy.HTTP).parsebytes(header + data)
    if not message.is_multipart():
        return None
    parts = _leaf_parts(message)
    return parts or None


def _file_name(part: Message) -> str | None:
    """The part's filename parameter (it marks a file, RFC 7578, 4.2), or None.

    The parser reads header bytes as ASCII with surrogates for the rest; browsers
    send the name as raw UTF-8 (WHATWG HTML, form-data: names are not escaped), so
    the surrogates are turned back into bytes and read as UTF-8. Sure (Python docs,
    email.parser, "surrogateescape").
    """
    name = part.get_filename()
    if name is None:
        return None
    return name.encode("utf-8", "surrogateescape").decode("utf-8", "replace")


def _payload(part: Message) -> bytes:
    """The part's bytes; b"" for a part that holds none (get_payload gave no bytes)."""
    data = part.get_payload(decode=True)
    return data if isinstance(data, bytes) else b""


def _field_text(data: bytes) -> str:
    """A text field's value: UTF-8 (WHATWG, see _as_bytes), else latin-1 (never fails)."""
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def _uploads(parts: list[Message]) -> list[UploadPart]:
    """The file parts among `parts`, as UploadPart (see upload_parts)."""
    uploads: list[UploadPart] = []
    for part in parts:
        name = _file_name(part)
        if name is None:
            continue
        data = _payload(part)
        if not name and not data:
            continue
        # get_content_type() gives "text/plain" for a part with no Content-Type
        # (RFC 2045 default; Python docs, email.message); "" says "none was sent".
        media_type = part.get_content_type() if part.get("content-type") else ""
        uploads.append(UploadPart(name, media_type, data))
    return uploads


def split_body(content_type: str, body: str) -> tuple[list[str], list[UploadPart]]:
    """(body_pieces, upload_parts) of a body, with a multipart body parsed once (T46).

    The proxy calls this once per scan: parsing is the costly step on a body of many
    parts (module docstring). Raises TooManyParts past MAX_MULTIPART_PARTS parts.
    """
    if _media_type(content_type) != "multipart/form-data":
        return body_pieces(content_type, body), []
    parts = _multipart(content_type, body)
    if parts is None:
        return [body], []
    fields = [_field_text(_payload(p)) for p in parts if _file_name(p) is None]
    return fields, _uploads(parts)


def upload_parts(content_type: str, body: str) -> list[UploadPart]:
    """The file parts of a multipart/form-data body (T46); [] for any other body.

    A part is a file when its Content-Disposition has a filename; files inside a
    nested multipart part count too. An empty part with an empty name is what a
    browser sends for a file input left empty (WHATWG HTML, form-data: filename ""
    and no content); it is skipped. Unverified for every browser.
    Raises TooManyParts past MAX_MULTIPART_PARTS parts.
    """
    return split_body(content_type, body)[1]


def body_pieces(content_type: str, body: str) -> list[str]:
    """Return the strings to scan from a request body with this Content-Type, one by one.

    JSON: every string value and number, in document order (a leading UTF-8 BOM
    is ignored, A121); [body] if it is not valid JSON or nests deeper than MAX_JSON_DEPTH.
    Form: every decoded value (or segment without "="); a form body that is JSON
    is walked as JSON and its strings URL-decoded (T64, B33).
    Multipart form-data (T46): the value of every part that is not a file, one piece
    each, nested parts included; file parts are left to upload_parts(). [body] if it
    has no parts. Raises TooManyParts past MAX_MULTIPART_PARTS parts.
    Anything else (text/plain, no type): [body].

    Why the pieces are kept apart (T23, A113): tier 2 (Presidio) reads the words
    around a name, so it must see each string on its own. On the joined text it
    read "user\\nSummarise the Q3 ..." and took "Summarise" for a name (smoke run,
    Mon 16 Nov).
    """
    if is_json_type(content_type):
        # A121 (B36): a UTF-8 BOM in front of the JSON is not part of it (RFC 8259,
        # 8.1: a parser MAY ignore one), but json.loads rejects "\ufeff". read_body
        # drops it already (utf-8-sig); this covers text handed over with it. Sure.
        ok, parsed = _parse_json(body.removeprefix("\ufeff"), MAX_JSON_DEPTH)
        if not ok:
            return [body]
        out: list[str] = []
        _walk(parsed, 0, out)
        return out
    media_type = _media_type(content_type)
    if media_type == "application/x-www-form-urlencoded":
        return _form_pieces(body)
    if media_type == "multipart/form-data":
        return split_body(content_type, body)[0]
    return [body]


def body_text(content_type: str, body: str) -> str:
    """Return the text to scan from a request body: body_pieces joined with "\\n".

    Tier 1, the snippet, the hash and redaction read this one text (A113: it is
    exactly what it was before body_pieces existed).
    """
    return "\n".join(body_pieces(content_type, body))
