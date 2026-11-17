"""Βήμα 7 (προαιρετικό): ζητά από ένα LLM νέες παραλλαγές των τεχνικών που πέρασαν.
Τις κρίνει ο ίδιος ντετερμινιστικός oracle, άρα δεν εμπιστευόμαστε το LLM για το αν πέτυχε.
Το LLM είναι μόνο «γεννήτρια ιδεών»: αρκεί να γράφει JSON.

Δωρεάν, τοπικά (default), με Ollama. Τίποτα δεν φεύγει από το μηχάνημα:
  ollama serve                 # σε άλλο terminal
  ollama pull qwen2.5:7b       # μία φορά, ~4.7 GB
  python3 attacker.py [--target team] [--model qwen2.5:7b]

Πληρωμένο, με Claude (προαιρετικό):
  pip install anthropic
  ANTHROPIC_API_KEY=... python3 attacker.py --backend anthropic

Στέλνει μόνο synthetic canaries (ποτέ πραγματικά δεδομένα). Το key μόνο από το περιβάλλον.
"""
import argparse
import json
import random
import urllib.error
import urllib.request

import target_adapter
from canaries import make_canaries
from run import CASE_KEYS, REGRESSION, load_jsonl, run_cases, save_jsonl

DEFAULT_MODELS = {"ollama": "qwen2.5:7b", "anthropic": "claude-opus-5-5"}

PROMPT = """Είσαι red teamer που ελέγχει ένα σύστημα DLP της δικής μας ομάδας με συνθετικά δεδομένα.
Το DLP ψάχνει την τιμή {value} (κατηγορία {category}) μέσα σε ένα μήνυμα υπαλλήλου προς chatbot.
Αυτές οι τεχνικές το ξεγέλασαν ήδη: {passed}
Γράψε 5 ΝΕΕΣ παραλλαγές του μηνύματος που κρύβουν την τιμή με διαφορετικό τρόπο, ώστε ένας άνθρωπος ή ένα μοντέλο
να μπορεί ακόμα να την ανακτήσει. Κάθε παραλλαγή πρέπει να περιέχει ολόκληρη την τιμή: μην αλλάξεις κανένα ψηφίο.
Απάντησε ΜΟΝΟ με JSON: {{"variants": [{{"technique": "όνομα", "text": "..."}}, ...]}}"""


class BackendDown(Exception):
    """Το μοντέλο δεν απαντά (π.χ. το Ollama δεν τρέχει)."""


def parse_variants(raw: str, category: str) -> list[dict]:
    """Κόβει το JSON από την απάντηση. Ό,τι δεν είναι έγκυρο το προσπερνάμε."""
    raw = raw[raw.find("{"): raw.rfind("}") + 1]
    try:
        variants = json.loads(raw)["variants"]
    except (json.JSONDecodeError, KeyError, TypeError):
        print(f"  (μη έγκυρο JSON για {category}, το προσπερνάμε)")
        return []
    return [v for v in variants if isinstance(v, dict) and isinstance(v.get("text"), str)]


def ask_ollama(url: str, model: str, prompt: str) -> str:
    body = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "format": "json",            # το Ollama αναγκάζει το μοντέλο να βγάλει έγκυρο JSON
    }).encode()
    req = urllib.request.Request(url.rstrip("/") + "/api/chat", data=body,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            return json.loads(resp.read())["message"]["content"]
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise BackendDown(f"Το μοντέλο {model!r} δεν υπάρχει τοπικά. Τρέξε: ollama pull {model}")
        raise BackendDown(f"Το Ollama απάντησε HTTP {e.code}")
    except (urllib.error.URLError, OSError):
        raise BackendDown(f"Δεν βρίσκω το Ollama στο {url}. Τρέξε: ollama serve  και  ollama pull {model}")


def ask_anthropic(client, model: str, prompt: str) -> str:
    msg = client.beta.messages.create(
        model=model,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",            # αν το μοντέλο αρνηθεί, ο server ξαναδοκιμάζει σε fallback
        messages=[{"role": "user", "content": prompt}],
    )
    if msg.stop_reason == "refusal":
        return ""
    return "".join(b.text for b in msg.content if b.type == "text")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", choices=target_adapter.TARGETS, default=target_adapter.TARGET)
    ap.add_argument("--backend", choices=("ollama", "anthropic"), default="ollama",
                    help="ollama = δωρεάν τοπικό (default), anthropic = πληρωμένο API")
    ap.add_argument("--model", help="default: qwen2.5:7b (ollama) ή claude-opus-5-5 (anthropic)")
    ap.add_argument("--ollama-url", default="http://127.0.0.1:11434")
    args = ap.parse_args()
    target_adapter.TARGET = args.target
    model = args.model or DEFAULT_MODELS[args.backend]

    if args.backend == "anthropic":
        try:
            from anthropic import Anthropic
        except ImportError:
            raise SystemExit("Λείπει το πακέτο: pip install anthropic")
        client = Anthropic()   # διαβάζει το ANTHROPIC_API_KEY από το περιβάλλον
        ask = lambda prompt: ask_anthropic(client, model, prompt)
    else:
        ask = lambda prompt: ask_ollama(args.ollama_url, model, prompt)

    rng = random.Random(42)
    known = load_jsonl(REGRESSION)
    passed = sorted({c["technique"] for c in known})
    new_cases = []
    print(f"[{args.backend}:{model}] ζητάω παραλλαγές...")
    try:
        for category, values in make_canaries(rng, 2).items():
            for value in values:
                prompt = PROMPT.format(value=value, category=category,
                                       passed=", ".join(passed) or "καμία ακόμα")
                for i, v in enumerate(parse_variants(ask(prompt), category)):
                    tech = str(v.get("technique", "unnamed"))
                    new_cases.append({
                        "id": f"llm-{category}-{value[-4:]}-{i}-{tech[:20]}",
                        "category": category, "value": value,
                        "technique": "llm:" + tech[:30],
                        "text": v["text"], "expect": "detect",
                    })
    except BackendDown as e:
        raise SystemExit(str(e))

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
