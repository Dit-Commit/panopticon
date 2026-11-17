# agent-headless: the real desktop agent package in a container, for the Compose demo (T25, T48).
# Installs Tesseract OCR (English + Greek) and the tier2 extra (Presidio, spaCy,
# en_core_web_sm, el_core_news_sm) at build time so nothing is downloaded at run time.
# There is no display, so the tray icon can't start and the agent runs headless (A82).
# Flags come from docker-compose.yaml (command:).
FROM python:3.12-slim

# System OCR for images and scanned PDFs (extract/files.py, extract/image_redact.py).
# tesseract-ocr depends on tesseract-ocr-eng; tesseract-ocr-ell adds Greek.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-ell \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
# Only what pip needs to build the package; tests and the venv stay out.
COPY pyproject.toml ./
COPY panopticon_agent ./panopticon_agent
RUN pip install --no-cache-dir ".[tier2]"

ENTRYPOINT ["python", "-m", "panopticon_agent"]
