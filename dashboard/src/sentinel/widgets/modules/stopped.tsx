import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { athensStartOfDay, formatNumber, toIso } from '../../../lib/format';
import { prefetchEvent, useActivity } from '../../data';
import { Icon } from '../../icons';
import { Metric } from '../../Metric';
import { emptyOutcomes, incidents, since, sortIncidents, toolName, wasStopped } from '../../model';
import { pulseOutcome } from '../../motion';
import { LoadError, Outcome } from '../../presentation';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';

function StoppedOutcome({ action, arrival }: { action: 'blocked' | 'redacted'; arrival: number }) {
  const chip = useRef<HTMLSpanElement>(null);
  const previous = useRef(arrival);
  useLayoutEffect(() => {
    if (arrival > previous.current) pulseOutcome(chip.current);
    previous.current = Math.max(arrival, previous.current);
  }, [arrival]);
  return <Outcome ref={chip} action={action} />;
}

function useStopped() {
  const activity = useActivity();
  const start = toIso(athensStartOfDay());
  const summary = useMemo(() => {
    const today = (activity.data ?? []).filter((event) => event.occurred_at >= start && wasStopped(event));
    const counts = emptyOutcomes();
    const arrivals = emptyOutcomes();
    for (const event of today) {
      counts[event.action_taken]++;
      if (Date.now() - Date.parse(event.received_at) <= 120_000) arrivals[event.action_taken] = Math.max(arrivals[event.action_taken], event.seq);
    }
    const groups = incidents(today.map((event) => ({ event }))).sort((a, b) => sortIncidents(a, b));
    return { counts, arrivals, top: groups.find(({ lead }) => lead.event.action_taken === 'blocked') ?? groups[0] };
  }, [activity.data, start]);
  return { activity, start, ...summary };
}

function Stopped({ data }: { data: ReturnType<typeof useStopped> }) {
  const heading = useId();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const { activity, counts, arrivals, top, start } = data;
  return <div className="s-today-digest"><section aria-labelledby={heading}>
    <div className="s-section-title">
      <span className="s-tile-icon s-stopped-icon"><Icon name="stop" /></span>
      <div><h2 id={heading}>What Sentinel stopped</h2><p>Today</p></div>
      <WidgetSettingsButton />
    </div>
    {activity.isPending ? <div className="s-digest-skeleton" role="status" aria-label="Loading stopped activity"><i /><i /></div>
      : activity.isError && !activity.data ? <LoadError error={activity.error} retry={activity.refetch} />
      : top ? <>
        <div className="s-stopped-counts">
          {(['blocked', 'redacted'] as const).map((action) => <span key={action}>
            <StoppedOutcome action={action} arrival={arrivals[action]} /><strong><Metric name={action} value={counts[action]} /></strong>
          </span>)}
        </div>
        {top.entries.length > 1 && <p className="s-digest-copy">
          {formatNumber(top.entries.length)} similar attempts to {toolName(top.lead.event)} {since(top.first, start)}
        </p>}
        <Link className="s-inline-link" to={`/alerts?view=stopped&sort=risk&event=${top.lead.event.event_id}`}
          onMouseEnter={() => prefetchEvent(client, top.lead.event.event_id)} onFocus={() => prefetchEvent(client, top.lead.event.event_id)}
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            if (opening) return;
            const destination = event.currentTarget.pathname + event.currentTarget.search;
            setOpening(true);
            void import('../../Inbox').catch(() => {});
            // Render the acknowledgement before replacing the screen with the Inbox.
            requestAnimationFrame(() => requestAnimationFrame(() => navigate(destination)));
          }}>
          {opening ? <span role="status" data-opening-evidence>Opening evidence…</span> : 'See stopped activity'} <Icon name="arrow" />
        </Link>
      </> : <p className="s-digest-copy">No blocks or redactions recorded today.</p>}
  </section></div>;
}

export default defineWidget({
  type: 'stopped', title: 'What Sentinel stopped', order: 2, category: 'Triage', icon: 'stop',
  description: 'Blocks and redactions today, with the leading stopped incident.',
  sizes: { min: { w: 3, h: 4 }, default: { w: 3, h: 5 }, max: { w: 6, h: 7 } },
  presets: { S: { w: 3, h: 4 }, M: { w: 3, h: 5 }, L: { w: 4, h: 5 }, XL: { w: 6, h: 6 } },
  settings: [],
  useData: useStopped,
  render: (data) => <Stopped data={data} />,
});
