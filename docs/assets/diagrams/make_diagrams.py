"""Draws the README diagrams as SVG files (standard library only).

Run from the repo root:  python3 docs/assets/diagrams/make_diagrams.py
It writes the README diagrams (architecture, prompt journey, EDR, desktop agent, extension,
server, dashboard) as SVG files next to this file. To change a diagram,
edit the text or coordinates below and run it again; don't hand-edit the SVGs.

Style: the banner's look (dark rounded card, teal accents, light text), so the images read the
same on GitHub's light and dark themes. Text is real SVG text: sharp at any size, searchable.
"""
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent

BG, BORDER = "#0b0f14", "#1f2a33"
BOX, BOX_EDGE = "#111a22", "#2b3a46"
TITLE, BODY, MUTED = "#e6edf3", "#a9b8c6", "#6b7d8c"
TEAL, TEAL_SOFT = "#2bb3c0", "#7fd1d9"
SANS = "Inter, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif"
MONO = "'JetBrains Mono', SFMono-Regular, Menlo, Consolas, monospace"


class Svg:
    def __init__(self, w: int, h: int, title: str):
        self.w, self.h, self.parts = w, h, []
        self.title = title

    def add(self, s: str) -> None:
        self.parts.append(s)

    def text(self, x, y, s, size=14, color=BODY, weight=400, mono=False, anchor="start", spacing=0):
        fam = MONO if mono else SANS
        ls = f' letter-spacing="{spacing}"' if spacing else ""
        self.add(f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" fill="{color}" '
                 f'font-weight="{weight}" text-anchor="{anchor}"{ls}>{escape(s)}</text>')

    def group(self, x, y, w, h, label, right=False, label_x=None):
        """A dashed area with a small uppercase label (a machine, a server); right=True puts the
        label at the top right, label_x centres it there: both keep it clear of arrows coming in."""
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="16" fill="none" '
                 f'stroke="{BOX_EDGE}" stroke-dasharray="6 6"/>')
        if label_x is not None:
            self.text(label_x, y + 28, label.upper(), size=12, color=MUTED, weight=600, spacing=2, anchor="middle")
        elif right:
            self.text(x + w - 20, y + 28, label.upper(), size=12, color=MUTED, weight=600, spacing=2, anchor="end")
        else:
            self.text(x + 20, y + 28, label.upper(), size=12, color=MUTED, weight=600, spacing=2)

    def box(self, x, y, w, h, title, lines=(), mono_lines=(), accent=False):
        """A component: bold title, then plain lines, then monospace lines."""
        edge = TEAL if accent else BOX_EDGE
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{BOX}" stroke="{edge}"/>')
        ty = y + 30
        self.text(x + 18, ty, title, size=16, color=TITLE, weight=600)
        for line in lines:
            ty += 22
            self.text(x + 18, ty, line, size=13.5)
        for line in mono_lines:
            ty += 22
            self.text(x + 18, ty, line, size=13, color=TEAL_SOFT, mono=True)

    def line(self, pts, head=True, dashed=False, color=TEAL):
        d = "M " + " L ".join(f"{px} {py}" for px, py in pts)
        dash = ' stroke-dasharray="5 5"' if dashed else ""
        mark = ' marker-end="url(#arrow)"' if head else ""
        self.add(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="2"{dash}{mark}/>')

    def label(self, x, y, s, anchor="middle"):
        self.text(x, y, s, size=12.5, color=TEAL_SOFT, anchor=anchor)

    def circle_num(self, x, y, n):
        self.add(f'<circle cx="{x}" cy="{y}" r="17" fill="{BG}" stroke="{TEAL}" stroke-width="2"/>')
        self.text(x, y + 5, str(n), size=15, color=TEAL_SOFT, weight=700, anchor="middle")

    def rows(self, x, y, items, name_w=150, step=24):
        """Module rows inside a box: a monospace name, then what it does."""
        for name, what in items:
            self.text(x, y, name, size=13, color=TEAL_SOFT, mono=True)
            self.text(x + name_w, y, what, size=13.5)
            y += step

    def save(self, name: str) -> None:
        head = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w}" height="{self.h}" '
                f'viewBox="0 0 {self.w} {self.h}" role="img" aria-label="{escape(self.title)}">'
                f'<title>{escape(self.title)}</title>'
                f'<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" '
                f'markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="{TEAL}"/>'
                f'</marker></defs>'
                f'<rect x="0.5" y="0.5" width="{self.w - 1}" height="{self.h - 1}" rx="20" fill="{BG}" '
                f'stroke="{BORDER}"/>')
        (OUT / name).write_text(head + "".join(self.parts) + "</svg>\n", encoding="utf-8")


def architecture() -> None:
    s = Svg(1260, 630, "Panopticon architecture: three sensors on the employee laptop send masked "
                       "events to the Go server; the server stores them in PostgreSQL, sends alerts "
                       "and serves the dashboard; policy flows back to the sensors")
    s.group(30, 30, 600, 540, "Employee laptop")
    s.box(60, 80, 540, 100, "Browser + extension",
          ["Chrome / Edge: checks pastes and files in the AI page, before send"])
    s.box(60, 240, 540, 140, "Desktop agent", ["Local proxy on 127.0.0.1, for AI hosts only",
                                               "Also catches curl, Python and Node (CA + proxy variables)"],
          ["proxy → extract → DLP → policy → event queue"], accent=True)
    s.box(60, 430, 540, 110, "EDR sensor (Linux)", ["Processes, files and network of AI agents in terminals"],
          ["agent loop · taint flow · canary touch"])
    # Browser -> agent: the system PAC sends only AI hosts to the local proxy.
    s.line([(200, 180), (200, 236)])
    s.label(212, 214, "PAC: AI hosts only", anchor="start")

    s.group(780, 30, 450, 540, "Server (Docker)")
    s.box(810, 110, 210, 150, "Go server", ["scoring", "policy", "alerts"], accent=True)
    s.box(1045, 110, 160, 62, "PostgreSQL 16")
    s.box(1045, 198, 160, 62, "Alert webhook")
    s.box(810, 410, 395, 110, "Dashboard", ["React, served by nginx on :3000", "analysts and reviewers"])
    s.line([(1020, 141), (1041, 141)])
    s.line([(1020, 229), (1041, 229)])
    s.line([(915, 406), (915, 264)])            # dashboard -> server
    s.line([(895, 264), (895, 406)])            # server -> dashboard
    s.label(927, 340, "/api/", anchor="start")

    # Sensors -> server: one bus, masked events in batches.
    for y in (130, 310, 485):
        s.line([(600, y), (660, y)], head=False)
    s.line([(660, 130), (660, 485)], head=False)
    s.line([(660, 170), (806, 170)])
    s.label(722, 160, "events")
    s.text(722, 190, "masked, batched", size=11.5, color=MUTED, anchor="middle")
    # Server -> sensors: effective policy and the hash key, pulled on heartbeat.
    s.line([(806, 235), (740, 235), (740, 600), (330, 600), (330, 574)], dashed=True)
    s.label(535, 592, "policy + hash key, on heartbeat")
    s.save("architecture.svg")


def prompt_journey() -> None:
    s = Svg(1200, 860, "One prompt's journey: the extension or the desktop agent scans the prompt, the "
                       "company policy decides, a masked event goes to the server, which scores it "
                       "and shows it on the dashboard")
    x, w = 90, 1070
    s.circle_num(50, 62, 1)
    s.box(x, 35, w, 60, "Employee types a prompt with a card number into ChatGPT")
    # Two sensors, side by side.
    s.box(x, 140, 515, 112, "Browser extension", ["in the page", "scans before send, about 1 ms"])
    s.box(x + 555, 140, 515, 112, "Desktop agent", ["in the network path"],
          ["PAC → local proxy → extract text / files", "→ DLP tiers 1–3 → policy.decide()"])
    s.line([(x + 257, 95), (x + 257, 136)])
    s.line([(x + 812, 95), (x + 812, 136)])
    s.text(x + 535, 200, "or", size=13, color=MUTED, anchor="middle")
    s.line([(x + 257, 252), (x + 257, 292)])
    s.line([(x + 812, 252), (x + 812, 292)])

    s.circle_num(50, 322, 2)
    s.box(x, 296, w, 116, "Decision from the company policy",
          ["redact: the AI gets [REDACTED:credit_card_1]; the answer comes back with the real value",
           "block: the employee sees the company's coach message instead"], accent=True)
    # The four modes as chips on the title row.
    modes = ("log", "warn", "redact", "block")
    cx = x + w - 18 - sum(14 + 8.2 * len(m) + 14 + 10 for m in modes) + 10   # right end of the title row
    for mode in modes:
        cw = 14 + 8.2 * len(mode) + 14
        s.add(f'<rect x="{cx}" y="{311}" width="{cw}" height="26" rx="13" fill="none" stroke="{TEAL}"/>')
        s.text(cx + cw / 2, 329, mode, size=13, color=TEAL_SOFT, weight=600, anchor="middle")
        cx += cw + 10
    s.line([(x + w / 2, 412), (x + w / 2, 450)])

    s.circle_num(50, 480, 3)
    s.box(x, 454, w, 96, "Event leaves the laptop",
          ["category + count + masked snippet + keyed hash: never the prompt, never the value",
           "queued on disk, sent in batches with a bearer token"])
    s.line([(x + w / 2, 550), (x + w / 2, 588)])

    s.circle_num(50, 618, 4)
    s.box(x, 592, w, 96, "Server (Go)",
          ["validates against contract/ → risk score 0–100 → alert when high → PostgreSQL → optional signed webhook",
           "score = event type + the AI tool's risk + the heaviest data category"])
    s.line([(x + w / 2, 688), (x + w / 2, 726)])

    s.circle_num(50, 756, 5)
    s.box(x, 730, w, 96, "Dashboard (React)",
          ["Inbox, Logs and Overview; analysts see pseudonyms (emp-xxxx)",
           "a reviewer may reveal a name, and every reveal is audited"])
    s.save("prompt-journey.svg")


def edr_pipeline() -> None:
    s = Svg(1100, 925, "EDR sensor pipeline: Tracee, /proc polling or a recording feed events through the "
                       "reader into a pure pipeline (process tree, network names, enrollment, canaries, "
                       "detectors, fusion); findings become contract events sent to the server")
    srcs = [("Tracee (eBPF, kernel)", "the real sensor, opt-in profile"),
            ("/proc polling", "unprivileged demo default"),
            ("A recording", "replay for tests and evaluation")]
    for i, (t, l) in enumerate(srcs):
        s.box(40 + i * 345, 35, 325, 84, t, [l])
        s.line([(202 + i * 345, 119), (202 + i * 345, 150), (550, 150)], head=False)
    s.line([(550, 150), (550, 186)])
    s.label(562, 172, "one JSON line per event: process start, file open, connect, DNS answer", anchor="start")
    s.box(40, 190, 1020, 84, "sources.py → reader.py", ["lines → typed events: Fork, Exec, Exit, FileOpen, Connect, Dns"])
    s.line([(550, 274), (550, 310)])
    s.box(40, 314, 1020, 210, "pipeline.py: pure, no I/O, for each event", accent=True)
    s.rows(58, 376, [("tree.py", "process tree keyed by (PID, start time), identity per exec"),
                     ("netmap.py", "IP → names from DNS answers (\"api.openai.com\")"),
                     ("enroll.py", "does this tree talk to an AI service? then score it"),
                     ("canary.py", "decoy file opened?"),
                     ("detectors/", "taint.py, agent_loop.py (CUSUM), lineage.py (off by default)"),
                     ("fusion.py", "evidence in bits, 10-minute half-life → agent_detected at 10 bits")])
    s.line([(300, 524), (300, 560)])
    s.line([(800, 524), (800, 560)])
    s.box(40, 564, 500, 84, "report.py", ["finding → contract event"])
    s.box(560, 564, 500, 84, "response.py", ["optional freeze / thaw of the agent's processes"])
    s.line([(300, 648), (300, 684)])
    s.box(40, 688, 1020, 84, "client.py", ["register, heartbeat, policy, batched events; the server being down never stops it"])
    s.line([(550, 772), (550, 808)])
    s.box(40, 812, 1020, 84, "Panopticon server :3000 → dashboard", ["the same four calls as every sensor"])
    s.save("edr-pipeline.svg")


def agent_pipeline() -> None:
    s = Svg(1260, 860, "Desktop agent: one process with a PAC server, a mitmproxy proxy and a local scan API; "
                       "requests are extracted, scanned by three DLP tiers, decided by policy, and masked "
                       "events go through a SQLite outbox to the server")
    s.box(60, 30, 430, 76, "Browser / curl / Python / Node", ["system PAC: only AI hosts go to the proxy"])
    s.box(720, 30, 360, 76, "Browser extension", ["sends pastes and files to scan"])
    s.group(30, 140, 1000, 690, "panopticon_agent (one process)", label_x=588)
    s.line([(275, 106), (275, 196)])
    s.line([(900, 106), (900, 196)])
    s.box(60, 200, 200, 84, "PAC server", ["127.0.0.1:8898"])
    s.box(300, 200, 260, 84, "mitmproxy", ["127.0.0.1:8899, AI hosts only"], accent=True)
    s.box(760, 200, 240, 84, "Local scan API", ["127.0.0.1:8897"])
    s.line([(260, 242), (296, 242)])
    s.line([(430, 284), (430, 330)])
    s.box(60, 334, 450, 84, "extract", ["request body, uploaded files, OCR for images"])
    s.box(560, 334, 440, 84, "dlp.scan", ["tier 1 checksums · tier 2 Presidio · tier 3 GLiNER"], accent=True)
    s.line([(510, 376), (556, 376)])
    s.line([(880, 284), (880, 330)])
    s.line([(780, 418), (780, 450), (285, 450), (285, 466)])
    s.box(60, 470, 450, 110, "policy.decide", ["pass · warn · redact · block (403)", "redact: the AI's answer → unredact, real values back"], accent=True)
    s.box(560, 470, 440, 110, "Tray + OS notice", ["the employee sees the company's coach message"])
    s.line([(510, 525), (556, 525)])
    s.line([(285, 580), (285, 616)])
    s.box(60, 620, 300, 84, "events", ["masked snippet + keyed hash"])
    s.box(390, 620, 280, 84, "outbox", ["SQLite on disk, survives restarts"])
    s.box(700, 620, 300, 84, "sync", ["register · heartbeat · batches"], accent=True)
    s.line([(360, 662), (386, 662)])
    s.line([(670, 662), (696, 662)])
    s.box(60, 734, 610, 76, "Scanner, every 5 minutes", ["exposed local AI servers, MCP servers in AI clients' configs"])
    s.line([(670, 772), (850, 772), (850, 708)])
    s.box(1070, 600, 165, 124, "Server :3000", ["Go + PostgreSQL", "→ Dashboard"])
    s.line([(1000, 650), (1066, 650)])
    s.line([(1066, 690), (1004, 690)], dashed=True)
    s.label(1033, 641, "events")
    s.label(1033, 708, "policy, key")
    s.save("agent-pipeline.svg")


def extension_flow() -> None:
    s = Svg(1100, 630, "Browser extension: in the AI site tab, hook.js in the page world wraps fetch, XHR and "
                       "WebSocket and asks content.js for a verdict; content.js scans, decides and shows a "
                       "banner; the service worker queues events and sends them to the server")
    s.group(30, 30, 1040, 330, "AI site tab")
    s.text(60, 92, "page world", size=13, color=MUTED, weight=600)
    s.text(470, 92, "isolated world (content scripts)", size=13, color=MUTED, weight=600)
    s.box(60, 110, 300, 150, "hook.js", ["wraps fetch, XHR and WebSocket", "holds the send until a verdict"])
    s.box(470, 110, 570, 220, "content.js", ["catches paste, Enter and the Send click (capture phase)"], accent=True)
    s.rows(490, 200, [("dlp.js", "scan(text) → matches"),
                      ("policy.js", "decide() → action"),
                      ("events.js", "mask, snippet, HMAC"),
                      ("ui.js", "banner in a Shadow DOM")], name_w=110, step=30)
    s.line([(360, 165), (466, 165)])
    s.line([(466, 215), (364, 215)])
    s.label(413, 156, "postMessage")
    s.label(413, 236, "verdict")
    s.line([(755, 330), (755, 400)])
    s.label(767, 372, "chrome.runtime.sendMessage", anchor="start")
    s.box(240, 404, 620, 84, "sw.js (service worker)", ["register · heartbeat · policy · event queue"], accent=True)
    s.line([(550, 488), (550, 524)])
    s.label(562, 510, "fetch, bearer token, batched", anchor="start")
    s.box(240, 528, 620, 70, "Panopticon server /api/", ["the same contract as the desktop agent"])
    s.save("extension-flow.svg")


def server_layout() -> None:
    s = Svg(1100, 870, "Go server: sensors with a bearer token and the dashboard with a session cookie reach "
                       "nginx on port 3000, which forwards /api/ to the Go server; the server validates, "
                       "scores, resolves policy and stores everything in PostgreSQL")
    s.box(40, 30, 480, 84, "Sensors", ["desktop agent, extension, EDR · bearer token"])
    s.box(580, 30, 480, 84, "Browser (dashboard)", ["session cookie (login on by default)"])
    s.line([(280, 114), (280, 145), (820, 145), (820, 114)], head=False)
    s.line([(550, 145), (550, 176)])
    s.box(40, 180, 1020, 76, "nginx :3000", ["serves the React app, forwards /api/ to the server"])
    s.line([(550, 256), (550, 292)])
    s.box(40, 296, 1020, 150, "server :8080 (Go, chi) · internal/api/", accent=True)
    s.rows(58, 358, [("sensor API", "register · heartbeat · policy · POST /api/events (rate-limited per sensor)"),
                     ("dashboard API", "overview · events + CSV · alerts · policies · endpoints · employees ·"),
                     ("", "AI tools · MCP servers · analytics · login / session / reveal")], name_w=150)
    s.line([(550, 446), (550, 482)])
    s.box(40, 486, 1020, 230, "internal/")
    s.rows(58, 548, [("contract", "validate every body against the contract (unknown fields refused)"),
                     ("scoring", "risk 0–100 per event, severity, employee risk, AI-tool lookup"),
                     ("policy", "effective policy = default → department → employee"),
                     ("privacy", "pseudonyms (emp-xxxx) when login is on"),
                     ("webhook", "signed alert webhook, 3 tries, always pseudonymised"),
                     ("jobs", "nightly retention + risk recompute; silent-sensor check every minute")], name_w=150, step=26)
    s.line([(550, 716), (550, 752)])
    s.box(40, 756, 1020, 84, "PostgreSQL 16 (official image)", ["migrations applied at start (internal/db), demo seed once"])
    s.save("server-layout.svg")


def dashboard_stack() -> None:
    s = Svg(1000, 560, "Dashboard: React pages use TanStack Query hooks, which call a small fetch client "
                       "with types generated from the contract; nginx serves the app and forwards /api/ "
                       "to the Go server")
    s.box(40, 30, 920, 84, "Browser: React 19 + React Router 7", ["pages/ and sentinel/: dock, workspaces, Inbox, search"], accent=True)
    s.line([(500, 114), (500, 170)])
    s.label(512, 147, "TanStack Query · src/api/hooks.ts: caching, polling for the live feed", anchor="start")
    s.box(40, 174, 920, 84, "src/api/client.ts", ["fetch /api/…, session cookie, server errors"])
    s.line([(500, 258), (500, 314)])
    s.label(512, 291, "types: src/api/types.ts, generated from contract/openapi.yaml", anchor="start")
    s.box(40, 318, 920, 84, "nginx :3000 (dashboard image)", ["serves the app, forwards /api/ to the Go server"])
    s.line([(500, 402), (500, 438)])
    s.box(40, 442, 920, 84, "Go server :8080", ["the dashboard API (contract/openapi.yaml)"])
    s.save("dashboard-stack.svg")


if __name__ == "__main__":
    architecture()
    prompt_journey()
    edr_pipeline()
    agent_pipeline()
    extension_flow()
    server_layout()
    dashboard_stack()
    print("wrote", ", ".join(p.name for p in sorted(OUT.glob("*.svg"))))
