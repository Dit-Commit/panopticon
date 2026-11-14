import type { ReactNode } from 'react';

export function Card({
  title,
  action,
  children,
  className = '',
  bodyClassName = 'p-4',
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={`min-w-0 rounded-xl border border-line bg-surface shadow-sm ${className}`}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          {title && <h2 className="text-sm font-semibold text-ink">{title}</h2>}
          {action}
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
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'default' | 'alert';
}) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {tone === 'alert' && <span aria-hidden className="h-2 w-2 rotate-45 rounded-[2px] bg-sev-critical" />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold text-ink sm:text-3xl">{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
      <h1 className="text-xl font-semibold text-ink sm:text-2xl">{title}</h1>
      {children && <div className="text-xs text-ink-3">{children}</div>}
    </div>
  );
}
