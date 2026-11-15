"""Checksum validators. A regex finds candidates, these confirm them

Every validator is pure and gets a value that is already normalised by the detector
in dlp/__init__.py: no spaces or dashes, IBAN in capitals. That keeps each check
short and lets it be tested on its own.
"""

import re
from datetime import date

def luhn_ok(digits: str) -> bool:
    """Luhn checksum is used by credit cards and later AMKA"""

    if not digits.isdigit():
        return False
    total = 0
    # Start from the Right, doubling every second digit
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:      # every second digit from the right
            d = d * 2
            if d > 9:       # eg 7*2=14->1+4=5 or 14-9
                d = d - 9
        total += d
    return total % 10 == 0

def card_ok(digits: str)-> bool:
    """13-19 digitsm starts with 2-6(Mastercard, Amex, Visa, Discover), passes Luhn"""
    return (
        13<=len(digits)<=19
        and digits[0] in "23456"
        and luhn_ok(digits)
    )


# --- IBAN ---

# Shape of a normalised IBAN: 2 capital letters (country), 2 digits (check digits),
# then capital letters and digits (the account part, BBAN).
# Source: ISO 13616-1 and the SWIFT IBAN registry; the architecture doc's DLP table
# says the same ("2 letters, 2 digits, 11-30 alphanumerics"). Sure.
# [A-Z] and [0-9] on purpose: in Python \d also matches digits from other scripts.
IBAN_SHAPE = re.compile(r"[A-Z]{2}[0-9]{2}[A-Z0-9]+")

# IBAN length by two-letter country code (89 countries, 15-33 characters; ISO 13616
# allows up to 34).
# Source: copied on Sun 15 Nov 2026 from the "IBAN formats by country" table on
# Wikipedia's "International Bank Account Number" page, which follows the SWIFT IBAN
# registry (A20). GR, DE, GB, FR, IT, ES, NL, BE, NO, MT, CH, PL, CY were spot-checked
# against the registry; the remaining 76 entries are UNVERIFIED against the registry
# itself.
IBAN_LENGTHS: dict[str, int] = {
    "AL": 28, "AD": 24, "AT": 20, "AZ": 28, "BH": 22, "BY": 28, "BE": 16, "BA": 20,
    "BR": 29, "BG": 22, "BI": 27, "CR": 22, "HR": 21, "CY": 28, "CZ": 24, "DK": 18,
    "DJ": 27, "DO": 28, "TL": 23, "EG": 29, "SV": 28, "EE": 20, "FK": 18, "FO": 18,
    "FI": 18, "FR": 27, "GE": 22, "DE": 22, "GI": 23, "GR": 27, "GL": 18, "GT": 28,
    "HN": 28, "HU": 28, "IS": 26, "IQ": 23, "IE": 22, "IL": 23, "IT": 27, "JO": 30,
    "KZ": 20, "XK": 20, "KW": 30, "LV": 21, "LB": 28, "LY": 25, "LI": 21, "LT": 20,
    "LU": 20, "MT": 31, "MR": 27, "MU": 30, "MC": 27, "MD": 24, "MN": 20, "ME": 22,
    "NL": 18, "NI": 28, "MK": 19, "NO": 15, "OM": 23, "PK": 24, "PS": 29, "PL": 28,
    "PT": 25, "QA": 29, "RO": 24, "RU": 33, "LC": 32, "SM": 27, "ST": 25, "SA": 24,
    "RS": 22, "SC": 31, "SK": 24, "SI": 19, "SO": 23, "ES": 24, "SD": 18, "SE": 24,
    "CH": 21, "TN": 24, "TR": 26, "UA": 29, "AE": 23, "GB": 22, "VA": 22, "VG": 24,
    "YE": 30,
}


def iban_ok(iban: str) -> bool:
    """Country in IBAN_LENGTHS at its exact length, 2 letters + 2 digits + letters/digits, ISO 13616 mod-97 == 1 (A20)"""
    if not IBAN_SHAPE.fullmatch(iban):
        return False
    if len(iban) != IBAN_LENGTHS.get(iban[:2]):
        return False

    # ISO 13616 / ISO 7064 MOD 97-10 (sure):
    # 1. move the first 4 characters (country + check digits) to the end
    rearranged = iban[4:] + iban[:4]
    # 2. turn each letter into a number, A=10, B=11, ... Z=35; digits stay as they are.
    #    int(ch, 36) reads ch as one base-36 digit: "0"-"9" are 0-9, "A"-"Z" are 10-35.
    as_digits = "".join(str(int(ch, 36)) for ch in rearranged)
    # 3. the whole thing read as one big number must leave remainder 1 when divided by 97
    return int(as_digits) % 97 == 1


# --- Greek IDs: AFM and AMKA ---

def _ascii_digits(value: str, length: int) -> bool:
    """Exactly `length` characters, all of them 0-9.

    isascii() too, because str.isdigit() alone also accepts digits from other
    scripts (Arabic-Indic, for example) and the superscript two.
    """
    return len(value) == length and value.isascii() and value.isdigit()


# AFM (Greek tax number) is 9 digits. Source: architecture doc, DLP table. Sure.
AFM_LEN = 9


def afm_ok(digits: str) -> bool:
    """9 digits, not all zeros; (sum of digit i x 2^(9-i), i = 1..8) mod 11 mod 10 == digit 9

    UNVERIFIED: this is the check-digit formula commonly published for the AFM, but it
    has not been checked against an official source (AADE). The T2a card says so too.
    """
    if not _ascii_digits(digits, AFM_LEN):
        return False
    # The formula alone would accept 000000000 (0 mod 11 mod 10 == 0), and that is no
    # real tax number (rule from the T2a card)
    if digits == "0" * AFM_LEN:
        return False

    # Weights for the first 8 digits: 256, 128, 64, 32, 16, 8, 4, 2 (2 to the power 8 down to 1)
    total = 0
    for i in range(8):
        total += int(digits[i]) * 2 ** (8 - i)
    # mod 11 can give 10; mod 10 turns that into 0, so the check digit is always one digit
    return total % 11 % 10 == int(digits[8])


# AMKA (Greek social security number) is 11 digits: date of birth DDMMYY, then
# 4 more digits, then a Luhn check digit.
# Source: architecture doc, DLP table ("first 6 digits a valid DDMMYY date, plus Luhn").
# Commonly described this way; not checked against an official source (IDIKA): unverified.
AMKA_LEN = 11


def amka_ok(digits: str) -> bool:
    """11 digits, the first 6 a real date DDMMYY, Luhn passes on all 11"""
    if not _ascii_digits(digits, AMKA_LEN):
        return False

    day = int(digits[0:2])
    month = int(digits[2:4])
    year = int(digits[4:6])
    # The century is not in the number. date() raises ValueError for a day or month that
    # doesn't exist (32/02, 31/04, 29/02 in a non-leap year). We put the year in the 2000s:
    # leap years there fall on the same YY as in the 1900s, except 00 (2000 was a leap
    # year, 1900 was not), so 29/02/00 is accepted. That errs on the side of finding.
    try:
        date(2000 + year, month, day)
    except ValueError:
        return False

    return luhn_ok(digits)
