# agent-headless: the real desktop agent package in a container, for the Compose demo (T25, T48).
# Installs Tesseract OCR (English + Greek), the tier2 extra (Presidio, spaCy,
# en_core_web_sm, el_core_news_sm) and the tier3 extra (GLiNER with its pinned model,
# T73) at build time so nothing is downloaded at run time.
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
# T73: CPU-only torch first, from PyTorch's CPU wheel index, so the tier3 extra's
# torch requirement is already met and pip doesn't pull the CUDA build (several GB
# more). Index URL from pytorch.org's install selector (Linux, pip, CPU); unverified in
# this image (Evgenii builds it).
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir ".[tier2]"
RUN pip install --no-cache-dir ".[tier3]"
# T73: load the model once at build time, so the pinned revision and the backbone's
# tokenizer it fetches (microsoft/mdeberta-v3-base) are in the image's Hugging Face
# cache. HF_HUB_OFFLINE=1 then keeps the running agent from going online for them.
RUN python -c "from panopticon_agent.dlp.tier3 import _load_model; _load_model()"
ENV HF_HUB_OFFLINE=1

ENTRYPOINT ["python", "-m", "panopticon_agent"]
