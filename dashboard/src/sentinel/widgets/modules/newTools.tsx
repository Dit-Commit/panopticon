import { useId, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAiTools } from '../../../api/hooks';
import { athensStartOfDay, formatNumber, toIso } from '../../../lib/format';
import { Icon } from '../../icons';
import { toolStatus } from '../../model';
import { WidgetState } from '../states';
import { WidgetSettingsButton } from '../chrome';
import { defineWidget } from '../types';

function useNewTools(days: number) {
  const tools = useAiTools();
  const since = toIso(athensStartOfDay(Date.now(), -(days - 1)));
  const fresh = useMemo(() => (tools.data ?? []).filter((tool) => tool.first_seen && tool.first_seen >= since)
    .sort((a, b) => (b.first_seen ?? '').localeCompare(a.first_seen ?? '') || a.name.localeCompare(b.name)), [since, tools.data]);
  return { tools, fresh, days };
}

function NewTools({ data }: { data: ReturnType<typeof useNewTools> }) {
  const heading = useId();
  const { tools, fresh, days } = data;
  const latest = fresh[0];
  return <div className="s-today-digest"><section aria-labelledby={heading}>
    <div className="s-section-title">
      <span className="s-tile-icon"><Icon name="tools" /></span>
      <div><h2 id={heading}>New AI tools</h2><p>First seen in the last {days} days</p></div>
      <WidgetSettingsButton />
    </div>
    <WidgetState sources={[tools]} empty={!latest} error="AI tool inventory unavailable">
      {latest && <>
        <p className="s-digest-copy"><strong>{latest.name}</strong> · {toolStatus(latest)}
          {fresh.length > 1 && `, and ${formatNumber(fresh.length - 1)} other new ${fresh.length === 2 ? 'tool' : 'tools'}`}</p>
        <Link className="s-inline-link" to="/ai-tools?filter=new">See new tools <Icon name="arrow" /></Link>
      </>}
    </WidgetState>
  </section></div>;
}

export default defineWidget({
  type: 'tools', hidden: true, title: 'New AI tools', order: 42, category: 'AI tools', icon: 'tools',
  description: 'The AI tools Sentinel saw for the first time recently, and whether they are approved.',
  sizes: { min: { w: 3, h: 3 }, default: { w: 4, h: 4 }, max: { w: 6, h: 6 } },
  presets: { S: { w: 3, h: 3 }, M: { w: 4, h: 4 }, L: { w: 6, h: 4 }, XL: { w: 6, h: 6 } },
  settings: [{ key: 'days', label: 'First seen within', default: '7', options: [
    { value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' },
  ] }],
  useData: (settings) => useNewTools(settings.days === '30' ? 30 : 7),
  render: (data) => <NewTools data={data} />,
});
