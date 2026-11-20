#!/usr/bin/env bash
# Fresh-clone check (server/TODO.md P4): clone the repo into a temporary folder, start the whole
# stack with no .env and no build cache, and check what a judge would see.
#
#   scripts/fresh-clone-check.sh [repo-url-or-path] [--branch main] [--keep]
#
# Needs: git, curl, python3, and docker compose or podman compose. Ports 3000, 3200, 5432 and 8080
# must be free (stop any running Panopticon stack first). By default the stack and its volume are
# removed at the end; --keep leaves them running for a look in the browser.
set -euo pipefail

REPO="${1:-https://github.com/Dit-Commit/panopticon.git}"
BRANCH=main
KEEP=0
shift || true
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

# A docker CLI without a reachable daemon (e.g. podman's docker plugin) doesn't count.
if docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then COMPOSE=(docker compose)
elif podman info >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then COMPOSE=(podman compose)
else echo "need docker compose or podman compose, with a running daemon / socket" >&2; exit 2; fi
echo "== using: ${COMPOSE[*]}"
for tool in git curl python3; do
  command -v "$tool" >/dev/null || { echo "need $tool" >&2; exit 2; }
done

WORK="$(mktemp -d)"
PROJECT="panopticon-fresh"
PASS=0; FAIL=0
ok()   { echo "PASS  $*"; PASS=$((PASS + 1)); }
bad()  { echo "FAIL  $*"; FAIL=$((FAIL + 1)); }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

cleanup() {
  if [ "$KEEP" = 0 ]; then
    (cd "$WORK/repo" 2>/dev/null && "${COMPOSE[@]}" -p "$PROJECT" down -v >/dev/null 2>&1) || true
    rm -rf "$WORK"
  else
    echo "Kept: $WORK/repo (stop with: cd $WORK/repo && ${COMPOSE[*]} -p $PROJECT down -v)"
  fi
}
trap cleanup EXIT

echo "== clone $REPO ($BRANCH) into $WORK"
git clone --quiet --branch "$BRANCH" "$REPO" "$WORK/repo"
cd "$WORK/repo"
[ ! -e .env ] && ok "no .env in a fresh clone (the demo must work from .env.example alone)"

echo "== build and start (no cache)"
"${COMPOSE[@]}" -p "$PROJECT" build --no-cache >/dev/null
"${COMPOSE[@]}" -p "$PROJECT" up -d >/dev/null

echo "== wait for http://localhost:3000/api/health"
for _ in $(seq 1 90); do
  curl -sf localhost:3000/api/health >/dev/null 2>&1 && break
  sleep 2
done
H="$(curl -s localhost:3000/api/health || true)"
[ "$(echo "$H" | json "d['status'] + '/' + d['db']" 2>/dev/null)" = "ok/ok" ] \
  && ok "health through nginx: $H" || { bad "health: '$H'"; "${COMPOSE[@]}" -p "$PROJECT" logs --tail 40; exit 1; }

echo "== dashboard"
[ "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/)" = 200 ] && ok "dashboard / is served" || bad "dashboard /"
[ "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/alerts)" = 200 ] && ok "client route /alerts is served (SPA fallback)" || bad "/alerts"
# Login is on by default (team decision Fri 20 Nov, .env.example): sign in once as the public demo
# reviewer (password in .env.example) and use that session cookie for every dashboard call below.
JAR="$WORK/cookies"
curl -s -c "$JAR" -X POST localhost:3000/api/login -H 'Content-Type: application/json' \
  -d '{"username":"reviewer","password":"reviewer-demo"}' >/dev/null
S="$(curl -s -b "$JAR" localhost:3000/api/session)"
echo "$S" | grep -q '"username":"reviewer"' && ok "dashboard login on by default; the public demo reviewer signs in" || bad "session: $S"

echo "== demo seed"
N="$(curl -s -b "$JAR" localhost:3000/api/employees | json 'len(d)')"
[ "$N" = 51 ] && ok "51 seeded employees (50 + Demo Workstation)" || bad "employees: $N"
ON="$(curl -s -b "$JAR" localhost:3000/api/agents | json 'sum(1 for a in d if a["status"] == "online" and a["detail"] == "demo seed: status simulated")')"
[ "$ON" = 45 ] && ok "demo keepalive: 45 seeded laptops online, labelled as simulated" || bad "simulated online: $ON"
T="$(curl -s -b "$JAR" localhost:3000/api/ai-tools | json 'sum(1 for t in d if t["in_catalog"])')"
[ "$T" -ge 100 ] && ok "AI tool catalog: $T tools" || bad "catalog: $T"
[ "$(curl -s -b "$JAR" localhost:3000/api/overview | json 'd["open_alerts"] > 0')" = True ] && ok "seeded alerts are open" || bad "no open alerts"

echo "== demo services (agent T25): demo-linux-01 behind mock-ai, traffic-gen"
DEMO=""
for _ in $(seq 1 60); do
  # kind "agent" only: since E171 the live edr also registers as demo-linux-01 / Demo Workstation
  # With login on, employee names are pseudonyms (emp-xxxx), so check that it is online and
  # matched to an employee rather than the name itself.
  DEMO="$(curl -s -b "$JAR" localhost:3000/api/agents | json '",".join(a["status"] + "/" + ("employee" if a["employee_name"] else "none") for a in d if a["hostname"] == "demo-linux-01" and a["kind"] == "agent")')"
  [ "$DEMO" = "online/employee" ] && break
  sleep 2
done
[ "$DEMO" = "online/employee" ] && ok "demo-linux-01 online, matched to its employee (Demo Workstation, shown as a pseudonym)" || bad "demo-linux-01: '$DEMO'"
BLOCKED=0
# Up to 5 minutes: traffic-gen sends one prompt every ~40 s on average (TRAFFIC_GEN_EVERY_S) and
# about half of them are clean, so the first blocked one can take a few minutes.
for _ in $(seq 1 150); do
  BLOCKED="$(curl -s -b "$JAR" 'localhost:3000/api/events?q=demo-linux-01&action_taken=blocked&limit=50' | json 'len(d["items"])')"
  [ "$BLOCKED" -gt 0 ] && break
  sleep 2
done
[ "$BLOCKED" -gt 0 ] && ok "traffic-gen's sensitive prompts are blocked by the real agent ($BLOCKED so far)" || bad "no blocked events from demo-linux-01"
# T70: the "Try it" page on 127.0.0.1:3200 (the try service, in agent-headless's namespace)
[ "$(curl -s -o /dev/null -w '%{http_code}' 127.0.0.1:3200/)" = 200 ] && ok "try page on 127.0.0.1:3200 is served" || bad "try page /"
TRY="$(curl -s --max-time 60 -X POST 127.0.0.1:3200/api/try -H 'Content-Type: application/json' \
  -d '{"text": "Please charge card 4111 1111 1111 1111"}' | json 'd["result"]' 2>/dev/null || true)"
[ "$TRY" = blocked ] && ok "try: the published test card is blocked" || bad "try card: '$TRY'"

echo "== a sensor's round trip (register → heartbeat → policy → events)"
REG="$(curl -s -X POST localhost:3000/api/agents/register -H 'Content-Type: application/json' \
  -d @contract/examples/register-request.agent.json)"
AID="$(echo "$REG" | json 'd["agent_id"]')"; TOK="$(echo "$REG" | json 'd["token"]')"
[ -n "$TOK" ] && ok "register: agent $AID" || bad "register: $REG"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "localhost:3000/api/agents/$AID/heartbeat" \
  -H "Authorization: Bearer $TOK" -d @contract/examples/heartbeat-request.json)" = 200 ] && ok "heartbeat" || bad "heartbeat"
DOMAINS="$(curl -s "localhost:3000/api/agents/$AID/policy" -H "Authorization: Bearer $TOK" | json 'len(d["ai_tool_domains"])')"
[ "$DOMAINS" -ge 100 ] && ok "policy pull: $DOMAINS tools in ai_tool_domains" || bad "policy: $DOMAINS"
BATCH="$(python3 - "$AID" <<'EOF'
import datetime, json, sys, uuid
b = json.load(open("contract/examples/events-batch-request.json"))
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
for e in b:
    e.update(event_id=str(uuid.uuid4()), agent_id=sys.argv[1], occurred_at=now)
print(json.dumps(b))
EOF
)"
R="$(curl -s -X POST localhost:3000/api/events -H "Authorization: Bearer $TOK" -d "$BATCH")"
[ "$(echo "$R" | json 'd["accepted"]')" = 5 ] && ok "contract batch: 5 accepted" || bad "events: $R"
SEV="$(curl -s -b "$JAR" "localhost:3000/api/events?q=FIN-LAPTOP-07&limit=10" | json '",".join(sorted(e["severity"] for e in d["items"]))')"
[ "$SEV" = "high,high,high,high,medium" ] && ok "scored as the contract expects ($SEV)" || bad "severities: $SEV"
# download first: with pipefail, "curl | head" fails when head closes the pipe early
curl -s -b "$JAR" localhost:3000/api/export/events.csv -o "$WORK/events.csv"
[ "$(od -An -tx1 -N3 "$WORK/events.csv" | tr -d ' ')" = efbbbf ] && [ "$(wc -l < "$WORK/events.csv")" -gt 100 ] \
  && ok "CSV export ($(wc -l < "$WORK/events.csv") lines, UTF-8 BOM)" || bad "CSV"

echo "== nothing leaks in the logs"
if "${COMPOSE[@]}" -p "$PROJECT" logs server 2>&1 | grep -qE "$TOK|GR16 0110|4111 ?1111"; then
  bad "server log contains a token or a test value"
else
  ok "server log has no token or test values"
fi

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
