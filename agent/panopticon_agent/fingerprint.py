"""Document fingerprints (T56): a build tool for the admin and a matcher for dlp.scan().

What it does:
- Build (run by an admin on their own machine):
      python -m panopticon_agent.fingerprint docs/ --label "Q4 strategy" --hash-key <hex>
  reads every file under docs/ through extract/ (so PDFs and Office files work),
  hashes it and writes fingerprints.json: labels and hashes only, never text
  (contract/schemas/fingerprints.schema.json, $defs/upload_request). The admin uploads
  that file on the dashboard; the server never sees the documents.
- Match (dlp.scan() calls find_documents()): the prompt is hashed the same way; 3 or
  more hits from one document is a confidential_doc match carrying that document's label.

Hashing (architecture doc, "Document fingerprints and codenames"; T56 card row 1):
1. Normalise each word: NFKC, lower case, accents removed, punctuation removed.
2. Take every run of 8 words (a "shingle"), joined with one space.
3. HMAC-SHA256 with the deployment hash_key, first 8 bytes, as 16 hex characters.
4. Keep only hashes whose value is divisible by 4, on both sides, so the file is a
   quarter of the size and a copied passage still hits several kept shingles.

Why it is built this way:
- Keyed hashes (hash_key from register): without the key a hash can't be checked
  against a guessed sentence, so the file holds nothing readable.
- A set lookup per shingle, no model and no training (architecture doc). It catches
  copies and light edits, not paraphrase or translation.
- Pure functions; only main() reads files and writes fingerprints.json. This module
  imports nothing from dlp/, so dlp/ can import it without an import cycle.
"""

import argparse
import hashlib
import hmac
import json
import logging
import re
import sys
import unicodedata
from collections.abc import Iterator
from pathlib import Path

from .extract.files import MAX_FILE_BYTES, file_text

log = logging.getLogger(__name__)

# Words per shingle. Source: architecture doc ("take every run of 8 words") and the
# T56 card row 1. Sure (decided).
SHINGLE_WORDS = 8

# Bytes of the HMAC kept: 8 bytes = 16 hex characters. Source: architecture doc ("keep
# the first 8 bytes") and fingerprints.schema.json (pattern ^[0-9a-f]{16}$). Sure.
HASH_BYTES = 8

# Keep a hash only when its value is divisible by this. Source: architecture doc and
# T56 card row 1 ("keep values divisible by 4"). Sure (decided).
KEEP_MODULUS = 4

# Hits from one document that make a confidential_doc match. Source: architecture doc
# ("Three or more hits from one document") and T56 card row 1. Sure (decided).
MIN_HITS = 3

# Limits of the file. Source: fingerprints.schema.json (documents maxItems 500, hashes
# maxItems 20000, label minLength 1 / maxLength 120). Sure.
MAX_DOCUMENTS = 500
MAX_HASHES = 20_000
MAX_LABEL = 120

# A "word" is a run of non-whitespace. Punctuation inside it is removed by
# normalise_word ("don't" -> "dont", "Athens," -> "athens").
_WORD = re.compile(r"\S+")

_HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")


def normalise_word(word: str) -> str:
    """NFKC, lower case, accents removed, punctuation removed: "Ελλάδα," -> "ελλαδα".

    NFKC first turns full-width and other compatibility forms into plain ones; NFD then
    splits an accented letter into the letter and its combining mark, and every
    character that is not a letter or a digit (marks, punctuation, symbols) is dropped.
    lower() and not casefold(): the extension has to do the same in JavaScript, which
    only has toLowerCase() (unverified that the two agree on every character)."""
    decomposed = unicodedata.normalize("NFD", unicodedata.normalize("NFKC", word).lower())
    # Unicode general category L* = letter, N* = number
    return "".join(ch for ch in decomposed if unicodedata.category(ch)[0] in "LN")


def _words(text: str) -> list[tuple[str, int, int]]:
    """(normalised word, start, end) for every word that is not empty once normalised.
    start/end are positions in `text` as given."""
    found = []
    for m in _WORD.finditer(text):
        word = normalise_word(m.group())
        if word:
            found.append((word, m.start(), m.end()))
    return found


def _kept_shingles(text: str, hash_key: str) -> Iterator[tuple[str, int, int]]:
    """(kept hash, start, end) for every 8-word shingle whose hash is kept, in text order.
    start/end span the shingle's first to last word in `text`."""
    words = _words(text)
    # One HMAC object with the key already loaded; .copy() per shingle skips the key setup.
    base = hmac.new(bytes.fromhex(hash_key), digestmod=hashlib.sha256)
    for i in range(len(words) - SHINGLE_WORDS + 1):
        window = words[i : i + SHINGLE_WORDS]
        mac = base.copy()
        mac.update(" ".join(w for w, _, _ in window).encode("utf-8"))
        head = mac.digest()[:HASH_BYTES]
        if int.from_bytes(head, "big") % KEEP_MODULUS == 0:
            yield head.hex(), window[0][1], window[-1][2]


def fingerprint_text(text: str, hash_key: str) -> list[str]:
    """The kept hashes of `text`, in text order (a repeated passage repeats its hashes)."""
    return [digest for digest, _, _ in _kept_shingles(text, hash_key)]


# One cached index, rebuilt only when a different fingerprint set is passed in. A set
# can hold 500 x 20,000 hashes, too many to index again on every scan (about 0.4 s per
# 1M hashes, measured once). The set itself is kept in the tuple, so the `is` check
# can't match a new dict at a reused id(). One tuple assignment, so a scan on another
# thread sees either the old pair or the new one.
_index_cache: tuple[dict, dict[str, list[int]]] | None = None


def build_index(fingerprints: dict) -> dict[str, list[int]]:
    """hash -> indexes of the documents that hold it, cached for this set.

    sync.py calls it on the sync thread when a new set arrives (A146), so the scan()
    that follows on the proxy thread finds the index ready. find_documents() calls it
    too and builds it only if the set is not the cached one."""
    global _index_cache
    cached = _index_cache
    if cached is not None and cached[0] is fingerprints:
        return cached[1]
    index: dict[str, list[int]] = {}
    for i, doc in enumerate(fingerprints["documents"]):
        for digest in set(doc["hashes"]):
            index.setdefault(digest, []).append(i)
    _index_cache = (fingerprints, index)
    return index


def find_documents(text: str, fingerprints: dict, hash_key: str) -> list[tuple[str, int, int]]:
    """(label, start, end) for each document with at least MIN_HITS different kept hashes
    in `text`, sorted by start. start/end run from the first hit shingle's first word to
    the last hit shingle's last word, so the masked snippet covers the copied passage.

    `fingerprints` is shaped like fingerprints.schema.json ($defs/set or upload_request);
    sync.py checks a fetched set before it is used."""
    index = build_index(fingerprints)
    hits: dict[int, set[str]] = {}
    spans: dict[int, list[int]] = {}
    for digest, start, end in _kept_shingles(text, hash_key):
        for doc in index.get(digest, ()):
            hits.setdefault(doc, set()).add(digest)
            span = spans.setdefault(doc, [start, end])
            span[1] = max(span[1], end)
    documents = fingerprints["documents"]
    found = [(documents[doc]["label"], spans[doc][0], spans[doc][1])
             for doc, seen in hits.items() if len(seen) >= MIN_HITS]
    return sorted(found, key=lambda f: f[1])


# --- the build tool (CLI) ---


def _files(paths: list[str]) -> list[Path]:
    """Every file under the given paths (a folder is read recursively), sorted."""
    found: list[Path] = []
    for p in map(Path, paths):
        if p.is_dir():
            found.extend(sorted(f for f in p.rglob("*") if f.is_file()))
        elif p.is_file():
            found.append(p)
        else:
            log.warning("not found: %s", p)
    return found


def build_document(paths: list[str], label: str, hash_key: str) -> dict | None:
    """{"label", "hashes"} for the files under `paths`: the kept hashes of every file,
    each file hashed on its own (no shingle across two files), sorted, without repeats.
    None when no file gave any text. Text goes through extract.files.file_text().

    A file that can't be opened (no permission, broken link) or that gives no text is
    skipped with a warning, not an abort; the number skipped is logged at the end."""
    hashes: set[str] = set()
    read = skipped = 0
    for path in _files(paths):
        try:
            # file_text() refuses a file over MAX_FILE_BYTES; the size is checked first
            # here too, so a huge file is not read into memory just to be refused.
            if path.stat().st_size > MAX_FILE_BYTES:
                log.warning("skipped (over %d bytes): %s", MAX_FILE_BYTES, path)
                skipped += 1
                continue
            data = path.read_bytes()
        except OSError as exc:
            log.warning("skipped (could not open, %s): %s", type(exc).__name__, path)
            skipped += 1
            continue
        result = file_text(data, path.name)
        if not result.scanned:
            # File name and kind only, never content
            log.warning("skipped (could not read text, kind=%s): %s", result.kind, path)
            skipped += 1
            continue
        read += 1
        hashes.update(fingerprint_text(result.text, hash_key))
    if skipped:
        log.warning("%d file(s) skipped, %d read", skipped, read)
    if read == 0:
        return None
    return {"label": label, "hashes": sorted(hashes)}


def _label(value: str) -> str:
    """argparse type for --label: 1-120 characters (fingerprints.schema.json)."""
    if not 1 <= len(value) <= MAX_LABEL:
        raise argparse.ArgumentTypeError(f"must be 1-{MAX_LABEL} characters")
    return value


def _hash_key(value: str) -> str:
    """argparse type for --hash-key: 64 hex characters (register-response hash_key)."""
    if not _HEX64.match(value):
        raise argparse.ArgumentTypeError("must be 64 hex characters (the deployment's hash_key)")
    return value.lower()


def main(argv: list[str] | None = None) -> int:
    """Build or extend fingerprints.json. 0 on success, 1 on an error (logged).

    An existing output file keeps its other documents; a document with the same label
    is replaced, so the file can be built one label at a time."""
    parser = argparse.ArgumentParser(
        prog="python -m panopticon_agent.fingerprint",
        description="Write document fingerprints (hashes and labels only) for upload.")
    parser.add_argument("paths", nargs="+", help="files or folders to fingerprint")
    parser.add_argument("--label", required=True, type=_label,
                        help='the name the dashboard shows for a match, e.g. "Q4 strategy"')
    parser.add_argument("--hash-key", required=True, type=_hash_key,
                        help="the deployment's hash_key (64 hex characters)")
    parser.add_argument("--out", default="fingerprints.json", help="output file")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

    out = Path(args.out)
    documents: list[dict] = []
    if out.exists():
        try:
            documents = json.loads(out.read_text(encoding="utf-8"))["documents"]
            if not isinstance(documents, list):
                raise ValueError("documents is not a list")
        except (OSError, ValueError, KeyError, TypeError) as exc:
            log.error("%s exists but is not a fingerprints file (%s); not changed",
                      out, type(exc).__name__)
            return 1

    doc = build_document(args.paths, args.label, args.hash_key)
    if doc is None:
        log.error("no text could be read from %s", " ".join(args.paths))
        return 1
    if len(doc["hashes"]) < MIN_HITS:
        log.error("too little text: %d kept hashes, a match needs %d", len(doc["hashes"]), MIN_HITS)
        return 1
    if len(doc["hashes"]) > MAX_HASHES:
        log.error("%d hashes, the contract allows %d per label; split the files across labels",
                  len(doc["hashes"]), MAX_HASHES)
        return 1

    documents = [d for d in documents if d.get("label") != args.label] + [doc]
    if len(documents) > MAX_DOCUMENTS:
        log.error("%d documents, the contract allows %d", len(documents), MAX_DOCUMENTS)
        return 1
    out.write_text(json.dumps({"documents": documents}, indent=1) + "\n", encoding="utf-8")
    log.info("%s: %r with %d hashes (%d documents in the file)",
             out, args.label, len(doc["hashes"]), len(documents))
    return 0


if __name__ == "__main__":
    sys.exit(main())
