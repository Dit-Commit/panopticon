# Dashboard

<!-- nav -->
[Overview](../README.md) · [Desktop agent](../agent/README.md) · [Extension](../extension/README.md) · [EDR](../edr/README.md) · [Server](../server/README.md) · **Dashboard** · [Contract](../contract/README.md) · [Testing](../docs/TESTING.md) · [All docs](../README.md#documentation-map)

Where security analysts see what was sent to AI tools, review incidents, and set the policy every
sensor follows. React 19, Vite, Tailwind, TanStack Query. It runs at **http://127.0.0.1:3000** with
the rest of the stack.

![Home: stopped attempts, the week's most important incidents, shadow AI and risky people](../docs/screenshots/overview-desktop.png)

## Pages

| Page | What an analyst does there |
|---|---|
| **Home** | *Overview* and *Analysis* workspaces of widgets: stopped attempts, most important incidents, shadow AI radar, risk by person, trends by tool, team and data type, live feed. Layouts are editable, and you can add your own workspaces. |
| **Inbox** | Review incidents with masked evidence, resolve or dismiss them with a note, and undo. Keyboard: J / K to move, E to resolve, D to dismiss. |
| **Logs** | Every event, with search and filters, a details drawer and CSV export |
| **Policies** | Company default, with department and person overrides that inherit field by field. A plain-language summary shows what applies. Changes reach every sensor within about 30 s. |
| **AI tools** | Shadow-AI inventory with risk ratings: approve or revoke a tool |
| **MCP servers** | MCP servers found on machines: allow or flag them |
| **People** | Risk-ranked people with their devices, the policy in effect and recent events. With login on, people are pseudonyms; a reviewer can reveal one, and every reveal is logged. |
| **Devices** | Every sensor (desktop agent, extension, EDR): online, degraded or offline, last seen, policy version |
| **Browser extension** | Install the extension, connect it in one click, and try it with copyable test values |

| Inbox | Policies |
|---|---|
| ![Inbox](../docs/screenshots/alerts-desktop.png) | ![Policies](../docs/screenshots/policies-desktop.png) |

**Around the pages:** **Ctrl K** search across people, events, tools and pages (Greek and Latin
spellings find each other: "maria" finds "Μαρία"), a first-visit tour (`?tour=1`), **How it works**
guides on every main page, and light and dark themes. Every page works at phone width and with the
keyboard alone, and passes axe (WCAG 2.1 AA) checks in both themes. Times are shown in Europe/Athens.

## Sign-in

Login is on by default. The sign-in screen has one-click buttons for the public demo accounts
`analyst` / `analyst-demo` and `reviewer` / `reviewer-demo`. Analysts see pseudonyms (`emp-34ca`),
and only a reviewer can reveal a name. For a real deployment, set your own `DASHBOARD_USERS` and build
with `VITE_DEMO_LOGIN=off`.

## Architecture

<p align="center"><img src="../docs/assets/diagrams/dashboard-stack.svg" alt="Dashboard: React pages use TanStack Query hooks, which call a small fetch client with types generated from the contract; nginx on port 3000 serves the app and forwards /api/ to the Go server" width="100%"></p>

<details><summary>Text version</summary>

```
 Browser:  React 19 + React Router 7     pages/ and sentinel/ (dock, workspaces, Inbox, search)
             │ TanStack Query            src/api/hooks.ts: caching, polling for the live feed
             ▼
           src/api/client.ts             fetch /api/…, session cookie, server errors
             │ types                     src/api/types.ts, generated from contract/openapi.yaml
             ▼
 nginx :3000 (dashboard image)           serves the app, forwards /api/ to the Go server :8080
```

</details>

Types are generated from the [contract](../contract/), so a server change that breaks it shows up as
a type error here. Without a backend, Mock Service Worker (`src/mocks/`) answers every `/api/` call
from `contract/examples/`.

## Run it

```bash
# with the whole stack (what the judges run), from the repo root
docker compose up --build                 # → http://127.0.0.1:3000

# on its own, with mock data (Node 22+)
cd dashboard && npm ci && npm run dev     # → http://localhost:5173

# live reload against the running stack
npm run dev:backend                       # /api → http://localhost:3000 (API_TARGET=… to change it)
```

With mock data, add `?mock=error`, `?mock=empty` or `?mock=login` to any URL to see those states.

## Tests

| Layer | Command | What it checks | Result |
|---|---|---|---|
| Unit + contract | `npm test` | Athens time maths, policy inheritance, search, and every mock response against `contract/schemas` | 608 / 608 |
| Browser | `npm run test:e2e` | Every page at desktop and phone size: no errors, no sideways scroll, axe in light and dark, the analyst flows (review, filter, export, edit policy, approve a tool, reveal a name) | 191 passed, 0 failed |
| Live API | `npm run check:api -- <url>` | A running server against the contract; with `--write`, the whole sensor loop | needs the stack |

`npm run build` type-checks and builds. The e2e tests need Chromium once
(`npx playwright install chromium`), or use your browser with `PW_CHANNEL=chrome`.
`SCREENSHOTS=1 npx playwright test e2e/pages.spec.ts --project=desktop` regenerates the screenshots
in `docs/screenshots/`.

## Scripts

| Command | What it does |
|---|---|
| `npm run types` | Regenerate `src/api/types.ts` from `contract/openapi.yaml` (never edit it by hand) |
| `npm run sync-mocks` | Copy `contract/examples/*.json` into `src/mocks/data/` after a contract change |
| `npm run pack-extension` | Rebuild the extension download (`public/downloads/panopticon-extension.zip`). **Run it after every extension change**; `npm test` fails while the zip is out of date. `-- --store` builds the Chrome Web Store upload. |

## Troubleshooting

- **"Couldn't load this" in `npm run dev`:** the mocks didn't start. Hard-refresh, and check that
  `public/mockServiceWorker.js` exists.
- **"Cannot find native binding" or "tsc is not recognized":** `node_modules` came from another OS.
  Windows and WSL can't share one. Delete it and run `npm ci` where you work.
- **Edits don't show under WSL:** the repo is on `/mnt/c`, which sends no file events. Restart the dev
  server, or clone inside WSL.
- **Keep TypeScript on 5.x:** `openapi-typescript` needs the TS 5 compiler API.
- **No settings in `.env.*` files:** the root `.gitignore` ignores them, so teammates never get them.
