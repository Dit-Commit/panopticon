import { Link } from 'react-router-dom';
import { useMemo } from 'react';
import { useAiTools } from '../../../api/hooks';
import { useActivity } from '../../data';
import { Metric } from '../../Metric';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';
import { kpiStrip } from './homeData';
import './homeWidgets.css';

export default defineWidget({
  type: 'kpi-strip', title: 'Key numbers', order: 0, category: 'Triage', icon: 'insights',
  description: 'Stopped attempts, people involved, unapproved AI tools and AI agents for the chosen range. Each number opens its evidence.',
  sizes: { min: { w: 6, h: 2 }, default: { w: 12, h: 3 }, max: { w: 12, h: 4 } },
  settings: [{ key: 'range', label: 'Time range', default: '7', options: [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }] }],
  useData: (settings) => ({ activity: useActivity(true, Number(settings.range) === 30 ? 30 : 7), tools: useAiTools() }),
  render: ({ activity, tools }, { settings }) => {
    const days = Number(settings.range) || 7;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- render runs as a component body
    const tiles = useMemo(() => (activity.data ? kpiStrip(activity.data, tools.data ?? [], days) : []), [activity.data, tools.data, days]);
    // The tool catalog is a slower call: the other three numbers show first, this one says "…" until it arrives.
    const toolsKnown = !!tools.data;
    return <section className="s-kpi" aria-label="Key numbers">
      <WidgetState sources={tools.isError ? [activity, tools] : [activity]} error="Key numbers unavailable">
        <ul className="s-kpi-list">
          {tiles.map((tile) => <li key={tile.key}>
            <Link className="s-kpi-tile" to={tile.to} title={tile.hint}>
              <strong>{tile.key === 'tools' && !toolsKnown ? <span aria-label="Loading">…</span> : <Metric name={`kpi-${tile.key}-${days}`} value={tile.value} />}</strong>
              <span>{tile.label}</span>
            </Link>
          </li>)}
        </ul>
        <p className="s-kpi-range">{days === 7 ? 'Last 7 days' : 'Last 30 days'} · Athens time · all sensors</p>
      </WidgetState>
      <span className="s-kpi-gear"><WidgetSettingsButton /></span>
    </section>;
  },
});
