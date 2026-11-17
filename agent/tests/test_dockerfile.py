"""T48: Presidio tier 2 and Tesseract Greek OCR in agent/Dockerfile."""

from pathlib import Path
import re
import tomllib

AGENT_DIR = Path(__file__).resolve().parents[1]
DOCKERFILE_PATH = AGENT_DIR / "Dockerfile"
PYPROJECT_PATH = AGENT_DIR / "pyproject.toml"


def _run_instructions(dockerfile_text: str) -> list[str]:
    """Return non-comment RUN instruction bodies with line continuations joined."""
    instructions: list[str] = []
    parts: list[str] = []
    for raw_line in dockerfile_text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.endswith("\\"):
            parts.append(stripped[:-1].rstrip())
            continue
        parts.append(stripped)
        instructions.append(" ".join(part for part in parts if part))
        parts.clear()
    if parts:
        instructions.append(" ".join(part for part in parts if part))

    runs: list[str] = []
    for instr in instructions:
        tokens = instr.split(None, 1)
        if tokens and tokens[0].upper() == "RUN" and len(tokens) == 2:
            runs.append(tokens[1])
    return runs


# --- T48 ---


def test_dockerfile_installs_tier2_models() -> None:
    # T48: Dockerfile installs the .[tier2] extra and both spaCy models (en_core_web_sm, el_core_news_sm).
    runs = _run_instructions(DOCKERFILE_PATH.read_text(encoding="utf-8"))
    tier2_run = any("pip" in r and ".[tier2]" in r for r in runs)
    assert tier2_run, "Dockerfile must install .[tier2] via pip in a RUN instruction"

    pyproject = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    tier2_deps = "\n".join(pyproject.get("project", {}).get("optional-dependencies", {}).get("tier2", []))
    run_text = "\n".join(runs)
    for model in ("en_core_web_sm", "el_core_news_sm"):
        assert model in run_text or (tier2_run and model in tier2_deps)


def test_dockerfile_installs_tesseract_greek() -> None:
    # T48: Dockerfile installs the Greek Tesseract language package (tesseract-ocr-ell).
    runs = _run_instructions(DOCKERFILE_PATH.read_text(encoding="utf-8"))
    pattern = re.compile(r"(?<![A-Za-z0-9_-])tesseract-ocr-ell(?![A-Za-z0-9_-])")
    assert any(pattern.search(r) for r in runs)
