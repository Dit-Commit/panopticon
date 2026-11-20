import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useLiveFeed } from '../../../api/hooks';
import { formatTime, timeAgo } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { dataCategories, dataName, isSensitive, outcomeNames, personName, toolName } from '../../model';
import { activityLink } from '../../weekly';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import './extraWidgets.css';

function LiveFeed({ activity, feed, rows }: {
  activity: ReturnType<typeof useActivity>; feed: ReturnType<typeof useLiveFeed>; rows: string;
}) {
  const limit = Number(rows) || 6;
  const latest = useMemo(() => {
    const byId = new Map((activity.data ?? []).filter(isSensitive).map((event) => [event.event_id, event]));
    for (const event of feed.data?.items ?? []) if (isSensitive(event)) byId.set(event.event_id, event);
    return [...byId.values()]
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq)
      .slice(0, limit);
  }, [activity.data, feed.data, limit]);

  return (
    <section className="s-xwidget" data-tour="feed">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title">
          <span className="s-tile-icon"><Icon name="activity" /></span>
          <div>
            <h2>Live activity feed</h2>
            <p>Newest sensitive detections · checks for new events every 5 s</p>
          </div>
        </div>
        <div className="s-xwidget-actions">
          <Link className="s-inline-link" to="/logs">Logs <Icon name="arrow" /></Link>
          <WidgetSettingsButton />
        </div>
      </header>

      <WidgetState sources={[activity, feed]} empty={!latest.length} error="Activity feed unavailable">
        <ul className="s-xlist" aria-live="polite" aria-label="Newest sensitive detections">
          {latest.map((ev) => {
            const categories = dataCategories(ev);
            const finding = categories.length ? categories.map(dataName).join(', ') : dataName(ev.event_type);
            return (
              <li key={ev.event_id} className={feed.fresh.has(ev.event_id) ? 'flash-in' : undefined}>
                <Link className="s-xlist-row" to={activityLink({ range: '30d', event: ev.event_id })}>
                  <span className="s-xlist-main">
                    <strong>{finding} → {toolName(ev)}</strong>
                    <small>{personName(ev)} · {formatTime(ev.occurred_at)} Athens</small>
                  </span>
                  <span className="s-xlist-meta">
                    <span className="s-xpill" data-outcome={ev.action_taken}>{outcomeNames[ev.action_taken]}</span>
                    <small>{timeAgo(ev.occurred_at)}</small>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </WidgetState>
    </section>
  );
}

export default defineWidget({
  type: 'live-feed',
  title: 'Live activity feed',
  order: 3,
  category: 'Triage',
  icon: 'activity',
  multiple: false,
  description: 'Newest sensitive detections with links to evidence. Activity history refreshes every 30 s.',
  sizes: { min: { w: 4, h: 6 }, default: { w: 6, h: 6 }, max: { w: 12, h: 7 } },
  presets: { S: { w: 4, h: 6 }, M: { w: 6, h: 6 }, L: { w: 8, h: 6 }, XL: { w: 12, h: 6 } },
  settings: [
    {
      key: 'rows',
      label: 'Items shown',
      default: '6',
      options: [
        { value: '5', label: '5 items' },
        { value: '6', label: '6 items' },
        { value: '8', label: '8 items' },
      ],
    },
  ],
  useData: () => {
    const activity = useActivity();
    const feed = useLiveFeed();
    return { activity, feed };
  },
  render: ({ activity, feed }, { settings }) => <LiveFeed activity={activity} feed={feed} rows={settings.rows} />,
});
