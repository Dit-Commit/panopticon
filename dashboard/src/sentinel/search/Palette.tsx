import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { useDemoMode, useUpdateDemoMode } from '../../api/hooks';
import { formatNumber, useNow } from '../../lib/format';
import { detailLine } from './detail';
import { Icon } from '../icons';
import { play } from '../motion';
import { maxWorkspaces, useWorkspaceState } from '../workspaces/store';
import { remember } from './cache';
import { demoAction } from './demo';
import { addFilters, filterLabel, parseFilters, type SearchFilter } from './filters';
import { imeKey, insertPastedText, searchInputLimit, searchText, shortcutKey } from './input';
import { buildIndex, catalogItems, incidentDetails, type SearchItem } from './index';
import { highlight } from './highlight';
import { filterSuggestions, match } from './match';
import { emptySections, readRecents, sectionMap, recordRecent, selectedIndex } from './recents';
import { coverageMessages, useSearchSources } from './sources';
import './search.css';

export type SearchOpening = { trigger: HTMLElement | null; text?: string; pasted?: boolean };

type Command = 'new-workspace' | 'tour' | 'demo' | 'customize-dock' | 'density' | 'theme' | 'shortcuts';
type PaletteProps = {
  opening: SearchOpening;
  pages: SearchItem[];
  dark: boolean;
  density: string;
  dismiss: () => void;
  go: (path: string) => void;
  command: (action: Command) => void;
};

const commandId = (action: Command) => `action:${action}`;
const action = (id: Command, title: string, description?: string, disabled?: boolean): SearchItem =>
  ({ id: commandId(id), kind: 'Action', title, description, disabled });
const link = (id: string, title: string, path: string, description?: string, keywords?: string[]): SearchItem =>
  ({ id: `action:${id}`, kind: 'Action', title, path, description, keywords });

const resultOption = (index: number) => `sentinel-search-option-${index}`;
const recentIncident = (id: string) => id.startsWith('incident:');

export function Palette({ opening, pages, dark, density, dismiss, go, command }: PaletteProps) {
  const [initial] = useState(() => searchText(opening.text ?? '', opening.pasted));
  const [recents, setRecents] = useState(readRecents);
  const [demand, setDemand] = useState(() => !!(opening.text?.trim() || recents.some(recentIncident)));
  const [text, setText] = useState(initial.input);
  const [parsed, setParsed] = useState(initial.parsed);
  const [filters, setFilters] = useState(initial.committed);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [feedback, setFeedback] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const closing = useRef(false);
  const fade = useRef<Animation | undefined>(undefined);
  const now = useNow(60_000);
  const { workspaces } = useWorkspaceState();
  const sources = useSearchSources(demand);
  const { people, tools, sensors, servers, policies, opened, reviewed, dismissed, events } = sources;
  const mode = useDemoMode();
  const update = useUpdateDemoMode();
  const sample = useMemo(() =>
    (import.meta.env.DEV && import.meta.env.MODE !== 'backend' && import.meta.env.VITE_USE_MOCKS !== 'false')
    || !!sensors?.some(({ kind }) => kind === 'demo') || !!events?.some(({ source }) => source === 'demo'),
  [sensors, events]);
  const showingSample = sample && mode.data?.show_demo !== false;
  const demo = demoAction(mode.data, mode.error, mode.isPending || mode.isFetching, showingSample);

  const commands = useMemo(() => {
    const full = workspaces.length >= maxWorkspaces;
    return [
      action('new-workspace', 'New workspace', full
        ? `All ${maxWorkspaces} workspace slots are in use. Delete one to create or import a workspace.`
        : `Create from a template, start blank, or import a file. Up to ${maxWorkspaces} workspaces.`, full),
      action('tour', 'Take the tour', 'Start the guided dashboard tour.'),
      link('connect', 'Connect this browser', '/extension', 'Install or enroll the Sentinel browser extension.', ['install', 'enrol']),
      link('help', 'How it works', '/help', 'Read the guide to Sentinel monitoring and review.', ['help', 'documentation']),
      { ...action('demo', demo.title, demo.description, demo.disabled), keywords: ['show demo data', 'hide demo data', 'turn off demo data', 'sample'] },
      link('review-alert', 'Review top alert', '/alerts?view=new&sort=risk'),
      link('stopped-today', 'See what Sentinel stopped today', '/alerts?view=stopped&sort=risk'),
      link('unapproved', 'Review unapproved AI tools', '/ai-tools?filter=review'),
      action('customize-dock', 'Customize dock'),
      action('density', density === 'compact' ? 'Use comfortable rows' : 'Use compact rows'),
      action('theme', dark ? 'Switch to light theme' : 'Switch to dark theme'),
      action('shortcuts', 'Show keyboard shortcuts'),
    ];
  }, [workspaces.length, demo.title, demo.description, demo.disabled, density, dark]);
  const boards = useMemo(() => workspaces.map((board): SearchItem => ({
    id: `workspace:${board.id}`, title: board.name, kind: 'Workspace',
    subtitle: board.id === 'analysis' ? 'G S' : undefined, path: `/?ws=${encodeURIComponent(board.id)}`,
    preview: [['Widgets', formatNumber(board.widgets.length)]],
  })), [workspaces]);
  // Entity results are built after the first paint, so opening never waits for them; both steps are remembered between openings.
  const [entities, setEntities] = useState(false);
  useEffect(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setEntities(true), 0); });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, []);
  const catalog = useMemo(() => entities
    ? remember('catalog', [people, tools, sensors, servers, policies, opened, reviewed, dismissed, events],
      () => catalogItems({ people, tools, sensors, servers, policies, alerts: [opened, reviewed, dismissed], events }))
    : [], [entities, people, tools, sensors, servers, policies, opened, reviewed, dismissed, events]);
  const fixed = useMemo(() => [...pages, ...boards, ...commands], [pages, boards, commands]);
  const signature = useMemo(() => fixed.map((item) => `${item.id}|${item.title}|${item.description ?? ''}|${item.disabled ? 1 : 0}`).join('\n'), [fixed]);
  const index = useMemo(() => remember(catalog.length ? 'index' : 'index-fixed', [signature, catalog.length ? catalog : null],
    () => buildIndex(catalog.length ? [...fixed, ...catalog] : fixed)), [signature, catalog]); // eslint-disable-line react-hooks/exhaustive-deps
  const matching = useMemo(() => {
    if (parsed.text || filters.length) return match(index, parsed.text, filters, Math.max(now, Date.now()));
    const sections = emptySections(recents, index.byId, pages, commands.slice(0, 4));
    const items = Object.values(sections).flat();
    return { total: items.length, results: items.map((item) => ({ item, members: item.members })) };
  }, [index, parsed.text, filters, now, recents, pages, commands]);
  // Quiet headings above the empty-query list; they are not options, so the arrow keys skip them.
  const sectionOf = useMemo(() => {
    return sectionMap(emptySections(recents, index.byId, pages, commands.slice(0, 4)), !!(parsed.text || filters.length));
  }, [index, parsed.text, filters, recents, pages, commands]);
  const suggesting = !!parsed.draft;
  const suggestions = useMemo(() => filterSuggestions(index, parsed.draft), [index, parsed.draft]);
  const options: ({ id: string; filter: SearchFilter } | { id: string; result: typeof matching.results[number] })[] = suggestions.length ? suggestions.map((filter) => ({ id: filter.key, filter }))
    : matching.results.map((result) => ({ id: result.item.id, result }));
  const active = selectedIndex(options, activeId);
  const selected = options[active];
  const preview = selected && 'result' in selected
    ? selected.result.members ? incidentDetails(selected.result.members).preview : selected.result.item.preview : undefined;
  const coverage = coverageMessages(sources.status);
  const partial = sources.status.some(({ coverage }) => coverage === 'partial' || coverage === 'unavailable');
  const count = suggesting
    ? `${suggestions.length} filter ${suggestions.length === 1 ? 'suggestion' : 'suggestions'}`
    : `${formatNumber(matching.results.length)} ${matching.results.length === 1 ? 'result' : 'results'}${matching.total > matching.results.length ? ` of ${formatNumber(matching.total)} matches` : ''}`;
  const status = [
    ...(help ? ['Search help'] : [count, ...(showingSample ? ['Sample environment'] : []), ...coverage]),
    update.isPending ? 'Updating demo data and refreshing the dashboard…' : feedback,
  ].filter(Boolean);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    input.current?.focus({ preventScroll: true });
    fade.current = play(node, [{ opacity: 0, transform: 'scale(.98)' }, { opacity: 1, transform: 'scale(1)' }], 'quick');
    return () => { fade.current?.cancel(); node.close(); };
  }, []);

  useLayoutEffect(() => {
    if (selected && activeId !== selected.id) setActiveId(selected.id);
    if (!help && selected) document.getElementById(resultOption(active))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected?.id, active, help]);

  useEffect(() => {
    if (!help) input.current?.focus({ preventScroll: true });
  }, [help]);

  function close(after?: () => void) {
    if (closing.current) return;
    closing.current = true;
    const node = dialog.current;
    const opacity = node ? getComputedStyle(node).opacity : '1';
    fade.current?.cancel();
    const finish = () => {
      if (!node?.isConnected) return;
      node.close();
      if (opening.trigger?.isConnected) opening.trigger.focus({ preventScroll: true });
      dismiss();
      after?.();
    };
    fade.current = play(node, [{ opacity, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.98)' }], 'quick');
    if (fade.current) void fade.current.finished.then(finish, finish);
    else finish();
  }

  function applyText(value: string, paste = false) {
    const next = searchText(value, paste);
    setText(next.input);
    setParsed(next.parsed);
    if (next.committed.length) setFilters((existing) => addFilters(existing, next.committed));
    if (value.trim()) setDemand(true);
    setActiveId(null);
  }

  function addSuggestion(filter: SearchFilter) {
    const draft = parsed.draft;
    if (!draft) return;
    setFilters((existing) => addFilters(existing, [filter]));
    applyText(text.slice(0, draft.start).trimEnd());
    input.current?.focus({ preventScroll: true });
  }

  function choose(option: typeof selected) {
    if (!option || closing.current) return;
    if ('filter' in option) { addSuggestion(option.filter); return; }
    const { item, members } = option.result;
    if (item.disabled) return;
    if (item.id === commandId('demo')) {
      if (update.isPending) return;
      if (demo.retry) { void mode.refetch(); return; }
      if (demo.next !== undefined) {
        setRecents(recordRecent(recents, item.id));
        setFeedback('');
        update.mutate(demo.next, { onSuccess: ({ show_demo }) =>
          setFeedback(show_demo ? 'Demo data is now shown.' : 'Demo data is now hidden.') });
        return;
      }
    }
    setRecents(recordRecent(recents, item.id));
    const destination = members ? incidentDetails(members).path : item.path;
    close(() => destination ? go(destination) : command(item.id.slice('action:'.length) as Command));
  }

  function fieldKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (imeKey(event.nativeEvent, composing.current) || help) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, Math.min(options.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)));
      if (options[next]) setActiveId(options[next].id);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (suggestions.length) choose(selected);
      else if (parseFilters(text, true).filters.length) applyText(text, true);
      else if (!parsed.draft) choose(selected);
    } else if (event.key === 'Backspace' && !text && filters.length) {
      event.preventDefault();
      setFilters((existing) => existing.slice(0, -1));
      setActiveId(null);
    }
  }

  return <dialog ref={dialog} className="s-modal s-search" aria-label="Command palette"
    onCancel={(event) => {
      event.preventDefault();
      if (composing.current) return;
      if (help) setHelp(false);
      else close();
    }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}
    onKeyDown={(event) => {
      if (imeKey(event.nativeEvent, composing.current)) return;
      if ((event.ctrlKey || event.metaKey) && shortcutKey(event) === 'k') {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) close();
      } else if (event.key === '?' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault(); setHelp((visible) => !visible);
      }
    }}>
    <div className="s-search-sheet">
      <div className="s-search-bar">
        <Icon name="search" />
        <div className="s-search-field">
          {filters.map((filter) => <button type="button" className="s-search-chip" key={filter.key}
            aria-label={`Remove ${filterLabel(filter)} filter`} onClick={() => {
              setFilters((existing) => existing.filter(({ key }) => key !== filter.key));
              setActiveId(null);
              input.current?.focus({ preventScroll: true });
            }}><span>{filterLabel(filter)}</span><Icon name="close" /></button>)}
          <input ref={input} role="combobox" autoComplete="off" spellCheck={false} maxLength={searchInputLimit}
            aria-label="Search pages, people, devices, AI tools, MCP servers, policies, incidents, or actions"
            aria-controls={help ? undefined : 'sentinel-search-options'} aria-expanded={!help} aria-autocomplete="list"
            aria-activedescendant={!help && selected ? resultOption(active) : undefined}
            placeholder={filters.length ? 'Search within filters…' : 'Search people, tools, incidents, and more…'}
            value={text} onChange={(event) => {
              const value = event.target.value;
              if (composing.current || (event.nativeEvent as InputEvent).isComposing) setText(value);
              else { setHelp(false); applyText(value); }
            }} onKeyDown={fieldKeys}
            onPaste={(event) => {
              if (composing.current) return;
              event.preventDefault();
              const field = event.currentTarget;
              setHelp(false);
              applyText(insertPastedText(text, event.clipboardData.getData('text'), field.selectionStart, field.selectionEnd), true);
            }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => { composing.current = false; setHelp(false); applyText(event.currentTarget.value); }} />
        </div>
        <button type="button" className="s-icon-button" aria-label="Close search" onClick={() => close()}><Icon name="close" /></button>
      </div>

      {help ? <SearchHelp /> : <div className="s-search-body">
        <div className="s-search-results">
          <ul id="sentinel-search-options" role="listbox" aria-label={suggesting ? 'Filter suggestions' : 'Search results'}>
            {options.map((option, i) => {
              const result = 'result' in option ? option.result : undefined;
              const item = result?.item;
              const member = result?.members?.[0];
              const id = item ? detailLine(item, now) : undefined;
              const disabled = item?.disabled || (item?.id === commandId('demo') && update.isPending);
              const section = !suggesting && item ? sectionOf.get(item.id) : undefined;
              const previousItem = i > 0 ? options[i - 1] : undefined;
              const previous = previousItem && 'result' in previousItem ? sectionOf.get(previousItem.result.item.id) : undefined;
              return <Fragment key={option.id}>
                {section && section !== previous && <li role="presentation" aria-hidden="true" className="s-search-section">{section}</li>}
                <li id={resultOption(i)} role="option" aria-selected={i === active}
                aria-disabled={disabled || undefined} onMouseMove={() => setActiveId(option.id)}
                onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
                <span className="s-search-row-title">
                  <span>{item ? highlight(item.title, parsed.text).map((piece, n) => piece.hit ? <mark key={n}>{piece.text}</mark> : piece.text)
                    : 'filter' in option ? filterLabel(option.filter) : ''}</span>
                  {id && <small className="s-search-row-detail" title={id}>{id}</small>}
                </span>
                <span className="s-search-row-meta">
                  {result?.members && result.members.length > 1 && <span className="s-search-count">×{formatNumber(result.members.length)}</span>}
                  {item && <small>{item.kind}{(member?.event.employee_name || item.subtitle) && ` · ${member?.event.employee_name || item.subtitle}`}</small>}
                </span>
              </li>
              </Fragment>;
            })}
          </ul>
          {!options.length && <p className="s-search-empty">{suggesting
            ? 'No loaded values match. Enter a complete filter value.'
            : coverage.length ? 'No matches in the sources loaded so far.' : 'No matching results.'}</p>}
        </div>
        {selected && 'result' in selected && (preview || selected.result.item.description) && <aside className="s-search-preview" aria-label="Result preview">
          <h2>{selected.result.item.title}</h2>
          {selected.result.item.description && <p>{selected.result.item.description}</p>}
          {preview && <dl>{preview.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        </aside>}
      </div>}
      <div className="s-search-status" role="status" aria-live="polite" aria-atomic="true">
        {status.map((message) => <span key={message}>{message}{' '}</span>)}
      </div>
      {update.isError && <p className="s-search-error" role="alert">{update.error.message}</p>}
      {partial && !help && <Link to="/logs" className="s-search-logs" onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        close(() => go('/logs'));
      }}>Full event history in Event logs</Link>}
      <div className="s-search-footer">
        <span><kbd>↑</kbd> <kbd>↓</kbd> Move</span><span><kbd>Enter</kbd> {suggesting ? 'Add filter' : 'Open'}</span>
        <span><kbd>Esc</kbd> {help ? 'Back' : 'Close'}</span>
        <button type="button" aria-expanded={help} aria-controls={help ? 'sentinel-search-help' : undefined}
          onClick={() => { setHelp(!help); input.current?.focus({ preventScroll: true }); }}><kbd>?</kbd> {help ? 'Back to results' : 'Search help'}</button>
      </div>
    </div>
  </dialog>;
}

function SearchHelp() {
  return <section id="sentinel-search-help" className="s-search-help" aria-label="Search filters and shortcuts">
    <h2>Filter words</h2>
    <p>Combine filters with search text. Press Space or Enter to add a filter. Use quotes for names with spaces.</p>
    <dl>
      <div><dt><code>dept:</code>, <code>tool:</code>, <code>person:</code></dt><dd>Choose a loaded value, or type one such as <code>person:"Maria Doe"</code>.</dd></div>
      <div><dt><code>status:</code></dt><dd>new, reviewed, dismissed</dd></div>
      <div><dt><code>outcome:</code></dt><dd>blocked, redacted, warned, logged</dd></div>
      <div><dt><code>sensor:</code></dt><dd>edr, agent, extension</dd></div>
      <div><dt><code>today</code>, <code>7d</code>, <code>30d</code></dt><dd>Calendar days in Athens, including today.</dd></div>
    </dl>
    <h2>Shortcuts</h2>
    <dl>
      <div><dt><kbd>Ctrl / ⌘ K</kbd></dt><dd>Open or close search</dd></div>
      <div><dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd></dt><dd>Choose a result or filter suggestion</dd></div>
      <div><dt><kbd>Backspace</kbd></dt><dd>Remove the last filter when the search field is empty</dd></div>
      <div><dt><kbd>?</kbd> <kbd>Esc</kbd></dt><dd>Toggle this help or go back</dd></div>
    </dl>
  </section>;
}
