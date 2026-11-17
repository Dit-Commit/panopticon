"""pytest plugin: record every text the agent's tests pass to dlp.scan / find_cards."""
import json, os
import panopticon_agent.dlp as dlp

SEEN = []
_scan, _find = dlp.scan, dlp.find_cards

def scan(text):
    if isinstance(text, str) and len(text) < 300_000: SEEN.append(text)
    return _scan(text)

def find_cards(text):
    if isinstance(text, str) and len(text) < 300_000: SEEN.append(text)
    return _find(text)

dlp.scan, dlp.find_cards = scan, find_cards

def pytest_sessionfinish(session, exitstatus):
    with open(os.environ["RECORD_OUT"], "w", encoding="utf-8") as f:
        json.dump(sorted(set(SEEN)), f, ensure_ascii=False)
