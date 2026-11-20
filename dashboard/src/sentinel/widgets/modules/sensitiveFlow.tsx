import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { formatNumber } from '../../../lib/format';
import { LoadError } from '../../presentation';
import { ChartFloatingTooltip, type ChartTooltipTarget } from '../../Tooltip';
import { formatChartTooltip, pluralizeUnit } from '../../tooltipFormat';
import { activityLink, chartKeyIndex, chartBounds, chartRange, chartRangeLabel } from '../../weekly';
import { rangeField, useChartSource } from '../analyticModule';
import { ChartFreshness, ChartHeader } from '../ChartFrame';
import { defineWidget } from '../types';
import { buildSensitiveFlow, flowPathFilters, layoutSensitiveFlow } from './sensitiveFlowData';
import '../analytics.css';
import './sensitiveFlow.css';

const columns = ['Team', 'AI tool', 'Outcome'];
const title = 'Sensitive activity by team, AI tool and outcome';

function SensitiveFlow({ input, width, height, preview }: {
  input: ReturnType<typeof useChartSource>; width: number; height: number; preview: boolean;
}) {
  const [table, setTable] = useState(false);
  const [active, setActive] = useState('');
  const [hover, setHover] = useState<ChartTooltipTarget | null>(null);
  const [pinned, setPinned] = useState<ChartTooltipTarget | null>(null);
  const [highlight, setHighlight] = useState('');
  const [pinnedKey, setPinnedKey] = useState('');
  const plot = useRef<SVGSVGElement>(null);
  const id = useId();
  const { source, pending, error, stale, retry, updatedAt } = input;
  const bounds = useMemo(() => chartRange(source.range, source.now), [source.range, source.now]);
  const flow = useMemo(() => buildSensitiveFlow(source.events, source.tools, bounds), [source.events, source.tools, bounds]);
  const plotWidth = Math.max(560, width - 32);
  const plotHeight = Math.max(260, height - 108);
  const layout = useMemo(() => layoutSensitiveFlow(flow, plotWidth, plotHeight), [flow, plotWidth, plotHeight]);
  const activeKey = layout.paths.find(({ key }) => key === active)?.key ?? layout.paths[0]?.key;
  const selected = pinnedKey || highlight;
  const filters = { ...chartBounds(bounds), scope: 'sensitive', ...(source.range === 30 && { range: '30d' }) };
  const pathLink = (path: typeof flow.paths[number]) => activityLink({ ...filters, ...flowPathFilters(path) });
  const close = () => { setPinned(null); setPinnedKey(''); };

  function inspect(path: typeof layout.paths[number], node: SVGGElement, pin = false) {
    if (preview) return;
    const anchor = node.querySelector('circle') ?? node;
    const model = formatChartTooltip({
      title: `${path.team.label} → ${path.tool.label} → ${path.outcome.label}`,
      subtitle: chartRangeLabel(bounds),
      rows: [{ label: path.outcome.label, value: path.count, unit: 'sensitive attempts', outcome: path.outcome.outcome, marker: 'square' }],
      hint: 'Enter or click to inspect',
      actions: { inboxHref: pathLink(path), inboxLabel: 'Open matching attempts' },
    });
    const target = { anchor, model, returnFocusTo: node };
    if (pin) {
      setHover(null);
      setPinnedKey(path.key);
      setPinned(target);
    } else {
      setHighlight(path.key);
      setHover(target);
    }
  }

  function navigate(event: KeyboardEvent<SVGGElement>, index: number, path: typeof layout.paths[number]) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      inspect(path, event.currentTarget, true);
      return;
    }
    if (event.key === 'Escape') {
      setHover(null);
      setHighlight('');
      return;
    }
    const next = chartKeyIndex(event.key, index, layout.paths.length);
    if (next === undefined) return;
    event.preventDefault();
    plot.current?.querySelectorAll<SVGGElement>('[data-flow-path]')[next]?.focus();
  }

  const finding = flow.stopped
    ? `${formatNumber(flow.stopped)} sensitive ${pluralizeUnit(flow.stopped, 'attempts')} stopped${flow.stoppedTools
      ? ` across ${formatNumber(flow.stoppedTools)} AI ${pluralizeUnit(flow.stoppedTools, 'tools')}` : ''}`
    : flow.total ? `${formatNumber(flow.total)} sensitive ${pluralizeUnit(flow.total, 'attempts')} recorded` : title;
  const tableContent = (links: boolean) => <table>
    <caption className="sr-only">{title} · {chartRangeLabel(bounds)}</caption>
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}<th scope="col">Sensitive attempts</th></tr></thead>
    <tbody>{flow.paths.map((path) => <tr key={path.key}>
      <th scope="row">{path.team.label}</th><td>{path.tool.label}</td><td>{path.outcome.label}</td>
      <td>{!links || preview ? formatNumber(path.count) : <Link to={pathLink(path)} aria-label={`${path.count} attempts, ${path.team.label} to ${path.tool.label}, ${path.outcome.label}`}>{formatNumber(path.count)}</Link>}</td>
    </tr>)}</tbody>
  </table>;

  return <section className="s-sensitive-flow">
    <ChartHeader title={pending || error ? title : finding}
      description={`${chartRangeLabel(bounds)} · Sentinel events${bounds.partial ? ' · latest day partial' : ''}${flow.unidentifiedStops && !pending && !error
        ? ` · ${formatNumber(flow.unidentifiedStops)} ${pluralizeUnit(flow.unidentifiedStops, 'stop')} with unidentified tools` : ''}`}
      inbox={activityLink(filters)} table={table} toggle={flow.total && !pending && !error ? () => {
        setTable(!table); setHover(null); setHighlight(''); close();
      } : undefined} />
    {stale && <ChartFreshness updatedAt={updatedAt} retry={retry} />}
    {pending ? <div className="s-flow-placeholder" role="status" aria-label="Loading sensitive activity flow">
      <svg viewBox="0 0 560 220" preserveAspectRatio="none" aria-hidden="true">
        <path d="M32 65C160 65 180 105 280 105S400 50 528 50M32 150C160 150 180 125 280 125S400 165 528 165" />
      </svg>
    </div> : error ? <LoadError error={error} retry={retry} /> : !flow.total
      ? <p className="s-analysis-empty">No data in this range</p> : table
        ? <div className="s-analysis-table" role="region" aria-label="Sensitive activity flow data table" tabIndex={0}>{tableContent(true)}</div>
        : <>
          <p className="s-flow-scroll-note">Scroll to see all three columns</p>
          <div className="s-flow-scroll" role="region" aria-label="Flow diagram" tabIndex={preview ? undefined : 0}>
            <svg ref={plot} width={plotWidth} height={plotHeight} viewBox={`0 0 ${plotWidth} ${plotHeight}`} role="group"
              aria-label="Sensitive activity flow. Use arrow keys to inspect paths, then Enter to pin details."
              onPointerLeave={() => { setHover(null); setHighlight(''); }}>
              <defs>
                {(['redacted', 'logged'] as const).map((outcome) => <pattern key={outcome} id={`${id}-${outcome}`} width="6" height="6" patternUnits="userSpaceOnUse">
                  <rect width="6" height="6" fill={outcome === 'redacted' ? 'var(--chart-stopped)' : 'var(--chart-observed)'} />
                  <path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" stroke="var(--surface)" strokeWidth="1.5" />
                </pattern>)}
              </defs>
              <g aria-hidden="true" className="s-flow-headings">
                <text x={layout.x[0] - 12} textAnchor="end" y="22">{columns[0]}</text>
                <text x={layout.x[1] + layout.nodeWidth / 2} textAnchor="middle" y="22">{columns[1]}</text>
                <text x={layout.x[2] + layout.nodeWidth + 12} y="22">{columns[2]}</text>
              </g>
              {layout.paths.map((path, index) => <g key={path.key} data-flow-path role="button" tabIndex={!preview && activeKey === path.key ? 0 : -1}
                aria-label={`${path.team.label} to ${path.tool.label} to ${path.outcome.label} · ${formatNumber(path.count)} ${pluralizeUnit(path.count, 'attempts')}`}
                onPointerEnter={(event) => inspect(path, event.currentTarget)}
                onFocus={(event) => { setActive(path.key); inspect(path, event.currentTarget); }}
                onBlur={() => { setHover(null); setHighlight(''); }}
                onClick={(event) => inspect(path, event.currentTarget, true)}
                onKeyDown={(event) => navigate(event, index, path)}>
                <path className="s-flow-ribbon s-chart-animated-path" d={path.ribbon} data-thin={path.height < 3 || undefined}
                  style={{ d: `path("${path.ribbon.replace(/\s+/g, ' ')}")` } as CSSProperties} />
                {path.height < 6 && <path className="s-flow-hit" d={path.center} />}
                <circle cx={path.anchor.x} cy={path.anchor.y} r="2" fill="transparent" pointerEvents="none" />
              </g>)}
              {selected && layout.paths.filter(({ key }) => key === selected).map((path) => (
                <path key={path.key} className="s-flow-active" data-thin={path.height < 3 || undefined} data-outcome={path.outcome.outcome} d={path.ribbon} aria-hidden="true" />
              ))}
              {layout.nodeColumns.map((nodes, column) => <g key={columns[column]} className="s-flow-nodes" aria-hidden="true">
                {nodes.map((node) => {
                  const right = column === 2;
                  const center = column === 1;
                  const labelX = center ? node.x + layout.nodeWidth / 2 : right ? node.x + layout.nodeWidth + 12 : node.x - 12;
                  const centerY = node.y + node.height / 2;
                  const patterned = node.outcome === 'redacted' || node.outcome === 'logged';
                  return <g key={node.id} data-outcome={node.outcome}>
                    <title>{node.label} · {formatNumber(node.total)} attempts</title>
                    <rect className="s-flow-node" x={node.x} y={node.y} width={layout.nodeWidth} height={node.height}
                      style={patterned ? { fill: `url(#${id}-${node.outcome})` } : undefined} />
                    {!center && <path className="s-flow-leader" d={`M${right ? node.x + layout.nodeWidth : node.x} ${centerY}L${labelX + (right ? -4 : 4)} ${node.labelY}`} />}
                    <text className={center ? 's-flow-tool-label' : undefined} x={labelX} y={node.labelY}
                      dominantBaseline="central" textAnchor={center ? 'middle' : right ? 'start' : 'end'}>
                      {node.label.length > 21 ? `${node.label.slice(0, 19)}…` : node.label}
                    </text>
                  </g>;
                })}
              </g>)}
            </svg>
          </div>
          <div className="sr-only">{tableContent(false)}</div>
          {!preview && <ChartFloatingTooltip hover={hover} pinned={pinned} onClosePinned={close} />}
        </>}
  </section>;
}

export default defineWidget({
  type: 'sensitive-flow', title, description: 'Follow sensitive attempts from the reporting team through the AI tool to the recorded outcome.',
  category: 'Sensitive data', icon: 'insights', order: 8,
  sizes: { min: { w: 6, h: 7 }, default: { w: 12, h: 9 }, max: { w: 12, h: 12 } },
  settings: [rangeField],
  useData: (settings) => useChartSource(settings.range === '30' ? 30 : 7, true),
  render: (input, { width, height, preview }) => <SensitiveFlow input={input} width={width} height={height} preview={preview} />,
});
