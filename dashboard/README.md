# Dashboard

React + Vite + Tailwind. Spec: [`../contract/FRONTEND.md`](../contract/FRONTEND.md).

## Pages

| Page | What an analyst does there |
|---|---|
| **Overview** | Sensors online, today's events, blocks and masks, open alerts; live feed every 5 s; newest alerts; top AI tools |
| **Alerts** | Work the queue (most severe first): masked snippet, employee, device; review or dismiss with a note; undo |
| **Logs** | Every event with search and filters (period, severity, type, action, tool, data category, department, source, approval, account; on phones the last six fold under **More filters**); details drawer; CSV export |
| **Policies** | Default policy plus department and employee overrides; each setting can inherit; "what applies" preview; safe against two people saving at once |
| **Endpoints** | Every sensor (agent, extension, demo, EDR): online / degraded / offline, last seen, policy version applied |
| **Analytics** | "Which teams sent client data to unapproved AI tools this week?"; severity trend; breakdowns by tool, department, data category, action |
| **AI tools** | Inventory with users and events in 30 days; sanction a tool, change its risk rating or its domains |
| **Employees** | Risk-ranked list; detail with devices, policy in effect and recent events |
| **Browser extension** | Set the extension up in three steps: install (**Add to Chrome** once it's in the Web Store, else the `panopticon-extension.zip` download and Load unpacked), **Connect this browser** with one click (the page finds the installed extension; enrolling by hand stays as a fallback), try it with copyable test values. Enrolled browsers live |

Times are Europe/Athens. Every page has loading, empty and error states, works at phone width, and can be
used with the keyboard alone. Light and dark theme.

**Around the pages:**
- **Plain-language headers.** Every page says in one sentence what it shows. On most pages a
  **How it works** button opens numbered steps on where the data comes from (open on Overview at
  first). The open/closed state is remembered per page.
- **First-visit tour.** 12 short steps across the pages, each pointing at what it explains, with
  Next / Back / Skip (← → and Escape work too). It starts by itself once; `?tour=1` starts it any
  time. **Take the tour**, last in the sidebar, reopens it, and it pulses when the tour is closed
  early. Automated browsers (`navigator.webdriver`) never get it by themselves, so tests see the
  plain app.
- **Demo data** button (sidebar): says whether simulated data is on (seeded laptops, demo traffic,
  the EDR demo) and lists the real sensors. On a server with `GET /api/demo` it has a **Switch off
  demo data** button (it asks first). On today's server, which answers 404, it shows the three
  manual steps instead. The endpoints are a proposal with a ready contract patch:
  [`../docs/proposals/demo-data-switch.md`](../docs/proposals/demo-data-switch.md). `?mock=demoswitch`
  plays the proposed server in `npm run dev`.
- **Sidebar:** grouped (Monitor, Control, Sensors & people, Try it), with icons. It collapses to
  icons on desktop (remembered); on phones it slides in from the left.
- **Zoom:** no page scrolls sideways from 320 px to 2732 px wide (50 % to 400 % zoom on a laptop);
  content stops widening at 1600 px. Small fade-ins when pages and data appear. All motion is off
  when the system asks for reduced motion.

## Run it (mock data, no backend needed)

Needs Node 22 or newer (`node -v`).

```bash
cd dashboard
npm ci
npm run dev
```

Open http://localhost:5173. All `/api` calls are answered by MSW from `src/mocks/data/*.json`
(copies of `contract/examples`). The live feed adds events every few seconds.

Add `?mock=error` or `?mock=empty` to any page URL to see the error and empty states. Add `?mock=login` to try dashboard login (decision D4) with the mocks: the sign-in page, pseudonymized employees and Reveal. Demo accounts `analyst` / `analyst-demo` and `reviewer` / `reviewer-demo` (as in `.env.example`); it stays on for that tab until `?mock=nologin`. `/extension?mock=store` shows the Browser extension page as it looks once the store link is set (a made-up link). `?mock=demoswitch` plays the proposed `GET /api/demo` and `POST /api/demo/stop`, so the Demo data panel shows its one-click switch (stays on for the tab; `?mock=nodemoswitch` turns it off). Against the real server, login follows `DASHBOARD_LOGIN`: the dashboard asks `GET /api/session` and needs no setting of its own.

## Run against the real backend

**Everything in Docker** (what the judges run): from the repo root, `docker compose up --build`
(or `podman compose up --build`), then open http://localhost:3000. That's the built dashboard in nginx,
with `/api/` forwarded to the Go server and the demo seed loaded. Reset the database with `down -v`.

**Live-reload dev against the real API:** start the backend as above, then:

```bash
npm run dev:backend
```

`/api` is proxied to `http://localhost:3000`. To hit a bare `go run .` on :8080 instead:

```bash
API_TARGET=http://localhost:8080 npm run dev:backend            # macOS / Linux / Git Bash
$env:API_TARGET="http://localhost:8080"; npm run dev:backend   # PowerShell
```

## Tests

Four layers, each catching a different kind of mistake:

| Layer | Command | Checks | Needs |
|---|---|---|---|
| Unit | `npm test` | Athens time maths (DST, week start), policy inheritance and validation, event summaries | nothing |
| Contract | `npm test` | Every mock response against `contract/schemas`, so the mocks can't drift from the server | nothing |
| Live API | `npm run check:api -- <url>` | Every dashboard endpoint of a **running** server against the schemas; nginx routing, caching and headers on :3000; with `--write`, the whole sensor loop (register → heartbeat → policy → event → alert) | a running server |
| Browser | `npm run test:e2e` | Every page at desktop and phone size: no errors, no sideways scroll, accessibility (axe, WCAG 2.1 AA) in light and dark; error and empty states; the analyst flows (review an alert, filter logs, export CSV, edit a policy, add an override, sanction a tool) | a browser (below) |

```bash
npm test                                             # unit + contract, ~5 s
npm run check:api                                    # against docker compose on :3000
npm run check:api -- http://localhost:8080 --write   # against `go run .`, including the sensor loop
npm run test:e2e                                     # browser tests on mock data (starts vite on :5179)
PW_BASE_URL=http://localhost:3000 npm run test:e2e   # read-only browser tests against the docker stack
SCREENSHOTS=1 PW_BASE_URL=http://localhost:3000 npx playwright test e2e/pages.spec.ts   # README screenshots → docs/screenshots/
npx playwright show-report                           # what failed, with screenshots and traces
```

**Browser for the e2e tests.** Either run once `npx playwright install --with-deps chromium` (Linux and WSL
need the `--with-deps` system libraries; it asks for sudo), or use a browser you already have with
`PW_CHANNEL=msedge` or `PW_CHANNEL=chrome`.

`--write` leaves one test sensor (`api-check-…`) and one test event behind; `docker compose down -v` clears them.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with mock data |
| `npm run dev:backend` | Dev server against the real API |
| `npm run build` | Type-check and build to `dist/` |
| `npm test` | Unit and contract tests |
| `npm run test:e2e` | Browser tests (Playwright) |
| `npm run check:api -- <url>` | Check a running server against the contract |
| `npm run types` | Regenerate `src/api/types.ts` from `contract/openapi.yaml` (never edit that file by hand) |
| `npm run sync-mocks` | Copy `contract/examples/*.json` into `src/mocks/data/` after the contract changes |
| `npm run pack-extension` | Rebuild `public/downloads/panopticon-extension.zip` (the Browser extension page's download) from `../extension`; **run it after every extension change** and commit both files it writes. `npm test` fails while the zip is out of date. `-- --store` builds the Chrome Web Store upload (`../extension/store/README.md`) |

## Troubleshooting

- **Pages show "Couldn't load this" in `npm run dev`:** mocks didn't start. Open the browser console and look
  for the MSW message. Hard-refresh (Ctrl+Shift+R). Check that `public/mockServiceWorker.js` exists.
- **"Cannot find native binding" (rolldown) or "tsc is not recognized":** `node_modules` was installed on a
  different system. Windows and WSL can't share one `node_modules`. Pick one, delete `node_modules`, and run
  `npm ci` there. Don't delete `package-lock.json`.
- **Edits don't show up in `npm run dev` under WSL:** the repo is under `/mnt/c`, where Linux doesn't get file
  change events. Restart the dev server, or clone the repo inside WSL (`~/…`) instead.
- **Contract tests fail with "Promise.withResolvers is not a function":** Node is older than 22. Tests carry a
  fallback, but upgrade (`nvm install 22`) to match `package.json`.
- **Don't put settings in `.env.development`:** the root `.gitignore` ignores `.env.*`, so teammates won't get it.
  Mocks are on by default without any env file.
- **Don't upgrade TypeScript to 7:** `openapi-typescript` needs the TS 5 compiler API.
