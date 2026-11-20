"""Tier 3 DLP: project names, codenames, company names and passwords found from context (T73).

Tier 1 (dlp/__init__.py) finds values with a fixed shape and a checksum, and the
codenames an admin typed into the policy (T55). Tier 2 (tier2.py, Presidio) finds
names, phones and addresses. Neither finds a company secret that has no shape and was
not listed beforehand: "Project Bluefin", the codename "Nightjar", "Ωκεανός", the
companies on a customer list, a password inside a sentence. Tier 3 asks GLiNER, a
small multilingual model that marks the words of a text matching a label given in
plain words ("project name"), so it can point at the secret word itself and redact
and unredact (T72) work on it.

Why it is built this way (T73 card):
- Same shape as Tier2: built once at start (loading the model takes ~10 s), a `ready`
  flag, scan(text) -> list[Match], and any error gives [] with only the exception's
  class name logged (a library's message can quote the text). The `gliner` package is
  the optional `tier3` extra (pyproject.toml, as tier 2 is under A79); it is imported
  inside _load_model, so the agent starts without it and tiers 1 and 2 run alone.
- The labels and their categories are constants here, not policy fields: the server
  refuses new policy fields (card row 2). "person" is never asked for: in the spike it
  marked "colleague" and "beginner", and Presidio already finds names.
- GLiNER reads at most MAX_WORDS words at a time and cuts off the rest, so longer text
  is scanned in chunks and each chunk's positions are moved back into the full text.
- Speed (T73 fix round, T76): only the first HEAD_CHARS and the last TAIL_CHARS
  characters of the text given to scan() are read (the proxy's pieces and the local
  scan API alike; the whole text when it is no longer than the two together), and no
  chunk is longer than WINDOW_CHARS, so one long unbroken word can't stall the model.
  The head is read too because a pasted secret often opens a long prompt (T76 card).
- Our own placeholders ("[REDACTED:api_key_1]", "[CODENAME_2]", T72) are never a
  match: on the re-scan after redaction the model tags them from the words around
  them ("My password is [REDACTED:api_key_1]"), which would fail the redaction.
- The model runs on this machine (CPU). Nothing found is logged, only counts by the
  callers; the gliner and transformers loggers are held at WARNING, so no text can
  reach a log line through them (card row 9).
"""

import logging
import re
from typing import Any

from . import Match
from ..unredact import PLACEHOLDER

log = logging.getLogger(__name__)

# The model (card row 1): Apache 2.0, multilingual, 1.16 GB. Greek is not in its model
# card's language tags, but it found Ωκεανός and Alpha Logistics in the spike (Thu 19
# Nov) and in the T73 check (Fri 20 Nov). Pinned to one revision so an update upstream
# can't change what is found: commit 1fcf13e8 "better version", 2024-04-20 16:16 UTC,
# the repo's latest commit when read through the Hugging Face API on Fri 20 Nov 2026.
# Sure (read from the API; loaded and tested with it in the worktree venv, gliner 0.2.30).
MODEL_ID = "urchade/gliner_multi_pii-v1"
MODEL_REVISION = "1fcf13e85f4eef5394e1fcd406cf2ca9ea82351d"

# GLiNER label -> our dlp_category (card row 2). A password is a credential, so it goes
# to api_key, a category every policy already knows; the other three are codenames
# (the codename token and its "[CODENAME_<n>]" placeholder, A145, T72).
LABELS = {
    "project name": "codename",
    "internal codename": "codename",
    "company name": "codename",
    "password": "api_key",
}

# Lowest score kept (card row 2): in the spike 0.7 found the secret word in 9 of 12
# secret prompts and nothing in the 12 ordinary ones. Sure for those 24 prompts only.
SCORE_MIN = 0.7

# Words GLiNER reads in one go: max_len 384 in this model's gliner_config.json
# (model.config.max_len, read after loading it; sure). A longer text is truncated by
# GLiNER with a warning, so the rest would never be scanned.
MAX_WORDS = 384

# How GLiNER counts words: its WhitespaceTokenSplitter pattern, copied from
# gliner/data_processing/tokenizer.py (gliner 0.2.30, read in the worktree venv; sure).
# A punctuation mark counts as a word of its own, so counting the same way keeps each
# chunk within MAX_WORDS of GLiNER's own words.
WORD = re.compile(r"\w+(?:[-_]\w+)*|\S")

# Characters tier 3 reads (T73 fix round, Evgenii's choice (a) of the coder's Q1; split
# into head and tail by T76 card row 4): the first 1,000 and the last 1,000 of the text,
# 2,000 in all, and no chunk longer than 2,000. The T73 budget is 150 ms for 2,000
# characters; the real model took ~240 ms idle for that (review, Fri 20 Nov), and the
# 8 KB proxy tail took about 2 s. Same total as before T76, so the same cost.
# Trade-off: a secret in the middle of a long text is not read by tier 3 (tiers 1 and 2
# still read it).
HEAD_CHARS = 1000
TAIL_CHARS = 1000
WINDOW_CHARS = HEAD_CHARS + TAIL_CHARS

# Loggers held at WARNING (card row 9). Names checked by listing
# logging.root.manager.loggerDict after loading the model (gliner 0.2.30,
# transformers 5.22.2; sure). Children ("gliner.model") inherit the level.
QUIET_LOGGERS = ("gliner", "transformers")


def _load_model() -> Any:
    """The real GLiNER model, pinned (MODEL_REVISION), on the CPU. Raises if `gliner`
    is missing or the model can't be loaded (no download possible, a broken cache)."""
    # Imported here, not at the top, so the agent runs without the tier3 extra.
    from gliner import GLiNER

    # from_pretrained(model_id, revision=..., map_location="cpu" by default):
    # gliner/model.py 0.2.30, read in the worktree venv. Sure.
    return GLiNER.from_pretrained(MODEL_ID, revision=MODEL_REVISION)


def _chunks(text: str) -> list[tuple[int, str]]:
    """Cut text into (offset, piece) pairs of at most MAX_WORDS of GLiNER's words and
    at most WINDOW_CHARS characters.

    Each piece runs from the start of its first word to the start of the next piece's
    first word (the first piece from 0, the last to the end), so offset + a position in
    the piece is the position in text. A piece longer than WINDOW_CHARS (one long word
    with no space: base64, minified code) is then cut every WINDOW_CHARS characters, even
    inside a word: GLiNER's tokenizer has no length limit of its own (review finding 4).
    A text with no word at all gives no piece.
    Known limit, as tier 2's chunks: a name cut by a chunk boundary is seen as two halves.
    """
    starts = [m.start() for m in WORD.finditer(text)]
    if not starts:
        return []
    cuts = [0] + starts[MAX_WORDS::MAX_WORDS] + [len(text)]
    return [(at, text[at:min(at + WINDOW_CHARS, cuts[i + 1])])
            for i in range(len(cuts) - 1)
            for at in range(cuts[i], cuts[i + 1], WINDOW_CHARS)]


def _windows(text: str) -> list[tuple[int, str]]:
    """The parts of text tier 3 reads, as (offset, part) pairs (T76 card row 4): the
    whole text when it is at most WINDOW_CHARS long, else the first HEAD_CHARS and the
    last TAIL_CHARS. The two parts are chunked separately, so no chunk joins the end of
    the head to the start of the tail (words that were never next to each other)."""
    if len(text) <= WINDOW_CHARS:
        return [(0, text)]
    tail = len(text) - TAIL_CHARS
    return [(0, text[:HEAD_CHARS]), (tail, text[tail:])]


def outside(matches: list[Match], others: list[Match]) -> list[Match]:
    """The tier-3 matches that share no character with any of `others` (card row 4).

    Tier 3 is the least precise tier, so a tier-1 or tier-2 match on the same
    characters wins, even when they overlap only in part: an email the model also
    called a company stays one email. [a, b) and [c, d) share a character when
    a < d and c < b.
    A confidential_doc match (T56) is not counted: it covers a whole copied passage
    and is about the document, not a value, so a project name or password inside the
    passage is still found (review finding 2; drop_overlaps treats it the same way).
    """
    return [m for m in matches
            if not any(o.category != "confidential_doc"
                       and o.start < m.end and m.start < o.end for o in others)]


def _quiet_loggers() -> None:
    """QUIET_LOGGERS to WARNING. A level already stricter is left alone; NOTSET (0)
    counts as lower, as in Tier2."""
    for name in QUIET_LOGGERS:
        quiet = logging.getLogger(name)
        if quiet.level < logging.WARNING:
            quiet.setLevel(logging.WARNING)


class Tier3:
    """One loaded GLiNER model. Build once, call scan() many times."""

    def __init__(self, model: Any = None) -> None:
        # Before loading, so loading the model logs under the same rule, and again
        # after (below): the first import of transformers sets its own level from
        # TRANSFORMERS_VERBOSITY, over ours (review finding 3).
        _quiet_loggers()

        # model is anything with GLiNER's predict_entities(text, labels, threshold=...);
        # tests pass a fake. None loads the real one.
        self.ready: bool = False
        self._model: Any = None
        try:
            self._model = model if model is not None else _load_model()
        except Exception as exc:
            # Logged once, here; class name only (the message could hold a path or text).
            log.warning("tier 3 unavailable (%s); tiers 1 and 2 run without it",
                        type(exc).__name__)
            return
        finally:
            _quiet_loggers()
        self.ready = True
        # The start-up line saying tier 3 runs (as A113's for tier 2); no text in it
        log.info("tier 3 ready")

    def scan(self, text: str) -> list[Match]:
        """Project names, codenames, company names and passwords in the first
        HEAD_CHARS and the last TAIL_CHARS characters of text (_windows), offsets in the
        full text, sorted by start. A match that
        shares a character with one of our placeholders is dropped. Not ready or any
        error -> []."""
        if not self.ready:
            return []
        try:
            # Placeholders found in the full text, so one cut by a window edge still counts
            placeholders = [(p.start(), p.end()) for p in PLACEHOLDER.finditer(text)]
            found: list[Match] = []
            chunks = [(window_at + at, chunk)
                      for window_at, window in _windows(text)
                      for at, chunk in _chunks(window)]
            for offset, chunk in chunks:
                for entity in self._model.predict_entities(chunk, list(LABELS),
                                                           threshold=SCORE_MIN):
                    category = LABELS.get(entity.get("label"))
                    # A label we did not ask for (a fake can return one): skipped
                    if category is None:
                        continue
                    # Checked here too, not only through threshold=: the cutoff is ours
                    if entity["score"] < SCORE_MIN:
                        continue
                    start, end = entity["start"], entity["end"]
                    # Impossible positions are dropped rather than trusted, as in tier 2
                    if not (isinstance(start, int) and isinstance(end, int)
                            and 0 <= start < end <= len(chunk)):
                        continue
                    # The value is read from the text itself, not the model's "text"
                    start, end = offset + start, offset + end
                    # Our own placeholder, tagged from its context on a re-scan
                    if any(p_start < end and start < p_end
                           for p_start, p_end in placeholders):
                        continue
                    found.append(Match(category, text[start:end], start, end))
            found.sort(key=lambda m: (m.start, -(m.end - m.start)))
            return found
        except Exception as exc:
            # Never raise to the caller; class name only (the message may quote the text)
            log.warning("tier 3 scan failed (%s); tier 1 and 2 results stand",
                        type(exc).__name__)
            return []
