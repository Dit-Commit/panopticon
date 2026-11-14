"""Checksum validators. A regex finds candidates, these confirm them"""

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
