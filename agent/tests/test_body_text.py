"""T6a: extracting text from JSON and form request bodies (panopticon_agent/extract/body.py).

The tests follow the T6a card in docs/TASKS.md, one test per row of its test list.
They check JSON walking, JSON escape decoding (fixing B14), form decoding, nested
JSON-in-string walking (Gemini's f.req), and fallback to raw text on malformed or
overly deep JSON.

All test values are published examples or made up.
"""
import json
from urllib.parse import quote_plus

from panopticon_agent.dlp import Match, scan
from panopticon_agent.extract.body import MAX_JSON_DEPTH, body_text


def test_json_collects_string_values():
    # JSON strings are collected in document order and joined with "\n"
    raw = '{"a": "one", "b": {"c": "two"}, "d": ["three"]}'
    assert body_text("application/json", raw) == "one\ntwo\nthree"


def test_json_chatgpt_shape():
    # ChatGPT-style nested messages/content/parts JSON yields the prompt string
    payload = {
        "messages": [
            {
                "content": {
                    "parts": ["my IBAN GR16 0110 1250 0000 0001 2300 695"]
                }
            }
        ]
    }
    text = body_text("application/json", json.dumps(payload))
    assert "GR16 0110 1250 0000 0001 2300 695" in text


def test_json_escapes_are_decoded():
    # B14: a JSON \n escape becomes a real newline so scan() finds the sk- key after it
    key = "sk-proj-TEST0123456789abcdefXYZ"
    raw = '{"p": "key:\\n' + key + '"}'
    text = body_text("application/json", raw)
    assert "\n" in text
    assert "\\n" not in text
    start = text.index(key)
    assert scan(text) == [Match("api_key", key, start, start + len(key))]


def test_json_numbers_are_kept():
    # Numeric JSON values (int/float) are converted with str() and included in the text
    raw = '{"card": 4111111111111111}'
    text = body_text("application/json", raw)
    assert "4111111111111111" in text


def test_json_keys_and_literals_left_out():
    # Object keys, booleans, and null are excluded from the extracted text
    raw = '{"secret_key_name": true, "x": null}'
    assert body_text("application/json", raw) == ""


def test_form_values_are_decoded():
    # application/x-www-form-urlencoded decodes + and %XX in field values
    raw = "prompt=card+4111+1111+1111+1111&x=%20ok"
    text = body_text("application/x-www-form-urlencoded", raw)
    assert "card 4111 1111 1111 1111" in text


def test_form_value_with_json_inside_json_string():
    # Gemini-style f.req form field containing JSON with a string that is itself JSON
    inner_json_str = '[null,"[[\\"my afm 123456783\\"]]"]'
    raw = "f.req=" + quote_plus(inner_json_str)
    text = body_text("application/x-www-form-urlencoded", raw)
    assert "my afm 123456783" in text


def test_content_type_with_charset():
    # Content-Type with parameters (e.g. charset=utf-8) is still recognised as JSON
    raw = '{"prompt": "hello world"}'
    assert body_text("application/json; charset=utf-8", raw) == "hello world"


def test_invalid_json_is_scanned_raw():
    # Truncated/invalid JSON falls back to returning the raw body unchanged
    raw = '{"p": "4111 1111 1111 1111"'
    assert body_text("application/json", raw) == raw


def test_too_deep_json_is_scanned_raw():
    # JSON nested deeper than MAX_JSON_DEPTH (20) returns the raw body without raising RecursionError
    assert MAX_JSON_DEPTH == 20
    raw = "[" * 10_000 + '"x"' + "]" * 10_000
    assert body_text("application/json", raw) == raw


def test_plain_and_multipart_unchanged():
    # text/plain, multipart/form-data, and empty content-type return the body unchanged
    raw = '{"not": "walked"} and card 4111 1111 1111 1111'
    for content_type in ("text/plain", "multipart/form-data; boundary=x", ""):
        assert body_text(content_type, raw) == raw
