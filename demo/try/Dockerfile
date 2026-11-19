# try: the "Try it" page on :3100 (T70). Standard library only.
FROM python:3.12-slim

WORKDIR /app
COPY try.py index.html ./

# Inside agent-headless's network namespace (network_mode, A99); Compose publishes
# 127.0.0.1:3100 on agent-headless.
EXPOSE 3100
# -u: unbuffered, so the log lines show in `docker compose logs` at once.
CMD ["python", "-u", "try.py"]
