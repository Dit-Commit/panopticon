/**
 * The first-visit tour: a dozen short steps across the pages, each pointing at the part it explains.
 *
 * - Starts by itself on the first visit (nothing stored under KEY), or with ?tour=1 in the address.
 *   Not in automated browsers (navigator.webdriver), so tests see the plain app.
 * - Next / Back / Skip; Escape or ✕ closes; ← → move. Closing early makes the sidebar's
 *   "Take the tour" button pulse and says where it went, so it's easy to find again.
 * - Targets are elements with data-tour="…". A step whose target isn't on screen (a sidebar item
 *   on a phone, where the menu is closed) shows the card alone.
 * - The highlight is a ring and a dimmed page around the target; the page stays usable.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { btn, btnPrimary } from './Controls';

const KEY = 'panopticon.tour';
const DESKTOP = '(min-width: 1024px)';

type Step = {
  title: string;
  body: (where: string) => ReactNode;
  /** Go to this page first. */
  path?: string;
  /** data-tour values to point at, first one on screen wins. */
  target?: string[];
};

const STEPS: Step[] = [
  {
    path: '/',
    title: 'Welcome to Panopticon',
    body: () => (
      <>
        Employees paste company data (card numbers, IBANs, tax IDs, API keys) into AI chats. Panopticon catches it{' '}
        <b>on the laptop, before it leaves</b>, and shows the security team what happened. This takes about a minute.
      </>
    ),
  },
  {
    path: '/',
    target: ['how', 'how-button'],
    title: 'How it works',
    body: () => (
      <>
        Sensors check what goes to AI tools and act on the spot (warn, mask or block). They send the server only{' '}
        <b>masked</b> events; the server scores them. Every page has a <b>How it works</b> button like this one.
      </>
    ),
  },
  {
    path: '/',
    target: ['kpis'],
    title: 'Today at a glance',
    body: () => 'Live sensors, today’s events, what was blocked or masked, and open alerts that need a person. Refreshed every 15 seconds.',
  },
  {
    path: '/',
    target: ['feed'],
    title: 'The live feed',
    body: () => (
      <>
        Each event as it arrives. The grey line is the text <b>as the sensor masked it</b> (<code className="font-mono text-xs">GR16 **** … 695</code>):
        the original never reaches the server.
      </>
    ),
  },
  {
    path: '/alerts',
    target: ['page'],
    title: 'Alerts',
    body: () => 'Every high or critical event becomes an alert. Open one, add a note, mark it reviewed; who did it is recorded.',
  },
  {
    path: '/logs',
    target: ['page'],
    title: 'Logs',
    body: () => 'Every event, with filters (AI tool, data type, department, sensor, …) and CSV export. Click a row for all its details.',
  },
  {
    path: '/policies',
    target: ['page'],
    title: 'Policies: what sensors do',
    body: () => (
      <>
        Choose <b>log, warn, mask or block</b> for everyone, a department or one person. Sensors apply a saved change within
        about 30 seconds.
      </>
    ),
  },
  {
    path: '/endpoints',
    target: ['page'],
    title: 'Endpoints: the sensors',
    body: () => 'Desktop agents, browser extensions and Linux EDR sensors, each with its live status. They check in every 30 seconds.',
  },
  {
    target: ['nav'],
    title: 'Everything else',
    body: (where) => (
      <>
        Also in the {where}: <b>Analytics</b> (trends), <b>AI tools</b> (which services are allowed and how risky they are),{' '}
        <b>MCP servers</b> (tools that AI assistants on laptops can reach) and <b>Employees</b> (who is most at risk).
      </>
    ),
  },
  {
    target: ['nav-extension'],
    title: 'Try it yourself',
    body: () => (
      <>
        Install the <b>browser extension</b>, connect it with one click, paste a test card number into ChatGPT or Claude, and
        watch the event arrive here.
      </>
    ),
  },
  {
    target: ['demo-data'],
    title: 'Real or simulated?',
    body: () => 'Part of what you see is demo data, so the dashboard isn’t empty. This button shows what is simulated and how to run with real sensors only.',
  },
  {
    target: ['tour-button'],
    title: 'That’s it',
    body: (where) => <>Open this tour again any time from the bottom of the {where}.</>,
  },
];

type TourApi = { start: () => void; running: boolean; nudge: boolean };
const TourContext = createContext<TourApi>({ start: () => {}, running: false, nudge: false });
export const useTour = () => useContext(TourContext);

function stored(): string | null | undefined {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return undefined; // storage off: don't start by itself (it would on every page load)
  }
}

function remember(v: 'done' | 'closed') {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // storage off
  }
}

function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia?.(query).matches ?? true);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export function TourProvider({ children }: { children: ReactNode }) {
  const [step, setStep] = useState<number | null>(null);
  const [nudge, setNudge] = useState(false);
  const [toast, setToast] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const timers = useRef<number[]>([]);

  const start = useCallback(() => {
    setNudge(false);
    setToast(false);
    setStep(0);
  }, []);

  // First visit, or ?tour=1.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('tour') === '1';
    if (!asked && (navigator.webdriver || stored() !== null)) return;
    const t = window.setTimeout(start, asked ? 0 : 700);
    return () => window.clearTimeout(t);
  }, [start]);

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const current = step === null ? null : STEPS[step];
  useEffect(() => {
    if (current?.path && location.pathname !== current.path) navigate(current.path);
  }, [step]); // only when the step changes: the reader may wander off between steps

  const stop = (how: 'done' | 'closed') => {
    setStep(null);
    remember(how);
    if (how === 'closed') {
      setNudge(true);
      setToast(true);
      timers.current.push(window.setTimeout(() => setNudge(false), 5000), window.setTimeout(() => setToast(false), 6000));
    }
  };

  return (
    <TourContext.Provider value={{ start, running: step !== null, nudge }}>
      {children}
      {current && step !== null && (
        <TourCard
          step={step}
          total={STEPS.length}
          item={current}
          ready={!current.path || location.pathname === current.path}
          onBack={() => setStep(Math.max(0, step - 1))}
          onNext={() => (step === STEPS.length - 1 ? stop('done') : setStep(step + 1))}
          onClose={() => stop('closed')}
        />
      )}
      {toast && <ClosedToast onDone={() => setToast(false)} />}
    </TourContext.Provider>
  );
}

function ClosedToast({ onDone }: { onDone: () => void }) {
  const desktop = useMedia(DESKTOP);
  // Phones: at the top, so it doesn't cover the menu's "Take the tour" it points to (bottom of the menu).
  return (
    <div
      role="status"
      className="appear fixed top-16 left-4 z-[70] flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-ink shadow-xl lg:top-auto lg:bottom-4 lg:left-64"
    >
      <span>
        Tour closed. Open it again from <b>Take the tour</b> at the bottom of the {desktop ? 'sidebar' : 'menu'}.
      </span>
      <button type="button" onClick={onDone} className="rounded px-1.5 text-ink-3 hover:text-ink" aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}

type Box = { top: number; left: number; width: number; height: number };
const PAD = 6;
const GAP = 14;
const CARD_W = 360;

/** The first target on screen, followed through scrolling and resizing. */
function useTarget(names: string[] | undefined, ready: boolean, key: number) {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    setBox(null);
    if (!names || !ready) return;
    let el: HTMLElement | null = null;
    let tries = 0;
    let timer = 0;
    const find = () => {
      // Every match, not just the first: the sidebar exists twice (phone menu first, desktop after).
      for (const n of names) {
        for (const found of document.querySelectorAll<HTMLElement>(`[data-tour="${n}"]`)) {
          // Shown, not visibility:hidden (the phone menu while closed), and not slid off screen.
          if (found.getClientRects().length === 0 || !(found.checkVisibility?.({ visibilityProperty: true }) ?? true)) continue;
          const r = found.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth) return found;
        }
      }
      return null;
    };
    const measure = () => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      setBox({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    const look = () => {
      el = find();
      if (el) {
        const tall = el.getBoundingClientRect().height > window.innerHeight * 0.6;
        const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ block: tall ? 'start' : 'center', behavior: smooth ? 'smooth' : 'auto' });
        measure();
        timer = window.setTimeout(measure, 450); // after a smooth scroll
      } else if (tries++ < 30) {
        timer = window.setTimeout(look, 100); // the page may still be loading
      }
    };
    look();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [key, ready]); // `names` belongs to the step, and `key` is the step
  return box;
}

function TourCard({
  step,
  total,
  item,
  ready,
  onBack,
  onNext,
  onClose,
}: {
  step: number;
  total: number;
  item: Step;
  ready: boolean;
  onBack: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const desktop = useMedia(DESKTOP);
  const wide = useMedia('(min-width: 640px)');
  const box = useTarget(item.target, ready, step);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const last = step === total - 1;
  const keys = useRef({ onBack, onNext, onClose });
  keys.current = { onBack, onNext, onClose };

  // Focus the card when the tour opens, so the keyboard is in it; give it back afterwards.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    card.current?.focus({ preventScroll: true });
    return () => opener?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Escape') keys.current.onClose();
      else if (e.key === 'ArrowRight') keys.current.onNext();
      else if (e.key === 'ArrowLeft') keys.current.onBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Beside the target if there's room (right, left, below, above), else bottom right.
  useLayoutEffect(() => {
    if (!wide) return setPos(null);
    const h = card.current?.offsetHeight ?? 240;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clampTop = (t: number) => Math.min(Math.max(16, t), vh - h - 16);
    const clampLeft = (l: number) => Math.min(Math.max(16, l), vw - CARD_W - 16);
    if (!box) return setPos(null);
    if (box.left + box.width + GAP + CARD_W + 16 <= vw) return setPos({ top: clampTop(box.top), left: box.left + box.width + GAP });
    if (box.left - GAP - CARD_W >= 16) return setPos({ top: clampTop(box.top), left: box.left - GAP - CARD_W });
    if (box.top + box.height + GAP + h + 16 <= vh) return setPos({ top: box.top + box.height + GAP, left: clampLeft(box.left) });
    if (box.top - GAP - h >= 16) return setPos({ top: box.top - GAP - h, left: clampLeft(box.left) });
    setPos({ top: vh - h - 16, left: vw - CARD_W - 16 });
  }, [box, wide, step]);

  const where = desktop ? 'sidebar' : 'menu';
  const placed = wide && pos ? { top: pos.top, left: pos.left, width: CARD_W } : undefined;

  return (
    <>
      {/* Dim the page, with a hole and a ring around the target; clicks go through. */}
      {box ? (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[55] rounded-xl ring-2 ring-accent transition-all duration-300 ease-out"
          style={{
            top: Math.max(4, box.top - PAD),
            left: Math.max(4, box.left - PAD),
            width: Math.min(box.width + PAD * 2, window.innerWidth - 8),
            height: Math.min(box.height + PAD * 2, window.innerHeight - 8),
            boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.45)',
          }}
        />
      ) : (
        <div aria-hidden className="fade-in pointer-events-none fixed inset-0 z-[55] bg-black/45" />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="false"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-b`}
        tabIndex={-1}
        data-testid="tour"
        className={`fixed z-[60] rounded-xl border border-line bg-surface p-4 text-ink shadow-2xl outline-none transition-[top,left] duration-300 ease-out ${
          placed ? '' : wide ? 'bottom-6 left-1/2 w-[380px] -translate-x-1/2 lg:left-[calc(50%+7.5rem)]' : 'inset-x-3 bottom-3'
        }`}
        style={placed}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-3">
            Step {step + 1} of {total}
          </span>
          <button type="button" onClick={onClose} aria-label="Close tour" className="rounded px-1.5 py-0.5 text-ink-3 hover:bg-surface-2 hover:text-ink">
            ✕
          </button>
        </div>
        <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-surface-2">
          <div className="h-1 rounded-full bg-accent transition-[width] duration-300" style={{ width: `${((step + 1) / total) * 100}%` }} />
        </div>
        {/* The live region stays; only its content is re-made per step (for the fade), so each step is read out. */}
        <div aria-live="polite">
          <div key={step} className="appear">
            <h2 id={`${id}-t`} className="mt-3 text-base font-semibold text-ink">
              {item.title}
            </h2>
            <p id={`${id}-b`} className="mt-1 text-sm leading-relaxed text-ink-2">
              {item.body(where)}
            </p>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button type="button" onClick={onClose} className="text-xs font-medium text-ink-3 hover:text-ink hover:underline">
            Skip tour
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onBack} disabled={step === 0} className={`${btn} px-3 py-1.5`}>
              ← Back
            </button>
            <button type="button" onClick={onNext} className={`${btnPrimary} px-3 py-1.5`}>
              {last ? 'Finish' : 'Next →'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
