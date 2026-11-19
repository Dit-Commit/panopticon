"""T72: restoring numbered placeholders in AI answers (panopticon_agent/unredact.py)."""

import json


# --- T72 ---


def test_restore_text_puts_values_back() -> None:
    # T72: restore_text puts the real value back in place of its placeholder.
    from panopticon_agent.unredact import restore_text

    restored, count = restore_text(
        "Hi [REDACTED:email_1]",
        {"[REDACTED:email_1]": "alice@example.com"},
    )
    assert restored == "Hi alice@example.com"
    assert count == 1


def test_restore_text_unknown_placeholder_left() -> None:
    # T72: restore_text leaves any placeholder not in the map untouched.
    from panopticon_agent.unredact import restore_text

    text = "Hi [REDACTED:email_2] and [CODENAME_1]"
    restored, count = restore_text(text, {"[REDACTED:email_1]": "alice@example.com"})
    assert restored == text
    assert count == 0


def test_restore_json_escapes_value() -> None:
    # T72: restore_json JSON-escapes quotes and backslashes so restored JSON stays valid and parses to the value.
    from panopticon_agent.unredact import restore_json

    value = 'O"Brien\\team'
    raw = '{"reply": "Hi [CODENAME_1]"}'
    restored, count = restore_json(raw, {"[CODENAME_1]": value})
    assert json.loads(restored) == {"reply": f"Hi {value}"}
    assert count == 1


def test_restore_sse_whole_placeholder() -> None:
    # T72: restore_sse restores a whole placeholder inside one SSE JSON event.
    from panopticon_agent.unredact import restore_sse

    sse = (
        'data: {"choices": [{"delta": {"content": "Hello "}}]}\n\n'
        'data: {"choices": [{"delta": {"content": "[REDACTED:email_1]"}}]}\n\n'
        'data: [DONE]\n\n'
    )
    restored, count = restore_sse(sse, {"[REDACTED:email_1]": "alice@example.com"})
    lines = [ln for ln in restored.splitlines() if ln.startswith("data: ")]
    assert (
        json.loads(lines[1].removeprefix("data: "))["choices"][0]["delta"]["content"]
        == "alice@example.com"
    )
    assert lines[2] == "data: [DONE]"
    assert count == 1


def test_restore_sse_split_placeholder() -> None:
    # T72: restore_sse restores a placeholder split across three delta.content events into the first and removes the rest.
    from panopticon_agent.unredact import restore_sse

    sse = (
        'data: {"choices": [{"delta": {"content": "[REDACT"}}]}\n\n'
        'data: {"choices": [{"delta": {"content": "ED:email"}}]}\n\n'
        'data: {"choices": [{"delta": {"content": "_1] thanks"}}]}\n\n'
    )
    restored, count = restore_sse(sse, {"[REDACTED:email_1]": "alice@example.com"})
    events = [
        json.loads(line.removeprefix("data: "))
        for line in restored.splitlines()
        if line.startswith("data: ")
    ]
    assert len(events) == 3
    assert events[0]["choices"][0]["delta"]["content"] == "alice@example.com"
    assert events[1]["choices"][0]["delta"]["content"] == ""
    assert events[2]["choices"][0]["delta"]["content"] == " thanks"
    assert count == 1


def test_restore_sse_untouched_events_byte_identical() -> None:
    # T72: restore_sse leaves events with no placeholders byte-for-byte identical.
    from panopticon_agent.unredact import restore_sse

    raw_sse = (
        'event: message\n'
        'data: {"choices": [ { "delta" : {"content": "hello"} } ]}\n\n'
        'data: {"choices":[{"delta":{"content":" world"}}]}\r\n\r\n'
        'data: [DONE]\n\n'
    )
    restored, count = restore_sse(raw_sse, {"[REDACTED:email_1]": "alice@example.com"})
    assert restored.encode("utf-8") == raw_sse.encode("utf-8")
    assert count == 0


def test_restore_sse_non_json_data() -> None:
    # T72: restore_sse restores whole placeholders in non-JSON data: lines as plain text.
    from panopticon_agent.unredact import restore_sse

    sse = "data: Contact [REDACTED:email_1] today\n\ndata: [DONE]\n\n"
    restored, count = restore_sse(sse, {"[REDACTED:email_1]": "alice@example.com"})
    assert restored == "data: Contact alice@example.com today\n\ndata: [DONE]\n\n"
    assert count == 1


def test_restore_returns_count() -> None:
    # T72: restoring three placeholders returns count 3.
    from panopticon_agent.unredact import restore_text

    text = "[REDACTED:email_1] and [REDACTED:email_1] and [CODENAME_1]"
    restored, count = restore_text(
        text,
        {"[REDACTED:email_1]": "alice@example.com", "[CODENAME_1]": "Apollo"},
    )
    assert restored == "alice@example.com and alice@example.com and Apollo"
    assert count == 3


def test_restore_html_escapes_value() -> None:
    # T72 Q2: restore_html HTML-escapes <, > and & in restored values inside a text/html answer.
    from panopticon_agent.unredact import restore_html

    value = "<script>A & B</script>"
    raw = "<p>Hi [CODENAME_1]</p>"
    restored, count = restore_html(raw, {"[CODENAME_1]": value})
    assert restored == "<p>Hi &lt;script&gt;A &amp; B&lt;/script&gt;</p>"
    assert "<script>" not in restored
    assert count == 1


# --- T74 ---


def test_restore_sse_with_bom() -> None:
    # T74 / B102 (1): restore_sse restores a placeholder in the first event after a UTF-8 BOM and keeps the BOM first.
    from panopticon_agent.unredact import restore_sse

    sse = (
        '\ufeffdata: {"choices": [{"delta": {"content": "[REDACTED:email_1]"}}]}\n\n'
        'data: [DONE]\n\n'
    )
    restored, count = restore_sse(sse, {"[REDACTED:email_1]": "alice@example.com"})
    assert restored.startswith("\ufeff")
    lines = [ln for ln in restored.removeprefix("\ufeff").splitlines() if ln.startswith("data: ")]
    assert (
        json.loads(lines[0].removeprefix("data: "))["choices"][0]["delta"]["content"]
        == "alice@example.com"
    )
    assert lines[1] == "data: [DONE]"
    assert count == 1
