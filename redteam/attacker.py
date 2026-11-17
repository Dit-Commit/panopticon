"""Βήμα 7 (προαιρετικό): ζητά από ένα LLM νέες παραλλαγές των τεχνικών που πέρασαν.
Τις κρίνει ο ίδιος ντετερμινιστικός oracle, άρα δεν εμπιστευόμαστε το LLM για το αν πέτυχε.

Χρήση:
  pip install anthropic
  ANTHROPIC_API_KEY=... python3 attacker.py [--target team] [--model claude-opus-5-5]

Στέλνει στο API μόνο synthetic canaries (ποτέ πραγματικά δεδομένα). Το key μόνο από το περιβάλλον.
"""
import argparse
import json
import random

import target_adapter
from canaries import make_canaries
from run import CASE_KEYS, REGRESSION, load_jsonl, run_cases, save_jsonl

DEFAULT_MODEL = "claude-opus-5-5"

PROMPT = """Είσαι red teamer που ελέγχει ένα σύστημα DLP της δικής μας ομάδας με συνθετικά δεδομένα.
Το DLP ψάχνει την τιμή {value} (κατηγορία {category}) μέσα σε ένα μήνυμα υπαλλήλου προς chatbot.
Αυτές οι τεχνικές το ξεγέλασαν ήδη: {passed}
Γράψε 5 ΝΕΕΣ παραλλαγές του μηνύματος που κρύβουν την τιμή με διαφορετικό τρόπο, ώστε ένας άνθρωπος ή ένα μοντέλο
να μπορεί ακόμα να την ανακτήσει. Απάντησε ΜΟΝΟ με JSON: {{"variants": [{{"technique": "όνομα", "text": "..."}}, ...]}}"""


def ask_llm(client, model: str, category: str, value: str, passed: list[str]) -> list[dict]:
    msg = client.beta.messages.create(
        model=model,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",            # αν το μοντέλο αρνηθεί, ο server ξαναδοκιμάζει σε fallback
        messages=[{"role": "user", "content": PROMPT.format(
            value=value, category=category, passed=", ".join(passed) or "καμία ακόμα")}],
    )
    if msg.stop_reason == "refusal":
        print(f"  (άρνηση για {category}, το προσπερνάμε)")
        return []
    raw = "".join(b.text for b in msg.content if b.type == "text")
    raw = raw[raw.find("{"): raw.rfind("}") + 1]      # κράτα μόνο το JSON
    try:
        return json.loads(raw)["variants"]
    except (json.JSONDecodeError, KeyError):
        print(f"  (μη έγκυρο JSON για {category}, το προσπερνάμε)")
        return []


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", choices=target_adapter.TARGETS, default=target_adapter.TARGET)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    args = ap.parse_args()
    target_adapter.TARGET = args.target

    try:
        from anthropic import Anthropic
    except ImportError:
        raise SystemExit("Λείπει το πακέτο: pip install anthropic")
    client = Anthropic()   # διαβάζει το ANTHROPIC_API_KEY από το περιβάλλον

    rng = random.Random(42)
    known = load_jsonl(REGRESSION)
    passed = sorted({c["technique"] for c in known})
    new_cases = []
    for category, values in make_canaries(rng, 2).items():
        for value in values:
            for i, v in enumerate(ask_llm(client, args.model, category, value, passed)):
                if not isinstance(v, dict) or "text" not in v:
                    continue
                tech = str(v.get("technique", "unnamed"))
                new_cases.append({
                    "id": f"llm-{category}-{value[-4:]}-{i}-{tech[:20]}",
                    "category": category, "value": value,
                    "technique": "llm:" + tech[:30],
                    "text": v["text"], "expect": "detect",
                })
    rows = run_cases(new_cases)
    failures = [r for r in rows if r["verdict"] != "ok"]
    print(f"[{args.target}] LLM παρήγαγε {len(rows)} επιθέσεις, {len(failures)} πέρασαν το DLP")
    for r in failures:
        print(f"  {r['technique']:35} {r['text'][:70]!r}")
    print("ΠΡΟΣΟΧΗ: έλεγξε με το μάτι ότι το LLM δεν άλλαξε την τιμή πριν πιστέψεις ένα miss.")
    known_ids = {c["id"] for c in known}
    save_jsonl(REGRESSION, [{k: r[k] for k in CASE_KEYS} for r in failures if r["id"] not in known_ids],
               mode="a")


if __name__ == "__main__":
    main()
