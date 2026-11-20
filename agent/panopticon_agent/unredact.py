"""Put the real values back into the AI's answer (T72).

In `redact` mode the proxy sends "[REDACTED:email_1]" upstream instead of the user's
own value and keeps the map placeholder -> value for that one request (redact.py,
proxy_addon.py). The AI answers with the placeholder; these functions put the value
back, so the user reads a normal answer and the AI never saw the value.

Three forms of answer, all pure functions (standard library only, no I/O). Each
returns (the answer, how many placeholders were put back):

- restore_text: plain text. Every whole placeholder that is in the map.
- restore_json: a JSON answer. The same, with the value JSON-escaped
  (json.dumps(v)[1:-1], card row 4), so a quote or backslash in a name can't break
  the JSON. A placeholder only ever sits inside a JSON string: it has no character
  JSON escapes, so it appears in the raw JSON exactly as written.
- restore_html: a text/html answer. The same, with the value HTML-escaped
  (html.escape: & < > " '), so a value can't add markup to the page (Evgenii, T72
  implementer's question 2, option a).
- restore_sse: a streamed answer (text/event-stream, card row 5). The AI streams its
  answer a few characters per event, so a placeholder can be cut across events
  ("[REDACT", "ED:email", "_1]"). The text under the keys TEXT_KEYS of every JSON
  `data:` line is joined in order; placeholders are found in the joined text; the
  value goes into the event where the placeholder starts and the rest of the
  placeholder is removed from the events after it. Only the events that change are
  written again (json.dumps); every other line stays byte for byte. A `data:` line
  that is not JSON is plain text (whole placeholders only).

A placeholder that is not in the map (the AI made one up, or it was never ours) is
left as it is. [CONFIDENTIAL] is never in the map (A146) and never matches here.
Nothing here logs: the values must never reach a log line (T72 card row 2).
"""

import html
import json
import re
from typing import Any

# Both numbered forms redact.token() writes: "[REDACTED:<category>_<n>]" and
# "[CODENAME_<n>]" (T72 card row 1). Categories are lower-case words with "_"
# (contract common.schema.json, dlp_category). Sure (our own format).
PLACEHOLDER = re.compile(r"\[(?:REDACTED:[a-z0-9_]+_\d+|CODENAME_\d+)\]")

# T72 card row 5: the keys whose string values carry the streamed answer text.
# OpenAI chat "choices[].delta.content", Anthropic "delta.text", ChatGPT web "v";
# "delta" when it is itself a string. Which real sites use which: unverified (smoke run).
TEXT_KEYS = frozenset({"content", "text", "delta", "v"})

# One SSE line ending: CRLF, LF or CR (WHATWG HTML, "Server-sent events", parsing). Sure.
_LINE_END = re.compile(r"(\r\n|\r|\n)")


def _restore(text: str, placeholders: dict[str, str],
             escape: Any = None) -> tuple[str, int]:
    """Replace each placeholder found in the map; escape(value) if given."""
    count = 0

    def put_back(m: re.Match[str]) -> str:
        nonlocal count
        value = placeholders.get(m.group(0))
        if value is None:
            return m.group(0)  # not ours: left as it is
        count += 1
        return escape(value) if escape else value

    return PLACEHOLDER.sub(put_back, text), count


def restore_text(text: str, placeholders: dict[str, str]) -> tuple[str, int]:
    """Plain text: every placeholder in the map replaced by its value."""
    return _restore(text, placeholders)


def _json_escaped(value: str) -> str:
    # The value as it would stand inside a JSON string, without the quotes (card row 4).
    return json.dumps(value)[1:-1]


def restore_json(text: str, placeholders: dict[str, str]) -> tuple[str, int]:
    """A JSON document: every placeholder in the map replaced by its JSON-escaped value."""
    return _restore(text, placeholders, _json_escaped)


def restore_html(text: str, placeholders: dict[str, str]) -> tuple[str, int]:
    """A text/html answer: every placeholder in the map replaced by its HTML-escaped value."""
    return _restore(text, placeholders, html.escape)


def _text_slots(node: Any, out: list[tuple[Any, Any]]) -> None:
    """Collect (container, key) for every string under a TEXT_KEYS key, in document
    order (json.loads keeps the order of the keys: dicts keep insertion order)."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key in TEXT_KEYS and isinstance(value, str):
                out.append((node, key))
            else:
                _text_slots(value, out)
    elif isinstance(node, list):
        for item in node:
            _text_slots(item, out)


def restore_sse(text: str, placeholders: dict[str, str]) -> tuple[str, int]:
    """A text/event-stream answer: placeholders put back, also when cut across events.

    A UTF-8 BOM at the start (T74, B102 (1)) is set aside, so the first line is still
    seen as "data:", and put back first in the answer. WHATWG SSE: the decoder strips
    one leading BOM, so it is not part of the first field name. Sure (source).
    """
    bom = "\ufeff" if text.startswith("\ufeff") else ""
    text = text[len(bom):]
    # Lines with their own line endings, so untouched lines are written back exactly.
    parts = _LINE_END.split(text)  # line, ending, line, ending, ..., last line
    count = 0

    # 1. Every JSON data line: its parsed event and its text slots, in order.
    events: dict[int, tuple[str, Any]] = {}  # index in parts -> (prefix, parsed event)
    slots: list[tuple[int, Any, Any]] = []   # (index in parts, container, key)
    for i in range(0, len(parts), 2):
        line = parts[i]
        if not line.startswith("data:"):
            continue
        # SSE: one space after "data:" is not part of the data (WHATWG). Kept as it was.
        prefix = "data: " if line.startswith("data: ") else "data:"
        payload = line[len(prefix):]
        try:
            event = json.loads(payload)
        except ValueError:
            # Not JSON ("[DONE]", plain text): whole placeholders only.
            parts[i], n = restore_text(line, placeholders)
            count += n
            continue
        found: list[tuple[Any, Any]] = []
        _text_slots(event, found)
        if found:
            events[i] = (prefix, event)
            slots += [(i, container, key) for container, key in found]

    # 2. The streamed text joined, and where each slot's piece starts and ends in it.
    pieces = [container[key] for _i, container, key in slots]
    joined = "".join(pieces)
    bounds: list[tuple[int, int]] = []
    pos = 0
    for piece in pieces:
        bounds.append((pos, pos + len(piece)))
        pos += len(piece)

    # 3. Rebuild each slot's piece: text outside a placeholder stays in its own slot;
    #    a placeholder's value goes into the slot where the placeholder starts; the
    #    rest of the placeholder (in later slots) is dropped.
    new_pieces: list[list[str]] = [[] for _ in pieces]
    j = 0  # the slot that holds position `lo` (positions only move forward)

    def copy(lo: int, hi: int) -> None:
        nonlocal j
        while lo < hi:
            while bounds[j][1] <= lo:  # also skips empty slots
                j += 1
            end = min(hi, bounds[j][1])
            new_pieces[j].append(joined[lo:end])
            lo = end

    done = 0
    for m in PLACEHOLDER.finditer(joined):
        value = placeholders.get(m.group(0))
        if value is None:
            continue  # not ours: copied as it is with the text around it
        copy(done, m.start())
        while bounds[j][1] <= m.start():
            j += 1
        new_pieces[j].append(value)
        count += 1
        done = m.end()
    copy(done, len(joined))

    # 4. Write back only the events whose text changed.
    changed: set[int] = set()
    for (i, container, key), old, new in zip(slots, pieces, new_pieces):
        rebuilt = "".join(new)
        if rebuilt != old:
            container[key] = rebuilt
            changed.add(i)
    for i in changed:
        prefix, event = events[i]
        parts[i] = prefix + json.dumps(event, ensure_ascii=False)

    return bom + "".join(parts), count
