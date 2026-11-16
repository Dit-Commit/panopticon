# Dashboard

React + Vite + Tailwind. Spec: [`../contract/FRONTEND.md`](../contract/FRONTEND.md).

## Run it (mock data, no backend needed)

Needs Node 22 or newer (`node -v`).

```bash
cd dashboard
npm ci
npm run dev
```

Open http://localhost:5173. All `/api` calls are answered by MSW from `src/mocks/data/*.json`
(copies of `contract/examples`). The live feed adds events every few seconds.

Add `?mock=error` or `?mock=empty` to any page URL to see the error and empty states.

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

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with mock data |
| `npm run dev:backend` | Dev server against the real API |
| `npm run build` | Type-check and build to `dist/` |
| `npm run types` | Regenerate `src/api/types.ts` from `contract/openapi.yaml` (never edit that file by hand) |
| `npm run sync-mocks` | Copy `contract/examples/*.json` into `src/mocks/data/` after the contract changes |

## Troubleshooting

- **Pages show "Couldn't load this" in `npm run dev`:** mocks didn't start. Open the browser console and look
  for the MSW message. Hard-refresh (Ctrl+Shift+R). Check that `public/mockServiceWorker.js` exists.
- **"Cannot find native binding" (rolldown) or "tsc is not recognized":** `node_modules` was installed on a
  different system. Windows and WSL can't share one `node_modules`. Pick one, delete `node_modules`, and run
  `npm ci` there. Don't delete `package-lock.json`.
- **Don't put settings in `.env.development`:** the root `.gitignore` ignores `.env.*`, so teammates won't get it.
  Mocks are on by default without any env file.
- **Don't upgrade TypeScript to 7:** `openapi-typescript` needs the TS 5 compiler API.
