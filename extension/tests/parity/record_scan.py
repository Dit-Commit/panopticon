"""pytest plugin: record every text the agent's tests pass to dlp.scan / find_cards.

Only plain scans are recorded: calls that pass the policy's codenames (keywords, T55) or
document fingerprints (T56) use agent features the extension doesn't have, so their
results aren't something dlp.js should match. Every call is still passed through unchanged,
so the agent's own tests run as they normally do.
"""
import json, os
import panopticon_agent.dlp as dlp

SEEN = []
_scan, _find = dlp.scan, dlp.find_cards

def scan(text, *args, **kwargs):
    plain = not args and not any(kwargs.get(k) for k in ("keywords", "fingerprints", "hash_key"))
    if plain and isinstance(text, str) and len(text) < 300_000:
        SEEN.append(text)
    return _scan(text, *args, **kwargs)

def find_cards(text, *args, **kwargs):
    if isinstance(text, str) and len(text) < 300_000:
        SEEN.append(text)
    return _find(text, *args, **kwargs)

dlp.scan, dlp.find_cards = scan, find_cards

def pytest_sessionfinish(session, exitstatus):
    with open(os.environ["RECORD_OUT"], "w", encoding="utf-8") as f:
        json.dump(sorted(set(SEEN)), f, ensure_ascii=False)
