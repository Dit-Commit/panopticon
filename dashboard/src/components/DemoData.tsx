import { useDemoMode, useUpdateDemoMode } from '../api/hooks';
import { Value } from './Copy';
import { Drawer } from './Drawer';

export function DemoData({ onClose }: { onClose: () => void }) {
  const mode = useDemoMode();
  const update = useUpdateDemoMode();

  return (
    <Drawer title="Demo data" onClose={onClose}>
      <div className="space-y-3 text-sm text-ink-2">
        {mode.isError ? <ManualSteps /> : mode.data ? (
          <>
            <label className="flex w-fit items-center gap-2 font-semibold text-ink">
              <input
                type="checkbox"
                role="switch"
                checked={mode.data.show_demo}
                disabled={update.isPending}
                aria-describedby="demo-mode-help"
                className="size-4 accent-accent"
                onChange={(event) => update.mutate(event.target.checked)}
              />
              Show demo data
            </label>
            <p id="demo-mode-help">
              Turn this off to hide the sample organisation, demo sensors and their events without deleting anything. Switch back any time.
            </p>
            {update.isError && <p role="alert">{update.error.message}</p>}
          </>
        ) : <p role="status">Loading demo data settings…</p>}
      </div>
    </Drawer>
  );
}

function ManualSteps() {
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold text-ink">Switch it off</h3>
      <p className="mb-3">
        This server doesn’t have the one-click switch yet, so it’s done where the server runs, in the folder with{' '}
        <code className="font-mono text-xs">docker-compose.yaml</code>.
      </p>
      <p className="mb-1">
        <b className="text-ink">Just quiet the scripted traffic</b> (the seeded history stays):
      </p>
      <div className="mb-4">
        <Value text="docker compose stop traffic-gen agent-sim" what="the command that stops the demo traffic" />
      </div>
      <p className="mb-2">
        <b className="text-ink">Or keep only real data:</b>
      </p>
      <ol className="space-y-3">
        <li>
          <p className="mb-1">
            1. Create a file named <code className="font-mono text-xs">.env</code> there (or add to it) with this line:
          </p>
          <Value text="SEED_DEMO=false" what="the setting" />
        </li>
        <li>
          <p className="mb-1">2. Stop everything and delete the stored data (demo and real):</p>
          <Value text="docker compose down -v" what="the stop command" />
        </li>
        <li>
          <p className="mb-1">3. Start only the database, server and dashboard, without the demo containers:</p>
          <Value text="docker compose up --build -d db server dashboard" what="the start command" />
        </li>
      </ol>
      <p className="mt-3">Then reload this page and connect a browser extension: everything you see is real.</p>
    </section>
  );
}
