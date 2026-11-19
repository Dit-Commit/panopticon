import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon, type IconName } from './Icons';

export function Card({
  title,
  action,
  children,
  className = '',
  bodyClassName = 'p-4',
  ...rest
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  'data-tour'?: string;
}) {
  return (
    <section className={`min-w-0 rounded-xl border border-line bg-surface shadow-sm ${className}`} {...rest}>
      {(title || action) && (
        // Wraps instead of squeezing: a short action ("Alert queue →") moves under the title whole
        // rather than breaking in two; a wide one (a filter row) gets the full width and wraps itself.
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          {title && <h2 className="min-w-0 text-sm font-semibold text-ink">{title}</h2>}
          {action && <div className="min-w-0 max-w-full">{action}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Stat tile: label, value, optional sub-line. Value uses proportional figures. */
export function KpiCard({
  label,
  value,
  sub,
  tone = 'default',
  style,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'default' | 'alert';
  style?: CSSProperties;
}) {
  return (
    <div className="appear min-w-0 rounded-xl border border-line bg-surface p-4 shadow-sm" style={style}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {tone === 'alert' && <span aria-hidden className="h-2 w-2 rotate-45 rounded-[2px] bg-sev-critical" />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold text-ink tabular-nums sm:text-3xl">{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

/** One step of "How it works": what happens, in plain words, and a real example of it. */
export type HowStep = { title: string; text: ReactNode; icon?: IconName; example?: ReactNode };

const HOW_COLS: Record<number, string> = { 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4', 5: 'lg:grid-cols-5' };

/**
 * Steps as a flow: top to bottom on narrow screens, left to right from 1024 px, joined by a line
 * from each step's icon to the next.
 */
function HowFlow({ steps }: { steps: HowStep[] }) {
  return (
    <ol className={`grid gap-5 ${HOW_COLS[steps.length] ?? 'lg:grid-cols-4'}`}>
      {steps.map((s, i) => (
        <li key={s.title} className="appear relative flex gap-3 lg:flex-col lg:gap-3" style={{ animationDelay: `${i * 70}ms` }}>
          {i < steps.length - 1 && (
            <span
              aria-hidden
              className="absolute top-11 -bottom-5 left-[19px] w-px bg-accent/35 lg:top-[19px] lg:right-[-1.25rem] lg:bottom-auto lg:left-12 lg:h-px lg:w-auto"
            />
          )}
          <span
            aria-hidden
            className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent ring-4 ring-surface"
          >
            <Icon name={s.icon ?? 'info'} className="h-5 w-5" />
          </span>
          <div className="min-w-0 pb-1">
            <p className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">Step {i + 1}</p>
            <p className="mt-0.5 text-sm font-semibold text-ink">{s.title}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{s.text}</p>
            {s.example && (
              <p className="mt-2 rounded-md border border-line bg-surface-2/70 px-2 py-1.5 font-mono text-[11px] leading-snug text-ink-2 [overflow-wrap:anywhere]">
                <span className="mr-1 font-sans font-semibold text-ink-3">e.g.</span>
                {s.example}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function useRemembered(key: string, fallback: boolean) {
  const [value, setValue] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === 'open';
    } catch {
      return fallback;
    }
  });
  const set = (v: boolean) => {
    setValue(v);
    try {
      localStorage.setItem(key, v ? 'open' : 'closed');
    } catch {
      // storage off: remembered for this visit only
    }
  };
  return [value, set] as const;
}

/**
 * Page title, one plain sentence saying what the page shows, small facts on the right
 * (`children`), and an optional "How it works" panel: numbered steps that explain where the
 * page's data comes from. The panel's open/closed state is remembered per page.
 */
export function PageHeader({
  title,
  children,
  description,
  how,
  howTitle,
  howIntro,
  howDefaultOpen = false,
  howFooter,
}: {
  title: string;
  children?: ReactNode;
  description?: ReactNode;
  how?: HowStep[];
  /** Heading of the panel; "How <title> works" if not given. */
  howTitle?: string;
  /** One sentence under that heading: the idea, before the steps. */
  howIntro?: ReactNode;
  howDefaultOpen?: boolean;
  howFooter?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useRemembered(`panopticon.how.${title}`, howDefaultOpen);
  return (
    <div className="mb-5" data-tour="page">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 max-w-3xl">
          <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">{title}</h1>
          {description && <p className="mt-1 text-sm leading-relaxed text-ink-2">{description}</p>}
        </div>
        {(children || how) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:pt-1.5">
            {children && <div className="text-xs text-ink-3">{children}</div>}
            {how && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`${id}-how`}
                onClick={() => setOpen(!open)}
                data-tour="how-button"
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  open ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink'
                }`}
              >
                <Icon name="info" className="h-3.5 w-3.5" />
                How it works
                <span aria-hidden className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`}>
                  ▾
                </span>
              </button>
            )}
          </div>
        )}
      </div>
      {how && open && (
        <section
          id={`${id}-how`}
          aria-labelledby={`${id}-how-title`}
          data-tour="how"
          className="appear mt-4 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5"
        >
          <div className="mb-5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id={`${id}-how-title`} className="text-base font-semibold text-ink">
                {howTitle ?? `How ${title} works`}
              </h2>
              {howIntro && <p className="mt-0.5 text-sm text-ink-2">{howIntro}</p>}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-ink-3 hover:bg-surface-2 hover:text-ink"
            >
              Hide
            </button>
          </div>
          <HowFlow steps={how} />
          {howFooter && <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">{howFooter}</div>}
        </section>
      )}
    </div>
  );
}
