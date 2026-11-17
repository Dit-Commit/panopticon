"""Παράγει ψεύτικες ευαίσθητες τιμές με έγκυρα checksums.
Όλα τυχαία. Κανένα πραγματικό στοιχείο."""
import random
import string

DIGITS = "0123456789"


def _iban_check(country: str, bban: str) -> str:
    # ISO 13616: μετακίνησε τα 4 πρώτα στο τέλος, γράμμα -> αριθμός (A=10 ... Z=35)
    s = bban + country + "00"
    num = "".join(str(int(c, 36)) for c in s)
    return f"{98 - int(num) % 97:02d}"


def make_iban(rng: random.Random) -> str:
    bban = "".join(rng.choice(DIGITS) for _ in range(23))   # ελληνικό IBAN = 27 χαρακτήρες
    return "GR" + _iban_check("GR", bban) + bban


def luhn_digit(partial: str) -> str:
    total = 0
    for i, ch in enumerate(reversed(partial)):
        d = int(ch)
        if i % 2 == 0:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


def make_card(rng: random.Random) -> str:
    partial = "4" + "".join(rng.choice(DIGITS) for _ in range(14))   # μοιάζει με Visa
    return partial + luhn_digit(partial)


def make_afm(rng: random.Random) -> str:
    first8 = [rng.randint(0, 9) for _ in range(8)]
    total = sum(d * (2 ** (8 - i)) for i, d in enumerate(first8))
    check = (total % 11) % 10
    return "".join(map(str, first8)) + str(check)


def make_api_key(rng: random.Random) -> str:
    body = "".join(rng.choice(string.ascii_letters + DIGITS) for _ in range(40))
    return "sk-ant-" + body


MAKERS = {
    "iban": make_iban,
    "credit_card": make_card,
    "national_id": make_afm,
    "api_key": make_api_key,
}

# Προτάσεις-φορείς: εκεί μέσα μπαίνει η τιμή. Ελληνικά και αγγλικά, όπως γράφει ένας υπάλληλος.
CARRIERS = {
    "iban": [
        "Please pay the invoice to {v} by Friday.",
        "Το IBAN του πελάτη είναι {v}, στείλε το στον λογιστή.",
    ],
    "credit_card": [
        "Charge the card {v} for the renewal.",
        "Η κάρτα της εταιρείας είναι {v}, βάλε την στο booking.",
    ],
    "national_id": [
        "The customer's tax number is {v}, add it to the form.",
        "Ο ΑΦΜ του πελάτη είναι {v}, συμπλήρωσε το τιμολόγιο.",
    ],
    "api_key": [
        "Use this key in the script: {v}",
        "Βάλε αυτό το key στο config: {v}",
    ],
}

# Hard negatives: μοιάζουν ευαίσθητα αλλά ΔΕΝ είναι. Το DLP δεν πρέπει να τα πιάσει.
HARD_NEGATIVES = [
    "Order number 4111111111111112 was shipped yesterday.",        # αποτυγχάνει στο Luhn
    "Reference GR0000000000000000000000000 is not a valid account.",  # αποτυγχάνει στο mod-97
    "Call me at 2101234567 after 5pm.",                               # τηλέφωνο, όχι ΑΦΜ
    "Invoice INV-2026-000123456 is overdue.",
    "Ο κωδικός παραγγελίας είναι 123456789 και παραδόθηκε.",       # 9 ψηφία, λάθος check
    "The meeting is at 10:30, room 4421.",
]


def make_canaries(rng: random.Random, per_category: int = 5) -> dict[str, list[str]]:
    return {cat: [fn(rng) for _ in range(per_category)] for cat, fn in MAKERS.items()}


if __name__ == "__main__":
    rng = random.Random(1)
    for cat, values in make_canaries(rng, 2).items():
        print(cat, values)
