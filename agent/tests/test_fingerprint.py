"""T56: document fingerprints (panopticon_agent/fingerprint.py, dlp/__init__.py).

The tests follow the T56 card in docs/TASKS.md, one test per row of its test list.
Contract schemas checked: contract/schemas/fingerprints.schema.json (#/$defs/upload_request).
All document passages and hash keys are synthetic or published contract examples.
"""

import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# contract/ is outside the package; add it to sys.path to load the schema validator.
if str(REPO / "contract") not in sys.path:
    sys.path.insert(0, str(REPO / "contract"))
from validate import validator_for  # noqa: E402

UPLOAD_VALIDATOR = validator_for("fingerprints.schema.json", "/$defs/upload_request")
REGISTER = json.loads((REPO / "contract/examples/register-response.json").read_text(encoding="utf-8"))
HASH_KEY = REGISTER["hash_key"]

DOC_LABEL = "Board Memo"
_HEX16_RE = re.compile(r"^[0-9a-f]{16}$")

_INTRO_PARAGRAPH = (
    "Executive briefing prepared ahead of the autumn planning review. "
    "Distribution is restricted to department leads and finance reviewers."
)

COPIED_PARAGRAPH = (
    "During the upcoming fiscal cycle, our European engineering division will consolidate "
    "regional infrastructure across Athens and Berlin into a single resilient cluster. "
    "Leadership expects operating expenditure to decline by fourteen percent once redundant "
    "vendor licenses expire in October. Teams should prioritize database migration milestones, "
    "automate nightly failover verification, and complete security hardening reviews before "
    "customer onboarding expands into Nordic markets next spring. Any external partnership "
    "proposals or procurement schedules must remain strictly internal until executive leadership "
    "publishes the finalized capital allocation roadmap after the November board session."
)

EDITED_PARAGRAPH = (
    "During the upcoming fiscal cycle, our European engineering division will consolidate "
    "regional infrastructure across Athens and Munich into a single resilient cluster. "
    "Leadership expects operating expenditure to decline by twelve percent once redundant "
    "vendor licenses expire in October. Teams should prioritize database migration milestones, "
    "automate nightly failover verification, and complete security hardening reviews before "
    "customer onboarding expands into Nordic markets next spring. Any external partnership "
    "proposals or procurement schedules must remain strictly internal until executive leadership "
    "publishes the finalized capital allocation roadmap after the November board session."
)

_OUTRO_PARAGRAPH = (
    "Please store working copies only inside the encrypted company workspace "
    "and archive obsolete drafts once the quarterly review concludes."
)

FULL_DOC = f"{_INTRO_PARAGRAPH}\n\n{COPIED_PARAGRAPH}\n\n{_OUTRO_PARAGRAPH}"

UNRELATED_TEXT = (
    "On Saturday morning we walked through the neighborhood market to buy fresh tomatoes, "
    "basil leaves, olive oil, and crusty sourdough bread for dinner. Later in the afternoon "
    "we planted rosemary in ceramic pots on the balcony, watered the lemon tree, and read "
    "several chapters of a mystery novel while waiting for the evening breeze."
)


def _build_fingerprints_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Write a sample doc under tmp_path/docs and build fingerprints.json via the CLI."""
    from panopticon_agent.fingerprint import main

    docs_dir = tmp_path / "docs"
    docs_dir.mkdir(exist_ok=True)
    (docs_dir / "memo.txt").write_text(FULL_DOC, encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    rc = main([str(docs_dir), "--label", DOC_LABEL, "--hash-key", HASH_KEY])
    assert rc == 0
    return tmp_path / "fingerprints.json"


# --- T56 ---


def test_fingerprint_copy_detected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T56: a paragraph copied from a fingerprinted doc is detected as confidential_doc with the label.
    from panopticon_agent.dlp import scan

    fp_path = _build_fingerprints_file(tmp_path, monkeypatch)
    fp_data = json.loads(fp_path.read_text(encoding="utf-8"))
    prompt = f"Please summarize this passage:\n\n{COPIED_PARAGRAPH}"

    matches = scan(prompt, fingerprints=fp_data, hash_key=HASH_KEY)
    doc_matches = [m for m in matches if m.category == "confidential_doc"]
    assert len(doc_matches) == 1
    assert doc_matches[0].label == DOC_LABEL
    assert 0 <= doc_matches[0].start < doc_matches[0].end <= len(prompt)


def test_fingerprint_light_edit_detected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T56: changing a few words in a copied paragraph still produces >= 3 hits and detects confidential_doc.
    from panopticon_agent.dlp import scan
    from panopticon_agent.fingerprint import fingerprint_text

    fp_path = _build_fingerprints_file(tmp_path, monkeypatch)
    fp_data = json.loads(fp_path.read_text(encoding="utf-8"))
    doc_hashes = set(fp_data["documents"][0]["hashes"])

    prompt_hashes = fingerprint_text(EDITED_PARAGRAPH, HASH_KEY)
    hits = [h for h in prompt_hashes if h in doc_hashes]
    assert len(hits) >= 3

    matches = scan(EDITED_PARAGRAPH, fingerprints=fp_data, hash_key=HASH_KEY)
    doc_matches = [m for m in matches if m.category == "confidential_doc"]
    assert len(doc_matches) == 1
    assert doc_matches[0].label == DOC_LABEL


def test_fingerprint_unrelated_text_clean(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T56: ordinary unrelated text produces no DLP or fingerprint matches.
    from panopticon_agent.dlp import scan

    fp_path = _build_fingerprints_file(tmp_path, monkeypatch)
    fp_data = json.loads(fp_path.read_text(encoding="utf-8"))

    assert scan(UNRELATED_TEXT, fingerprints=fp_data, hash_key=HASH_KEY) == []


def test_fingerprint_file_has_no_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # T56: the built fingerprints.json validates against the contract schema and contains only hashes and labels.
    fp_path = _build_fingerprints_file(tmp_path, monkeypatch)
    assert fp_path.is_file()

    raw = fp_path.read_text(encoding="utf-8")
    data = json.loads(raw)
    UPLOAD_VALIDATOR.validate(data)

    assert set(data.keys()) == {"documents"}
    assert len(data["documents"]) == 1
    doc = data["documents"][0]
    assert set(doc.keys()) == {"label", "hashes"}
    assert doc["label"] == DOC_LABEL
    assert len(doc["hashes"]) >= 3
    for digest in doc["hashes"]:
        assert _HEX16_RE.fullmatch(digest)
        assert int(digest, 16) % 4 == 0

    raw_lower = raw.lower()
    for word in ("consolidate", "infrastructure", "expenditure", "failover", "procurement", "roadmap"):
        assert word not in raw_lower
