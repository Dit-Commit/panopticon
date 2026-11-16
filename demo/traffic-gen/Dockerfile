# traffic-gen: replays labelled prompts through agent-headless's proxy (T25). Standard library only.
FROM python:3.12-slim

WORKDIR /app
COPY gen.py prompts.jsonl ./

# -u: unbuffered, so the log lines show in `docker compose logs` at once.
CMD ["python", "-u", "gen.py"]
