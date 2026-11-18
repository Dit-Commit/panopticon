"""Tier 2 DLP: names, phone numbers and addresses found by Presidio (T18, A80, A86, A87, T57).

Tier 1 (dlp/__init__.py) finds things with a fixed shape and a checksum: cards, IBANs,
AFM, AMKA, keys, emails. A person's name has no shape, so tier 2 asks Presidio, which
runs a spaCy language model (named-entity recognition) and its own phone recognizer.

Why it is built this way:
- Presidio and spaCy are heavy, optional dependencies (the `tier2` extra in
  pyproject.toml, A79). They are imported inside Tier2.__init__, so the agent still
  starts and runs tier 1 alone when they are missing (A80).
- The engine loads two models, which takes seconds, so it is built once per Tier2 and
  reused for every scan (A80: "loaded once at start").
- The Greek model runs only when the text has a Greek letter, so plain English pays
  for one model run, not two (A80). The English model runs only when under half the
  letters are Greek (A87 (3)): on Greek text it called "Τηλέφωνο" a person (T18 review).
- Each entity has its own cutoff (A86): Presidio gives a bare phone number 0.4.
- Nothing from the scanned text reaches a log line: a failure is logged by its
  exception class only, because a library's message can quote the text. Presidio's
  own logger is held at WARNING, because at DEBUG it prints the words around a match
  (A87 (4), T18 review).

Fix round (A87, from the T18 review):
- A PHONE_NUMBER result counts only when it looks like a phone (_looks_like_phone):
  timestamps and IDs in JSON bodies were reported as phones.
- Phone regions are GR, GB and US, for both languages (_build_analyzer).
- Text over MAX_CHUNK characters is cut into chunks (_chunks): above spaCy's limit
  Presidio returned nothing for a 1.2 M character text.
- Results with impossible positions are dropped; partly overlapping results are both
  kept (as tier 1, A27); nested or identical spans keep the higher score.

T61 (B58): a PERSON result that is a Greek label word (NOT_A_PERSON, e.g. "Τηλέφωνο")
is dropped. Keeping the English model off mostly-Greek text (A87 (3)) did not stop it:
the small Greek model can call such a word a person too.

T57: a LOCATION result counts as an `address` only with a street pattern next to it
(STREET_BEFORE_NUMBER, NUMBER_BEFORE_STREET or POSTCODE within ADDRESS_WINDOW); a bare
city ("I live in Athens") is dropped, which was A80's reason to leave LOCATION out. The
match is widened over those patterns (_address_span), so the street and postcode are
masked with the city, not only the word Presidio tagged.
"""

import logging
import re
import unicodedata
from typing import Any

from . import Match

log = logging.getLogger(__name__)

# Presidio entity type -> our dlp_category (A80; categories drafted in the contract, A84).
# LOCATION alone is too noisy (A80); T57 keeps it only next to a street pattern
# (_address_span). "address" is in the contract's dlp_category since Wed 18 Nov.
ENTITIES = {"PERSON": "person_name", "PHONE_NUMBER": "phone", "LOCATION": "address"}

# Lowest Presidio score kept, per entity (A86, which replaces A80's single 0.6).
# PHONE_NUMBER 0.4: Presidio's score for a phone number without a context word,
# measured by Evgenii on Mon 16 Nov (A86). Sure for that version, unverified for others.
# LOCATION 0.6: A80's original single cutoff; the T57 card sets none. Presidio gave
# "Αθήνα" and "Athens" 0.85 (T57 tests report, this venv). Unverified as the right value.
SCORE_MIN = {"PERSON": 0.6, "PHONE_NUMBER": 0.4, "LOCATION": 0.6}

# Longest text handed to Presidio in one call (A87 (2)). spaCy refuses a text longer
# than nlp.max_length, 1,000,000 characters by default (spaCy docs, Language.max_length;
# sure), so a longer one gave no result at all (T18 review). 500 KB, counted in
# characters as spaCy counts, keeps each chunk well under that limit.
MAX_CHUNK = 500 * 1024

# Proxy bodies longer than this skip tier 2 (A80). Applied by the caller (proxy, T22),
# not by scan(): /scan and /scan-file run tier 2 on all text (A80).
MAX_PROXY_TEXT = 64 * 1024

# Any Greek letter: Unicode blocks "Greek and Coptic" U+0370-U+03FF and
# "Greek Extended" U+1F00-U+1FFF (accented polytonic letters).
# Source: the T18 card; block ranges from the Unicode charts. Sure.
GREEK = re.compile("[Ͱ-Ͽἀ-῿]")

# One letter, for the "mostly Greek" count (A87 (3)): any Unicode letter, so not a
# digit, "_", space or punctuation ("[^\W\d_]" is the usual Python idiom; sure).
LETTER = re.compile(r"[^\W\d_]")

# Greek label words that a form or a signature puts before a value and that a small
# model can call a PERSON (T61, B58). Written lowercase without accents, final sigma as
# "σ", and compared with the result folded the same way (_fold_word), so "Τηλέφωνο",
# "ΤΗΛΕΦΩΝΟ" and "τηλέφωνο" all match. A result is dropped only when it is exactly one
# of these words, so a real name next to the word is still reported.
# Source: "τηλεφωνο" seen as a PERSON in the T18 review (sure for that model version);
# the other words are label words of the same kind, our choice; whether the model tags
# them is unverified.
NOT_A_PERSON = frozenset({
    "τηλεφωνο", "τηλ", "κινητο", "διευθυνση", "ονομα", "επωνυμο",
})


def _fold_word(word: str) -> str:
    """The word lowercase, without accents, final sigma as "σ", as NOT_A_PERSON is
    written: NFD splits an accented letter into the letter and its marks (category
    Mn), which are left out. Source: Python unicodedata docs. Sure."""
    letters = unicodedata.normalize("NFD", word.strip().lower())
    return "".join(c for c in letters if unicodedata.category(c) != "Mn").replace("ς", "σ")


# Phone-number filter (A87 (1)). Presidio's phone recognizer (python-phonenumbers) also
# accepts a bare run of digits, which in a JSON body is usually a timestamp or an ID
# (T18 review). A result counts only with one of these signs that a person wrote it.
# PHONE_SEPARATORS: a space, dash, dot or bracket in the number (A87).
PHONE_SEPARATORS = set(" -.()[]")
# Phone words from A87, matched in any case. "\b" in front, so "hotel" is not "tel".
# No "\b" after, so inflected forms and capitals written without their accent still
# match: "calls", "phones", "τηλεφώνου", and "ΤΗΛΕΦΩΝΟ" (through "τηλ"; IGNORECASE
# does not drop accents, so "τηλέφωνο" alone would miss it). The cost: words that
# merely start the same ("telling", "τηλεόραση") also count; the number must still
# have passed Presidio's phone check, so this only loosens the filter, never adds a
# result. Longer words first, so the match ends where the whole word ends.
# Behaviour checked by hand in this venv (Python 3 re is Unicode-aware); sure.
PHONE_WORDS = re.compile(r"\b(?:τηλέφωνο|τηλ|κινητό|telephone|tel|phone|call)", re.IGNORECASE)
# The phone word must end at most this many characters before the number (A87).
PHONE_WORD_WINDOW = 20
# Longest word in PHONE_WORDS ("telephone", 9): how far before the window to start
# looking, so a word that ends inside the window is found whole.
_LONGEST_PHONE_WORD = 9

# Address patterns (T57 card): a LOCATION counts only with one of these next to it.
# Street words from the card: οδός / οδ. / Λεωφ. (Λεωφόρος) / street / St. / Ave, plus
# the spelled-out "avenue". IGNORECASE does not drop accents, so "ΟΔΟΣ" without its
# accent misses "οδός" (as PHONE_WORDS); "\b" in front, so "first" is not "st".
_STREET_WORD = r"\b(?:οδός|οδ\.|λεωφόρος|λεωφ\.|street|st\.|avenue|ave\b\.?)"
# Greek order: the word, the street name, then the number ("Λεωφ. Κηφισίας 12").
# The name is 1-40 characters without a digit, comma or line break (our choice).
STREET_BEFORE_NUMBER = re.compile(_STREET_WORD + r"[^\d,\n]{1,40}?\d{1,4}\b", re.IGNORECASE)
# English order: the number, the street name, then the word ("221 Baker Street").
NUMBER_BEFORE_STREET = re.compile(r"\b\d{1,4}[a-zA-Z]?\s[^\d,\n]{1,40}?" + _STREET_WORD, re.IGNORECASE)
# A 5-digit postcode: Greek postcodes are 5 digits (ΕΛΤΑ, written "11526" or "115 26";
# only the first form, as the card says). Sure for the format.
POSTCODE = re.compile(r"(?<!\d)\d{5}(?!\d)")
ADDRESS_PATTERNS = (STREET_BEFORE_NUMBER, NUMBER_BEFORE_STREET, POSTCODE)
# A pattern counts as "next to" the address when at most this many characters lie
# between them (our choice, as PHONE_WORD_WINDOW). Unverified as the best value.
ADDRESS_WINDOW = 20


def _address_span(text: str, start: int, end: int) -> tuple[int, int] | None:
    """The address around the LOCATION text[start:end], or None when no street pattern
    is next to it (T57). The span grows over each pattern within ADDRESS_WINDOW of it,
    until none is left, so "Οδός Ερμού 5, 10563 Αθήνα" is covered whole."""
    lo = max(0, start - 200)
    hi = min(len(text), end + 200)
    # Pattern hits in a stretch of 200 characters each side only (our choice: room for
    # a few patterns at ADDRESS_WINDOW apart), so a long text costs no more
    spans = [(m.start(), m.end()) for p in ADDRESS_PATTERNS for m in p.finditer(text, lo, hi)]
    s, e = start, end
    grown = True
    while grown:
        grown = False
        for a, b in spans:
            # Next to [s, e): ends at most ADDRESS_WINDOW before it or starts at most
            # ADDRESS_WINDOW after it (overlapping counts too), and not yet inside it
            near = a - ADDRESS_WINDOW <= e and s <= b + ADDRESS_WINDOW
            if near and (a < s or b > e):
                s, e = min(s, a), max(e, b)
                grown = True
    return (s, e) if (s, e) != (start, end) else None


# Regions python-phonenumbers reads a number without "+" for (A87): Greece, UK, US.
# Presidio's default list (US, GB, DE, FR, IL, IN, CA, BR; phone_recognizer.py in
# presidio-analyzer 2.2.366, read in this venv) has no GR, so "210 1234567" was missed.
PHONE_REGIONS = ("GR", "GB", "US")

# spaCy models per language (A79, A80). "_sm" = small: fast start, little memory.
# The NlpEngineProvider config shape ({"nlp_engine_name", "models": [{"lang_code",
# "model_name"}]}) is from presidio-analyzer 2.2.366's documentation and was checked by
# running it in this venv (test_real_* tests).
NLP_CONFIG = {
    "nlp_engine_name": "spacy",
    "models": [
        {"lang_code": "en", "model_name": "en_core_web_sm"},
        {"lang_code": "el", "model_name": "el_core_news_sm"},
    ],
}


def _build_analyzer() -> Any:
    """Build the real Presidio engine. Raises if Presidio, spaCy or a model is missing."""
    # Imported here, not at the top, so the agent runs without the tier2 extra (A80).
    from presidio_analyzer import AnalyzerEngine
    from presidio_analyzer.nlp_engine import NlpEngineProvider
    from presidio_analyzer.predefined_recognizers import PhoneRecognizer

    nlp_engine = NlpEngineProvider(nlp_configuration=NLP_CONFIG).create_engine()
    # supported_languages must list both languages, or analyze(language="el") raises.
    # AnalyzerEngine then builds its default recognizers for those languages
    # (presidio-analyzer 2.2.366, analyzer_engine.py, read in this venv).
    analyzer = AnalyzerEngine(nlp_engine=nlp_engine, supported_languages=["en", "el"])
    # Swap the default phone recognizers (one per language, named "PhoneRecognizer",
    # checked by listing analyzer.registry.recognizers in this venv) for ones that know
    # Greek numbers (A87 (1)). remove_recognizer(name) with no language removes both.
    analyzer.registry.remove_recognizer("PhoneRecognizer")
    for lang in ("en", "el"):
        analyzer.registry.add_recognizer(
            PhoneRecognizer(supported_language=lang, supported_regions=PHONE_REGIONS)
        )
    return analyzer


def _chunks(text: str) -> list[tuple[int, str]]:
    """Cut text into (offset, piece) pairs of at most MAX_CHUNK characters (A87 (2)).

    Each cut goes just after the last line break in the window, else just after the
    last space, so a word is not split; a window with neither is cut at MAX_CHUNK.
    Known limit: a name or number that spans a cut is seen as two halves.
    """
    pieces: list[tuple[int, str]] = []
    start = 0
    while len(text) - start > MAX_CHUNK:
        window_end = start + MAX_CHUNK
        cut = text.rfind("\n", start, window_end)
        if cut == -1:
            cut = text.rfind(" ", start, window_end)
        # +1 keeps the line break or space in this piece; the next piece starts after it
        end = cut + 1 if cut != -1 else window_end
        pieces.append((start, text[start:end]))
        start = end
    pieces.append((start, text[start:]))
    return pieces


def _languages(text: str) -> list[str]:
    """Which spaCy models to run on this text (A80, A87 (3))."""
    letters = LETTER.findall(text)
    greek_letters = sum(1 for c in letters if GREEK.match(c))
    languages = []
    # English when under half the letters are Greek, or when there are no letters at
    # all (a bare phone number still needs one run of the phone recognizer).
    if not letters or greek_letters * 2 < len(letters):
        languages.append("en")
    # Greek whenever the text has a Greek character (A80, unchanged)
    if GREEK.search(text):
        languages.append("el")
    return languages


def _looks_like_phone(text: str, start: int, end: int) -> bool:
    """True when the PHONE_NUMBER result text[start:end] looks written as a phone (A87 (1))."""
    number = text[start:end]
    # International prefix: "+30 ..." or "0030 ..."
    if number.startswith("+") or number.startswith("00"):
        return True
    # Grouped by a space, dash, dot or bracket: "210-654-3210", "(210) 6543210"
    if any(c in PHONE_SEPARATORS for c in number):
        return True
    # A phone word ending at most PHONE_WORD_WINDOW characters before the number:
    # "tel 2106543210", "τηλ. 2106543210". Look only in the stretch just before it.
    look_from = max(0, start - PHONE_WORD_WINDOW - _LONGEST_PHONE_WORD)
    for word in PHONE_WORDS.finditer(text, look_from, start):
        if start - word.end() <= PHONE_WORD_WINDOW:
            return True
    # A bare run of digits: a timestamp or an ID far more often than a phone
    return False


def _drop_overlaps(results: list[tuple[str, int, int, float]]) -> list[tuple[str, int, int, float]]:
    """Where one result lies inside another, keep the higher score, then the longer.

    Nested or identical spans: the higher score wins, then the longer span (T18 card;
    A87 (6) for identical spans, which also removes the same name found by both the en
    and the el run). Partly overlapping results are both kept (A87 (6), as tier 1's
    A27), so the event builder masks both. Returned sorted by start, then longer first.
    """
    best_first = sorted(results, key=lambda r: (-r[3], -(r[2] - r[1]), r[1]))
    kept: list[tuple[str, int, int, float]] = []
    for r in best_first:
        # [a, b) lies inside [c, d) when c <= a and b <= d; check both ways round,
        # because the lower-scored one may be the outer or the inner span
        nested = any(
            (k[1] <= r[1] and r[2] <= k[2]) or (r[1] <= k[1] and k[2] <= r[2]) for k in kept
        )
        if not nested:
            kept.append(r)
    return sorted(kept, key=lambda r: (r[1], -(r[2] - r[1])))


class Tier2:
    """One loaded Presidio engine. Build once, call scan() many times."""

    def __init__(self, analyzer: Any = None) -> None:
        # Presidio logs under "presidio-analyzer" (40 getLogger calls in 2.2.366, checked
        # in this venv); at DEBUG it prints the words around a match (T18 review). Raise
        # it to WARNING unless someone set it stricter; NOTSET (0) counts as lower, since
        # it would inherit the root level (A87 (4)). Done first, so building the engine
        # logs under the same rule. Presidio's other logger, "decision_process", only
        # writes when AnalyzerEngine gets log_decision_process=True, which we never pass.
        presidio_log = logging.getLogger("presidio-analyzer")
        if presidio_log.level < logging.WARNING:
            presidio_log.setLevel(logging.WARNING)

        # analyzer is anything with Presidio's analyze(text, language, entities=...);
        # tests pass a fake. None builds the real engine.
        self.ready: bool = False
        self._analyzer: Any = None
        try:
            self._analyzer = analyzer if analyzer is not None else _build_analyzer()
        except Exception as exc:
            # Class name only: the message could hold a path or text (AGENTS.md privacy).
            log.warning("tier 2 unavailable (%s); tier 1 runs alone", type(exc).__name__)
            return
        self.ready = True

    def scan(self, text: str) -> list[Match]:
        """Names, phone numbers and addresses in text, sorted by start. Not ready or any error -> []."""
        if not self.ready:
            return []
        try:
            found: list[tuple[str, int, int, float]] = []
            # Each chunk is analysed on its own; offset turns its positions into
            # positions in the full text (A87 (2))
            for offset, chunk in _chunks(text):
                for lang in _languages(chunk):
                    for r in self._analyzer.analyze(
                        text=chunk, language=lang, entities=list(ENTITIES)
                    ):
                        # Presidio may still return other entities (a fake does): skip them
                        if r.entity_type not in ENTITIES:
                            continue
                        if r.score < SCORE_MIN[r.entity_type]:
                            continue
                        # Impossible positions (negative, empty or past the end) are
                        # dropped rather than trusted (A87 (5))
                        if not (0 <= r.start < r.end <= len(chunk)):
                            continue
                        start, end = offset + r.start, offset + r.end
                        # A Greek label word, not a name (T61, B58)
                        if r.entity_type == "PERSON" and _fold_word(
                            text[start:end]
                        ) in NOT_A_PERSON:
                            continue
                        # Checked on the full text, so a phone word just before the
                        # chunk boundary still counts
                        if r.entity_type == "PHONE_NUMBER" and not _looks_like_phone(
                            text, start, end
                        ):
                            continue
                        # A place counts only as part of a street address (T57)
                        if r.entity_type == "LOCATION":
                            span = _address_span(text, start, end)
                            if span is None:
                                continue
                            start, end = span
                        found.append((r.entity_type, start, end, r.score))
            kept = _drop_overlaps(found)
            return [Match(ENTITIES[e], text[s:end], s, end) for e, s, end, _ in kept]
        except Exception as exc:
            # Never raise to the caller; class name only (the message may quote the text)
            log.warning("tier 2 scan failed (%s); tier 1 result stands", type(exc).__name__)
            return []
