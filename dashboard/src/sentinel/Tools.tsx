import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { useAiTools, usePolicies } from '../api/hooks';
import type { AiTool, StoredEvent } from '../api/schema';
import { formatDay, formatNumber, toIso } from '../lib/format';
import { prefetchEvent, useActivity } from './data';
import { useDecisions } from './decisions';
import { Icon } from './icons';
import { dataCategories, dataName, eventRisk, eventTitle, findTool, isSensitive, personName, resolveEventTool, toolName, toolStatus, unknownTool } from './model';
import { HumanTime, LoadError, LoadingRows, PageHeading } from './presentation';
import { ChartFloatingTooltip, Tooltip, type ChartTooltipTarget } from './Tooltip';
import { formatChartTooltip } from './tooltipFormat';
import { activityLink, chartKeyIndex, chartBounds, chartRange, chartRangeLabel, filterChartEvents, linearShare, type ChartRange } from './weekly';
import { ChartFreshness } from './widgets/ChartFrame';
import './widgets/analytics.css';
import { Modal, remember, stored } from './workspace';

const tabs = [
  { value: 'review', text: 'Needs review' }, { value: 'new', text: 'New this week' },
  { value: 'approved', text: 'Approved' }, { value: 'all', text: 'Catalog' },
];
const emptyEvents: StoredEvent[] = [];
const emptyCatalog: AiTool[] = [];
type Usage = { events: StoredEvent[]; sensitive: StoredEvent[]; people: Map<string, { event: StoredEvent; count: number }>; daily: number[] };
const zeroUsage: Usage = { events: [], sensitive: [], people: new Map(), daily: [0, 0, 0, 0, 0, 0, 0] };
const weeklyCount = (usage: Usage) => usage.daily.reduce((sum, value) => sum + value, 0);
const eventCount = (count: number) => `${formatNumber(count)} ${count === 1 ? 'event' : 'events'}`;

function Sparkline({ daily, max, detail = false }: { daily: number[]; max: number; detail?: boolean }) {
  const width = detail ? 280 : 94;
  const height = detail ? 64 : 27;
  const coordinates = daily.map((value, index) => [
    detail ? (index + .5) * width / 7 : 5 + index * (width - 10) / 6,
    height - 4 - linearShare(value, max) * (height - 8),
  ]);
  const path = `M${coordinates.map((point) => point.join(' ')).join(' L')}`;
  return <svg className="s-sparkline" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={detail ? 'none' : undefined} aria-hidden="true">
    <path className="s-spark-base" d={`M5 ${height - 4}H${width - 5}`} />
    <path className="s-series-line s-chart-animated-path" d={path} style={{ d: `path("${path}")` } as CSSProperties} />
    {detail && coordinates.map(([cx, cy], index) => <circle key={index} cx={cx} cy={cy} className="s-chart-point" style={{ cx: `${cx}px`, cy: `${cy}px` } as CSSProperties} r="2" />)}
  </svg>;
}

function ToolTrend({ tool, daily, bounds }: { tool: string; daily: number[]; bounds: ChartRange }) {
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState<ChartTooltipTarget | null>(null);
  const [pinned, setPinned] = useState<ChartTooltipTarget | null>(null);
  const total = daily.reduce((sum, value) => sum + value, 0);
  const max = Math.max(...daily);
  const peak = daily.findIndex((count) => count === max);
  const uniquePeak = total > 0 && daily.filter((count) => count === max).length === 1;
  const label = (index: number) => `${formatDay(toIso(bounds.starts[index]))}${index === 6 && bounds.partial ? ' (partial)' : ''}`;
  const dayLink = (index: number) => activityLink({ tool, from: toIso(bounds.starts[index]), until: toIso(bounds.ends[index]) });

  function inspect(index: number, anchor: HTMLButtonElement, pin = false) {
    const value = daily[index];
    const model = formatChartTooltip({
      title: `${tool} · ${label(index)} · Athens`,
      subtitle: chartRangeLabel({ from: toIso(bounds.starts[index]), until: toIso(bounds.ends[index]) }),
      rows: [{ value, label: '', unit: 'events', marker: 'line' }],
      hint: value ? 'Enter or click to inspect' : undefined,
      actions: value ? { inboxHref: dayLink(index) } : undefined,
    });
    if (pin) {
      if (!model.actions) return;
      setHover(null);
      setPinned({ anchor, model, returnFocusTo: anchor });
    } else setHover({ anchor, model });
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') { setHover(null); return; }
    const next = chartKeyIndex(event.key, index, 7);
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-tool-day="${next}"]`)?.focus();
  }

  const countsTable = (hidden: boolean) => <table>
    <caption className="sr-only">{tool} events by day · {chartRangeLabel(bounds)}</caption>
    <thead><tr><th scope="col">Athens date</th><th scope="col">Events</th>{!hidden && <th scope="col">Evidence</th>}</tr></thead>
    <tbody>{daily.map((count, index) => <tr key={bounds.starts[index]}>
      <th scope="row">{label(index)}</th><td>{formatNumber(count)}</td>
      {!hidden && <td>{count > 0 && <Link to={dayLink(index)}>Open events</Link>}</td>}
    </tr>)}</tbody>
  </table>;

  return <section className="s-tool-trend s-tool-chart">
    <div><h3>{uniquePeak ? `${label(peak)} peaked at ${eventCount(max)}` : total ? `${eventCount(total)} for ${tool}` : 'Tool activity over time'}</h3>
      <p>{chartRangeLabel(bounds)} · Sentinel events</p></div>
    {total ? <>
      <div className="s-tool-chart-plot" role="group" aria-label="Daily event counts. Use arrow keys to inspect days.">
        <Sparkline daily={daily} max={max} detail />
        <div className="s-spark-hits">
          {daily.map((count, index) => <button key={bounds.starts[index]} type="button" className="s-spark-hit"
            tabIndex={active === index ? 0 : -1} data-tool-day={index} aria-label={`${label(index)} · ${eventCount(count)}`}
            onFocus={(event) => { setActive(index); inspect(index, event.currentTarget); }}
            onBlur={() => setHover(null)} onPointerEnter={(event) => inspect(index, event.currentTarget)}
            onPointerLeave={(event) => { if (event.currentTarget !== document.activeElement) setHover(null); }}
            onClick={(event) => inspect(index, event.currentTarget, true)}
            onKeyDown={(event) => navigate(event, index)} />)}
        </div>
      </div>
      <details><summary>Daily counts</summary>{countsTable(false)}</details>
      <div className="sr-only">{countsTable(true)}</div>
    </> : <p>No data in this range</p>}
    <ChartFloatingTooltip hover={hover} pinned={pinned} onClosePinned={() => setPinned(null)} />
  </section>;
}

function DataSummary({ events }: { events: StoredEvent[] }) {
  const blocked = events.filter((event) => event.action_taken === 'blocked').length;
  const warned = events.filter((event) => event.action_taken === 'warned').length;
  const masked = events.filter((event) => event.action_taken === 'redacted').length;
  const logged = events.length - blocked - warned - masked;
  const categories = [...new Set(events.flatMap(dataCategories))].map(dataName);
  return <div className="s-tool-data">
    <h3>Sensitive data</h3>
    {events.length ? <>
      <div className="s-data-tags">{categories.map((category) => <span key={category}>{category}</span>)}</div>
      <p>{[
        blocked ? `${formatNumber(blocked)} stopped` : '',
        warned ? `${formatNumber(warned)} warned · delivery unconfirmed` : '',
        masked ? `${formatNumber(masked)} masked before sending` : '',
        logged ? `${formatNumber(logged)} logged · delivery unconfirmed` : '',
      ].filter(Boolean).join(' · ')}</p>
    </> : <p>No sensitive data detected in the last 30 Athens days.</p>}
  </div>;
}

export default function Tools() {
  const [params, setParams, latest] = useQueryParams();
  const client = useQueryClient();
  const catalog = useAiTools();
  const policies = usePolicies();
  const activity = useActivity();
  const { decideTool } = useDecisions();
  const [confirm, setConfirm] = useState<AiTool | null>(null);
  const [mobileDetail, setMobileDetail] = useState(() => params.has('tool'));
  const detail = useRef<HTMLElement>(null);
  const toolList = useRef<HTMLUListElement>(null);
  const requestedTab = tabs.find(({ value }) => value === params.get('filter'))?.value;
  const requestedTool = params.get('tool');
  const requestedDomain = params.get('domain');
  const catalogTools = catalog.data ?? emptyCatalog;
  const unapprovedOnly = params.get('approval') === 'unapproved';
  const search = params.get('q') ?? '';
  const observedAt = activity.dataUpdatedAt;
  const weekRange = useMemo(() => chartRange(7, observedAt || Date.now()), [observedAt]);
  const monthRange = useMemo(() => chartRange(30, observedAt || Date.now()), [observedAt]);

  useEffect(() => {
    if ([...params.keys()].some((key) => key !== 'mock')) return;
    const prefs = new URLSearchParams(stored('sentinel.tools.filters'));
    if (!prefs.size) return;
    if (params.has('mock')) prefs.set('mock', params.get('mock')!);
    setParams(prefs, { replace: true });
  }, [params, setParams]);
  useEffect(() => setMobileDetail(!!requestedTool), [requestedTool]);

  const usage = useMemo(() => {
    const byTool = new Map<string, Usage>();
    const resolveTool = resolveEventTool(catalogTools);
    for (const event of filterChartEvents(activity.data ?? emptyEvents, catalogTools, new URLSearchParams(chartBounds(monthRange)))) {
      const name = resolveTool(event)?.name ?? toolName(event);
      if (name === unknownTool) continue;
      let item = byTool.get(name);
      if (!item) { item = { events: [], sensitive: [], people: new Map(), daily: weekRange.starts.map(() => 0) }; byTool.set(name, item); }
      item.events.push(event);
      if (isSensitive(event)) item.sensitive.push(event);
      if (event.employee_id || event.employee_name) {
        const key = event.employee_id || event.employee_name!;
        const person = item.people.get(key);
        if (person) person.count += 1;
        else item.people.set(key, { event, count: 1 });
      }
      const instant = Date.parse(event.occurred_at);
      const day = weekRange.starts.findIndex((start, index) => instant >= start && instant < weekRange.ends[index]);
      if (day >= 0) item.daily[day]++;
    }
    return byTool;
  }, [activity.data, catalogTools, monthRange, weekRange]);

  const inventory = catalogTools;
  const requested = requestedTool ? findTool(inventory, requestedTool, requestedDomain) : undefined;
  const tab = requestedTab === 'all' && requested && !requested.in_catalog ? 'review' : requestedTab ?? 'review';
  const used = (tool: AiTool) => tool.events_30d > 0 || !!usage.get(tool.name)?.events.length;
  const filterTools = {
    review: (tool: AiTool) => !tool.sanctioned && used(tool),
    approved: (tool: AiTool) => tool.sanctioned,
    new: (tool: AiTool) => !!tool.first_seen && tool.first_seen >= weekRange.from,
    all: (tool: AiTool) => tool.in_catalog,
  };
  const rows = inventory.filter((tool) => filterTools[tab as keyof typeof filterTools](tool) && (!unapprovedOnly || !tool.sanctioned)
    && `${tool.name} ${tool.domains.join(' ')}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(!!usage.get(b.name)?.sensitive.length) - Number(!!usage.get(a.name)?.sensitive.length)
      || Number(a.in_catalog) - Number(b.in_catalog)
      || b.users_30d - a.users_30d || a.name.localeCompare(b.name));
  const selected = requestedTool ? requested : rows[0];
  const selectedUsage = selected ? usage.get(selected.name) ?? zeroUsage : zeroUsage;
  const listMax = Math.max(1, ...rows.flatMap((tool) => usage.get(tool.name)?.daily ?? []));
  const example = selectedUsage.sensitive.slice().sort(eventRisk)[0] ?? selectedUsage.events[0];
  const people = [...selectedUsage.people.values()].sort((a, b) => b.count - a.count || personName(a.event).localeCompare(personName(b.event)));
  const governingPolicy = policies.data?.find((policy) => policy.scope === 'default' && !!selected && policy.blocked_ai_tools?.includes(selected.name));

  function update(values: Record<string, string | null>, replace = false) {
    const next = latest();
    for (const [key, value] of Object.entries(values)) if (value) next.set(key, value); else next.delete(key);
    if ('filter' in values || 'q' in values) {
      const prefs = new URLSearchParams();
      for (const key of ['filter', 'q']) { const value = next.get(key); if (value) prefs.set(key, value); }
      remember('sentinel.tools.filters', prefs.toString());
    }
    setParams(next, { replace, preventScrollReset: true });
  }
  function openTool(tool: AiTool) {
    update({ tool: tool.name, domain: null });
    setMobileDetail(true);
    detail.current?.scrollTo({ top: 0 });
    if (window.matchMedia('(max-width: 730px)').matches) requestAnimationFrame(() =>
      detail.current?.querySelector<HTMLButtonElement>('.s-back-detail')?.focus());
  }

  return <div className="s-tools-page" data-mobile-detail={mobileDetail}>
    <PageHeading title="AI tools" description="See who uses each tool and where sensitive data was involved.">
      <Link to="/help#ai-tools" className="s-button"><Icon name="info" />How it works</Link>
    </PageHeading>
    <div className="s-paper s-tools-work">
      <div className="s-inbox-tools">
        <nav className="s-view-tabs" aria-label="AI tool views">{tabs.map(({ value, text }) =>
          <Tooltip key={value} content="Every AI tool Sentinel recognises, whether or not anyone used it" disabled={value !== 'all'}>
            <button aria-current={tab === value ? 'page' : undefined} onClick={() => {
              setMobileDetail(false); update({ filter: value, approval: null, tool: null, domain: null }); toolList.current?.scrollTo({ top: 0 });
            }}>{(() => {
              const count = catalog.data ? formatNumber(inventory.filter(filterTools[value as keyof typeof filterTools]).length) : undefined;
              // The catalog count is not a to-do count, so it reads as part of the label instead of a badge.
              return value === 'all' ? `${text}${count ? ` (${count})` : ''}` : <>{text}{count && <span>{count}</span>}</>;
            })()}</button>
          </Tooltip>)}</nav>
        <div className="s-filter-tools">
          <label className="s-search-field"><Icon name="search" /><span className="sr-only">Search AI tools</span>
            <input type="search" value={search} placeholder="Search AI tools" onChange={(event) => {
              setMobileDetail(false); update({ q: event.target.value, tool: null, domain: null }, !!search && !!event.target.value);
            }} /></label>
          <span className="s-tools-period"><Icon name="clock" /> Use in the last 30 days</span>
        </div>
        {unapprovedOnly && <div className="s-filter-chips"><button type="button" onClick={() => update({ approval: null, tool: null })}
          aria-label="Remove unapproved tools filter">Unapproved tools only <Icon name="close" /></button></div>}
      </div>
      <div className="s-inbox-split s-tool-split">
        <section className="s-inbox-list" aria-label="AI tool inventory">
          <div className="s-list-caption"><span aria-live="polite">{formatNumber(rows.length)} {rows.length === 1 ? 'tool' : 'tools'}{tab === 'all' && ' in the catalog, used or not'}</span>
            <span>{chartRangeLabel(weekRange)} · Sentinel events</span></div>
          {activity.isError && !activity.data && <LoadError error={activity.error} retry={activity.refetch} />}
          {activity.isRefetchError && <ChartFreshness updatedAt={observedAt} retry={activity.refetch} />}
          {catalog.isPending ? <LoadingRows count={8} label="Loading AI tools" /> : catalog.isError && !catalog.data
            ? <LoadError error={catalog.error} retry={catalog.refetch} /> : !rows.length
              ? <div className="s-empty"><Icon name="tools" /><h2>{search ? 'No matching tools' : inventory.length ? 'No tools in this view' : 'The catalog is empty'}</h2>
                {search && <button className="s-button" onClick={() => update({ q: null })}>Clear search</button>}</div>
              : <ul className="s-inbox-rows s-tool-rows" aria-label="Tools" ref={toolList}>{rows.map((tool) => {
                const item = usage.get(tool.name) ?? zeroUsage;
                const mostImportant = item.sensitive.slice().sort(eventRisk)[0];
                const warm = () => { if (mostImportant) prefetchEvent(client, mostImportant.event_id); };
                const eventsThisWeek = weeklyCount(item);
                const count = tool.users_30d;
                return <li key={tool.name}><button data-tool-name={tool.name} aria-current={tool.name === selected?.name ? 'true' : undefined}
                  onMouseEnter={warm} onFocus={warm} onClick={() => openTool(tool)}>
                  <span className="s-row-main"><span className="s-row-title">{tool.name}</span>
                    <span className="s-row-who">{count ? `${formatNumber(count)} ${count === 1 ? 'person' : 'people'}` : 'No person identified'}
                      {item.sensitive.length > 0 && <span className="s-sensitive-flag"><Icon name="warning" /> Sensitive data</span>}</span>
                  </span>
                  <span className="s-tool-row-right"><span className="s-tool-status" data-approved={tool.sanctioned}>{!tool.in_catalog && <Icon name="warning" />}{toolStatus(tool)}</span>
                    {activity.isPending ? <span className="s-tool-spark-loading" aria-label="Loading activity" />
                      : activity.isError && !activity.data ? <span className="s-no-trend">Activity unavailable</span>
                      : <span className="s-tool-spark-preview">
                        {eventsThisWeek > 0 && <Sparkline daily={item.daily} max={listMax} />}
                        <span className="s-no-trend">{eventCount(eventsThisWeek)}</span>
                      </span>}</span>
                </button></li>;
              })}</ul>}
        </section>
        <section ref={detail} className="s-inbox-detail s-tool-detail" aria-label="Tool details" tabIndex={-1}>
          <button className="s-button s-back-detail" onClick={() => {
            setMobileDetail(false);
            requestAnimationFrame(() => toolList.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus());
          }}><Icon name="arrow" /> Back to tools</button>
          {catalog.isPending ? <LoadingRows count={5} label="Loading tool details" />
            : selected ? <>
              <div className="s-detail-head s-tool-head">
                <div><div className="s-badges"><span className="s-tool-status" data-approved={selected.sanctioned}>{toolStatus(selected)}</span>
                  {governingPolicy && <span className="s-sensitive-flag">Blocked by default policy</span>}</div>
                  <h2>{selected.name}</h2>
                  <p>{selected.first_seen ? <>First seen <HumanTime time={selected.first_seen} /></>
                    : activity.data ? (selectedUsage.events.length ? 'Activity detected' : 'No use recorded') : 'First observed time unavailable'}
                    {selected.domains[0] && ` · ${selected.domains[0]}`}</p></div>
              </div>
              <div className="s-review-actions s-tool-actions">
                {selected.in_catalog ? <button className={`s-button ${selected.sanctioned ? '' : 's-primary'}`}
                  onClick={() => setConfirm(selected)}>
                  <Icon name={selected.sanctioned ? 'close' : 'check'} />{selected.sanctioned ? 'Withdraw approval' : 'Approve tool'}</button>
                  : <p>This tool needs a catalog entry before it can be approved.</p>}
                <Link className="s-inline-link" to={`/policies?focus=blocked-ai-tools&tool=${encodeURIComponent(selected.name)}`}>
                  Manage tool blocking <Icon name="arrow" />
                </Link>
              </div>
              {activity.isPending ? <LoadingRows count={5} label="Loading usage and sensitive data" />
                : activity.isError && !activity.data ? <LoadError error={activity.error} retry={activity.refetch} /> : <div className="s-tool-body">
                  <DataSummary events={selectedUsage.sensitive} />
                  <section className="s-tool-people" aria-labelledby="tool-people-heading">
                    <header><h3 id="tool-people-heading">Who used it</h3><span>{formatNumber(people.length)} {people.length === 1 ? 'person' : 'people'} · 30 days</span></header>
                    {!people.length ? <p>No people identified in the recorded activity.</p> : <ul>{people.slice(0, 6).map(({ event, count }) => <li key={event.employee_id || event.employee_name}>
                      <span>{event.employee_id ? <Link to={`/employees/${event.employee_id}`}>{personName(event)}</Link> : <strong>{personName(event)}</strong>}
                        {event.department && <small>{event.department}</small>}</span><small>{formatNumber(count)} {count === 1 ? 'event' : 'events'}</small>
                    </li>)}</ul>}
                    {people.length > 6 && <details className="s-more-people"><summary>Show all {formatNumber(people.length)} people</summary><ul>
                      {people.slice(6).map(({ event, count }) => <li key={event.employee_id || event.employee_name}>
                        <span>{event.employee_id ? <Link to={`/employees/${event.employee_id}`}>{personName(event)}</Link> : personName(event)}
                          {event.department && <small>{event.department}</small>}</span><small>{formatNumber(count)} events</small></li>)}
                    </ul></details>}
                  </section>
                  {activity.isRefetchError && <ChartFreshness updatedAt={observedAt} retry={activity.refetch} />}
                  <ToolTrend key={selected.name} tool={selected.name} daily={selectedUsage.daily} bounds={weekRange} />
                  {example && <Tooltip content={eventTitle(example)}>
                    <Link className="s-inline-link" to={activityLink({ ...chartBounds(monthRange), range: '30d', tool: selected.name, event: example.event_id, exact: '1' })}
                      onMouseEnter={() => prefetchEvent(client, example.event_id)} onFocus={() => prefetchEvent(client, example.event_id)}>
                      Inspect example in Inbox <Icon name="arrow" /></Link>
                  </Tooltip>}
                </div>}
            </> : <div className="s-empty s-detail-empty"><Icon name="tools" /><h2>{requestedTool ? 'Tool unavailable' : 'No tool selected'}</h2><p>Choose a tool to see how people use it.</p></div>}
        </section>
      </div>
    </div>
    {confirm && <Modal title={confirm.sanctioned ? 'Withdraw tool approval' : 'Approve AI tool'} onClose={() => setConfirm(null)}>
      <div className="s-dialog-head"><h2>{confirm.sanctioned ? `Withdraw approval for ${confirm.name}?` : `Approve ${confirm.name}?`}</h2>
        <button className="s-icon-button" aria-label="Close confirmation" onClick={() => setConfirm(null)}><Icon name="close" /></button></div>
      <p className="s-confirm-copy">{confirm.sanctioned
        ? 'The tool will be marked unapproved for everyone. Any enforced blocks are controlled in Policies.'
        : 'Sentinel will treat this tool as approved for everyone when rating future activity. Existing policy blocks still apply.'}</p>
      <div className="s-confirm-actions"><button className="s-button" onClick={() => setConfirm(null)}>Cancel</button>
        <button className="s-button s-primary" onClick={() => {
          decideTool(confirm, !confirm.sanctioned);
          update({ tool: confirm.name }, true);
          setConfirm(null);
        }}>{confirm.sanctioned ? 'Withdraw approval' : 'Confirm approval'}</button></div>
    </Modal>}
  </div>;
}
