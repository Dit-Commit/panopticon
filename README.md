# panopticon

- **Network DLP: the desktop agent** (concept, features, architecture, how to run): [`agent/README.md`](agent/README.md)
- **Testing on macOS and Linux** (whole stack, agent, extension, `install`, troubleshooting): [`docs/TESTING.md`](docs/TESTING.md)
- **Server** (Go API, scoring, settings, privacy and retention): [`server/README.md`](server/README.md)

## Red team

`redteam/` attacks the DLP with ~490 synthetic variants (12 bypass techniques: spaces, zero-width,
fullwidth, Greek homoglyphs, Base64, URL-encoding, split lines, ...), judges each one with a
deterministic oracle (miss / leak / false positive) and keeps every failure in `regression.jsonl`.
Python 3.11+, standard library only, no network.

```bash
python3 redteam/run.py                 # full run against agent/panopticon_agent/dlp, writes redteam/report.md
python3 redteam/run.py --regress       # re-run every past failure; exit 0 = no old hole reopened
python3 redteam/run.py --round "label" # also append a line to redteam/rounds.md
```

See `redteam/README.md` for the fix loop.
