"""Builds contract-shaped events (contract/schemas/agent-event.schema.json).

Why it is built this way:
- One function per event type (A11). Each takes only what its type needs, so a
  dlp_match without a hash, or an ai_access with a snippet, can't be built by mistake.
- All functions are pure, like policy.decide(). The only exceptions are the default
  event_id (a new uuid4) and the default occurred_at (now, in UTC); both can be
  passed in, so tests use fixed values (A12).
- DLP hands over Match(category, value, start, end) records and the text (A13).
  This module turns them into the three things the server may see: counts per
  category, a masked snippet and a keyed hash. DLP never needs the hash_key.
- Raw content never leaves the machine (AGENTS.md, "Data and privacy"). The text and
  Match.value are used here only in memory, to mask and to hash. Nothing in this
  module logs, and no error message contains them.
"""

import hashlib
import hmac
import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING

from .dlp import KNOWN_KEY_PREFIXES, Match

if TYPE_CHECKING:
    # Only for the type hint: events.py doesn't need psutil (which local_ai imports) at run time
    from .local_ai import Exposure

# Characters of context kept on each side of the first match.
# Source: agent-event.schema.json, redacted_snippet: "Up to 40 characters of context
# around the first match". Sure.
CONTEXT_CHARS = 40

# Longest snippet the server accepts.
# Source: agent-event.schema.json, redacted_snippet: "maxLength": 160. Sure.
MAX_SNIPPET = 160

# Letters/digits left visible at the (start, end) of a masked match, by category.
# Source: A19 (docs/DECISIONS.md), the DLP table in docs/Panopticon_Architecture.html,
# and contract/examples/events-batch-request.json ("GR16 **** **** **** 4421",
# "card **** **** **** 1234 exp 09/28"). Sure.
VISIBLE_ENDS: dict[str, tuple[int, int]] = {
    "iban": (4, 4),
    "credit_card": (0, 4),
    "afm": (0, 2),
    "amka": (0, 2),
    # api_key with a known prefix: the first 2 are part of the fixed prefix (sk, AK, gh,
    # gi, xo, AI), so nothing secret shows; the last 4 are like the contract's
    # "sk-****...a9f2". Source: A25 (docs/DECISIONS.md). Sure.
    # An api_key with no known prefix (entropy rule, T58) uses UNKNOWN_KEY_VISIBLE_ENDS.
    "api_key": (2, 4),
    # A93 (T22a review: "John Smith" became "**** *mith"): a name keeps nothing visible,
    # since any letters of it identify the person. Sure (decided).
    "person_name": (0, 0),
    # A93: a phone keeps its last 2 digits, like afm/amka. Sure (decided).
    "phone": (0, 2),
    # T55: a codename keeps nothing visible: any letters of it give the project or the
    # client away, as with person_name (A93). Length is kept, like every other mask.
    # Source: T55 card row 1 ("nothing visible"). Sure (decided).
    "codename": (0, 0),
    # T56: a passage copied from a fingerprinted document keeps nothing visible: any
    # letters left would be the document's own text. redacted_snippet() shows only the
    # label for it anyway (A146); this covers any other caller of the masking.
    # Unverified (implementer's choice, in the T56 report).
    "confidential_doc": (0, 0),
}

# An api_key whose value starts with none of dlp.KNOWN_KEY_PREFIXES (found by the T58
# entropy rule): its first characters are secret, so none shows; the last 4 as A25.
# Source: T58 fix round (approved Tue 17 Nov). Sure (decided).
UNKNOWN_KEY_VISIBLE_ENDS: tuple[int, int] = (0, 4)

# Categories whose match is replaced by a fixed word instead of '*'s, so not even its
# length or shape shows (T57: an address's shape gives away street and number).
# Source: the T57 card ("masked [ADDRESS]"), approved Wed 18 Nov. Sure (decided).
PLACEHOLDERS: dict[str, str] = {"address": "[ADDRESS]"}

# Fallback (visible at start, visible at end) for any category not in VISIBLE_ENDS
# (e.g. email, which keeps the fallback by A25).
# Source: A19 (docs/DECISIONS.md). Sure.
DEFAULT_VISIBLE_ENDS: tuple[int, int] = (0, 4)

# A match with no more than FULL_MASK_FACTOR * (keep_start + keep_end) letters/digits
# is masked completely, so never more than half of a short match stays visible.
# Source: A19 (docs/DECISIONS.md). Sure.
FULL_MASK_FACTOR = 2

# Prefix the contract puts in front of the hex digest.
# Source: agent-event.schema.json, content_hash pattern "^hmac:[0-9a-f]{64}$". Sure.
HASH_PREFIX = "hmac:"


def count_by_category(matches: list[Match]) -> list[dict]:
    """[{"category": "credit_card", "count": 2}, ...], categories in order of first appearance.

    A match with a label (confidential_doc, T56) is counted per (category, label) and its
    entry carries the label: common.schema.json, dlp_match.label ("Several documents
    matched = one entry per label"). Only the label goes in, never the document's text."""
    counts: dict[tuple[str, str | None], int] = {}
    for match in matches:
        # A dict keeps insertion order (Python 3.7+), so the first appearance decides the order
        key = (match.category, match.label)
        counts[key] = counts.get(key, 0) + 1
    entries = []
    for (category, label), count in counts.items():
        entry: dict = {"category": category, "count": count}
        if label is not None:
            entry["label"] = label
        entries.append(entry)
    return entries


def _check_positions(text: str, match: Match) -> None:
    """Raise ValueError if a match does not point at a real stretch of the text (A15).

    Bad positions are the one input that would leave a value unmasked: Python slicing
    quietly accepts a negative or too-large index, so the mask would land in the
    wrong place. The message carries only numbers, never the text or the value,
    because an error can end up in a log.
    """
    if match.start < 0 or match.start >= match.end or match.end > len(text):
        raise ValueError(
            f"match positions out of range: start={match.start}, end={match.end}, "
            f"text length={len(text)}"
        )


def _visible_ends(match: Match) -> tuple[int, int]:
    """(visible at start, visible at end) for one match. An api_key is told apart by its
    value: one starting with a known prefix keeps (2, 4) (A25); any other (T58 entropy
    rule) keeps only the last 4. The value has zero-width characters taken out, so a
    prefix typed with them still counts."""
    if match.category == "api_key" and not match.value.startswith(KNOWN_KEY_PREFIXES):
        return UNKNOWN_KEY_VISIBLE_ENDS
    return VISIBLE_ENDS.get(match.category, DEFAULT_VISIBLE_ENDS)


def _positions_to_mask(text: str, match: Match) -> list[int]:
    """The positions one match masks, judged on the ORIGINAL text (A19).

    Only letters and digits are masked. Spaces, dashes and any other character stay,
    so the shape stays readable ("**** **** **** 1111", "GR16 **** ... 0 695").

    This must look at the original text, not at a copy other matches have already
    starred: a '*' is not a letter or digit, so with overlapping matches the
    visible window would slide onto characters that should be hidden.
    """
    # Positions inside the match that hold a letter or digit
    positions = [i for i in range(match.start, match.end) if text[i].isalnum()]

    keep_start, keep_end = _visible_ends(match)
    visible = keep_start + keep_end

    # Short match (no more than twice the visible count): mask every letter/digit,
    # so never more than half of the value shows (A19).
    if len(positions) <= FULL_MASK_FACTOR * visible:
        return positions

    # Long match: leave keep_start at the start and keep_end at the end unmasked.
    return positions[keep_start : len(positions) - keep_end]


def _placeholder_runs(every: list[Match]) -> list[tuple[int, int, str]]:
    """(start, end, word) for each stretch covered by PLACEHOLDERS matches, overlapping
    or touching ones joined into one (the first one's word), sorted by start (T57)."""
    runs: list[tuple[int, int, str]] = []
    for m in sorted((m for m in every if m.category in PLACEHOLDERS), key=lambda m: m.start):
        if runs and m.start <= runs[-1][1]:
            s, e, word = runs[-1]
            runs[-1] = (s, max(e, m.end), word)
        else:
            runs.append((m.start, m.end, PLACEHOLDERS[m.category]))
    return runs


def redacted_snippet(text: str, matches: list[Match],
                     also_mask: list[Match] | None = None) -> str:
    """Mask every match in the text, then cut from 40 characters before the first match
    to 40 after it. Never longer than 160. A category in PLACEHOLDERS becomes its word
    ("[ADDRESS]", T57); every other match keeps its length, letters and digits as '*'.

    also_mask (A50 (4)): matches that are masked too but never chosen as the centre.
    The window centres on the first of `matches` (A121, B34: the first policy match,
    so an email before a card can't push the card out of the window).

    confidential_doc (A146): when any match is a copied document passage, the snippet
    is the document label(s) only, "[CONFIDENTIAL: <label>]", with no text around it.
    Only 1 in 4 shingles is kept, so a match can start a few words after the copied
    passage really does; a context window would show those words.
    """
    every = matches + (also_mask or [])
    # Step 0: refuse positions that don't fit the text (A15)
    for match in every:
        _check_positions(text, match)

    labels = list(dict.fromkeys(
        m.label or "" for m in sorted(every, key=lambda m: m.start) if m.category == "confidential_doc"))
    if labels:
        return " ".join(f"[CONFIDENTIAL: {label}]" for label in labels)[:MAX_SNIPPET]

    # Step 1: collect every position that ANY match masks. Each match is judged on
    # the original text, so the result is the same whatever order the matches come in,
    # and a character one match leaves visible is still hidden if another masks it.
    hidden: set[int] = set()
    for match in every:
        hidden.update(_positions_to_mask(text, match))

    # Write '*' at those positions, and each placeholder run as its word (T57).
    # out_at[i] is where text[i] starts in the result and out_end[i] where it ends;
    # every character of a run gets the whole word, so the window below never cuts
    # into the word. A placeholder changes the length, hence these two lists.
    runs = _placeholder_runs(every)
    pieces: list[str] = []
    out_at: list[int] = []
    out_end: list[int] = []
    length = 0
    i = 0
    while i < len(text):
        run = runs[0] if runs and runs[0][0] == i else None
        if run is not None:
            runs.pop(0)
            start_i, end_i, word = run
            pieces.append(word)
            out_at += [length] * (end_i - start_i)
            out_end += [length + len(word)] * (end_i - start_i)
            length += len(word)
            i = end_i
        else:
            pieces.append("*" if i in hidden else text[i])
            out_at.append(length)
            out_end.append(length + 1)
            length += 1
            i += 1
    masked = "".join(pieces)

    # Step 2: cut the window around the first of `matches` in the text (smallest
    # start), whatever order they were handed over in; also_mask is left out (A121).
    # Counted in characters of the masked result.
    # At the same start the longer one (T74, B4), so the window doesn't depend on order.
    first = min(matches, key=lambda m: (m.start, -(m.end - m.start)))
    begin = max(0, out_at[first.start] - CONTEXT_CHARS)
    end = out_end[first.end - 1] + CONTEXT_CHARS
    snippet = masked[begin:end]

    # Step 3: a very long match could still make it longer than the schema allows;
    # keep the start (the context before the match) and drop the end.
    return snippet[:MAX_SNIPPET]


def content_hash(matches: list[Match], hash_key: str) -> str:
    """"hmac:" + HMAC-SHA256 hex of the values, sorted and joined with "\\n" (Q-9).

    The key is the 32 bytes decoded from the hex hash_key, not the 64-character
    string. Values are Match.value (as the detector normalises them, card: digits
    only), and repeated values are kept, so the same data always gives the same hash
    whatever order it was found in.
    """
    key = bytes.fromhex(hash_key)
    message = "\n".join(sorted(match.value for match in matches)).encode("utf-8")
    return HASH_PREFIX + hmac.new(key, message, hashlib.sha256).hexdigest()


def _event_id(event_id: str | None) -> str:
    """The id passed in, or a new random UUID (A12). The server drops repeats of an id."""
    if event_id is None:
        return str(uuid.uuid4())
    return event_id


def _occurred_at(occurred_at: datetime | None) -> str:
    """UTC to the second, ending in Z ("2026-11-16T09:41:07Z"), as the contract's timestamp wants."""
    if occurred_at is None:
        occurred_at = datetime.now(timezone.utc)
    # A naive datetime has no timezone, so we can't know which UTC time it means
    if occurred_at.tzinfo is None or occurred_at.utcoffset() is None:
        raise ValueError("occurred_at must be timezone-aware")
    # Convert to UTC; strftime drops the fraction of a second
    return occurred_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _with_account(event: dict, account: str | None) -> dict:
    """Add `account` (T54) only when the sensor knows it.

    The contract (agent-event.schema.json, account): "Leave it out (or null) when the
    sensor doesn't check accounts", so None leaves the key out and events without a
    tenant policy look exactly as before.
    """
    if account is not None:
        event["account"] = account
    return event


def _cut_process(process: str | None) -> str | None:
    """Cut to the contract's maxLength 128 so the event always validates (A72, B55)."""
    return process[:128] if process is not None else None


def ai_access_event(*, agent_id: str, policy_version: int, ai_tool: str, domain: str,
                    action_taken: str, process: str | None = None, event_id: str | None = None,
                    occurred_at: datetime | None = None, account: str | None = None) -> dict:
    """Someone used an AI tool. No DLP fields: empty counts, no snippet, no hash.

    account (T54): corporate / personal / anonymous / unknown, or None to leave it out.
    """
    # The contract allows "redacted" only on dlp_match (the last rule in agent-event.schema.json)
    if action_taken == "redacted":
        raise ValueError("action_taken 'redacted' is only allowed on dlp_match events")

    # Same fields and order as the ai_access event in contract/examples/events-batch-request.json
    return _with_account({
        "event_id": _event_id(event_id),
        "agent_id": agent_id,
        "occurred_at": _occurred_at(occurred_at),
        "event_type": "ai_access",
        "ai_tool": ai_tool,
        "domain": domain,
        "process": _cut_process(process),
        "action_taken": action_taken,
        "dlp_matches": [],
        "redacted_snippet": None,
        "content_hash": None,
        "policy_version": policy_version,
    }, account)


def dlp_match_event(*, agent_id: str, policy_version: int, hash_key: str, ai_tool: str,
                    domain: str, action_taken: str, text: str, matches: list[Match],
                    process: str | None = None, event_id: str | None = None,
                    occurred_at: datetime | None = None,
                    also_mask: list[Match] | None = None,
                    account: str | None = None) -> dict:
    """Sensitive data was found in what went to an AI tool.

    text and matches stay in memory: only the counts, the masked snippet and the
    hash go into the event.

    also_mask (A50): other matches found in the same text, e.g. categories the
    policy doesn't list (A46). They are masked in redacted_snippet only; the
    counts, content_hash and the snippet's centre (A121) come from matches alone.

    account (T54): as in ai_access_event; None leaves it out.
    """
    # The contract wants at least one entry in dlp_matches for a dlp_match event
    if not matches:
        raise ValueError("dlp_match event needs at least one match")

    # Same fields and order as the dlp_match events in contract/examples/events-batch-request.json
    return _with_account({
        "event_id": _event_id(event_id),
        "agent_id": agent_id,
        "occurred_at": _occurred_at(occurred_at),
        "event_type": "dlp_match",
        "ai_tool": ai_tool,
        "domain": domain,
        "process": _cut_process(process),
        "action_taken": action_taken,
        "dlp_matches": count_by_category(matches),
        "redacted_snippet": redacted_snippet(text, matches, also_mask),
        "content_hash": content_hash(matches, hash_key),
        "policy_version": policy_version,
    }, account)


def local_ai_event(*, agent_id: str, policy_version: int, exposure: "Exposure",
                   event_id: str | None = None, occurred_at: datetime | None = None) -> dict:
    """A local AI server listens on an address other machines can reach (A65).

    Only the port, the bind address, the server name and the process name go in.
    The process command line (Listener.identity) never reaches an Exposure, so it
    can't reach the event either.
    """
    # Same field order as the other events; local_ai is the contract's extra object,
    # required for event_type local_ai_exposed (agent-event.schema.json)
    return {
        "event_id": _event_id(event_id),
        "agent_id": agent_id,
        "occurred_at": _occurred_at(occurred_at),
        "event_type": "local_ai_exposed",
        "ai_tool": exposure.server,
        "domain": None,
        "process": _cut_process(exposure.process),
        "action_taken": "logged",
        "dlp_matches": [],
        "redacted_snippet": None,
        "content_hash": None,
        "policy_version": policy_version,
        "local_ai": {
            "port": exposure.port,
            "bind_address": exposure.bind_address,
            "server": exposure.server,
        },
    }
