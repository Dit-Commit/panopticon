"""traffic-gen: replays labelled prompts through the Panopticon proxy (T25, A99, A103, T69).

What it does: each pass sends the prompts in prompts.jsonl and then a batch of freshly
generated prompts (T69), one every 40 seconds on average (random gaps of 15 to 90 s), as `POST https://<host>/v1/chat` (the
hosts of the fictional AI tools, T77, E174; all served by mock-ai) through the agent's
proxy on 127.0.0.1:8899, sees whether the proxy stopped it, and logs precision and
recall when a pass ends. Then it starts the next pass, so the dashboard's live feed
keeps moving (architecture doc, interface row 13 and the traffic-gen row). The
generated prompts hold new random checksum-valid values every pass, so the precision
and recall measure the DLP on values it has never seen.

Why it is built this way:
- Standard library only, so the image is python:3.12-slim with nothing installed.
- load_prompts, outcome, metrics, run_once and the generators (make_card ...
  make_email, make_prompts, build_pass) are pure: the tests call them, with a fake
  send() in place of the network and a seeded random.Random for the values. The network part (send_through_proxy,
  wait_for_proxy, main) runs only under `if __name__ == "__main__":`.
- 127.0.0.1:8899 works because Compose puts this container in agent-headless's
  network namespace (network_mode "service:agent-headless", A99), so the proxy can
  keep listening on loopback only (A2).
- It trusts only the mitmproxy CA from the demo-mitm-ca volume (A101), not the
  usual CA list: every HTTPS answer it gets must have come through the proxy.
- The policy mode is not read from the server. It is the environment variable
  PANOPTICON_MODE, default "block", and only "block" is supported: in block mode a
  403 is the one thing traffic-gen can see (warn passes unchanged; a redacted
  prompt still gets mock-ai's 200). Limitation, stated in the T25 report.
- Prompt text is never logged: only its number in the pass, the status and the
  outcome.
- Generated values (A148): random cards, IBANs, AFMs, AMKAs and API keys that pass
  their checksums, and emails at example.com/.org/.net only (RFC 2606). A random
  valid value may equal a real one by chance, so they live only in this process's
  memory and in requests to mock-ai inside the Compose network; they are never
  logged. prompts.jsonl and the unit tests keep the published test values.
- TRAFFIC_GEN_RANDOM (default 20) is how many prompts are generated per pass; 0 is
  the old fixed-only behaviour. Empty means the default; not a whole number or
  negative means the default and one warning (T74). TRAFFIC_GEN_SEED (optional)
  makes runs repeatable.
- TRAFFIC_GEN_EVERY_S (default 40) is the mean gap in seconds between two prompts. The
  actual gap is random (exponential, clamped to 15-90 s), so the feed looks like people,
  not a clock. Empty means the default; not a positive number means the default and
  one warning.
"""
import http.client
import json
import logging
import math
import os
import random
import re
import socket
import ssl
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path

logger = logging.getLogger("traffic-gen")

# A2: the agent's proxy, on loopback in the shared network namespace (A99). Sure (decided).
PROXY_HOST, PROXY_PORT = "127.0.0.1", 8899
PROXY_URL = f"http://{PROXY_HOST}:{PROXY_PORT}"

# The hosts traffic-gen rotates through, one per prompt (T77, E174): mock-ai and its network
# aliases in docker-compose.yaml, which are the domains of the demo tools in the server catalog.
TARGET_HOSTS = os.environ.get("TARGET_HOSTS", "mock-ai").split()

# mock-ai's chat route (demo/mock-ai/server.py CHAT_PATH; Compose service name as host).
# The first host's URL; the default of send_through_proxy.
TARGET_URL = f"https://{TARGET_HOSTS[0]}/v1/chat"

# mitmproxy's CA certificate in the demo-mitm-ca volume. File name from mitmproxy's
# certs.py (CONF_BASENAME "mitmproxy" + "-ca-cert.pem"; venv source, 12.3.1). The
# folder is where docker-compose.yaml mounts the volume. Sure (source).
CA_FILE = Path(os.environ.get("MITM_CA_FILE", "/mitm/mitmproxy-ca-cert.pem"))

# The policy mode traffic-gen judges against (see the docstring). Ours.
MODE = os.environ.get("PANOPTICON_MODE", "block")

PROMPTS_FILE = Path(__file__).resolve().parent / "prompts.jsonl"

# Mean seconds between two prompts when TRAFFIC_GEN_EVERY_S is not set: about 90 prompts an
# hour, a believable company instead of a flood (the old fixed 5 s gave 720 an hour). Ours.
DEFAULT_EVERY_S = 40.0
# The shortest and the longest gap between two prompts, in seconds: the random gap is clamped
# to this range so a run never bursts or stalls. Ours.
MIN_GAP_S, MAX_GAP_S = 15.0, 90.0
# Seconds between two checks while waiting for the CA file and the proxy. Ours.
WAIT_EVERY = 2.0
# Timeout for one request. The proxy answers a block at once; mock-ai at once. Ours.
HTTP_TIMEOUT = 10.0

# The status the agent answers a blocked request with (agent proxy_addon.py, refuse:
# http.Response.make(403, ...)). Sure (source).
BLOCKED_STATUS = 403
# The status of a prompt that went through to mock-ai (server.py reply: 200). Sure (source).
PASSED_STATUS = 200


# --- pure part ---


def target_url(number: int, hosts: list[str]) -> str:
    """The chat URL for prompt number `number` (0-based): the hosts in turn (T77, E174)."""
    return f"https://{hosts[number % len(hosts)]}/v1/chat"


def load_prompts(path: Path) -> list[dict]:
    """prompts.jsonl: one JSON object per line, {"text": str, "expect": [category, ...]}.

    Blank lines are skipped. "expect" lists the DLP categories the prompt holds
    (contract dlp_category values); an empty list is a clean prompt.
    """
    prompts: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            prompts.append(json.loads(line))
    return prompts


def outcome(status: int, expect: list[str], mode: str) -> str:
    """Was a prompt stopped when it should have been? "tp" | "fp" | "tn" | "fn" | "error".

    Block mode: stopped means the proxy answered 403, passed means mock-ai's 200.
    A prompt with categories should be stopped (tp if it was, fn if not); a clean
    one should pass (tn if it did, fp if not). Any other status (a 502 from the
    proxy while mock-ai is down, a 404, a 500) says nothing about the agent's
    decision, so it is "error" (T25 review). Other modes can't be judged from the
    status alone.
    """
    if mode != "block":
        raise ValueError("only mode 'block' is supported")
    if status not in (BLOCKED_STATUS, PASSED_STATUS):
        return "error"
    stopped = status == BLOCKED_STATUS
    should_stop = len(expect) > 0
    if should_stop:
        return "tp" if stopped else "fn"
    return "fp" if stopped else "tn"


def metrics(outcomes: list[str]) -> dict:
    """Counts, precision and recall. None where the division would be by zero.

    precision = tp / (tp + fp): of the prompts stopped, how many should have been.
    recall    = tp / (tp + fn): of the prompts that should be stopped, how many were.
    """
    counts = {name: outcomes.count(name) for name in ("tp", "fp", "tn", "fn")}
    tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
    precision = tp / (tp + fp) if tp + fp > 0 else None
    recall = tp / (tp + fn) if tp + fn > 0 else None
    return {**counts, "precision": precision, "recall": recall}


def run_once(prompts: list[dict], send: Callable[[str], int | None], mode: str) -> dict:
    """One pass: send every prompt in order, judge each answer, return metrics().

    send(text) returns the HTTP status, or None if no answer came (proxy down,
    timeout, broken response). Such a prompt, and one whose status outcome()
    calls "error", is left out of the metrics and counted in "errors", since it
    says nothing about the agent's decision.
    """
    outcomes: list[str] = []
    errors = 0
    for number, prompt in enumerate(prompts, start=1):
        status = send(prompt["text"])
        if status is None:
            errors += 1
            logger.info("prompt %d: no answer", number)
            continue
        result = outcome(status, prompt["expect"], mode)
        if result == "error":
            errors += 1
        else:
            outcomes.append(result)
        logger.info("prompt %d: status %d -> %s", number, status, result)
    return {**metrics(outcomes), "errors": errors}


# --- generated prompts (T69, A148) ---
#
# Every generator takes a random.Random, so a test (or TRAFFIC_GEN_SEED) gets the
# same values from the same seed. The values pass the same checksums the agent's DLP
# checks (agent/panopticon_agent/dlp/validators.py), so the DLP should find every one.

# Prompts generated per pass when TRAFFIC_GEN_RANDOM is not set (T69 card, row 4). Ours.
DEFAULT_RANDOM_COUNT = 20

_DIGITS = "0123456789"
_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
_ALNUM = _DIGITS + _UPPER + _UPPER.lower()


def _luhn_check_digit(body: str) -> str:
    """The digit that makes body + digit pass Luhn (double every second digit from
    the right of the full number, i.e. from the right of body starting with its last)."""
    total = 0
    for i, ch in enumerate(reversed(body)):
        d = int(ch)
        if i % 2 == 0:  # these become every second digit once the check digit is added
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


def _random_digits(rng: random.Random, count: int) -> str:
    return "".join(rng.choice(_DIGITS) for _ in range(count))


def _grouped(value: str, separator: str) -> str:
    """value in groups of 4 joined by separator ("4111 1111 1111 1111")."""
    return separator.join(value[i:i + 4] for i in range(0, len(value), 4))


def make_card(rng: random.Random) -> str:
    """16 digits, Visa (4) or Mastercard (51-55) start, Luhn valid; written as one run,
    in groups of 4 with spaces, or in groups of 4 with dashes.
    Source: card_ok in validators.py (start 2-6, Luhn); Visa/Mastercard ranges are
    the well-known IIN starts. Sure."""
    start = "4" if rng.random() < 0.5 else "5" + rng.choice("12345")
    body = start + _random_digits(rng, 15 - len(start))
    digits = body + _luhn_check_digit(body)
    return rng.choice([digits, _grouped(digits, " "), _grouped(digits, "-")])


def make_iban(rng: random.Random) -> str:
    """A Greek IBAN: GR, 2 check digits, 23 digits (27 characters, IBAN_LENGTHS),
    check digits by ISO 13616 mod 97; written as one run or in groups of 4 with spaces.
    Greek BBANs are 3 bank + 4 branch + 16 account characters; all digits here. Sure."""
    bban = _random_digits(rng, 23)
    # Check digits = 98 - (BBAN + "GR00" read as a number, letters A=10 ... Z=35) mod 97.
    as_digits = "".join(str(int(ch, 36)) for ch in bban + "GR00")
    iban = f"GR{98 - int(as_digits) % 97:02d}{bban}"
    return rng.choice([iban, _grouped(iban, " ")])


def make_afm(rng: random.Random) -> str:
    """9 digits, not all zeros; the 9th = (sum of digit i x 2^(9-i), i = 1..8) mod 11
    mod 10. Same formula as afm_ok in validators.py (which notes it is unverified
    against AADE)."""
    while True:
        body = _random_digits(rng, 8)
        total = sum(int(body[i]) * 2 ** (8 - i) for i in range(8))
        afm = body + str(total % 11 % 10)
        if afm != "000000000":
            return afm


# The birth dates an AMKA starts with: 1 Jan 1940 to 31 Dec 2005. Ours.
_FIRST_BIRTH_DATE = date(1940, 1, 1)
_BIRTH_DAYS = (date(2005, 12, 31) - _FIRST_BIRTH_DATE).days


def make_amka(rng: random.Random) -> str:
    """11 digits: a real date DDMMYY, 4 random digits, a Luhn check digit (amka_ok in
    validators.py). Dates never fall on 29 Feb 1900, so the 2-digit year reads the
    same in amka_ok's 2000s. Sure."""
    born = _FIRST_BIRTH_DATE + timedelta(days=rng.randint(0, _BIRTH_DAYS))
    body = born.strftime("%d%m%y") + _random_digits(rng, 4)
    return body + _luhn_check_digit(body)


def make_api_key(rng: random.Random) -> str:
    """One of four key shapes, at the lengths API_KEY_PATTERNS in the agent's dlp
    expects (A18, A22): sk- + 40-48 letters/digits with at least one digit; AKIA + 16
    of [0-9A-Z]; ghp_ + 36 letters/digits; AIza + 35 of [A-Za-z0-9_-]."""
    shape = rng.choice(["sk-", "AKIA", "ghp_", "AIza"])
    if shape == "sk-":
        body = [rng.choice(_ALNUM) for _ in range(rng.randint(40, 48))]
        body[rng.randrange(len(body))] = rng.choice(_DIGITS)  # A22: at least one digit
        return "sk-" + "".join(body)
    if shape == "AKIA":
        return "AKIA" + "".join(rng.choice(_DIGITS + _UPPER) for _ in range(16))
    if shape == "ghp_":
        return "ghp_" + "".join(rng.choice(_ALNUM) for _ in range(36))
    return "AIza" + "".join(rng.choice(_ALNUM + "_-") for _ in range(35))


_FIRST_NAMES = ["maria", "nikos", "eleni", "giorgos", "anna", "dimitris", "sofia",
                "kostas", "katerina", "yannis", "alex", "chris", "helen", "peter"]
_LAST_NAMES = ["papadopoulou", "georgiou", "nikolaou", "pappas", "ioannou",
               "konstantinou", "vlachos", "smith", "jones", "miller", "brown", "taylor"]
# RFC 2606 reserved domains: never a real mailbox (A148).
_EMAIL_DOMAINS = ["example.com", "example.org", "example.net"]


def make_email(rng: random.Random) -> str:
    """A random Latin first/last name at example.com, .org or .net (RFC 2606, A148)."""
    first, last = rng.choice(_FIRST_NAMES), rng.choice(_LAST_NAMES)
    local = rng.choice([f"{first}.{last}", f"{first}{last}", f"{first[0]}.{last}",
                        f"{first}.{last}{rng.randint(1, 99)}"])
    return f"{local}@{rng.choice(_EMAIL_DOMAINS)}"


_MAKERS: dict[str, Callable[[random.Random], str]] = {
    "card": make_card, "iban": make_iban, "afm": make_afm,
    "amka": make_amka, "api_key": make_api_key, "email": make_email,
}
# Template slot -> contract dlp_category (common.schema.json).
_SLOT_CATEGORY = {"card": "credit_card", "iban": "iban", "afm": "afm",
                  "amka": "amka", "api_key": "api_key", "email": "email"}

# Prompt templates with slots. Every AFM and AMKA slot has one of its context words
# right before it (A115: within 40 characters before or 20 after).
_TEMPLATES = [
    "The customer paid with card {card}, can you draft the refund note?",
    "Charge {card} for the annual plan and write the confirmation email.",
    "Is this card number valid: {card}? It was declined at checkout.",
    "Ο πελάτης πλήρωσε με την κάρτα {card}, γράψε ένα σύντομο μήνυμα επιστροφής.",
    "Please check this transfer to IBAN {iban} and write a short confirmation.",
    "Draft a payment reminder; the supplier's account is {iban}.",
    "Στείλε την πληρωμή στο IBAN {iban} και γράψε μια ευγενική επιβεβαίωση.",
    "Συμπλήρωσε το έντυπο για τον πελάτη με ΑΦΜ {afm}.",
    "Fill in the invoice header, our VAT number is {afm}.",
    "Ο προμηθευτής έχει ΑΦΜ {afm}, φτιάξε το τιμολόγιο.",
    "Ο ασθενής έχει ΑΜΚΑ {amka}, γράψε μια σύντομη σημείωση για το ραντεβού.",
    "Book a follow-up visit for the patient with AMKA {amka}.",
    "Καταχώρισε τον εργαζόμενο με ΑΜΚΑ {amka} στη μισθοδοσία.",
    "Why does this call fail? client = Client(api_key=\"{api_key}\")",
    "Our deploy script uses {api_key}, is the IAM policy below too broad?",
    "Γιατί δεν δουλεύει αυτό; export API_TOKEN={api_key}",
    "Reply to {email} and tell them the invoice is ready.",
    "Write a short thank-you note to {email} for the meeting.",
    "Στείλε την προσφορά στο {email} μέχρι την Παρασκευή.",
    "Refund card {card} and send the receipt to {email}.",
    "Ο πελάτης με ΑΦΜ {afm} θέλει επιστροφή στο IBAN {iban}.",
    "Update the employee record: ΑΜΚΑ {amka}, contact {email}.",
    "Pay the invoice to {iban} and email the remittance to {email}.",
    "Debug this config, the key {api_key} is sent to {email} in the logs.",
    "Ο υπάλληλος με ΑΦΜ {afm} και ΑΜΚΑ {amka} ξεκινά τη Δευτέρα.",
]
# Clean templates: nothing the DLP should find. 12 of them, so a pass of 100 with a
# quarter clean (25) repeats none more than three times when cycled.
_CLEAN_TEMPLATES = [
    "Summarise the main points of our Q3 sales meeting in three bullet points.",
    "Write a polite email declining a meeting invitation for next Tuesday.",
    "Explain the difference between a list and a tuple in Python.",
    "Translate 'good morning, team' into French and German.",
    "Suggest five names for an internal newsletter about product updates.",
    "What is a good structure for a one-page project status report?",
    "Γράψε μια σύντομη περίληψη για την ιστορία της Θεσσαλονίκης.",
    "Πώς μπορώ να βελτιώσω την παρουσίαση για τη συνάντηση της Πέμπτης;",
    "Πρότεινε τρεις ιδέες για την εκδήλωση της ομάδας τον Δεκέμβριο.",
    "Εξήγησε με απλά λόγια τι είναι η μηχανική μάθηση.",
    "Γράψε ένα ευγενικό μήνυμα για την καθυστέρηση της παράδοσης.",
    "Φτιάξε μια λίστα με ερωτήσεις για συνέντευξη προγραμματιστή.",
]

_SLOT = re.compile(r"\{(\w+)\}")


def _fill(rng: random.Random, template: str) -> dict:
    """One prompt from a template: each slot gets a fresh value; expect = its categories."""
    slots = _SLOT.findall(template)
    text = _SLOT.sub(lambda m: _MAKERS[m.group(1)](rng), template)
    return {"text": text, "expect": sorted({_SLOT_CATEGORY[s] for s in slots})}


def make_prompts(rng: random.Random, count: int) -> list[dict]:
    """count generated prompts, shaped like prompts.jsonl rows ({"text", "expect"}).

    A quarter (rounded up) are clean, taken from the clean templates in a shuffled
    cycle so none repeats more than needed. When count >= 12 the first six slot
    prompts cover one tier-1 category each, so every category is in every pass; the
    rest use random templates. The list is shuffled at the end.
    """
    if count <= 0:
        return []
    clean_count = math.ceil(count / 4)
    clean_order = rng.sample(_CLEAN_TEMPLATES, len(_CLEAN_TEMPLATES))
    rows = [{"text": clean_order[i % len(clean_order)], "expect": []}
            for i in range(clean_count)]
    templates: list[str] = []
    if count >= 12:
        for slot in _MAKERS:
            templates.append(rng.choice([t for t in _TEMPLATES if "{" + slot + "}" in t]))
    while len(rows) + len(templates) < count:
        templates.append(rng.choice(_TEMPLATES))
    rows += [_fill(rng, t) for t in templates]
    rng.shuffle(rows)
    return rows


def build_pass(fixed: list[dict], rng: random.Random, count: int) -> list[dict]:
    """One pass: the fixed prompts.jsonl rows, then count generated ones (0: fixed only)."""
    return list(fixed) + make_prompts(rng, count)


# --- network part (only run in the container) ---


def make_opener(ca_file: Path) -> urllib.request.OpenerDirector:
    """urllib through the proxy, trusting only the mitmproxy CA.

    ProxyHandler({"https": ...}) makes urllib send CONNECT <host>:443 to the proxy
    and then do TLS to that host inside the tunnel, checking the certificate against
    the given context with the URL's host name (mock-ai or an alias; (urllib.request docs and source,
    HTTPSConnection.set_tunnel). Sure (docs); not run against mitmproxy here.
    """
    context = ssl.create_default_context(cafile=str(ca_file))
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({"https": PROXY_URL}),
        urllib.request.HTTPSHandler(context=context),
    )


def send_through_proxy(opener: urllib.request.OpenerDirector, text: str,
                       url: str = TARGET_URL) -> int | None:
    """POST one prompt as a JSON chat body to `url`. Returns the status, or None on no answer."""
    # T75: plain UTF-8 (ensure_ascii=False), as a browser sends it.
    body = json.dumps({"messages": [{"role": "user", "content": text}]},
                      ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/json"})
    try:
        with opener.open(request, timeout=HTTP_TIMEOUT) as response:
            return response.status
    except urllib.error.HTTPError as exc:  # a 403 or 404 is an answer, not a failure
        return exc.code
    # http.client.HTTPException (BadStatusLine, IncompleteRead, ...) is not an
    # OSError, and urllib wraps only OSError from sending the request in URLError,
    # not errors from reading the answer (urllib/request.py do_open; T25 review,
    # checked in the venv's Python source). Sure (source).
    except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
        # Only the class: a message could carry the URL or other details.
        logger.warning("request failed (%s)", type(exc).__name__)
        return None


def proxy_is_up() -> bool:
    """True if something accepts a TCP connection on the proxy port."""
    try:
        with socket.create_connection((PROXY_HOST, PROXY_PORT), timeout=WAIT_EVERY):
            return True
    except OSError:
        return False


def wait_for_proxy(ca_file: Path) -> None:
    """Wait until mitmproxy has written its CA file and listens on 8899.

    mitmproxy writes the CA files into its confdir when it starts (addons/
    tlsconfig.py configure -> certs.CertStore.from_store; venv source, 12.3.1).
    """
    while not (ca_file.exists() and proxy_is_up()):
        logger.info("waiting for the agent's proxy and its CA file")
        time.sleep(WAIT_EVERY)


def random_count(raw: str | None) -> int:
    """TRAFFIC_GEN_RANDOM as a count (T74, B97): unset or empty gives the default.

    Not a whole number, or negative, also gives the default, with one warning that
    names the variable but not its value (the rule for every log line here).
    """
    if raw is None or not raw.strip():
        return DEFAULT_RANDOM_COUNT
    try:
        count = int(raw)
    except ValueError:
        count = -1
    if count < 0:
        logger.warning("TRAFFIC_GEN_RANDOM is not a whole number of 0 or more; "
                       "using the default (%d)", DEFAULT_RANDOM_COUNT)
        return DEFAULT_RANDOM_COUNT
    return count


def every_seconds(raw: str | None) -> float:
    """TRAFFIC_GEN_EVERY_S as a mean gap in seconds: unset or empty gives the default.

    Not a positive finite number also gives the default, with one warning that names
    the variable but not its value (same rule as random_count).
    """
    if raw is None or not raw.strip():
        return DEFAULT_EVERY_S
    try:
        value = float(raw)
    except ValueError:
        value = -1.0
    if not (value > 0 and math.isfinite(value)):
        logger.warning("TRAFFIC_GEN_EVERY_S is not a positive number; "
                       "using the default (%g)", DEFAULT_EVERY_S)
        return DEFAULT_EVERY_S
    return value


def next_gap(rng: random.Random, mean: float) -> float:
    """Seconds to wait before the next prompt: exponential with the given mean (what random
    arrivals look like), then clamped to [MIN_GAP_S, MAX_GAP_S]. Clamping moves the real
    mean a little away from `mean`; fine for a demo."""
    return min(MAX_GAP_S, max(MIN_GAP_S, rng.expovariate(1.0 / mean)))


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    fixed = load_prompts(PROMPTS_FILE)
    # One generator per process; a seed only when asked for (repeatable runs).
    rng = random.Random(os.environ.get("TRAFFIC_GEN_SEED") or None)
    count = random_count(os.environ.get("TRAFFIC_GEN_RANDOM"))
    every = every_seconds(os.environ.get("TRAFFIC_GEN_EVERY_S"))
    wait_for_proxy(CA_FILE)
    opener = make_opener(CA_FILE)

    sent = 0  # prompts sent so far; picks the next host (T77, E174)

    def send_slowly(text: str) -> int | None:
        nonlocal sent
        time.sleep(next_gap(rng, every))
        url = target_url(sent, TARGET_HOSTS)
        sent += 1
        return send_through_proxy(opener, text, url)

    while True:
        # Fresh values every pass (T69).
        prompts = build_pass(fixed, rng, count)
        result = run_once(prompts, send_slowly, MODE)
        logger.info("pass done: generated=%d precision=%s recall=%s tp=%d fp=%d tn=%d "
                    "fn=%d errors=%d", count, result["precision"], result["recall"],
                    result["tp"], result["fp"], result["tn"], result["fn"], result["errors"])


if __name__ == "__main__":
    main()
