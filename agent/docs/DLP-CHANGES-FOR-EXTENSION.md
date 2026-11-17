# DLP rule changes for the extension's `dlp.js` (Tue 17 Nov)

For Steve. The desktop agent's tier-1 detector (`agent/panopticon_agent/dlp/__init__.py`) changed in T28, T29 and T32. `extension/dlp.js` says it follows the same rules, so the agent and the extension now disagree on the inputs below. The source of truth is the agent's code and its tests in `agent/tests/test_scan.py`; decisions A114, A115, A117, A119 in `agent/docs/DECISIONS.md` give the reasons.

Nothing changed for `api_key` and `email`, the checksums (`luhnOk`, `ibanOk`, `afmOk`, `amkaOk`) or the IBAN length table.

## 1. Before any pattern: full-width characters (T28, A114)

Map full-width digits and letters to ASCII one character for one character, so positions do not move: U+FF10–U+FF19 → `0`–`9`, U+FF21–U+FF3A → `A`–`Z`, U+FF41–U+FF5A → `a`–`z` (subtract `0xFEE0`). Not NFKC: it can change the length. This applies to every detector.

## 2. Separators inside numbers (T28, A114 narrowed by A117)

Positions stay raw: `text[start:end]` is the value as typed, separators included; the value is the same text without separators.

| Category | Allowed between two characters | Not allowed |
|---|---|---|
| Card | exactly one of: space, U+00A0, U+202F, `-`, U+2013 (en dash); these may be mixed (`4111 1111-1111 1111`). Or `.` only when **every** separator in that card is `.` (`4111.1111.1111.1111`) | tab; two separators in a row (`. `, two spaces); a line break |
| IBAN | one or two of: space, U+00A0, U+202F, tab, `-`, U+2013, `.`; also after the country code (`GR 16 …`) | a line break |
| ΑΦΜ | 9 digits, or 3-3-3 with the **same** separator twice (`123 456 783`, `123-456-783`, `123.456.783`) | mixed (`123 456-783`); any other grouping |
| ΑΜΚΑ | 11 digits, or 6-5 (`150385-00003`, `150385 00003`) | any other grouping |

Everywhere: zero-width characters U+200B, U+200C, U+200D, U+FEFF may sit inside a number and are dropped from the value.

Boundaries:
- A zero-width character next to a digit counts as part of the number: `123456783​000` is one longer number, not an ΑΦΜ.
- A grouped ΑΦΜ or ΑΜΚΑ is not matched when the same separator plus a digit continues on either side (`10.123.456.783`, an IP, `00 123 456 783`).

Regression cases the agent tests (26 of them, from the T28 review): a card at the end of a sentence followed by a number (`Paid with 4111 1111 1111 1111. 123 left.`), list numbering (`1. 4111 …`), a version prefix (`v2024.4111 …`), TSV columns (`1\t4111 1111 1111 1111\tPaid`). Each must give exactly one card, `4111111111111111`, and must not swallow the neighbouring number.

## 3. ΑΦΜ and ΑΜΚΑ need a context word (T29, A115; words extended in T32, A119)

A plain or grouped ΑΦΜ or ΑΜΚΑ candidate that passes its checksum counts only when:
1. it is not part of a decimal number: no digit followed by `.` or `,` right before it, and no `.` or `,` followed by a digit right after it (`37.123456783`, `123456783,50` are dropped; a sentence-ending `.` or `, ` is fine);
2. one of **its own** category's words appears within **40 characters before its start** or **20 characters after its end**, in the same text. The other category's word does not count.

Words, compared after folding (lowercase, Greek accents removed, final `ς` → `σ`, combining marks of Unicode category Mn dropped with an index map back to the text):

| ΑΦΜ | ΑΜΚΑ |
|---|---|
| `α.φ.μ.` (each dot optional) | `α.μ.κ.α.` (each dot optional) |
| `a.f.m.` (each dot optional) | `a.m.k.a.` (each dot optional) |
| `vat`, `tin` | `ssn` |
| `tax id`, `tax-id`, `tax number` | `social security` |
| `φορολογικ` + any ending | `κοινωνικης ασφαλισης`, `κοινωνικη ασφαλιση` |

A word is a whole word: no letter right before or after it (`SAFMODE`, `vatican`, `ssnx` do not count). A digit right after a word does end it, so `ΑΦΜ123456783` is found. Combining marks: `α` + U+0301 + `φμ` reads as `αφμ`; in JS, `ch.normalize("NFD")` per character plus `/\p{Mn}/u` to drop marks, keeping an index map so the 40/20 window and the whole-word check use positions in the original text.

Accepted cost (A115): a bare number with no word near it is not found (a column of ΑΦΜ in a pasted table far below its header). Measured by the T29 review: false alarms on 300 ordinary numbers 205 → 0.

Known leftovers, same in the agent: `vat1`, `α.φ.μ.foo`, `a.f.m.x` still count as words (B65).

## 4. Overlaps (T32, A119)

Same rule as before (a match wholly inside a longer kept match is dropped; partial overlaps both kept; `api_key` always kept). The agent now does it in one pass after sorting by start, then longer first, keeping the largest end seen so far: the old version was quadratic and took minutes on a body with 100,000 matches.
