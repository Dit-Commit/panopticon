import { Link } from 'react-router-dom';
import { formatNumber } from '../lib/format';

export type RankedItem = { key: string; label: string; count: number; to?: string };

/**
 * Ranked horizontal bars for one measure: a single hue, the value printed beside each bar
 * in ink, longest first. Rows link to the matching Logs filter when `to` is set.
 */
export function RankedBars({ items, unit = 'events' }: { items: RankedItem[]; unit?: string }) {
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <ul className="space-y-2.5">
      {items.map((i) => {
        const row = (
          <>
            <span className="mb-1 flex items-baseline justify-between gap-2">
              <span className="truncate text-sm font-medium text-ink group-hover:text-accent">{i.label}</span>
              <span className="text-sm text-ink-2 tabular-nums">{formatNumber(i.count)}</span>
            </span>
            <span className="block h-2 rounded-r bg-surface-2">
              <span className="block h-2 rounded-r bg-accent" style={{ width: `${Math.max(2, (i.count / max) * 100)}%` }} />
            </span>
          </>
        );
        const title = `${i.label}: ${formatNumber(i.count)} ${unit}`;
        return (
          <li key={i.key}>
            {i.to ? (
              <Link to={i.to} title={`${title}. Open in Logs`} className="group block rounded-md">
                {row}
              </Link>
            ) : (
              <div title={title} className="group">
                {row}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
