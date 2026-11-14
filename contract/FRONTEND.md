# Dashboard: what to build and how

React + Vite in `dashboard/`, served by nginx in Docker on port 3000. Built against mock data first, so it doesn't wait for the Go server.

## Pages, in build order

| # | Page | Calls | What it shows | Cut if late? |
|---|---|---|---|---|
| 1 | Overview | `GET /api/overview` (every 15 s), `GET /api/events?after_seq=&limit=20` (every 5 s), `GET /api/alerts?status=new&limit=5` | KPI cards (active sensors, events, blocked, redacted, high risk, open alerts), live feed, newest alerts, top AI tools | Never |
| 2 | Alerts | `GET /api/alerts`, `PATCH /api/alerts/{id}` | Queue of new alerts by severity; side panel with masked snippet, employee, device; Review / Dismiss with a note | Never |
| 3 | Logs | `GET /api/events` with filters + `cursor`, `GET /api/events/{id}`, `/api/export/events.csv` | Filterable table (date range, severity, type, action, tool, category, department, source, search), detail drawer, CSV export | Never |
| 4 | Policies | `GET/POST /api/policies`, `PUT/DELETE /api/policies/{id}`, `GET /api/departments`, `GET /api/employees`, `GET /api/ai-tools` | Default policy + overrides; mode, categories, allowed/blocked tools, coach message; "inherit" for nulls; 409 = "someone else changed this, reload" | Never (it's half the demo) |
| 5 | Endpoints | `GET /api/agents` (every 15 s) | Every sensor with kind (agent, extension, demo), OS, last seen, online/degraded/offline, policy version applied | Never (cheap) |
| 6 | Analytics | `GET /api/analytics/timeseries`, `GET /api/analytics/breakdown?by=…` | Stacked severity trend; by tool, department, category, action; the "Which teams sent client data to unapproved tools this week?" card | Keep the card even if the rest goes |
| 7 | AI tools | `GET /api/ai-tools`, `PATCH /api/ai-tools/{name}` | Inventory: tool, domains, risk rating, sanctioned toggle, users and events in 30 days | Merge into Policies if late |
| 8 | Employees + detail | `GET /api/employees`, `GET /api/employees/{id}` | Risk-ranked list; detail with devices, recent events, effective policy | First to cut |

The "which teams" card is one call: `/api/analytics/breakdown?by=department&event_type=dlp_match&sanctioned=false&from=<Monday 00:00 Athens>`.

## Setup

```bash
npm create vite@latest dashboard -- --template react-ts
cd dashboard
npm i react-router-dom @tanstack/react-query recharts
npm i -D msw openapi-typescript
npx openapi-typescript ../contract/openapi.yaml -o src/api/types.ts
npx msw init public
```

Add to `package.json` scripts:

```json
"types": "openapi-typescript ../contract/openapi.yaml -o src/api/types.ts",
"sync-mocks": "mkdir -p src/mocks/data && cp ../contract/examples/*.json src/mocks/data/"
```

Copying the examples into `src/mocks/data` keeps the Docker build simple: the build context stays `dashboard/` and nothing outside it is imported.

`vite.config.ts`, so `/api` reaches the real server in dev:

```ts
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
```

## Folder layout

```
dashboard/
├─ Dockerfile            node:22 build → nginx:1.27-alpine, copies nginx.conf
├─ nginx.conf            /api/ → server:8080, everything else → index.html
├─ public/mockServiceWorker.js
└─ src/
   ├─ api/types.ts       generated, never edit by hand
   ├─ api/client.ts      fetch wrapper: base '/api', JSON, throws the {"error"} message
   ├─ api/hooks.ts       useOverview, useEvents, useAlerts, … (TanStack Query)
   ├─ mocks/handlers.ts  MSW handlers returning src/mocks/data/*.json
   ├─ mocks/data/        copied from contract/examples
   ├─ components/        SeverityBadge, ActionBadge, KpiCard, EventTable, EventDrawer, EmptyState, ErrorState
   └─ pages/             Overview, Alerts, Logs, Policies, Endpoints, Analytics, AiTools, Employees
```

Start MSW only in dev with `VITE_USE_MOCKS=true`, so the Docker build always talks to the real server:

```ts
// main.tsx
if (import.meta.env.DEV && import.meta.env.VITE_USE_MOCKS === 'true') {
  const { worker } = await import('./mocks/browser');
  await worker.start({ onUnhandledRequest: 'bypass' });
}
```

## Data rules

- **Live feed:** keep the highest `seq` you have; poll `?after_seq=<it>&limit=20` every 5 s with TanStack Query's `refetchInterval`; prepend new items; keep at most 50.
- **Paging:** pass `next_cursor` back as `?cursor=`; `null` means the last page.
- **Times:** show in Europe/Athens with `Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', … })`; show "2 min ago" in the feed.
- **Policies:** in an override, `null` means "inherit". Show the inherited value greyed out, with a "Use default" control that sends `null`. Always send `expected_version`.
- **Unknown values:** `employee_id: null` → "Unknown employee"; `sanctioned: null` → "Not in catalog".
- **Severity colors** are the same in the dashboard and the extension banner: low, medium, high, critical.

## What earns the UX points (15%)

- Every page has a loading, empty and error state. With seed data there should never be a blank screen.
- Works at phone width; tables scroll inside their own box.
- Keyboard: every action reachable with Tab, visible focus, Enter/Escape in the drawer.
- Severity and status shown with text and color together, never color alone.
- Greek text in snippets renders correctly (it will, with a normal system font stack).
- Light and dark theme if time allows.

## Order for the week

| Day | Dashboard | Extension |
|---|---|---|
| Fri 13 | Vite app, router, layout, types, mocks | Manifest, options page |
| Sat 14 | Overview, Endpoints on mocks | Register + heartbeat against mocks or the server |
| Sun 15 | Alerts, Logs | `dlp.js`, paste and send on the demo chat page |
| Mon 16 | Switch to the real server; fix mismatches | Real ChatGPT end to end |
| Tue 17 | Policies, Analytics | Claude, Gemini, Copilot; blocked page |
| Wed 18 | AI tools, polish, empty/error states | Shared test set; header check with the desktop team |
| Thu 19 | Employees if time; README screenshots | Fresh-clone test; record the demo |
