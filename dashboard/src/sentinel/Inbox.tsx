import { uniqueEvents } from './uniqueEvents';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { api } from '../api/client';
import { keys, useAiTools, useSession } from '../api/hooks';
import { SEVERITIES, type AlertStatus, type StoredEvent } from '../api/schema';
import { athensStartOfDay, athensWeekday, formatDay, formatNumber, formatTime, label, toIso, useNow } from '../lib/format';
import { prefetchEvent, useActivity, useReviewQueue } from './data';
import { useDecisions } from './decisions';
import WeekTimeline from './WeekTimeline';
import { Icon } from './icons';
import { dataCategories, dataGroup, dataName, eventTitle, incidents, incidentTitle, isAgentEvent, isSensitive, outcomeNames, personName, resolveEventTool, sortIncidents, statusNames, toolName, wasStopped, weekStart, type Entry, type Incident } from './model';
import { EventBadges, EvidenceContent, GroupWindow, HumanTime, LoadError, LoadingRows, Outcome, PageHeading, SeverityMark } from './presentation';
import { normalize } from './search/filters';
import { shortcutKey } from './search/input';
import { useInboxMotion } from './useInboxMotion';
import { sensitiveDestinations } from './weekly';
import { editing, remember, stored, useWorkspace } from './workspace';

type View = AlertStatus | 'stopped' | 'activity';
const views: { value: View; label: string }[] = [
  { value: 'new', label: 'Open' }, { value: 'reviewed', label: 'Resolved' }, { value: 'dismissed', label: 'Dismissed' },
  { value: 'stopped', label: 'Stopped today' }, { value: 'activity', label: 'Week activity' },
];
const filters = ['severity', 'team', 'data', 'outcome', 'tool'] as const;
const chartFilters = ['from', 'until', 'weekday', 'hour', 'eventType'] as const;
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const filterNames = { severity: 'Risk', team: 'Team', data: 'Data', outcome: 'Outcome', tool: 'Tool' };
type Filter = typeof filters[number];
const storedFilters = ['q', 'sort', ...filters];
const preferenceKey = 'sentinel.inbox';
const reviewerKey = 'panopticon.reviewer';
const emptyEntries: Entry[] = [];
const readView = (value: string | null): View => views.find((view) => view.value === value)?.value ?? 'new';
const isEventView = (view: View) => view === 'activity' || view === 'stopped';
const readable = (key: Filter, value: string) => key === 'severity' ? label(value)
  : key === 'outcome' ? value === 'stopped' ? 'Stopped (blocked or redacted)' : outcomeNames[value as keyof typeof outcomeNames] ?? value
    : key === 'data' ? dataName(value) : value;

function outsideTop(incidents: Incident[], name: (incident: Incident) => string, max: number) {
  const counts = new Map<string, number>();
  for (const incident of incidents) {
    const value = name(incident);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  if (counts.size <= max) return new Set<string>();
  return new Set([...counts].sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b)).slice(max - 1).map(([value]) => value));
}
const teamName = ({ lead: { event } }: Incident) => event.department || 'Unknown team';
const reportedTool = ({ lead: { event } }: Incident) => toolName(event);


const maxAttemptOptions = 100;

// Past a hundred alerts a menu is unusable and slow to redraw on every review, so the group gets a stepper instead.
function AttemptStepper({ entries, alertId, onStep }: { entries: Entry[]; alertId: string; onStep: (entry: Entry) => void }) {
  const index = Math.max(0, entries.findIndex((entry) => entry.alert?.id === alertId));
  const entry = entries[index];
  return <div className="s-attempt-select" role="group" aria-label="Alert to review">
    <span>Alert to review</span>
    <button type="button" className="s-icon-button" aria-label="Previous alert in this incident" disabled={index === 0}
      onClick={() => onStep(entries[index - 1])}><Icon name="chevron" /></button>
    <output aria-live="polite">{formatNumber(index + 1)} of {formatNumber(entries.length)} · {dataName(dataCategories(entry.event)[0] ?? 'sensitive_file')}</output>
    <button type="button" className="s-icon-button" aria-label="Next alert in this incident" disabled={index === entries.length - 1}
      onClick={() => onStep(entries[index + 1])}><Icon name="chevron" /></button>
  </div>;
}

// A traffic flood can group over a thousand alerts. One text node per option keeps a review of such a group fast.
const AttemptOptions = memo(function AttemptOptions({ entries }: { entries: Entry[] }) {
  const total = formatNumber(entries.length);
  return entries.map((entry, index) => <option value={entry.alert?.id} key={entry.alert?.id ?? entry.event.event_id}>
    {`${formatNumber(index + 1)} of ${total} · ${dataName(dataCategories(entry.event)[0] ?? 'sensitive_file')}`}
  </option>);
});

export default function Inbox() {
  const [params, setParams, latest] = useQueryParams();
  const workspace = useWorkspace();
  const { review } = useDecisions();
  const client = useQueryClient();
  const view = readView(params.get('view') ?? params.get('status'));
  const eventView = isEventView(view);
  const recent = params.get('sort') === 'recent';
  const query = params.get('q') ?? '';
  const selectedId = params.get('id') ?? params.get('event');
  const [cursor, setCursor] = useState<string | null>(null);
  const [compactDetail, setCompactDetail] = useState(() => !!selectedId);
  const [mobileList, setMobileList] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const signedInAs = useSession().data?.username;
  const [reviewer, setReviewer] = useState(() => stored(reviewerKey));
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const detail = useRef<HTMLElement>(null);
  const needsFocus = useRef(false);
  const scrollId = useRef<string | null>(null);
  const prevEntry = useRef<string | null>(null);
  const implicitRow = useRef<{ context: string; key: string } | null>(null);
  const revealed = useRef<string | null>(null);
  const longRange = params.get('range') === '30d';
  const week = weekStart();
  const rangeStart = longRange ? toIso(athensStartOfDay(Date.now(), -29)) : week;
  const sensitive = params.get('scope') === 'sensitive';
  const edrOnly = params.get('scope') === 'edr';
  const from = params.get('from');
  const until = params.get('until');
  const weekday = params.get('weekday');
  const hour = params.get('hour');
  const eventType = params.get('eventType');
  const otherDestinations = params.get('toolGroup') === 'other';
  const toolFilter = params.get('tool');
  const outcomeFilter = params.get('outcome');
  const today = toIso(athensStartOfDay());
  const now = useNow();

  const open = useReviewQueue('new');
  const [deferReviewHistory, setDeferReviewHistory] = useState(() => eventView);
  useEffect(() => {
    if (!deferReviewHistory) return;
    const timer = window.setTimeout(() => setDeferReviewHistory(false), 250);
    return () => window.clearTimeout(timer);
  }, [deferReviewHistory]);
  const resolved = useReviewQueue('reviewed', !eventView || !deferReviewHistory);
  const dismissed = useReviewQueue('dismissed', !eventView || !deferReviewHistory);
  const activity = useActivity(eventView);
  const catalog = useAiTools(!!toolFilter || otherDestinations);
  const resolveTool = useMemo(() => resolveEventTool(catalog.data ?? []), [catalog.data]);
  const phase = view === 'new' ? open : view === 'reviewed' ? resolved : dismissed;
  const dataQuery = eventView ? activity : phase;

  const newIncidents = useMemo(() => incidents((open.data ?? []).map((alert) => ({ alert, event: alert.event }))), [open.data]);
  const resolvedIncidents = useMemo(() => incidents((resolved.data ?? []).map((alert) => ({ alert, event: alert.event }))), [resolved.data]);
  const dismissedIncidents = useMemo(() => incidents((dismissed.data ?? []).map((alert) => ({ alert, event: alert.event }))), [dismissed.data]);
  // The paged activity feed can list one event twice (a page boundary moves while new events arrive); show it once.
  const activityEvents = useMemo(() => uniqueEvents((activity.data ?? []).filter((event) => event.occurred_at >= rangeStart)), [activity.data, rangeStart]);
  const activityIncidents = useMemo(() => incidents(activityEvents.map((event) => ({ event }))), [activityEvents]);
  const stopped = useMemo(() => activityIncidents.filter((incident) => incident.last >= today && wasStopped(incident.lead.event)), [activityIncidents, today]);
  const otherNames = useMemo(() => otherDestinations
    ? sensitiveDestinations(activityEvents, catalog.data ?? [], Number(params.get('rows')) || 8).otherNames
    : undefined, [activityEvents, catalog.data, otherDestinations, params]);
  const activityScope = useMemo(() => {
    if (!eventView || (!sensitive && !otherNames && !toolFilter && !edrOnly && !from && !until && !weekday && !hour && !eventType)) return;
    const events = activityEvents.filter((event) => {
      if (view === 'stopped' && (event.occurred_at < today || !wasStopped(event))) return false;
      if ((sensitive || otherNames) && !isSensitive(event)) return false;
      if (edrOnly && !isAgentEvent(event)) return false;
      if (eventType && event.event_type !== eventType) return false;
      if (from && event.occurred_at < from || until && event.occurred_at >= until) return false;
      if (weekday !== null && athensWeekday(event.occurred_at) !== Number(weekday)) return false;
      if (hour !== null && Number(formatTime(event.occurred_at).slice(0, 2)) !== Number(hour)) return false;
      const name = (otherNames || toolFilter) ? resolveTool(event)?.name ?? toolName(event) : '';
      if (otherNames && !otherNames.has(name)) return false;
      return !toolFilter || toolFilter === 'Other tools' || name === toolFilter || toolName(event) === toolFilter;
    });
    return incidents(events.map((event) => ({ event })));
  }, [activityEvents, edrOnly, eventType, eventView, from, hour, otherNames, resolveTool, sensitive, today, toolFilter, until, view, weekday]);
  const source = activityScope ?? { new: newIncidents, reviewed: resolvedIncidents, dismissed: dismissedIncidents, activity: activityIncidents, stopped }[view];
  const legacyTeams = useMemo(() => params.get('team') === 'Other teams' ? outsideTop(activityScope ?? activityIncidents, teamName, 6)
    : undefined, [activityScope, activityIncidents, params]);
  const legacyTools = useMemo(() => toolFilter === 'Other tools' ? outsideTop(activityScope ?? activityIncidents, reportedTool, 7)
    : undefined, [activityScope, activityIncidents, toolFilter]);
  const severityFilter = SEVERITIES.find((severity) => severity === params.get('severity'));
  const teamFilter = params.get('team');
  const dataFilter = params.get('data');
  // What the search box compares against, built once per list (normalize folds case, accents and
  // alphabet): titles, person, device, team, tool, data types (names and ids, so "ΑΦΜ" finds "afm")
  // and the masked snippets, like the Logs search.
  const searchText = useMemo(() => new Map(source.map((incident) => {
    const { event } = incident.lead;
    return [incident, [incidentTitle(incident), eventTitle(event), event.employee_name, event.hostname, event.department, toolName(event),
      ...incident.categories, ...incident.categories.map(dataName), dataGroup(incident), ...incident.entries.map((entry) => entry.event.redacted_snippet)]
      .map((value) => normalize(value ?? '')).join(' ')];
  })), [source]);
  const rows = useMemo(() => {
    const search = normalize(query);
    return source.filter((incident) => {
      const { event } = incident.lead;
      if (sensitive && !eventView && !incident.entries.some(({ event }) => isSensitive(event))) return false;
      if (severityFilter && event.severity !== severityFilter) return false;
      if (teamFilter && teamName(incident) !== teamFilter && !legacyTeams?.has(teamName(incident))) return false;
      if (outcomeFilter && !(outcomeFilter === 'stopped' ? wasStopped(event) : event.action_taken === outcomeFilter)) return false;
      if (toolFilter && (!eventView || legacyTools) && toolName(event) !== toolFilter
        && resolveTool(event)?.name !== toolFilter && !legacyTools?.has(toolName(event))) return false;
      if (dataFilter && !incident.categories.includes(dataFilter) && dataGroup(incident) !== dataFilter) return false;
      if (!search) return true;
      return !!searchText.get(incident)?.includes(search);
    }).sort((a, b) => sortIncidents(a, b, recent));
  }, [source, searchText, query, sensitive, eventView, severityFilter, teamFilter, outcomeFilter, toolFilter, dataFilter, legacyTeams, legacyTools, resolveTool, recent]);
  const rowMotion = useInboxMotion(list, rows, view, dataQuery.data);
  const realRows = rows.length;
  const attemptCount = sensitive ? rows.reduce((total, incident) => total + incident.entries.length, 0) : null;
  const timelineRows = rows;
  // Without an explicit selection the detail shows the first row. A live arrival must not take that
  // place from the reader: while the URL stays the same, keep the row that was already shown.
  const context = params.toString();
  const explicitRow = rows.find((incident) => incident.entries.some((entry) => selectedId === entryId(entry)));
  const keptRow = !selectedId && implicitRow.current?.context === context
    ? rows.find((incident) => incident.key === implicitRow.current?.key) : undefined;
  const selectedRow = explicitRow ?? keptRow ?? rows[0];
  implicitRow.current = !selectedId && selectedRow ? { context, key: selectedRow.key } : null;
  const historical = params.has('id') && selectedId && !selectedRow?.entries.some((entry) => selectedId === entryId(entry))
    ? [...newIncidents, ...resolvedIncidents, ...dismissedIncidents].find((incident) => incident.entries.some((entry) => selectedId === entryId(entry))) : undefined;
  const current = historical ?? selectedRow;
  const requestedEvent = params.get('event');
  const selected = current?.entries.find((entry) => entryId(entry) === selectedId) ?? current?.lead;
  const explicitOutsideList = !!requestedEvent && selected?.event.event_id !== requestedEvent;
  const eventId = requestedEvent ?? selected?.event.event_id ?? '';
  const eventQuery = useQuery({
    queryKey: keys.event(eventId), queryFn: () => api<StoredEvent>(`/events/${encodeURIComponent(eventId)}`),
    enabled: !!eventId && (eventView || !dataQuery.isPending), placeholderData: explicitOutsideList ? undefined : selected?.event, staleTime: 60_000,
  });
  const activeKey = rows.some((incident) => incident.key === cursor) ? cursor : selectedRow?.key;
  const evidence = eventQuery.data;
  const activeAlert = (explicitOutsideList ? undefined : selected?.alert) ?? (evidence?.alert_id
    ? [open.data, resolved.data, dismissed.data].flatMap((items) => items ?? []).find((alert) => alert.id === evidence.alert_id) : undefined);
  const activeGroup = explicitOutsideList ? undefined : current;
  const counted = (items: Incident[]) => items.length;
  const counts = { new: open.data ? counted(newIncidents) : null, reviewed: resolved.data ? counted(resolvedIncidents) : null, dismissed: dismissed.data ? counted(dismissedIncidents) : null,
    stopped: activity.data ? counted(stopped) : null, activity: activity.data ? counted(activityIncidents) : null };
  const missingAlert = params.has('id') && !!selectedId && !historical && !selectedRow?.entries.some((entry) => entryId(entry) === selectedId)
    && !open.isPending && !resolved.isPending && !dismissed.isPending;

  useEffect(() => {
    if ([...params.keys()].some((key) => key !== 'mock')) return;
    const previous = new URLSearchParams(stored(preferenceKey));
    if (previous.size) {
      const merged = new URLSearchParams(params);
      previous.forEach((value, key) => merged.set(key, value));
      setParams(merged, { replace: true });
    }
  }, [params, setParams]);

  useEffect(() => {
    const changed = prevEntry.current !== eventId;
    prevEntry.current = eventId;
    if (changed) { setNoteOpen(false); setNote(''); if (detail.current) detail.current.scrollTop = 0; }
  }, [eventId]);

  // A link that opens an exact attempt (the live toast, search) brings its row into view once.
  useLayoutEffect(() => {
    if (!selectedId || revealed.current === selectedId || !explicitRow) return;
    revealed.current = selectedId;
    scrollId.current = explicitRow.key;
  }, [selectedId, explicitRow]);

  useLayoutEffect(() => {
    if (scrollId.current) {
      const element = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-row-key]') ?? [])].find((button) => button.dataset.rowKey === scrollId.current);
      element?.scrollIntoView({ block: 'nearest' });
      scrollId.current = null;
    }
    if (needsFocus.current) {
      needsFocus.current = false;
      (list.current?.querySelector<HTMLButtonElement>('[tabindex="0"]') ?? search.current)?.focus({ preventScroll: true });
    }
  });

  function update(values: Record<string, string | null>, replace = false, persist = false) {
    const next = latest();
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (persist) {
      const saved = new URLSearchParams();
      for (const key of storedFilters) { const value = next.get(key); if (value) saved.set(key, value); }
      remember(preferenceKey, saved.toString());
    }
    setParams(next, { replace, preventScrollReset: true });
  }

  function select(incident: Incident, replace = false, entry = incident.lead) {
    update({ id: eventView ? null : entry.alert?.id ?? null, event: eventView ? entry.event.event_id : null }, replace);
    setCursor(incident.key);
    setCompactDetail(true);
    setMobileList(false);
    if (window.matchMedia('(max-width: 730px)').matches) {
      requestAnimationFrame(() => detail.current?.querySelector<HTMLButtonElement>('.s-back-detail')?.focus());
    }
  }

  function move(offset: number) {
    if (!rows.length) return;
    const i = rows.findIndex((incident) => incident.key === activeKey);
    const target = rows[Math.max(0, Math.min(rows.length - 1, i + offset))];
    setCursor(target.key);
    scrollId.current = target.key;
    const element = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-row-key]') ?? [])].find((button) => button.dataset.rowKey === target.key);
    element?.focus({ preventScroll: true });
    prefetchEvent(client, target.lead.event.event_id);
  }

  function act(status: AlertStatus, fromClick = false) {
    if (!activeAlert || activeAlert.status === status) return;
    const position = rows.findIndex((incident) => incident.key === activeGroup?.key);
    if (!eventView && activeAlert.status === view && activeGroup?.entries.length === 1) {
      rowMotion.remove();
    }
    const returning = !eventView && activeAlert.status === view ? activeGroup?.key : undefined;
    const name = signedInAs ? '' : reviewer.trim();
    if (name && status !== 'new') remember(reviewerKey, name);
    review(activeAlert, status, {
      note: noteOpen ? note.trim() || null : undefined,
      reviewedBy: status === 'new' ? undefined : name || undefined,
      signedIn: !!signedInAs,
      beforeUndo: returning ? () => rowMotion.restore(returning) : undefined,
    });
    if (!eventView && activeAlert.status === view) {
      const next = rows[position + 1] ?? (position > 0 ? rows[position - 1] : undefined);
      const nextInGroup = activeGroup?.entries.find((entry) => entry.alert?.id !== activeAlert.id);
      needsFocus.current = true;
      if (next) select(next, true);
      else if (activeGroup && nextInGroup) select(activeGroup, true, nextInGroup);
      else update({ id: null, event: null }, true);
    } else if (fromClick) {
      // This record stays in the activity pane. Its action buttons can change.
      detail.current?.focus({ preventScroll: true });
    }
  }

  useEffect(() => {
    function keysPressed(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (event.key === 'Escape' && event.target === search.current) {
        list.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
        return;
      }
      if (editing(event.target)) return;
      const key = shortcutKey(event);
      if (key === '/') { event.preventDefault(); search.current?.focus(); return; }
      if (key === 'j' || key === 'k') { event.preventDefault(); move(key === 'j' ? 1 : -1); }
      if (key === 'enter' && (event.target === document.body || event.target === document.getElementById('main'))) {
        const row = rows.find((incident) => incident.key === activeKey);
        if (row) { event.preventDefault(); select(row); }
      }
      if (!event.repeat && (key === 'e' || key === 'd') && activeAlert?.status === 'new') {
        event.preventDefault();
        act(key === 'e' ? 'reviewed' : 'dismissed');
      }
    }
    window.addEventListener('keydown', keysPressed);
    return () => window.removeEventListener('keydown', keysPressed);
  });

  const jumpView = (value: View) => {
    setCursor(null);
    setCompactDetail(false);
    setMobileList(false);
    if (list.current) list.current.scrollTop = 0;
    update({ view: value, status: null, id: null, event: null, range: null, scope: null, toolGroup: null, from: null, until: null, weekday: null, hour: null, eventType: null });
  };
  const filterValue = (key: Filter, value: string) => update({ [key]: value, ...(key === 'tool' ? { toolGroup: null } : {}), id: null, event: null }, false, true);
  const uniqueOptions = (key: Filter) => Array.from(new Set(({ new: newIncidents, reviewed: resolvedIncidents, dismissed: dismissedIncidents,
    activity: activityIncidents, stopped }[view]).map((incident) => {
    const { event } = incident.lead;
    return key === 'team' ? teamName(incident) : key === 'data' ? dataGroup(incident)
      : key === 'outcome' ? event.action_taken : key === 'tool' ? resolveTool(event)?.name ?? toolName(event) : event.severity;
  }))).sort();
  const filterParam = (key: Filter) => key === 'severity' ? severityFilter : params.get(key);
  const activeFilters = filters.filter((key) => !!filterParam(key));
  const chartScope = [
    edrOnly && 'EDR detections',
    from && Number.isFinite(Date.parse(from)) && formatDay(from),
    weekday !== null && weekdays[Number(weekday)],
    hour !== null && `${hour.padStart(2, '0')}:00 Athens`,
    eventType && label(eventType),
  ].filter(Boolean).join(' · ');
  const filtered = query || sensitive || otherDestinations || activeFilters.length > 0 || chartScope;
  const selectedEntries = activeGroup?.entries ?? emptyEntries;
  const title = evidence && (activeGroup ? incidentTitle(activeGroup) : eventTitle(evidence));

  return <div className="s-inbox" data-density={workspace.density} data-mobile-detail={!mobileList && (compactDetail || !!selectedId)}>
    <PageHeading title="Inbox" description="Review incidents and see what Sentinel recorded.">
      <Link to="/help#inbox" className="s-button"><Icon name="info" />How it works</Link>
      <label className="s-select s-density"><span className="sr-only">Row density</span><Icon name="stack" />
        <select value={workspace.density} onChange={(event) => workspace.setDensity(event.target.value)}>
          <option value="comfortable">Comfortable</option><option value="compact">Compact</option>
        </select></label>
    </PageHeading>
    <div className="s-paper s-inbox-work">
      <div className="s-inbox-tools">
        <nav className="s-view-tabs" aria-label="Inbox views">{views.map(({ value, label: name }) =>
          <button key={value} aria-current={view === value ? 'page' : undefined} onClick={() => jumpView(value)}>
            {value === 'activity' && longRange ? '30-day activity' : name}{counts[value] !== null && <span>{formatNumber(counts[value])}</span>}
          </button>)}</nav>
        <div className="s-filter-tools">
          <label className="s-search-field"><Icon name="search" /><span className="sr-only">Search inbox</span>
            <input ref={search} type="search" value={query} placeholder="Search inbox" onChange={(event) => { setCompactDetail(false); update({ q: event.target.value, id: null, event: null }, !!query && !!event.target.value, true); }} />
            {!query && <kbd>/</kbd>}
          </label>
          <label className="s-select"><Icon name="filter" /><span className="sr-only">Filter by risk</span>
            <select value={params.get('severity') ?? ''} onChange={(event) => filterValue('severity', event.target.value)}>
              <option value="">All risks</option>{['critical', 'high', 'medium', 'low'].map((severity) => <option key={severity} value={severity}>{label(severity)}</option>)}
            </select></label>
          <details className="s-more-filters" onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary className="s-button"><Icon name="filter" />More filters</summary>
            <div className="s-more-filters-popover">
              {(['team', 'data', 'outcome', 'tool'] as const).map((key) => <label className="s-select" key={key}>
                <span>{filterNames[key]}</span>
                <select value={filterParam(key) ?? ''} onChange={(event) => filterValue(key, event.target.value)}>
                  <option value="">Any</option>
                  {Array.from(new Set([...uniqueOptions(key), filterParam(key)].filter((value): value is string => !!value))).map((value) => <option key={value} value={value}>{readable(key, value)}</option>)}
                </select>
              </label>)}
            </div>
          </details>
          <label className="s-select s-sort"><span className="sr-only">Sort incidents</span>
            <select value={recent ? 'recent' : 'risk'} onChange={(event) => update({ sort: event.target.value }, false, true)}>
              <option value="risk">Highest risk first</option><option value="recent">Newest first</option>
            </select></label>
        </div>
        {filtered && <div className="s-filter-chips" aria-label="Active filters">
          {chartScope && <button onClick={() => {
            update({ ...Object.fromEntries(chartFilters.map((key) => [key, null])), ...(edrOnly && { scope: null }), id: null, event: null }, false, true);
            search.current?.focus();
          }} aria-label={`Remove chart filter ${chartScope}`}>{chartScope}<Icon name="close" /></button>}
          {sensitive && <button onClick={() => { update({ scope: null, toolGroup: null, event: null }, false); search.current?.focus(); }} aria-label="Remove sensitive data scope">Sensitive data only<Icon name="close" /></button>}
          {otherDestinations && <button onClick={() => { update({ toolGroup: null, event: null }); search.current?.focus(); }} aria-label="Remove Other tools filter">Tool · Other<Icon name="close" /></button>}
          {query && <button onClick={() => { update({ q: null, id: null, event: null }, false, true); search.current?.focus(); }} aria-label={`Remove search ${query}`}>{query}<Icon name="close" /></button>}
          {activeFilters.map((key) => <button key={key} onClick={() => { filterValue(key, ''); search.current?.focus(); }}
            aria-label={`Remove ${filterNames[key]} filter`}>{filterNames[key]} · {readable(key, filterParam(key)!)}<Icon name="close" /></button>)}
        </div>}
      </div>
      {view === 'activity' && !longRange && !activity.isPending && !!activity.data && <WeekTimeline rows={timelineRows}
        selected={explicitOutsideList ? undefined : selectedRow?.key} week={week} onSelect={(incident) => {
          scrollId.current = incident.key;
          select(incident);
        }} />}
      <div className="s-inbox-split">
        <section className="s-inbox-list" aria-label="Incident list">
          <div className="s-list-caption"><span aria-live="polite">{formatNumber(realRows)} {realRows === 1 ? 'incident' : 'incidents'}
            {attemptCount !== null && attemptCount !== realRows && ` · ${formatNumber(attemptCount)} attempts`}
            {!recent && rows.some((row) => row.repeated) && <span className="s-sort-note"> · Repeated traffic last</span>}</span>
            <span><kbd>J</kbd> <kbd>K</kbd> Move</span></div>
          {dataQuery.isPending ? <LoadingRows count={8} /> : dataQuery.isError && !dataQuery.data ? <LoadError error={dataQuery.error} retry={dataQuery.refetch} />
            : rows.length === 0 ? <div className="s-empty"><Icon name={view === 'new' ? 'check' : 'inbox'} />
              <h2>{filtered ? 'No matching incidents' : view === 'new' ? 'The queue is empty' : 'No incidents in this view'}</h2>
              {filtered ? <button className="s-button" onClick={() => update(Object.fromEntries(['q', 'scope', 'toolGroup', ...filters, ...chartFilters].map((key) => [key, null])), false, true)}>Clear filters</button>
                : view !== 'new' && <button className="s-button" onClick={() => jumpView('new')}>Back to open incidents</button>}
            </div> : <ul ref={list} className="s-inbox-rows" aria-label="Incidents"
              onClick={(event) => {
                const key = (event.target as Element).closest<HTMLButtonElement>('[data-row-key]')?.dataset.rowKey;
                const incident = rows.find((item) => item.key === key);
                if (incident) select(incident);
              }}
              onFocus={(event) => {
                const id = event.target.closest<HTMLButtonElement>('[data-event-id]')?.dataset.eventId;
                if (id) prefetchEvent(client, id);
              }}
              onPointerOver={(event) => {
                const row = (event.target as Element).closest<HTMLButtonElement>('[data-event-id]');
                if (row?.dataset.eventId && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) {
                  prefetchEvent(client, row.dataset.eventId);
                }
              }}>
              {rows.map((incident) => <IncidentRow key={incident.key} incident={incident} now={now}
                selected={selectedRow?.key === incident.key && !missingAlert && !explicitOutsideList && !historical}
                active={activeKey === incident.key} />)}

            </ul>}
        </section>
        <section className="s-inbox-detail" ref={detail} tabIndex={-1} aria-label="Incident details"
          data-selected-alert={activeAlert?.id} data-selected-event={evidence?.event_id}>
          <button className="s-button s-back-detail" onClick={() => { setCompactDetail(false); setMobileList(true); needsFocus.current = true; }}>
            <Icon name="arrow" /> Back to incidents
          </button>
          {missingAlert ? <div className="s-empty"><Icon name="inbox" /><h2>This alert is unavailable</h2>
            <button className="s-button" onClick={() => update({ id: null })}>Return to the queue</button></div>
            : eventQuery.isError && !evidence ? <LoadError error={eventQuery.error} retry={eventQuery.refetch} />
              : evidence ? <>
                <div className="s-detail-head"><EventBadges event={evidence} /><h2>{title}</h2>
                  {historical && <p>This alert is in {statusNames[historical.lead.alert?.status ?? 'new'].toLowerCase()}. <button className="s-inline-link" onClick={() => jumpView(historical.lead.alert?.status ?? 'new')}>Open that queue <Icon name="arrow" /></button></p>}
                </div>
                {activeAlert && <div className="s-review-actions">
                  {activeAlert.status === 'new' ? <>
                    <button className="s-button s-primary" onClick={() => act('reviewed', true)} aria-keyshortcuts="E"><Icon name="check" />Resolve alert <kbd>E</kbd></button>
                    <button className="s-button" onClick={() => act('dismissed', true)} aria-keyshortcuts="D">Dismiss <kbd>D</kbd></button>
                    <button className="s-inline-link" aria-expanded={noteOpen} onClick={() => { setNoteOpen(!noteOpen); setNote(activeAlert.note ?? ''); }}>{noteOpen ? 'Hide note' : 'Add note'}</button>
                    {signedInAs
                      ? <p className="s-review-note text-ink-3">Recorded as reviewed by {signedInAs}.</p>
                      : <label className="s-review-note text-ink-3">Your name
                        <input type="text" value={reviewer} maxLength={100} placeholder="analyst"
                          onChange={(event) => setReviewer(event.target.value)} />
                      </label>}
                    {noteOpen && <label className="s-review-note">Review note<textarea maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></label>}
                  </> : <>
                    <span className="s-current-status"><Icon name="check" />{statusNames[activeAlert.status]}</span>
                    <button className="s-button" onClick={() => act('new', true)}><Icon name="undo" />Reopen alert</button>
                    {activeAlert.reviewed_by && <p className="s-review-note text-ink-3">
                      Reviewed by {activeAlert.reviewed_by}{activeAlert.reviewed_at && <> · <HumanTime time={activeAlert.reviewed_at} /></>}
                    </p>}
                    {activeAlert.note && <p className="s-existing-note">{activeAlert.note}</p>}
                  </>}
                </div>}
                {selectedEntries.length > 1 && activeAlert && (selectedEntries.length <= maxAttemptOptions
                  ? <label className="s-attempt-select">
                    <span>Alert to review</span>
                    <select aria-label="Alert to review" value={activeAlert.id} onChange={(event) => {
                      const entry = selectedEntries.find((item) => item.alert?.id === event.target.value);
                      if (entry && current) select(current, true, entry);
                    }}><AttemptOptions entries={selectedEntries} /></select>
                  </label>
                  : <AttemptStepper entries={selectedEntries} alertId={activeAlert.id}
                    onStep={(entry) => { if (current) select(current, true, entry); }} />)}
                <EvidenceContent event={evidence} incident={activeGroup} />
              </> : dataQuery.isPending || !!eventId ? <LoadingRows count={5} label="Loading incident details" />
                : <div className="s-empty s-detail-empty"><Icon name="inbox" /><h2>No incident selected</h2><p>Open an incident to read the evidence and take action.</p>
                  {view === 'stopped' && <Link className="s-inline-link" to="/alerts?view=activity">See this week’s activity <Icon name="arrow" /></Link>}</div>}
        </section>
      </div>
    </div>
  </div>;
}

function entryId(entry: Entry) {
  return entry.alert?.id ?? entry.event.event_id;
}

const IncidentRow = memo(function IncidentRow({ incident, now, selected, active }: {
  incident: Incident; now: number; selected: boolean; active: boolean;
}) {
  const { event } = incident.lead;
  const count = incident.entries.length;
  return <li><button type="button"
      data-row-key={incident.key} data-alert-id={incident.lead.alert?.id} data-event-id={event.event_id}
      aria-current={selected ? 'true' : undefined} data-cursor={active || undefined} tabIndex={active ? 0 : -1}>
    <span className="s-row-highlight" aria-hidden="true" />
    <span className="s-row-status"><Outcome action={event.action_taken} /><SeverityMark severity={event.severity} /></span>
    <span className="s-row-main">
      <span className="s-row-title">{incidentTitle(incident)}</span>
      <span className="s-row-who">{count > 1 ? `${formatNumber(count)} similar attempts · ${toolName(event)}`
        : `${personName(event)}${event.department ? ` · ${event.department}` : ''}`}</span>
      {count > 1 && <span className="s-row-window"><GroupWindow incident={incident} /></span>}
    </span>
    <span className="s-row-meta"><HumanTime time={incident.last} now={now} /></span>
  </button></li>;
}, (before, after) => before.selected === after.selected && before.active === after.active &&
  before.now === after.now &&
  before.incident.lead.alert?.id === after.incident.lead.alert?.id && before.incident.lead.event === after.incident.lead.event &&
  before.incident.entries.length === after.incident.entries.length && before.incident.last === after.incident.last &&
  before.incident.first === after.incident.first);
