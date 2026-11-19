#!/usr/bin/env bash
# Try the DLP of the real agent in Docker with your own text or file (T70).
#
#   scripts/try.sh "Please charge card 4111 1111 1111 1111"
#   scripts/try.sh -f path/to/file.pdf
#
# Calls the try service on http://127.0.0.1:3100 (docker compose up first; the same as the
# page in a browser) and prints the result: blocked / redacted / passed / clean / error,
# the categories found, and the coach message or what the AI site received.
# Needs curl and python3. Use published test values only.
set -euo pipefail

URL="http://127.0.0.1:3100"

usage() { echo "usage: $0 \"text\"  |  $0 -f FILE" >&2; exit 2; }
command -v curl >/dev/null || { echo "need curl" >&2; exit 2; }
command -v python3 >/dev/null || { echo "need python3" >&2; exit 2; }

if [ "${1:-}" = "-f" ]; then
  [ $# -eq 2 ] || usage
  FILE="$2"
  [ -f "$FILE" ] || { echo "no such file: $FILE" >&2; exit 2; }
  # The name URL-encoded, as the page sends it (header values are Latin-1).
  NAME="$(python3 -c 'import os, sys, urllib.parse; print(urllib.parse.quote(os.path.basename(sys.argv[1])))' "$FILE")"
  ANSWER="$(curl -sS --max-time 60 -X POST "$URL/api/try-file" \
    -H "X-File-Name: $NAME" -H "Content-Type: application/octet-stream" --data-binary @"$FILE")" \
    || { echo "no answer from $URL: is the stack up (docker compose up)?" >&2; exit 1; }
else
  [ $# -eq 1 ] && [ -n "$1" ] || usage
  # python3 builds the JSON (quotes and newlines escaped); curl reads it from stdin.
  ANSWER="$(python3 -c 'import json, sys; print(json.dumps({"text": sys.argv[1]}))' "$1" \
    | curl -sS --max-time 60 -X POST "$URL/api/try" -H "Content-Type: application/json" --data-binary @-)" \
    || { echo "no answer from $URL: is the stack up (docker compose up)?" >&2; exit 1; }
fi

printf '%s' "$ANSWER" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except ValueError:
    sys.exit("unexpected answer from the try service")
if "result" not in d:
    sys.exit("try service: " + str(d.get("error", d)))
print("result:     " + d["result"])
cats = d.get("categories") or []
print("categories: " + (", ".join("%s x%s" % (c.get("category"), c.get("count")) for c in cats) or "none"))
if d.get("message"):
    print("message:    " + d["message"])
if d.get("ai_received") is not None:
    print("AI site received:")
    print(d["ai_received"])
'
