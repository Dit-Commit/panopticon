"""Tier 2 DLP: names and phone numbers found by Presidio (T18, A80, A86).

Tier 1 (dlp/__init__.py) finds things with a fixed shape and a checksum: cards, IBANs,
AFM, AMKA, keys, emails. A person's name has no shape, so tier 2 asks Presidio, which
runs a spaCy language model (named-entity recognition) and its own phone recognizer.

Why it is built this way:
- Presidio and spaCy are heavy, optional dependencies (the `tier2` extra in
  pyproject.toml, A79). They are imported inside Tier2.__init__, so the agent still
  starts and runs tier 1 alone when they are missing (A80).
- The engine loads two models, which takes seconds, so it is built once per Tier2 and
  reused for every scan (A80: "loaded once at start").
- Greek text is also run through the Greek model, but only when the text has a Greek
  letter, so plain English pays for one model run, not two (A80).
- Each entity has its own cutoff (A86): Presidio gives a bare phone number 0.4.
- Nothing from the scanned text reaches a log line: a failure is logged by its
  exception class only, because a library's message can quote the text.
"""

import logging
import re
from typing import Any

from . import Match

log = logging.getLogger(__name__)

# Presidio entity type -> our dlp_category (A80; categories drafted in the contract, A84).
# LOCATION is deliberately not here: too noisy (A80).
ENTITIES = {"PERSON": "person_name", "PHONE_NUMBER": "phone"}

# Lowest Presidio score kept, per entity (A86, which replaces A80's single 0.6).
# PHONE_NUMBER 0.4: Presidio's score for a phone number without a context word,
# measured by Evgenii on Mon 16 Nov (A86). Sure for that version, unverified for others.
SCORE_MIN = {"PERSON": 0.6, "PHONE_NUMBER": 0.4}

# Proxy bodies longer than this skip tier 2 (A80). Applied by the caller (proxy, T22),
# not by scan(): /scan and /scan-file run tier 2 on all text (A80).
MAX_PROXY_TEXT = 64 * 1024

# Any Greek letter: Unicode blocks "Greek and Coptic" U+0370-U+03FF and
# "Greek Extended" U+1F00-U+1FFF (accented polytonic letters).
# Source: the T18 card; block ranges from the Unicode charts. Sure.
GREEK = re.compile("[Ͱ-Ͽἀ-῿]")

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

    nlp_engine = NlpEngineProvider(nlp_configuration=NLP_CONFIG).create_engine()
    # supported_languages must list both languages, or analyze(language="el") raises.
    # AnalyzerEngine then builds its default recognizers for those languages
    # (presidio-analyzer 2.2.366, analyzer_engine.py, read in this venv).
    return AnalyzerEngine(nlp_engine=nlp_engine, supported_languages=["en", "el"])


def _drop_overlaps(results: list[tuple[str, int, int, float]]) -> list[tuple[str, int, int, float]]:
    """Where results overlap, keep the higher score, then the longer span (T18 card).

    Best first: higher score, then longer, then earlier. A result is kept when it
    overlaps nothing already kept. The kept ones are returned sorted by start.
    """
    best_first = sorted(results, key=lambda r: (-r[3], -(r[2] - r[1]), r[1]))
    kept: list[tuple[str, int, int, float]] = []
    for r in best_first:
        # Two spans [a, b) and [c, d) overlap when a < d and c < b
        if all(not (r[1] < k[2] and k[1] < r[2]) for k in kept):
            kept.append(r)
    return sorted(kept, key=lambda r: r[1])


class Tier2:
    """One loaded Presidio engine. Build once, call scan() many times."""

    def __init__(self, analyzer: Any = None) -> None:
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
        """Names and phone numbers in text, sorted by start. Not ready or any error -> []."""
        if not self.ready:
            return []
        try:
            # English always; Greek too when the text has a Greek letter (A80)
            languages = ["en", "el"] if GREEK.search(text) else ["en"]
            found: list[tuple[str, int, int, float]] = []
            for lang in languages:
                for r in self._analyzer.analyze(text=text, language=lang, entities=list(ENTITIES)):
                    # Presidio may still return other entities (a fake does): skip them
                    if r.entity_type not in ENTITIES:
                        continue
                    if r.score < SCORE_MIN[r.entity_type]:
                        continue
                    found.append((r.entity_type, r.start, r.end, r.score))
            # Overlaps also catch the same name found by both the en and the el run
            kept = _drop_overlaps(found)
            return [Match(ENTITIES[e], text[s:end], s, end) for e, s, end, _ in kept]
        except Exception as exc:
            # Never raise to the caller; class name only (the message may quote the text)
            log.warning("tier 2 scan failed (%s); tier 1 result stands", type(exc).__name__)
            return []
