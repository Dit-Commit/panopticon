# agent-headless: the real desktop agent package in a container, for the Compose demo (T25).
# Tier 1 DLP only: the tier2 extra (Presidio, spaCy) is not installed (A103), so
# Tier2 is "not ready" and tier 1 runs alone (__main__.py, build_agent).
# There is no display, so the tray icon can't start and the agent runs headless (A82).
# Flags come from docker-compose.yaml (command:).
FROM python:3.12-slim

WORKDIR /src
# Only what pip needs to build the package; tests and the venv stay out.
COPY pyproject.toml ./
COPY panopticon_agent ./panopticon_agent
RUN pip install --no-cache-dir .

ENTRYPOINT ["python", "-m", "panopticon_agent"]
