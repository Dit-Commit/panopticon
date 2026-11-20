# Sentinel dashboard: visual rules

Decided by the owner (Fri 20 Nov): **calm everywhere, cinematic in exactly three moments.** Every change to the dashboard follows this file. If a change needs to break a rule, ask first.

## Calm (the default for every screen)
- **Near-monochrome.** Graphite neutrals for surfaces, text and lines; **one accent** (teal, `--s-accent`) for interaction (focus, selection, primary button, active dock item).
- **Colour means something or it isn't there.** Outcome colours (`--outcome-blocked|redacted|warned|logged`) and severity are the only other colours. No decorative gradients, glows, glass, shadows heavier than one soft elevation level, or coloured card backgrounds.
- **Whitespace over borders.** Group by spacing first; use at most one hairline (1 px, low-contrast) where spacing is not enough. Never boxes inside boxes.
- **Typography does the hierarchy.** IBM Plex Sans; JetBrains Mono only for identifiers (hostnames, hashes, process chains). One big number per card at most. Tabular figures for every count.
- **Few sizes.** Spacing scale 4/8/12/16/24/32/48; radius one value for cards, one for controls; type scale of at most 6 steps. Use the existing tokens in `src/sentinel/design.css`; add a token rather than a one-off value.
- **Both themes.** Every change checked in light and dark Graphite; contrast WCAG AA for text, 3:1 for marks and focus rings.

## Charts
- **One message per chart; the title says the takeaway** ("Most stops were IBANs pasted into ChatGPT"), a quiet subtitle states range and source ("Last 7 days · Athens time · all sensors").
- **Direct labels** on lines, bars and segments; legends only when direct labels don't fit.
- **Honest axes:** bars start at zero; any non-linear or broken scale is labelled on the plot. No invented comparisons (if the previous period isn't loaded, show no delta).
- **Ink only where data is:** no chart borders, at most 3 faint gridlines, no 3D, no drop shadows. Thin strokes (1.5 px lines), generous plot area.
- **Every mark is inspectable:** tooltip with the exact value, link to the underlying events (same time range and filters as the chart), keyboard path, and an sr-only table that does not widen the page (wrap the table in a div: main's cb4fc3a).
- **States:** skeleton while loading, an explicit "No data in this range" empty state, an error state with Retry. **A failed request never looks like good news** (no "0% stopped" or "No unapproved tools" on error).
- **Motion:** data changes tween (≤ 300 ms); resizing never jumps (keep old layout during the gesture, settle once).

## Where diagrams live (owner, Fri 20)
- **Charts and diagrams live only in widgets** (Home boards: Overview, Analysis), where people choose and size them.
- **Pages** (Inbox, People, person detail, Devices, AI tools, Policies, Logs, MCP, Help) show lists, tables and details: counts, chips, badges and short text, **no charts or sparklines**. A page that needs a time dimension uses a filter (e.g. day chips with counts), not a plot.
- **Exception:** a small figure that explains a decision (EDR "Why was this flagged?": process chain, evidence bits, taint flow) is evidence, not decoration, and stays in the detail view.

## Motion (calm)
Feedback ~120 ms, layout settles 160-200 ms, entrances ≤ 320 ms, easing `cubic-bezier(.2,.65,.3,1)`. Nothing loops or moves on its own on a normal screen, with one exception (owner, Fri 20 Nov): the page's background glows drift and shift hue very slowly (48 s loop, 5 updates a second, `glass.css`). `prefers-reduced-motion` and the app's reduced-motion setting turn off all non-essential motion.

## The three cinematic moments (the ONLY places where richer visuals are allowed)
1. **Login screen:** dark, Conway's Game of Life in the background on a canvas at low contrast (~10 fps, paused when the tab is hidden, off under reduced motion). Live events seed gliders when the server is reachable; blocked ones leave a cell that dies.
2. **Live arrival of a new event** (the demo loop): the new dot glides into the hero chart with a brief glow ring, the incident slides into the Inbox with a short highlight, one grouped toast. ≤ 1.2 s total, then calm again.
3. **Presenter mode** (if built): dark, large type, focused one-story-per-screen.
