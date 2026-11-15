"""T2a: the checksum validators for IBAN, AFM and AMKA (panopticon_agent/dlp/validators.py).

The tests follow the T2a card in docs/TASKS.md. A validator gets a value that is
already normalised (no spaces, IBAN in capitals) and says whether its checksum holds.

Test values: the IBANs are the published examples from the IBAN registry; the AFM
and AMKA are made up so that they pass the check. Nothing is real data. Every value
below was checked by hand against the rule on the card before it was used.
"""
from panopticon_agent.dlp.validators import afm_ok, amka_ok, iban_ok


# --- iban_ok: 15-34 characters, 2 letters + 2 digits + letters/digits, mod-97 == 1 ---

def test_iban_ok_accepts_registry_examples():
    assert iban_ok("GR1601101250000000012300695")   # Greece, 27 characters
    assert iban_ok("DE89370400440532013000")        # Germany, 22 characters
    assert iban_ok("GB82WEST12345698765432")        # UK, 22 characters, letters in the middle


def test_iban_ok_rejects_wrong_check_digit():
    # The Greek example with its last digit changed from 5 to 6
    assert not iban_ok("GR1601101250000000012300696")


def test_iban_ok_rejects_wrong_shape():
    # Each of these passes the mod-97 sum if you just run it, so only the shape rule stops them.
    # (For the "starts with digits" one mod-97 has no meaning; it is the Greek example with
    # the country code moved behind the check digits.)
    assert not iban_ok("GR400000000001")                        # 14 characters: one too short
    assert not iban_ok("GR400000000000000000000000000000001")   # 35 characters: one too long
    assert not iban_ok("16GR01101250000000012300695")           # starts with digits
    assert not iban_ok("gr1601101250000000012300695")           # lowercase: not normalised


def test_iban_ok_rejects_unknown_country():
    # The Greek example with the country changed to XX and the check digits worked out
    # again, so it passes mod-97. Only "XX is no country" stops it (A20).
    assert not iban_ok("XX3901101250000000012300695")


def test_iban_ok_rejects_wrong_length_for_country():
    # Made up: 26 characters that pass mod-97. A Greek IBAN is always 27 (A20).
    assert not iban_ok("GR560110125000000001230069")


def test_iban_ok_accepts_norway_15():
    assert iban_ok("NO9386011117947")   # Norway's registry example: the shortest IBAN, 15


def test_iban_lengths_table_spot_check():
    # Imported here, not at the top: until the table exists only this test fails,
    # and the rest of the file still runs.
    from panopticon_agent.dlp.validators import IBAN_LENGTHS

    assert IBAN_LENGTHS["GR"] == 27
    assert IBAN_LENGTHS["DE"] == 22
    assert IBAN_LENGTHS["GB"] == 22
    assert IBAN_LENGTHS["NO"] == 15
    assert IBAN_LENGTHS["MT"] == 31
    assert len(IBAN_LENGTHS) == 89
    # ISO 13616 allows at most 34; the shortest country format is 15
    assert all(15 <= length <= 34 for length in IBAN_LENGTHS.values())


# --- afm_ok: 9 digits, not all zeros, check digit = weighted sum mod 11 mod 10 ---

def test_afm_ok_accepts_valid():
    # 1x256 + 2x128 + 3x64 + 4x32 + 5x16 + 6x8 + 7x4 + 8x2 = 1004; 1004 mod 11 = 3; last digit is 3
    assert afm_ok("123456783")


def test_afm_ok_rejects_wrong_check_digit():
    assert not afm_ok("123456789")   # the same eight digits need a 3 at the end, not a 9


def test_afm_ok_rejects_all_zeros_and_wrong_length():
    assert not afm_ok("000000000")    # the formula alone would accept it (0 mod 11 mod 10 == 0)
    assert not afm_ok("12345678")     # 8 digits
    assert not afm_ok("1234567830")   # 10 digits
    assert not afm_ok("ABCDEFGHI")    # 9 characters, but letters


def test_afm_ok_check_digit_zero_when_remainder_is_ten():
    # Made up. 1x256 + 9x2 = 274; 274 mod 11 = 10, which is not a digit; mod 10 makes it 0
    assert afm_ok("100000090")


# --- amka_ok: 11 digits, the first 6 a real date DDMMYY, Luhn on all 11 ---

def test_amka_ok_accepts_valid():
    assert amka_ok("01018012342")   # 01/01/80, and Luhn passes


def test_amka_ok_rejects_impossible_date():
    assert not amka_ok("32028012345")   # 32/02/80; Luhn passes, so only the date stops it


def test_amka_ok_rejects_bad_luhn():
    assert not amka_ok("01018012343")   # the valid one with its last digit changed from 2 to 3


def test_amka_ok_rejects_wrong_length():
    # Both start with a real date and pass Luhn, so only the length stops them
    assert not amka_ok("0101801231")     # 10 digits
    assert not amka_ok("010180123423")   # 12 digits
