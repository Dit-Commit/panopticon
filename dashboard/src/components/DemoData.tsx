/**
 * "Demo data: on / Real data only" in the sidebar, and the panel it opens: what is simulated,
 * which sensors are real, and a button that switches the demo data off.
 *
 * The button needs GET /api/demo and POST /api/demo/stop, which are a PROPOSAL for the server
 * team (docs/proposals/demo-data-switch.md), not in the contract yet. A server without them answers
 * 404; the panel then says so and shows the manual steps instead. Until the server reports the
 * state itself, "on" is worked out from the sensors: seeded laptops (detail "demo seed…",
 * server migration 010) or a sensor of kind "demo" (the agent-headless container).
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useAgents, useDemoSwitch, useStopDemo } from '../api/hooks';
import type { DemoStatus, Endpoint } from '../api/schema';
import { btn, btnPrimary } from './Controls';
import { Value } from './Copy';
import { Drawer } from './Drawer';
import { Icon } from './Icons';
import { label } from '../lib/format';

const seededLaptop = (a: Endpoint) => (a.detail ?? '').startsWith('demo seed');

export function useDemoStatus() {
  const agents = useAgents();
  const server = useDemoSwitch();
  const all: Endpoint[] = agents.data ?? [];
  const seeded = all.filter(seededLaptop);
  const demo = all.filter((a) => a.kind === 'demo');
  // The EDR demo enrolls as the demo agent's employee ("Demo Workstation", OS user demo) with
  // kind edr: whatever runs as that employee is part of the demo too.
  const demoPeople = new Set(demo.map((a) => a.employee_id).filter(Boolean));
  const edrDemo = all.filter((a) => a.kind !== 'demo' && a.employee_id !== null && demoPeople.has(a.employee_id));
  const real = all.filter((a) => a.kind !== 'demo' && !seededLaptop(a) && !edrDemo.includes(a));
  const sw: DemoStatus | null = server.data ?? null;
  return {
    loaded: agents.isSuccess && !server.isPending,
    /** The server has the one-click switch. */
    supported: sw !== null,
    on: sw ? sw.active : seeded.length + demo.length > 0,
    seeded,
    demo,
    edrDemo,
    real,
  };
}

type Status = ReturnType<typeof useDemoStatus>;

export function DemoDataButton({ collapsed = false }: { collapsed?: boolean }) {
  const status = useDemoStatus();
  const [open, setOpen] = useState(false);
  if (!status.loaded) return null;
  const text = status.on ? 'Demo data: on' : 'Real data only';
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-tour="demo-data"
        title={collapsed ? `${text}: what is simulated` : undefined}
        aria-label={collapsed ? text : undefined}
        className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-surface-2 ${
          status.on ? 'border-sev-medium/60 text-ink' : 'border-ok/50 text-ink'
        } ${collapsed ? 'justify-center px-0' : ''}`}
      >
        <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${status.on ? 'bg-sev-medium' : 'bg-ok'}`} />
        {!collapsed && (
          <span className="min-w-0 flex-1">
            <span className="block">{text}</span>
            <span aria-hidden className="block text-[11px] font-normal text-ink-3">
              {status.on ? 'See it · switch it off' : 'No simulated data'}
            </span>
          </span>
        )}
      </button>
      {/* In <body>: the phone menu slides with a transform, which would make a fixed panel inside it menu-sized. */}
      {open && createPortal(<DemoPanel status={status} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function DemoPanel({ status, onClose }: { status: Status; onClose: () => void }) {
  return (
    <Drawer title="Demo data" onClose={onClose}>
      <div className="space-y-6 text-sm text-ink-2">
        <p
          className={`flex items-start gap-2 rounded-lg border p-3 ${status.on ? 'border-sev-medium/60 bg-sev-medium/10' : 'border-ok/50 bg-ok/10'}`}
        >
          <span aria-hidden className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${status.on ? 'bg-sev-medium' : 'bg-ok'}`} />
          <span className="text-ink">
            {status.on ? (
              <>
                <b>Simulated data is on.</b> Next to the real sensors, this server shows made-up data so every page has
                something to show.
              </>
            ) : (
              <>
                <b>Only real data.</b> No seeded laptops and no demo traffic: everything on the dashboard was reported by a
                real sensor, or typed by someone on the Try it page.
              </>
            )}
          </span>
        </p>

        {status.on && <Simulated status={status} />}
        {status.on && (status.supported ? <SwitchOff status={status} /> : <ManualSteps />)}

        <section>
          <h3 className="mb-2 text-sm font-semibold text-ink">Real sensors ({status.real.length})</h3>
          {status.real.length === 0 ? (
            <p>None yet. A browser you connect on the Browser extension page shows up here.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {status.real.slice(0, 6).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-ink">{a.hostname}</span>
                  <span className="shrink-0 text-xs text-ink-3">{label(a.kind)}</span>
                </li>
              ))}
              {status.real.length > 6 && <li className="px-3 py-2 text-xs text-ink-3">and {status.real.length - 6} more</li>}
            </ul>
          )}
        </section>

        {!status.on && (
          <p className="text-xs text-ink-3">
            The demo data comes back only with a fresh start of the stack:{' '}
            <code className="font-mono">docker compose down -v</code>, then <code className="font-mono">docker compose up --build -d</code>.
          </p>
        )}
      </div>
    </Drawer>
  );
}

function Simulated({ status }: { status: Status }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-ink">What is simulated</h3>
      <ul className="space-y-2">
        {status.seeded.length > 0 && (
          <li className="flex gap-2">
            <Icon name="sensor" className="mt-0.5 h-4 w-4 text-ink-3" />
            <span>
              <b className="text-ink">{status.seeded.length} seeded laptops</b> of 50 made-up employees, with 14 days of history.
              Nothing runs on them: the server keeps their status looking alive.
            </span>
          </li>
        )}
        {status.demo.length > 0 && (
          <li className="flex gap-2">
            <Icon name="server" className="mt-0.5 h-4 w-4 text-ink-3" />
            <span>
              <b className="text-ink">Demo traffic</b> through {status.demo.map((a) => a.hostname).join(', ')}: the real desktop
              agent in a container, fed made-up prompts every few seconds.
            </span>
          </li>
        )}
        <li className="flex gap-2">
          <Icon name="device" className="mt-0.5 h-4 w-4 text-ink-3" />
          <span>
            <b className="text-ink">The Linux EDR demo</b>
            {status.edrDemo.length > 0 ? <> ({status.edrDemo.map((a) => a.hostname).join(', ')})</> : ', when it runs'}: a
            scripted AI agent in a container that touches planted decoy files, watched by the real EDR sensor.
          </span>
        </li>
      </ul>
    </section>
  );
}

/** One click, with a confirmation: it deletes data on the server. */
function SwitchOff({ status }: { status: Status }) {
  const stop = useStopDemo();
  const [asking, setAsking] = useState(false);
  return (
    <section className="rounded-lg border border-line bg-surface-2/60 p-4">
      <h3 className="mb-1 text-sm font-semibold text-ink">Switch it off</h3>
      {!asking ? (
        <>
          <p className="mb-3">Keep only what real sensors report. The Try it page keeps working: what you type there is real.</p>
          <button type="button" onClick={() => setAsking(true)} className={`${btnPrimary} px-4 py-2 text-sm`}>
            Switch off demo data
          </button>
        </>
      ) : (
        <div role="group" aria-label="Confirm switching off demo data">
          <p className="mb-3 text-ink">
            This deletes {status.seeded.length > 0 ? <b>{status.seeded.length} demo laptops and their history</b> : 'the seeded demo data'}{' '}
            and the demo traffic’s events, and stops new demo traffic. Real sensors and what they reported stay. To get the demo
            back, the stack has to be started fresh.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => stop.mutate(undefined, { onSuccess: () => setAsking(false) })}
              disabled={stop.isPending}
              className={`${btnPrimary} px-4 py-2 text-sm`}
            >
              {stop.isPending ? 'Switching off…' : 'Yes, switch it off'}
            </button>
            <button type="button" onClick={() => setAsking(false)} disabled={stop.isPending} className={`${btn} px-4 py-2 text-sm`}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {stop.isError && (
        <p role="alert" className="mt-3 text-sev-critical">
          ⚠ Couldn’t switch it off: {stop.error instanceof Error ? stop.error.message : 'unknown error'}
        </p>
      )}
    </section>
  );
}

/** A server without the switch: the same result by hand. */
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
