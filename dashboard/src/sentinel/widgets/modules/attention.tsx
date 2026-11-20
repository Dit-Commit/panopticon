import { useId, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Alert, StoredEvent } from '../../../api/schema';
import { athensStartOfDay, formatNumber, formatTime, toIso } from '../../../lib/format';
import { prefetchEvent, useReviewQueue } from '../../data';
import { Icon } from '../../icons';
import { eventTitle, incidents, incidentTitle, personName, sortIncidents, statusNames, type Incident } from '../../model';
import { HumanTime, Outcome, SeverityMark } from '../../presentation';
import { Tooltip } from '../../Tooltip';
import { WidgetSettingsButton } from '../chrome';
import { WidgetState } from '../states';
import { defineWidget } from '../types';

type Reviewed = Alert & { event: StoredEvent };
// At or below this many open incidents the card also lists what was reviewed today, so it never holds two lonely rows.
const fewOpen = 2;

function AttentionRow({ incident }: { incident: Incident }) {
  const client = useQueryClient();
  const { event, alert } = incident.lead;
  const warm = () => {
    prefetchEvent(client, event.event_id);
    void import('../../Inbox').catch(() => {});
  };
  const title = incidentTitle(incident);
  return <li><Link onMouseEnter={warm} onFocus={warm} to={`/alerts?view=new&sort=risk&id=${alert?.id}`}>
    <span className="s-attention-status"><Outcome action={event.action_taken} /></span>
    <span className="s-attention-copy">
      <Tooltip content={title} disabled={title.length < 34}><strong>{title}</strong></Tooltip>
      <small><SeverityMark severity={event.severity} /> · {personName(event)}{event.department && ` · ${event.department}`}</small>
    </span>
    <HumanTime time={incident.last} /><Icon name="chevron" />
  </Link></li>;
}

function ReviewedRow({ alert }: { alert: Reviewed }) {
  const title = eventTitle(alert.event);
  return <li><Link to={`/alerts?view=${alert.status}&sort=recent&id=${alert.id}`}>
    <span className="s-reviewed-status" data-status={alert.status}><Icon name={alert.status === 'reviewed' ? 'check' : 'close'} />{statusNames[alert.status]}</span>
    <span className="s-attention-copy">
      <Tooltip content={title} disabled={title.length < 34}><strong>{title}</strong></Tooltip>
      <small>{personName(alert.event)}{alert.reviewed_by ? ` · by ${alert.reviewed_by}` : ''}{alert.reviewed_at ? ` · ${formatTime(alert.reviewed_at)} Athens` : ''}</small>
    </span>
    {alert.reviewed_at ? <HumanTime time={alert.reviewed_at} /> : <span />}<Icon name="chevron" />
  </Link></li>;
}

function useAttention() {
  const alerts = useReviewQueue('new', true, 'head');
  const start = toIso(athensStartOfDay());
  const review = useMemo(() => incidents((alerts.data ?? []).map((alert) => ({ alert, event: alert.event }))).sort((a, b) => sortIncidents(a, b)), [alerts.data]);
  // Review history only matters when few incidents are open (it fills the card); skip it under a flood.
  const fewForHistory = !!alerts.data && review.length <= fewOpen;
  const resolved = useReviewQueue('reviewed', fewForHistory, 'head');
  const dismissed = useReviewQueue('dismissed', fewForHistory, 'head');
  const reviewedToday = useMemo(() => [...(resolved.data ?? []), ...(dismissed.data ?? [])]
    .filter((alert) => alert.reviewed_at && alert.reviewed_at >= start)
    .sort((a, b) => (b.reviewed_at ?? '').localeCompare(a.reviewed_at ?? '')), [dismissed.data, resolved.data, start]);
  return { alerts, resolved, dismissed, review, reviewedToday, reviewsLoaded: !!(resolved.data && dismissed.data) };
}

function Attention({ data, rows }: { data: ReturnType<typeof useAttention>; rows: number }) {
  const heading = useId();
  const { alerts, resolved, dismissed, review, reviewedToday, reviewsLoaded } = data;
  const few = review.length <= fewOpen;
  const visibleReview = review.slice(0, rows);
  const reviewedShown = few ? reviewedToday.slice(0, Math.max(2, rows - review.length)) : [];
  return <section className="s-attention" aria-labelledby={heading}>
    <header className="s-section-head">
      <div className="s-section-title"><span className="s-tile-icon"><Icon name="inbox" /></span><div>
        <h2 id={heading}>Needs your attention</h2>
        <p>{!alerts.data ? 'Open incidents' : few && reviewsLoaded
          ? `${formatNumber(review.length)} open · ${formatNumber(reviewedToday.length)} reviewed today`
          : `${formatNumber(review.length)} open ${review.length === 1 ? 'incident' : 'incidents'}`}</p>
      </div></div>
      <div className="s-section-actions">
        <Link className="s-inline-link" to="/alerts?view=new&sort=risk">Open Inbox <Icon name="arrow" /></Link>
        <WidgetSettingsButton />
      </div>
    </header>
    <WidgetState sources={[alerts]} error="Open incidents unavailable">
      {!review.length && <WidgetState sources={[]} empty={alerts.isError ? 'No open incidents in the saved results.' : 'All clear. No open incidents.'} />}
      {visibleReview.length > 0 && <ul className="s-attention-list" aria-label="Open incidents">
        {visibleReview.map((incident) => <AttentionRow key={incident.key} incident={incident} />)}
      </ul>}
      {few && <WidgetState sources={[resolved, dismissed]} error="Review history unavailable">
        {reviewedShown.length > 0 ? <>
          <h3 className="s-attention-subhead">Reviewed today</h3>
          <ul className="s-attention-list" aria-label="Reviewed today">{reviewedShown.map((alert) => <ReviewedRow key={alert.id} alert={alert} />)}</ul>
        </> : <p className="s-attention-note">Nothing reviewed yet today.
          {' '}<Link className="s-text-link" to="/alerts?view=reviewed&sort=recent">See earlier reviews</Link></p>}
      </WidgetState>}
      {review.length > visibleReview.length && (
        <footer className="s-attention-footer">
          <span>Showing top {formatNumber(visibleReview.length)} of {formatNumber(review.length)} open</span>
          <Link className="s-inline-link" to="/alerts?view=new&sort=risk">Review all <Icon name="arrow" /></Link>
        </footer>
      )}
    </WidgetState>
  </section>;
}

export default defineWidget({
  type: 'attention', hidden: true, title: 'Needs your attention', order: 1, category: 'Triage', icon: 'inbox',
  description: 'Open incidents waiting for review, highest risk first, with what was reviewed today.',
  sizes: { min: { w: 4, h: 4 }, default: { w: 6, h: 7 }, max: { w: 12, h: 10 } },
  presets: { S: { w: 4, h: 4 }, M: { w: 6, h: 5 }, L: { w: 6, h: 7 }, XL: { w: 12, h: 7 } },
  settings: [{
    key: 'rows',
    label: 'Incidents shown',
    default: 'auto',
    options: [
      { value: 'auto', label: 'Fit to card' },
      ...['3', '4', '6', '8'].map((value) => ({ value, label: `${value} incidents` })),
    ],
  }],
  useData: useAttention,
  render: (data, { settings, height }) => {
    const autoRows = height > 0 ? Math.max(3, Math.min(9, Math.floor((height - 96) / 50))) : 6;
    const rows = settings.rows && settings.rows !== 'auto' ? Number(settings.rows) || 4 : autoRows;
    return <Attention data={data} rows={rows} />;
  },
});
