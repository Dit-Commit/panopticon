"""T6a: extracting text from JSON and form request bodies (panopticon_agent/extract/body.py).

The tests follow the T6a card in docs/TASKS.md, one test per row of its test list.
They check JSON walking, JSON escape decoding (fixing B14), form decoding, nested
JSON-in-string walking (Gemini's f.req), and fallback to raw text on malformed or
overly deep JSON.

All test values are published examples or made up.
"""
import json
import time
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
    # text/plain, empty content-type, and multipart/form-data when no part parses return the body unchanged
    raw = '{"not": "walked"} and card 4111 1111 1111 1111'
    for content_type in ("text/plain", "multipart/form-data; boundary=x", ""):
        assert body_text(content_type, raw) == raw


# --- Fix round for T6a (decision A48) ----------------------------------------


def test_unclosed_quote_with_escapes_is_fast():
    # A48: unclosed quote followed by many escaped quotes stays linear, under 1 second total
    body_chatgpt = json.dumps(
        {"messages": [{"content": {"parts": ['[log] "' + '\\"word\\" ' * 5000]}}]}
    )
    body_truncated = '{"a": "' + '\\"' * 20000
    body_form = 'p="' + '\\"' * 20000

    t0 = time.monotonic()
    body_text("application/json", body_chatgpt)
    body_text("application/json", body_truncated)
    body_text("application/x-www-form-urlencoded", body_form)
    elapsed = time.monotonic() - t0
    assert elapsed < 1.0


def test_form_without_equals_keeps_text():
    # A48: a form segment without "=" still keeps its URL-decoded text
    t1 = body_text("application/x-www-form-urlencoded", "4111+1111+1111+1111")
    assert "4111 1111 1111 1111" in t1

    t2 = body_text("application/x-www-form-urlencoded", "a=1&4111+1111+1111+1111")
    assert "1" in t2
    assert "4111 1111 1111 1111" in t2


def test_form_body_that_is_json_is_walked():
    # A48: a form-typed body that is actually JSON is walked and its strings scanned
    text = body_text("application/x-www-form-urlencoded", '{"prompt": "4111 1111 1111 1111"}')
    assert "4111 1111 1111 1111" in text
    start = text.index("4111 1111 1111 1111")
    assert scan(text) == [Match("credit_card", "4111111111111111", start, start + 19)]


def test_numbers_keep_their_exact_text():
    # A48: numbers in forms and JSON keep their exact text without float rounding or overflow
    t_form = body_text("application/x-www-form-urlencoded", "x=4111111111111111.123456783")
    assert "4111111111111111.123456783" in t_form

    t_float = body_text("application/json", '{"x": 4111111111111111.123456783}')
    assert "4111111111111111.123456783" in t_float

    t_long = body_text("application/json", '{"x": 4111111111111111110.0}')
    assert "4111111111111111110.0" in t_long

    t_exp = body_text("application/json", '{"x": 4111111111111111e500}')
    assert "4111111111111111e500" in t_exp


def test_huge_integer_does_not_break_parsing():
    # A48: a 5,000-digit integer does not make json.loads fail and fall back to raw JSON
    key = "sk-proj-TEST0123456789abcdefXYZ"
    raw = '{"big": ' + "9" * 5000 + ', "p": "key:\\n' + key + '"}'
    text = body_text("application/json", raw)
    assert "\n" in text
    assert "\\n" not in text
    start = text.index(key)
    assert scan(text) == [Match("api_key", key, start, start + len(key))]


def test_inner_json_with_leading_space_is_walked():
    # A48: an inner JSON string with leading whitespace is still walked so escapes decode
    key = "sk-proj-TEST0123456789abcdefXYZ"
    raw = json.dumps({"p": ' {"k": "key:\\n' + key + '"}'})
    text = body_text("application/json", raw)
    start = text.index(key)
    assert scan(text) == [Match("api_key", key, start, start + len(key))]


# --- T23: extracted pieces (decision A113) -----------------------------------


def test_body_pieces_json_strings_in_order():
    # A113 / T23: chat JSON with role and content yields each string as its own piece in order
    from panopticon_agent.extract.body import body_pieces

    raw = json.dumps({"messages": [{"role": "user", "content": "Summarise the Q3 marketing plan."}]})
    assert body_pieces("application/json", raw) == ["user", "Summarise the Q3 marketing plan."]


def test_body_text_is_the_joined_pieces():
    # A113 / T23: body_text(...) equals "\n".join(body_pieces(...)) across all body shapes
    from panopticon_agent.extract.body import body_pieces

    cases = [
        ("application/json", '{"a": "one", "b": {"c": "two"}, "d": ["three"]}'),
        (
            "application/json",
            json.dumps({"messages": [{"content": {"parts": ["my IBAN GR16 0110 1250 0000 0001 2300 695"]}}]}),
        ),
        ("application/json", '{"p": "key:\\nsk-proj-TEST0123456789abcdefXYZ"}'),
        ("application/json", '{"card": 4111111111111111}'),
        ("application/json", '{"secret_key_name": true, "x": null}'),
        ("application/x-www-form-urlencoded", "prompt=card+4111+1111+1111+1111&x=%20ok"),
        (
            "application/x-www-form-urlencoded",
            "f.req=" + quote_plus('[null,"[[\\"my afm 123456783\\"]]"]'),
        ),
        ("application/x-www-form-urlencoded", "4111+1111+1111+1111"),
        ("application/x-www-form-urlencoded", '{"prompt": "4111 1111 1111 1111"}'),
        ("application/json", json.dumps({"p": ' {"k": "key:\\nsk-proj-TEST0123456789abcdefXYZ"}'})),
        ("application/json", '{"p": "4111 1111 1111 1111"'),
        ("application/json", "[" * 10_000 + '"x"' + "]" * 10_000),
        ("text/plain", '{"not": "walked"} and card 4111 1111 1111 1111'),
        ("multipart/form-data; boundary=x", "plain body"),
        ("", "plain body"),
    ]
    for content_type, body in cases:
        assert body_text(content_type, body) == "\n".join(body_pieces(content_type, body))


def test_body_pieces_plain_text_is_one_piece():
    # A113 / T23: text/plain and invalid JSON each return the body as a single piece
    from panopticon_agent.extract.body import body_pieces

    plain = "first line\nsecond line"
    assert body_pieces("text/plain", plain) == [plain]

    bad_json = '{"p": "4111 1111 1111 1111"'
    assert body_pieces("application/json", bad_json) == [bad_json]


# --- T34: UTF-8 BOM in JSON bodies (B36, A121) -------------------------------


def test_json_with_bom_is_parsed():
    # T34 / B36: a JSON body starting with a UTF-8 BOM is still parsed into pieces and the card found once.
    from panopticon_agent.extract.body import body_pieces

    card = "4111 1111 1111 1111"
    payload = {"messages": [{"role": "user", "content": f"my card is {card}"}]}
    raw = (b"\xef\xbb\xbf" + json.dumps(payload).encode("utf-8")).decode("utf-8")

    pieces = body_pieces("application/json", raw)
    assert pieces == ["user", f"my card is {card}"]
    matches = scan("\n".join(pieces))
    assert len(matches) == 1
    assert matches[0].category == "credit_card"
    assert matches[0].value == "4111111111111111"


# --- T46 ---


def test_multipart_text_part_scanned():
    # T46: a multipart/form-data text field with a card is extracted without framing and found like any body.
    boundary = "----panopticonTestBoundary"
    raw = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="model"\r\n'
        "\r\n"
        "gpt-4o\r\n"
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="prompt"\r\n'
        "\r\n"
        "my card is 4111 1111 1111 1111\r\n"
        f"--{boundary}--\r\n"
    )
    text = body_text(f"multipart/form-data; boundary={boundary}", raw)
    assert "Content-Disposition" not in text
    assert boundary not in text
    assert "my card is 4111 1111 1111 1111" in text
    start = text.index("4111 1111 1111 1111")
    assert scan(text) == [Match("credit_card", "4111111111111111", start, start + 19)]


# --- T64 ---


def test_one_is_json_rule(monkeypatch):
    # B35: extract.body and proxy_addon share the same is_json_type function.
    from panopticon_agent import proxy_addon
    from panopticon_agent.extract import body

    assert proxy_addon.is_json_type is body.is_json_type
    assert body.is_json_type("application/json; charset=utf-8") is True
    assert body.is_json_type("application/vnd.api+json") is True
    assert body.is_json_type("text/plain") is False

    seen = []
    real = body.is_json_type

    def _spy(content_type):
        seen.append(content_type)
        return real(content_type)

    monkeypatch.setattr(body, "is_json_type", _spy)
    assert body.body_pieces("application/json; charset=utf-8", '{"a": "b"}') == ["b"]
    assert len(seen) == 1


def test_form_json_strings_decoded():
    # B33: a form-typed JSON body URL-decodes "+" and "%0A" inside its string values.
    raw = '{"prompt": "card+4111+1111+1111+1111%0Anext+line"}'
    text = body_text("application/x-www-form-urlencoded", raw)
    assert text == "card 4111 1111 1111 1111\nnext line"

