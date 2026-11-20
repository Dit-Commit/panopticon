import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { ActionTaken } from '../../../api/schema';
import { athensStartOfDay, formatNumber, toIso, useNow } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { emptyOutcomes, isSensitive, outcomeNames, outcomes, wasStopped } from '../../model';
import { activityLink } from '../../weekly';
import { WidgetSettingsButton } from '../chrome';
import { WidgetState } from '../states';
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
  useData: (settings) => useActivity(true, Number(settings.range) === 30 ? 30 : 7),
  render: (activity, { settings }) => <OutcomeMix activity={activity} days={Number(settings.range) || 7} />,
});

function OutcomeMix({ activity, days }: { activity: ReturnType<typeof useActivity>; days: number }) {
  const today = athensStartOfDay(useNow());
  const from = toIso(athensStartOfDay(today, 1 - days));
  const until = toIso(athensStartOfDay(today, 1));
  const { counts, total, stoppedPct } = useMemo(() => {
    const counts = emptyOutcomes();
    let stopped = 0;
    let total = 0;
    for (const event of activity.data ?? []) {
      if (event.occurred_at < from || event.occurred_at >= until || !isSensitive(event)) continue;
      counts[event.action_taken]++;
      if (wasStopped(event)) stopped++;
      total++;
    }
    return { counts, total, stoppedPct: total ? Math.round((stopped / total) * 100) : null };
  }, [activity.data, from, until]);
  const inbox = (filters: Record<string, string> = {}) =>
    activityLink({ scope: 'sensitive', from, until, ...(days === 30 && { range: '30d' }), ...filters });
  const r = 48;
  const circumference = 2 * Math.PI * r;
  let offset = 0;

  return (
    <section className="s-xwidget">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title">
          <span className="s-tile-icon"><Icon name="insights" /></span>
          <div>
            <h2>Outcome split</h2>
            <p>{days === 1 ? 'Today · Athens' : `Last ${days} Athens days`}
              {total > 0 && ` · ${formatNumber(total)} ${total === 1 ? 'attempt' : 'attempts'}`}</p>
          </div>
        </div>
        <WidgetSettingsButton />
      </header>

      <WidgetState sources={[activity]} empty={!total && 'No attempts'} error="Outcome split unavailable">
        <div className="s-donut-layout">
          <div className="s-donut-wrap">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              {outcomes.map((outcome) => {
                const value = counts[outcome];
                if (!value) return null;
                const dash = (value / total) * circumference;
                const start = offset;
                offset += dash;
                return <Link key={outcome} to={inbox({ outcome })} tabIndex={-1}>
                  <circle cx="60" cy="60" r={r} fill="none" stroke={outcomeColor[outcome]} strokeWidth="14"
                    strokeDasharray={`${dash} ${circumference}`} strokeDashoffset={-start}>
                    <title>{outcomeNames[outcome]} · {formatNumber(value)}</title>
                  </circle>
                </Link>;
              })}
            </svg>
            <div className="s-donut-center">
              <strong>{stoppedPct}%</strong>
              <span>stopped</span>
            </div>
          </div>

          <ul className="s-donut-list" aria-label="Outcome counts">
            {outcomes.map((outcome) => {
              const label = <><span><i style={{ background: outcomeColor[outcome] }} aria-hidden="true" />
                {outcomeNames[outcome]}</span><strong>{formatNumber(counts[outcome])}</strong></>;
              return <li key={outcome}>{counts[outcome] > 0
                ? <Link to={inbox({ outcome })}>{label}</Link>
                : <span className="s-donut-legend-row">{label}</span>}</li>;
            })}
          </ul>
        </div>

        <div>
          <table className="sr-only">
            <caption>Sensitive attempts by outcome</caption>
            <thead><tr><th scope="col">Outcome</th><th scope="col">Attempts</th></tr></thead>
            <tbody>{outcomes.map((outcome) => <tr key={outcome}>
              <th scope="row">{outcomeNames[outcome]}</th><td>{formatNumber(counts[outcome])}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Link className="s-inline-link" to={inbox()}>Open in Inbox <Icon name="arrow" /></Link>
      </WidgetState>
    </section>
  );
}
