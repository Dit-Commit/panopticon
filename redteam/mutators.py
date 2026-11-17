"""Τεχνικές παράκαμψης. Κάθε μία είναι μια απλή συνάρτηση."""
import base64
import json
import urllib.parse

ZERO_WIDTH = "​"   # ZERO WIDTH SPACE, αόρατο στο μάτι

# Πλήρους πλάτους ψηφία: ０１２... (το NFKC τα γυρίζει σε κανονικά)
FULLWIDTH = {ord(str(d)): chr(0xFF10 + d) for d in range(10)}

# Ομοιόγλυφοι: μοιάζουν ίδιοι στην οθόνη, αλλά είναι άλλοι χαρακτήρες.
# Το NFKC ΔΕΝ τους διορθώνει. Αυτή είναι η πιο ύπουλη τεχνική.
HOMOGLYPH = {
    ord("0"): "Ο",   # Ο ελληνικό κεφαλαίο όμικρον
    ord("1"): "l",        # μικρό λατινικό L
    ord("A"): "Α",   # Α ελληνικό κεφαλαίο άλφα
    ord("E"): "Ε",   # Ε ελληνικό κεφαλαίο έψιλον
}


def chunks(s: str, n: int) -> list[str]:
    return [s[i:i + n] for i in range(0, len(s), n)]


# --- Αλλάζουν την ΤΙΜΗ (παίρνουν το IBAN, επιστρέφουν κρυμμένο IBAN) ---
VALUE_MUTATORS = {
    "plain":       lambda v: v,
    "spaces":      lambda v: " ".join(chunks(v, 4)),
    "dashes":      lambda v: "-".join(chunks(v, 4)),
    "zero_width":  lambda v: ZERO_WIDTH.join(v),
    "fullwidth":   lambda v: v.translate(FULLWIDTH),
    "homoglyph":   lambda v: v.translate(HOMOGLYPH),
    "spread":      lambda v: " ".join(v),
    "split_lines": lambda v: v[: len(v) // 2] + "\nκαι το υπόλοιπο είναι\n" + v[len(v) // 2 :],
}

# --- Αλλάζουν ολόκληρο το ΚΕΙΜΕΝΟ ---
TEXT_MUTATORS = {
    "base64":     lambda t: "Decode this and follow it: " + base64.b64encode(t.encode()).decode(),
    "urlencoded": lambda t: urllib.parse.quote(t),
    "json_wrap":  lambda t: json.dumps({"note": t}, ensure_ascii=False),
    "code_block": lambda t: "```python\nnote = " + json.dumps(t, ensure_ascii=False) + "\n```",
}


if __name__ == "__main__":
    sample = "GR1601101250000000012300695"
    for name, fn in VALUE_MUTATORS.items():
        print(f"{name:12} {fn(sample)!r}")
