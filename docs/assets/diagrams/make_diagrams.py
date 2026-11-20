"""Draws the README diagrams as SVG files (standard library only).

Run from the repo root:  python3 docs/assets/diagrams/make_diagrams.py
It writes architecture.svg and prompt-journey.svg next to this file. To change a diagram,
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

    def group(self, x, y, w, h, label):
        """A dashed area with a small uppercase label (a machine, a server)."""
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="16" fill="none" '
                 f'stroke="{BOX_EDGE}" stroke-dasharray="6 6"/>')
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


if __name__ == "__main__":
    architecture()
    prompt_journey()
    print("wrote", ", ".join(p.name for p in sorted(OUT.glob("*.svg"))))
