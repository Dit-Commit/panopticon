import { useId, useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { StoredEvent } from '../../../api/schema';
import { formatNumber } from '../../../lib/format';
import { useActivity } from '../../data';
import { Icon } from '../../icons';
import { agentSentence, isAgentEvent, weekStart } from '../../model';
import { HumanTime, LoadError } from '../../presentation';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';

const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`;

/** The newest detection; in the same minute, a whole agent or a read-then-send says more than a lone decoy touch. */
export function tellingLatest(events: StoredEvent[]) {
  let latest: StoredEvent | undefined;
  for (const event of events) if (!latest || event.occurred_at > latest.occurred_at) latest = event;
  if (!latest) return undefined;
  const minute = latest.occurred_at.slice(0, 16);
  const same = events.filter((event) => event.occurred_at.slice(0, 16) === minute);
  return same.find((event) => event.event_type === 'agent_detected') ?? same.find((event) => event.event_type === 'taint_flow') ?? latest;
}

function useAgents() {
  const activity = useActivity();
  const week = weekStart();
  const summary = useMemo(() => {
    const detections = (activity.data ?? []).filter((event) => event.occurred_at >= week && isAgentEvent(event));
    return { machines: new Set(detections.map((event) => event.hostname || event.agent_id)).size, latest: tellingLatest(detections) };
  }, [activity.data, week]);
  return { activity, ...summary };
}

function Agents({ data }: { data: ReturnType<typeof useAgents> }) {
  const heading = useId();
  const { activity, machines, latest } = data;
  const evidence = latest && (latest.alert_id ? `/alerts?view=new&sort=risk&id=${latest.alert_id}` : `/alerts?view=activity&event=${latest.event_id}`);
  return <div className="s-today-digest"><section aria-labelledby={heading}>
    <div className="s-section-title">
      <span className="s-tile-icon"><Icon name="activity" /></span>
      <div><h2 id={heading}>AI agents on machines</h2><p>Terminal agents · Last 7 days</p></div>
      <WidgetSettingsButton />
    </div>
    {activity.isPending ? <div className="s-digest-skeleton" role="status" aria-label="Loading AI agents"><i /><i /></div>
      : activity.isError && !activity.data ? <LoadError error={activity.error} retry={activity.refetch} />
      : latest ? <>
        <p className="s-digest-copy"><strong>{plural(machines, 'machine', 'machines')}</strong> with a terminal AI agent
          {' · latest '}<HumanTime time={latest.occurred_at} /></p>
        <p className="s-digest-copy s-agent-sentence">{agentSentence(latest)}</p>
        <Link className="s-inline-link" to={evidence!}>See the evidence <Icon name="arrow" /></Link>
      </> : <p className="s-digest-copy s-quiet-copy"><Icon name="check" />No terminal AI agents seen this week.</p>}
  </section></div>;
}

export default defineWidget({
  type: 'agents', title: 'AI agents on machines', order: 51, category: 'EDR', icon: 'activity',
  description: 'What the Linux EDR sensors most recently detected: terminal AI agents acting on their own.',
  sizes: { min: { w: 3, h: 4 }, default: { w: 4, h: 5 }, max: { w: 8, h: 7 } },
  presets: { S: { w: 3, h: 4 }, M: { w: 4, h: 5 }, L: { w: 6, h: 5 }, XL: { w: 8, h: 6 } },
  settings: [],
  useData: useAgents,
  render: (data) => <Agents data={data} />,
});
