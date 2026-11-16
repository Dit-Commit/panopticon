# mock-ai: fake AI endpoint for the Compose demo (T25). Standard library only.
FROM python:3.12-slim

# The openssl command makes the certificate at first start (A101). It is already in
# the image: python:3.12-slim keeps the Debian package ca-certificates, which depends
# on openssl (docker-library/python Dockerfile; packages.debian.org, bookworm and
# trixie). Checked by reading both, not by building. This line fails the build if
# that ever changes, instead of failing at first start.
RUN openssl version

WORKDIR /app
COPY server.py .

EXPOSE 443
CMD ["python", "server.py"]
