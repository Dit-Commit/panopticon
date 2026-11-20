import { useId, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAgents } from '../../../api/hooks';
import type { Endpoint, SensorKind, StoredEvent } from '../../../api/schema';
import { formatNumber } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { Metric } from '../../Metric';
import { weekStart } from '../../model';
import { LoadError } from '../../presentation';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';

const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`;
const kinds: { kind: SensorKind; one: string; many: string }[] = [
  { kind: 'extension', one: 'browser extension', many: 'browser extensions' },
  { kind: 'agent', one: 'desktop agent', many: 'desktop agents' },
  { kind: 'edr', one: 'EDR sensor', many: 'EDR sensors' },
  { kind: 'demo', one: 'traffic generator', many: 'traffic generators' },
];

/** Sensor inventory: every registered sensor counts, whatever produced it. */
export function coverageSummary(endpoints: Endpoint[], events: StoredEvent[]) {
  const byKind = new Map<SensorKind, number>();
  for (const endpoint of endpoints) byKind.set(endpoint.kind, (byKind.get(endpoint.kind) ?? 0) + 1);
  // Contract: offline = no heartbeat for 90 s; degraded = heartbeat within 90 s but the sensor reports a problem.
  return {
    devices: new Set(endpoints.map((endpoint) => endpoint.hostname)).size, byKind,
    stale: endpoints.filter((endpoint) => endpoint.status === 'offline').length,
    degraded: endpoints.filter((endpoint) => endpoint.status === 'degraded').length,
    silent: new Set(events.filter((event) => event.event_type === 'sensor_silent').map((event) => event.agent_id)).size,
  };
}

function useCoverage() {
  const agents = useAgents();
  const activity = useActivity();
  const week = weekStart();
  const summary = useMemo(() => agents.data && coverageSummary(agents.data, (activity.data ?? []).filter((event) => event.occurred_at >= week)),
    [agents.data, activity.data, week]);
  return { agents, summary };
}

function Coverage({ data }: { data: ReturnType<typeof useCoverage> }) {
  const heading = useId();
  const { agents, summary } = data;
  return <div className="s-today-digest"><section aria-labelledby={heading}>
    <div className="s-section-title">
      <span className="s-tile-icon"><Icon name="devices" /></span>
      <div><h2 id={heading}>Coverage</h2><p>Which sensors are watching</p></div>
      <WidgetSettingsButton />
    </div>
    {agents.isPending ? <div className="s-digest-skeleton" role="status" aria-label="Loading coverage"><i /><i /></div>
      : agents.isError && !agents.data ? <LoadError error={agents.error} retry={agents.refetch} />
      : summary && <>
        <p className="s-digest-copy s-coverage s-coverage-total">
          <Link to="/endpoints"><strong><Metric name="devices" value={summary.devices} /></strong> {summary.devices === 1 ? 'laptop' : 'laptops'}</Link>
        </p>
        <p className="s-digest-copy s-coverage">
          {/* Each part keeps its separator at its end, so a wrapped line never starts with a dot. */}
          {kinds.filter(({ kind }) => kind !== 'demo' || summary.byKind.get('demo')).map(({ kind, one, many }) =>
            <span key={kind}>{' '}<span><Link to={`/endpoints?kind=${kind}`}>{plural(summary.byKind.get(kind) ?? 0, one, many)}</Link> ·</span></span>)}
          {' '}<span>{summary.silent ? <Link className="s-coverage-alert" to="/alerts?view=new&sort=risk&q=monitoring%20interrupted">{formatNumber(summary.silent)} silent</Link>
            : '0 silent'}</span>
        </p>
        <p className="s-digest-copy s-coverage-health">
          {summary.stale || summary.degraded ? <Link to="/endpoints?status=offline" className="s-coverage-stale">
            <Icon name="clock" />{plural(summary.stale, 'sensor', 'sensors')} not reporting{summary.degraded ? ` · ${formatNumber(summary.degraded)} degraded` : ''}
          </Link> : <span className="s-coverage-ok"><Icon name="check" />Every sensor reported in the last 90 seconds</span>}
        </p>
      </>}
  </section></div>;
}

export default defineWidget({
  type: 'coverage', title: 'Coverage', order: 60, category: 'Coverage', icon: 'devices',
  description: 'Which sensors are installed and reporting, and which went quiet.',
  sizes: { min: { w: 3, h: 4 }, default: { w: 3, h: 5 }, max: { w: 6, h: 7 } },
  presets: { S: { w: 3, h: 4 }, M: { w: 3, h: 5 }, L: { w: 4, h: 5 }, XL: { w: 6, h: 6 } },
  settings: [],
  useData: useCoverage,
  render: (data) => <Coverage data={data} />,
});
