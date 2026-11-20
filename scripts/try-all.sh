#!/usr/bin/env bash
# Send a set of published test values through the real desktop agent in Docker and print what
# happened to each: one command to see the network DLP work.
#
#   scripts/try-all.sh
#
# Calls the "Try it" service on http://127.0.0.1:3200 (start the stack first:
# docker compose up --build). Each sample goes through the agent-headless container's proxy to the
# fake AI site, exactly like a prompt typed on the page. The result depends on the demo laptop's
# current policy, which is printed first: by default (Block, the six tier-1 categories) cards,
# IBANs, ΑΦΜ, ΑΜΚΑ, API keys and emails are blocked and names / phones / project names pass. Switch
# the page's Settings to Redact (and tick the Presidio and GLiNER categories) to see "AI saw"
# placeholders and the real values put back in the answer.
#
# Every value is a published test value or made up (no real personal data). Needs curl and python3.
set -euo pipefail

URL="${TRY_URL:-http://127.0.0.1:3200}"
command -v curl >/dev/null || { echo "need curl" >&2; exit 2; }
command -v python3 >/dev/null || { echo "need python3" >&2; exit 2; }
curl -s --max-time 5 "$URL/" >/dev/null \
  || { echo "no answer from $URL: start the stack first (docker compose up --build)" >&2; exit 1; }

URL="$URL" python3 - <<'PY'
import json, os, time, urllib.request

URL = os.environ["URL"]

# (label, text). Published or made-up values only.
SAMPLES = [
    ("card",            "Please charge card 4111 1111 1111 1111 for the order"),
    ("IBAN",            "Send the refund to GR16 0110 1250 0000 0001 2300 695"),
    ("ΑΦΜ (Greek tax)", "Ο ΑΦΜ του πελάτη είναι 090000045"),
    ("ΑΜΚΑ (Greek SSN)","Ο ΑΜΚΑ μου είναι 01018012342"),
    ("API key",         "Use this key: sk-proj-Zx8kQ2mN7pL4vR9tY3wB6cH1jF5dG0sA"),
    ("email",           "Forward it to maria@example.org please"),
    ("person (EN)",     "Draft a letter to John Smith about the delay"),
    ("person (GR)",     "Γράψε ένα email στη Μαρία Παπαδοπούλου"),
    ("phone",           "Call me back at +30 210 123 4567"),
    ("project (tier 3)", "Summarise the status of Project Bluefin for the board: launch moves to March."),
    ("project (GR, t3)", "Γράψε περίληψη για το εσωτερικό έργο Ωκεανός για τη διοίκηση."),
    ("password (tier 3)","The admin password is Tr0ub4dor-Quartz for the staging server"),
    ("mixed",           "Card 4111111111111111, email a@example.com, call +30 210 123 4567"),
    ("clean",           "What is the capital of France?"),
    ("clean (GR)",      "Γράψε ένα ποίημα για τη θάλασσα"),
]

def get(path):
    return json.load(urllib.request.urlopen(URL + path, timeout=10))

def post(text):
    req = urllib.request.Request(URL + "/api/try", json.dumps({"text": text}).encode(),
                                 {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))

try:
    pol = get("/api/settings").get("policy") or {}
    print(f"Demo laptop policy: mode={pol.get('mode')}  categories={', '.join(pol.get('dlp_categories') or [])}")
except Exception as exc:  # the settings view needs the server; the tries don't
    print(f"(could not read the policy: {type(exc).__name__})")
print()
print(f"{'sample':19} {'result':9} {'ms':>5}  found")
print("-" * 72)
for label, text in SAMPLES:
    t = time.time()
    try:
        d = post(text)
    except Exception as exc:
        print(f"{label:19} {'error':9} {'':>5}  {type(exc).__name__}")
        continue
    ms = int((time.time() - t) * 1000)
    cats = ", ".join(f"{c['category']}×{c['count']}" for c in d.get("categories") or []) or "-"
    print(f"{label:19} {d.get('result', '?'):9} {ms:5}  {cats}")
    if d.get("result") == "redacted":
        print(f"{'':19}   AI saw: {d.get('ai_received')}")
        if d.get("answer"):
            print(f"{'':19}   answer: {d.get('answer')}")
print()
print("Every try is also an event on the dashboard: http://127.0.0.1:3000 (Logs, laptop demo-linux-01).")
PY
