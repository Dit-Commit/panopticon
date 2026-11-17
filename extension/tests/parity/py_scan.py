"""Read a JSON list of texts, print the agent's scan() for each, positions in UTF-16 units (as JS)."""
import json, sys
from panopticon_agent.dlp import scan

def u16(text, i):
    return len(text[:i].encode("utf-16-le")) // 2

texts = json.load(open(sys.argv[1], encoding="utf-8"))
out = [[[m.category, m.value, u16(t, m.start), u16(t, m.end)] for m in scan(t)] for t in texts]
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)
