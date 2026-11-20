import { Link } from 'react-router-dom';
import { useLiveFeed } from '../../../api/hooks';
import { formatTime, timeAgo } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { LoadError } from '../../presentation';
import { dataName, isSensitive, outcomeNames, personName, toolName } from '../../model';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import './extraWidgets.css';

export default defineWidget({
  type: 'live-feed',
  title: 'Live activity feed',
  order: 3,
  category: 'Triage',
  icon: 'activity',
  multiple: false,
  description: 'Real-time stream of the newest Sentinel detections with direct jump to evidence.',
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
  render: ({ activity, feed }, { settings }) => {
    const limit = Number(settings.rows) || 6;
    const byId = new Map((activity.data ?? []).filter(isSensitive).map((event) => [event.event_id, event]));
    for (const event of feed.items) if (isSensitive(event)) byId.set(event.event_id, event);
    const latest = [...byId.values()]
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq)
      .slice(0, limit);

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

        {feed.isError && latest.length > 0 && <p className="s-xwidget-empty" role="status">Live connection interrupted. Retrying…</p>}
        {latest.length === 0 && feed.isError ? (
          <LoadError error={feed.error} retry={feed.refetch} />
        ) : latest.length === 0 ? (
          <p className="s-xwidget-empty">{activity.isPending || feed.isLoading ? 'Loading activity…' : 'No recent sensitive detections yet.'}</p>
        ) : (
          <ul className="s-xlist" aria-live="polite" aria-label="Newest sensitive detections">
            {latest.map((ev) => {
              const cat = ev.dlp_matches[0]?.category ? dataName(ev.dlp_matches[0].category) : ev.event_type.replace(/_/g, ' ');
              const tone = ev.action_taken === 'blocked' || ev.action_taken === 'redacted'
                ? 'is-danger'
                : ev.action_taken === 'warned' ? 'is-warn' : 'is-good';
              return (
                <li key={ev.event_id} className={feed.fresh.has(ev.event_id) ? 'flash-in' : undefined}>
                  <Link className="s-xlist-row" to={ev.alert_id
                    ? `/alerts?id=${ev.alert_id}`
                    : `/alerts?view=activity&range=30d&event=${ev.event_id}`}>
                    <span className="s-xlist-main">
                      <strong>{cat} → {toolName(ev)}</strong>
                      <small>{personName(ev)} · {formatTime(ev.occurred_at)} Athens</small>
                    </span>
                    <span className="s-xlist-meta">
                      <span className={`s-xpill ${tone}`}>{outcomeNames[ev.action_taken]}</span>
                      <small>{timeAgo(ev.occurred_at)}</small>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  },
});
