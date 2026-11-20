import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { ActionTaken } from '../../../api/schema';
import { athensStartOfDay, formatNumber, toIso } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { emptyOutcomes, isSensitive, outcomeNames, outcomes, wasStopped } from '../../model';
import { activityLink } from '../../weekly';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import './extraWidgets.css';

const outcomeColor: Record<ActionTaken, string> = {
  blocked: 'var(--outcome-blocked)',
  redacted: 'var(--outcome-redacted)',
  warned: 'var(--outcome-warned)',
  logged: 'var(--outcome-logged)',
};

export default defineWidget({
  type: 'outcome-mix',
  title: 'Outcome split',
  order: 2,
  category: 'Sensitive data',
  icon: 'insights',
  multiple: true,
  description: 'Radial breakdown of stopped vs continued sensitive-data attempts.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 4, h: 5 }, max: { w: 6, h: 6 } },
  presets: { S: { w: 4, h: 5 }, M: { w: 4, h: 5 }, L: { w: 6, h: 5 }, XL: { w: 6, h: 5 } },
  settings: [
    {
      key: 'range',
      label: 'Time range',
      default: '7',
      options: [
        { value: '1', label: 'Today' },
        { value: '7', label: 'Last 7 days' },
        { value: '30', label: 'Last 30 days' },
      ],
    },
  ],
  useData: () => useActivity(),
  render: (activity, { settings }) => {
    const days = Number(settings.range) || 7;
    const { counts, total, stoppedPct } = useMemo(() => {
      const start = toIso(athensStartOfDay(Date.now(), -(days - 1)));
      const acc = emptyOutcomes();
      let stopped = 0;
      let n = 0;
      for (const event of activity.data ?? []) {
        if (event.occurred_at < start || !isSensitive(event)) continue;
        acc[event.action_taken]++;
        if (wasStopped(event)) stopped++;
        n++;
      }
      return { counts: acc, total: n, stoppedPct: n > 0 ? Math.round((stopped / n) * 100) : 0 };
    }, [activity.data, days]);

    const r = 48;
    const c = 2 * Math.PI * r;
    let offset = 0;

    return (
      <section className="s-xwidget">
        <header className="s-xwidget-head">
          <div className="s-xwidget-title">
            <span className="s-tile-icon"><Icon name="insights" /></span>
            <div>
              <h2>Outcome split</h2>
              <p>{days === 1 ? 'Today' : `Last ${days} Athens days`} · {formatNumber(total)} attempts</p>
            </div>
          </div>
          <div className="s-xwidget-actions">
            <WidgetSettingsButton />
          </div>
        </header>

        <div className="s-donut-layout">
          <div className="s-donut-wrap">
            <svg viewBox="0 0 120 120" role="img" aria-label={`${stoppedPct}% of ${total} sensitive attempts stopped`}>
              <circle cx="60" cy="60" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="14" />
              {total > 0 && outcomes.map((outcome) => {
                const value = counts[outcome];
                if (!value) return null;
                const dash = (value / total) * c;
                const seg = (
                  <circle
                    key={outcome}
                    cx="60"
                    cy="60"
                    r={r}
                    fill="none"
                    stroke={outcomeColor[outcome]}
                    strokeWidth="14"
                    strokeDasharray={`${Math.max(2, dash - 2)} ${c}`}
                    strokeDashoffset={-offset}
                  />
                );
                offset += dash;
                return seg;
              })}
            </svg>
            <div className="s-donut-center">
              <strong>{stoppedPct}%</strong>
              <span>stopped</span>
            </div>
          </div>

          <ul className="s-donut-list">
            {outcomes.map((outcome) => (
              <li key={outcome}>
                <span>
                  <i style={{ background: outcomeColor[outcome] }} aria-hidden="true" />
                  {outcomeNames[outcome]}
                </span>
                <strong>{formatNumber(counts[outcome])}</strong>
              </li>
            ))}
          </ul>
        </div>

        <Link className="s-inline-link" to={activityLink({ scope: 'sensitive', ...(days === 30 && { range: '30d' }) })}>
          Open in Inbox <Icon name="arrow" />
        </Link>
      </section>
    );
  },
});
