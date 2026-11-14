from panopticon_agent.dlp import find_cards
from panopticon_agent.dlp.validators import luhn_ok, card_ok

def test_luhn():
    assert luhn_ok("4111111111111111")
    assert not luhn_ok("4111111111111112")

def test_card_ok():
    assert card_ok("4111111111111111")       # Visa test number
    assert card_ok("5555555555554444")       # Mastercard test number
    assert not card_ok("9111111111111111")   # no card starts with 9

def test_find_cards_with_spaces_and_dashes():
    assert find_cards("card 4111 1111 1111 1111 exp 09/28") == ["4111111111111111"]
    assert find_cards("card 4111-1111-1111-1111") == ["4111111111111111"]


def test_random_numbers_are_not_cards():
    assert find_cards("order number 4111111111111112") == []
    assert find_cards("call me on 6912345678") == []

def test_19_digit_card():
    assert find_cards("card 4111111111111111110") == ["4111111111111111110"]
