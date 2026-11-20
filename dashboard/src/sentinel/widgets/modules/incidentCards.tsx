import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useActivity } from '../../data';
import { useLiveState, attemptLink } from '../../liveActivity';
import { Icon } from '../../icons';
import { personName } from '../../model';
import { Outcome } from '../../presentation';
import { HumanTime } from '../../presentation';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import { incidentStory, topIncidents } from './homeData';
import './homeWidgets.css';

export default defineWidget({
  type: 'incident-cards', title: 'Most important incidents', order: 1, category: 'Triage', icon: 'inbox',
  description: 'The incidents that matter most in the range, each in one sentence. New ones slide in at the top.',
  sizes: { min: { w: 4, h: 5 }, default: { w: 8, h: 7 }, max: { w: 12, h: 10 } },
  settings: [
    { key: 'range', label: 'Time range', default: '7', options: [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }] },
    { key: 'rows', label: 'Cards shown', default: '4', options: ['3', '4', '5'].map((value) => ({ value, label: `${value} cards` })) },
  ],
  useData: (settings) => ({ activity: useActivity(true, Number(settings.range) === 30 ? 30 : 7), fresh: useLiveState().freshIds }),
  render: ({ activity, fresh }, { settings }) => {
    const days = Number(settings.range) || 7;
    const limit = Number(settings.rows) || 4;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const cards = useMemo(() => topIncidents(activity.data ?? [], days, limit, fresh), [activity.data, days, limit, fresh]);
    return <section className="s-xwidget s-incidents">
      <header className="s-xwidget-head">
        <div className="s-xwidget-title"><div><h2>Most important this {days === 7 ? 'week' : 'month'}</h2>
          <p>Severity first, then what was stopped · {days === 7 ? 'last 7 days' : 'last 30 days'}</p></div></div>
        <div className="s-xwidget-actions"><Link className="s-inline-link" to="/alerts">Inbox <Icon name="arrow" /></Link><WidgetSettingsButton /></div>
      </header>
      <WidgetState sources={[activity]} empty={!cards.length && 'No incidents in this range'} error="Incidents unavailable">
        <ol className="s-incident-list">
          {cards.map((group) => {
            const event = group.lead.event;
            const isFresh = group.entries.some((entry) => fresh.has(entry.event.event_id));
            return <li key={group.key} className={isFresh ? 's-incident-fresh' : undefined}>
              <Link className="s-incident" to={attemptLink(event)}>
                <span className="s-incident-main">
                  <strong>
                    {event.severity === 'critical' && <i className="s-crit-dot" role="img" aria-label="Critical severity" />}
                    {incidentStory(group)}
                    {group.entries.length > 1 && <span className="s-times">×{group.entries.length}</span>}
                  </strong>
                  <small>{personName(event)}{event.department ? ` · ${event.department}` : ''}</small>
                </span>
                <span className="s-incident-meta"><Outcome action={event.action_taken} /><small><HumanTime time={group.last} /></small></span>
              </Link>
            </li>;
          })}
        </ol>
      </WidgetState>
    </section>;
  },
});
