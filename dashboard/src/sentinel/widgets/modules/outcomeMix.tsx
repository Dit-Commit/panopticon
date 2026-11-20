import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { ActionTaken } from '../../../api/schema';
import { athensStartOfDay, formatNumber, toIso, useNow } from '../../../lib/format';
import { useCoveredActivity } from '../../data';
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
  description: 'One bar showing how many sensitive attempts were stopped, redacted, warned or only logged.',
  sizes: { min: { w: 4, h: 2 }, default: { w: 6, h: 3 }, max: { w: 12, h: 6 } },
  presets: { S: { w: 4, h: 3 }, M: { w: 6, h: 3 }, L: { w: 8, h: 3 }, XL: { w: 12, h: 3 } },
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
  useData: (settings) => useCoveredActivity(Number(settings.range) === 30 ? 30 : 7),
  render: (activity, { settings }) => <OutcomeMix activity={activity} days={Number(settings.range) || 7} />,
});

function OutcomeMix({ activity, days }: { activity: ReturnType<typeof useCoveredActivity>; days: number }) {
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
  const stoppedCount = counts.blocked + counts.redacted;
  const title = total ? `${stoppedPct}% of ${formatNumber(total)} ${total === 1 ? 'attempt' : 'attempts'} stopped` : 'Outcome split';

  return (
    <section className="s-xwidget">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title">
          <div>
            <h2>{title}</h2>
            <p>{days === 1 ? 'Today' : `Last ${days} days`} · all sensors</p>
          </div>
        </div>
        <WidgetSettingsButton />
      </header>

      <WidgetState sources={[activity.waiting ? { ...activity, isPending: true, data: undefined } : activity]} empty={!total && 'No attempts'} error="Outcome split unavailable">
        <div className="s-mix">
          {/* The bar's segments are mouse shortcuts (links); keyboard and screen readers use the list below,
              so the bar is hidden from them rather than an image wrapping links (axe: nested-interactive). */}
          <p className="sr-only">{`${formatNumber(stoppedCount)} of ${formatNumber(total)} attempts stopped`}</p>
          <div className="s-mix-bar" aria-hidden="true">
            {outcomes.map((outcome) => counts[outcome] > 0 && <Link key={outcome} to={inbox({ outcome })} tabIndex={-1}
              title={`${outcomeNames[outcome]} · ${formatNumber(counts[outcome])} (${Math.round(counts[outcome] / total * 100)}%)`}
              style={{ width: `${counts[outcome] / total * 100}%`, background: outcomeColor[outcome] }} />)}
          </div>
          <ul className="s-mix-list" aria-label="Outcome counts">
            {outcomes.map((outcome) => <li key={outcome}>{counts[outcome] > 0
              ? <Link to={inbox({ outcome })}><i style={{ background: outcomeColor[outcome] }} aria-hidden="true" />{outcomeNames[outcome]} <strong>{formatNumber(counts[outcome])}</strong></Link>
              : <span><i style={{ background: outcomeColor[outcome] }} aria-hidden="true" />{outcomeNames[outcome]} <strong>0</strong></span>}</li>)}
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
