"""Codenames: the policy's `keywords` (project names, big clients) found in the text (T55).

A keyword matches as a whole word, with case and Greek accents ignored, and a hit is a
Match in category "codename" (contract: policy.schema.json "keywords",
common.schema.json dlp_category). A multi-word keyword ("Project Atlas") matches with
any run of whitespace between its words.

Why built this way: the text and the keywords go through the same _fold() the AFM /
AMKA context words use (lowercase, no accents, final sigma as "σ"), so "αθηνα" finds
"Αθηνά" and "ATLAS" finds "Atlas". _fold also says where each folded character came
from, so Match.start/end are positions in the text as given, and masking, redaction and
the hash need no change (A13).
"""

import re
from bisect import bisect_right
from functools import lru_cache

# Imported from the package, which imports this module only inside scan(): by then
# dlp/__init__.py has finished loading, so there is no import cycle.
from . import Match, _fold, _is_combining_mark, _to_ascii
from ..unredact import PLACEHOLDER

CATEGORY = "codename"


@lru_cache(maxsize=8)
def _pattern(keywords: tuple[str, ...]) -> tuple[re.Pattern[str] | None, dict[str, str]]:
    """One regex for all the keywords, plus folded match -> keyword as the policy wrote it.

    Cached: the policy's list is the same on every request, so it is compiled once.
    Each keyword is folded like the text, split on whitespace, its words escaped
    (a keyword is plain text, never a regex) and joined by \\s+. Longest first, so
    "project atlas" wins over "project" at the same place. Whole word: no word
    character (\\w: a letter of any script, a digit or "_") right before or after,
    so "Atlassian" and "Atlas2" do not count. Source: T55 card row 1. Sure (decided).
    """
    canonical: dict[str, str] = {}
    alternatives: dict[str, str] = {}
    for keyword in keywords:
        words = _fold(keyword)[0].split()
        if not words:
            continue
        folded = " ".join(words)
        canonical.setdefault(folded, keyword.strip())
        alternatives[folded] = r"\s+".join(re.escape(word) for word in words)
    if not alternatives:
        return None, canonical
    ordered = sorted(alternatives, key=len, reverse=True)
    body = "|".join(alternatives[folded] for folded in ordered)
    return re.compile(rf"(?<!\w)(?:{body})(?!\w)"), canonical


def keyword_matches(text: str, keywords: list[str] | None) -> list[Match]:
    """Every whole-word hit of a keyword in `text`, as a codename Match.

    Match.value is the keyword as the policy lists it, so the same codename typed in
    any case or with or without accents gives the same value (like email, A24).
    `keywords` missing or None: no codenames (policy.schema.json "keywords")."""
    if not keywords:
        return []
    pattern, canonical = _pattern(tuple(keywords))
    if pattern is None:
        return []
    folded, origin = _fold(text)
    # A codename named "REDACTED" or "CODENAME" would otherwise be found inside the
    # proxy's own placeholders ("[REDACTED:email_1]") when it scans the rewritten body
    # again, so a hit that overlaps a placeholder is skipped (T74 Q3, B102 (3)).
    holders = [(p.start(), p.end()) for p in PLACEHOLDER.finditer(text)]
    holder_ends = [end for _, end in holders]
    found: list[Match] = []
    for hit in pattern.finditer(folded):
        start = origin[hit.start()]
        end = origin[hit.end() - 1] + 1
        # _fold leaves out accents typed as their own character ("α" + U+0301); one
        # right after the last letter belongs to the word, so it is masked too
        while end < len(text) and _is_combining_mark(text[end]):
            end += 1
        # placeholders never overlap each other, so the first one ending after
        # `start` is the only one that can overlap [start, end)
        i = bisect_right(holder_ends, start)
        if i < len(holders) and holders[i][0] < end:
            continue
        value = canonical[" ".join(hit.group().split())]
        found.append(Match(category=CATEGORY, value=value, start=start, end=end))
    return found


def piece_keyword_matches(pieces: list[str], keywords: list[str] | None) -> list[Match]:
    """keyword_matches() over each piece on its own, with start/end moved to positions
    in "\n".join(pieces) (T55 fix round).

    The proxy joins a body's fields with "\n" (proxy_addon.scan_pieces), and the \\s+
    between a keyword's words would match that joiner: "Project" in one JSON field and
    "Atlas" in the next would be a false "Project Atlas", which redact_body then could
    not find in the body. Per piece, a codename never spans two fields. Each piece gets
    the full-width mapping scan() applies (A114), which keeps its length.
    """
    if not keywords:
        return []
    found: list[Match] = []
    start = 0  # where the piece starts in the joined text
    for piece in pieces:
        for m in keyword_matches(_to_ascii(piece), keywords):
            found.append(Match(m.category, m.value, m.start + start, m.end + start))
        start += len(piece) + 1
    return found
