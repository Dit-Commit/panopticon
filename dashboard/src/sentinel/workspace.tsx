import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DemoData } from '../components/DemoData';
import { api } from '../api/client';
import { keys, useAiTools, useEmployees } from '../api/hooks';
import { timeAgo } from '../lib/format';
import { activityOptions, alertOptions, useReviewQueue } from './data';
import { DesignPanel, useDesign } from './design';
import { DockCustomizerModal } from './DockCustomizer';
import { Icon } from './icons';
import { incidents, incidentTitle, personName, sortIncidents, toolName } from './model';
import { animateExit, transitionView } from './motion';
import { Dock, pageTitle, routes, shortcutFor, useGoShortcuts, useMediaQuery } from './nav';
import { TooltipProvider } from './Tooltip';
import { useWorkspaceState, workspaceStore } from './workspaces/store';

export function stored(key: string, fallback = '') {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
export function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The session state remains available. */ }
}
export function editing(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

export type Notice = { id: number; text: string; undo?: () => void };
type Workspace = {
  density: string;
  setDensity: (density: string) => void;
  showShortcuts: () => void;
  notify: (text: string, undo?: () => void) => number;
  clearNotice: (id: number) => void;
};
const WorkspaceContext = createContext<Workspace | null>(null);
export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('Sentinel workspace is unavailable');
  return context;
}

export function Modal({ title, children, onClose, className = '' }: {
  title: string; children: ReactNode; onClose: () => void; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    const node = dialog.current;
    node?.showModal();
    return () => {
      node?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);
  return <dialog ref={dialog} className={`s-modal ${className}`} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === dialog.current) onClose(); }}>
    <div className="s-modal-inner">{children}</div>
  </dialog>;
}

type CommandOption = { id?: string; label: string; kind: string; keywords?: string; run: () => void };

function Palette({ close, dark, toggleTheme, onCustomizeDock, onGo }: {
  close: () => void; dark: boolean; toggleTheme: () => void; onCustomizeDock: () => void; onGo: () => void;
}) {
  const { density, setDensity, showShortcuts } = useWorkspace();
  const boards = useWorkspaceState();
  const people = useEmployees();
  const tools = useAiTools();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const alerts = useReviewQueue('new', !!query.trim());
  const openIncidents = useMemo(() => incidents((alerts.data ?? [])
    .map((alert) => ({ alert, event: alert.event }))).sort((a, b) => sortIncidents(a, b)), [alerts.data]);
  const input = useRef<HTMLInputElement>(null);
  const go = (to: string) => { onGo(); transitionView('route', () => navigate(to)); };
  const trimmed = query.trim().toLocaleLowerCase();

  const pageOptions: CommandOption[] = [
    ...routes.map((route) => ({ label: route.label, kind: `Page · ${shortcutFor(route)}`, run: () => go(route.to) })),
    ...boards.workspaces.map((board) => ({
      id: `ws-${board.id}`,
      label: board.name,
      kind: board.id === 'insights' ? 'Workspace · G S' : 'Workspace',
      run: () => { workspaceStore.setActive(board.id); go(`/?ws=${board.id}`); },
    })),
  ];
  const actions: CommandOption[] = [
    { label: 'Review top alert', run: () => go('/alerts?view=new&sort=risk') },
    { label: 'See what Sentinel stopped today', run: () => go('/alerts?view=stopped&sort=risk') },
    { label: 'Review unapproved AI tools', run: () => go('/ai-tools?filter=review') },
    { label: 'Customize dock', run: onCustomizeDock },
    { label: density === 'compact' ? 'Use comfortable rows' : 'Use compact rows', run: () => setDensity(density === 'compact' ? 'comfortable' : 'compact') },
    { label: dark ? 'Switch to light theme' : 'Switch to dark theme', run: toggleTheme },
    { label: 'Show keyboard shortcuts', run: showShortcuts },
  ].map((action) => ({ ...action, kind: 'Action' }));

  const entityOptions: CommandOption[] = [
    ...(tools.data ?? []).map((tool) => ({
      id: `tool-${tool.name}`,
      label: tool.name,
      kind: 'AI tool',
      keywords: tool.domains.join(' '),
      run: () => go(`/ai-tools?filter=all&tool=${encodeURIComponent(tool.name)}`),
    })),
    ...(people.data ?? []).map((person) => ({
      id: `person-${person.id}`,
      label: person.name,
      kind: person.department ? `Person · ${person.department}` : 'Person',
      keywords: `${person.department} ${person.email}`,
      run: () => go(`/employees/${person.id}`),
    })),
  ];

  const incidentOptions: CommandOption[] = (trimmed ? openIncidents : []).map((incident) => {
    const who = personName(incident.lead.event);
    const when = timeAgo(incident.last);
    return {
      id: `inc-${incident.key}`,
      label: incidentTitle(incident),
      kind: `${who} · ${when} · Incident`,
      keywords: `${who} ${toolName(incident.lead.event)} ${incident.lead.event.department ?? ''}`,
      run: () => go(`/alerts?view=new&sort=risk&id=${incident.lead.alert?.id}`),
    };
  });

  const matches = (option: CommandOption) =>
    `${option.label} ${option.kind} ${option.keywords ?? ''}`.toLocaleLowerCase().includes(trimmed);
  const rankOption = (option: CommandOption) => {
    const lower = option.label.toLocaleLowerCase();
    if (lower === trimmed) return 0;
    if (lower.startsWith(trimmed)) return 1;
    if (lower.includes(trimmed)) return 2;
    return 3;
  };

  const options = (() => {
    if (!trimmed) return [...pageOptions, ...actions].slice(0, 18);
    const primary = [...pageOptions, ...actions, ...entityOptions]
      .filter(matches)
      .sort((a, b) => rankOption(a) - rankOption(b));
    const matchedIncidents = incidentOptions.filter(matches);
    const incidentCap = primary.length > 0 ? 5 : 16;
    return [...primary.slice(0, 16 - Math.min(incidentCap, matchedIncidents.length)), ...matchedIncidents.slice(0, incidentCap)].slice(0, 16);
  })();

  const index = Math.min(active, Math.max(0, options.length - 1));
  function choose(i: number) {
    const option = options[i];
    if (option) { close(); option.run(); }
  }
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { document.getElementById(`command-option-${index}`)?.scrollIntoView({ block: 'nearest' }); }, [index, query]);
  return <Modal title="Command palette" onClose={close} className="s-command">
    <div className="s-command-input"><Icon name="search" />
      <input ref={input} aria-label="Search pages, people, tools, incidents, or actions" placeholder="Search pages, people, tools, incidents, or actions…"
        role="combobox" aria-controls="command-options" aria-expanded="true" aria-autocomplete="list"
        aria-activedescendant={options.length ? `command-option-${index}` : undefined} value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setActive(Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
          }
          if (event.key === 'Enter') { event.preventDefault(); choose(index); }
        }} />
      <button className="s-icon-button" aria-label="Close command palette" onClick={close}><Icon name="close" /></button>
    </div>
    <ul id="command-options" role="listbox" aria-label="Commands">
      {options.map((option, i) => <li key={`${option.kind}-${option.id ?? option.label}`} id={`command-option-${i}`} role="option"
        aria-selected={i === index} onMouseMove={() => setActive(i)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(i)}>
        <span>{option.label}</span><small>{option.kind}</small>
      </li>)}
    </ul>
    {!options.length && <p className="s-command-empty" role="status">{people.isPending || tools.isPending || (!!trimmed && alerts.isPending) ? 'Looking up people and tools…' : 'No matching commands.'}</p>}
    <div className="s-dialog-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Move</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></div>
  </Modal>;
}

const shortcuts = [
  ['Ctrl / ⌘ K', 'Open the command palette'], ['?', 'Show keyboard shortcuts'],
  ['G then H, I, A, S, P, D, O, L or M', 'Go to Home, Inbox, AI tools, Insights, People, Devices, Policies, Event logs or MCP servers'],
  ['← / →, Alt+Shift+← / →, F2, Del', 'On a workspace tab: switch, reorder, rename, delete'],
  ['Arrows, Home/End, 1–4, Del', 'In edit mode on a widget grip: move, jump, resize preset, remove'],
  ['F6, Ctrl / ⌘ Z, Shift+Z', 'In edit mode: toggle toolbar/grid focus, undo, redo'],
  ['J / K', 'Move down or up in the inbox'], ['Enter', 'Open the focused incident'],
  ['E', 'Resolve the selected alert'], ['D', 'Dismiss the selected alert'],
  ['U', 'Undo the latest decision'], ['/', 'Focus inbox search'], ['Esc', 'Close a dialog or leave search'],
];

export default function WorkspaceLayout() {
  const appearance = useDesign();
  const { design, change } = appearance;
  const { density } = design;
  const [designOpen, setDesignOpen] = useState(false);
  const phone = useMediaQuery('(max-width: 730px)');
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [modal, setModal] = useState<'commands' | 'shortcuts' | 'dock' | 'demo' | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const counter = useRef(0);
  const main = useRef<HTMLElement>(null);
  const toast = useRef<HTMLDivElement>(null);
  const restoreToastFocus = useRef<HTMLElement | null>(null);
  const focusMainNext = useRef(false);
  const location = useLocation();
  const previousPath = useRef(location.pathname);
  const [announcement, setAnnouncement] = useState('');
  const client = useQueryClient();
  const notice = notices.at(-1);
  const openAlerts = useReviewQueue('new');
  const openCount = useMemo(() => openAlerts.data ? incidents(openAlerts.data.map((alert) => ({ alert, event: alert.event }))).length : null, [openAlerts.data]);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    remember('theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && (!document.querySelector('dialog[open]') || modal)) {
        event.preventDefault();
        setModal((current) => current === 'commands' ? null : 'commands');
      } else if (!editing(event.target) && !event.altKey && !event.ctrlKey && !event.metaKey && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        if (event.key === '?') { event.preventDefault(); setModal('shortcuts'); }
        if (event.key.toLowerCase() === 'u' && notice?.undo) { event.preventDefault(); undoNotice(notice); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const goByKeyboard = useCallback(() => { focusMainNext.current = true; }, []);
  useGoShortcuts(true, goByKeyboard);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => clearNotice(notice.id), notice.undo ? 10_000 : 6500);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;
    if (!location.hash) window.scrollTo(0, 0);
    setAnnouncement(`${pageTitle(location.pathname)} page`);
    const active = document.activeElement;
    // Keep tab order in the dock when its links are used.
    const keep = !focusMainNext.current && active instanceof HTMLElement && active !== document.body && active.isConnected
      && !!active.closest('.s-dock');
    focusMainNext.current = false;
    if (!keep && !location.hash) main.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  const toggleTheme = () => transitionView('design', () => setDark((current) => !current));
  const notify = useCallback((message: string, undo?: () => void) => {
    const id = ++counter.current;
    setNotices((previous) => [...previous.filter((item) => item.undo).slice(-4), { id, text: message, undo }]);
    return id;
  }, []);
  const clearNotice = useCallback((id: number) => {
    if (toast.current?.dataset.notice === String(id)) animateExit(toast.current, 'toast');
    setNotices((previous) => previous.filter((item) => item.id !== id));
  }, []);
  function undoNotice(item: Notice) {
    clearNotice(item.id);
    item.undo?.();
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.s-toast')) restoreFocus();
  }
  function restoreFocus() {
    const target = restoreToastFocus.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else main.current?.focus({ preventScroll: true });
  }
  function warm(path: string) {
    if (path === '/alerts' || path === '/') void client.prefetchQuery(alertOptions('new'));
    if (path === '/ai-tools' || path === '/') void client.prefetchQuery(activityOptions());
    if (path === '/alerts') void import('./Inbox').catch(() => {});
    if (path === '/ai-tools') void import('./Tools').catch(() => {});
    if (path === '/') void import('./widgets/AnalyticsWidget').catch(() => {});
    if (['/employees', '/endpoints', '/policies', '/logs', '/mcp-servers', '/help'].includes(path)) void import('../pages/SecondaryRoutes').catch(() => {});
  }

  function warmPalette() {
    void client.prefetchQuery({ queryKey: keys.aiTools, staleTime: 300_000, queryFn: () => api('/ai-tools') });
    void client.prefetchQuery({ queryKey: keys.employees({}), staleTime: 30_000, queryFn: () => api('/employees') });
  }

  const context = useMemo(() => ({
    density, setDensity: (value: string) => change('density', value), showShortcuts: () => setModal('shortcuts'), notify, clearNotice,
  }), [density, notify, clearNotice]);
  const chrome = {
    openCount,
    dark,
    onFind: () => setModal('commands'),
    onWarmFind: warmPalette,
    onTheme: toggleTheme,
    onHelp: () => setModal('shortcuts'),
    onDesign: () => setDesignOpen((open) => !open),
    onCustomizeDock: () => setModal('dock'),
    onDemo: () => setModal('demo'),
    warm,
  };

  const placement = phone ? 'bottom' : design.dock;
  return <TooltipProvider><WorkspaceContext.Provider value={context}>
    <div className="s-shell" data-dock={placement} data-density={density}>
      <a className="s-skip" href="#main">Skip to content</a>
      <Dock chrome={chrome} placement={placement} />
      <main id="main" ref={main} tabIndex={-1} className={`s-main ${['/', '/alerts', '/ai-tools'].includes(location.pathname) ? '' : 's-secondary'}`}>
        <Outlet />
      </main>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      <div className="s-toast-region" role="status" aria-live="polite" aria-atomic="true">
        {notice && <div className="s-toast" ref={toast} data-notice={notice.id} key={notice.id} onFocusCapture={(event) => {
          if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) restoreToastFocus.current = event.relatedTarget;
        }}>
          <Icon name={notice.undo ? 'check' : 'activity'} /><span>{notice.text}</span>
          {notice.undo && <button className="s-toast-undo" onClick={() => undoNotice(notice)}>Undo <kbd>U</kbd></button>}
          <button className="s-icon-button" aria-label="Close notification" onClick={() => { clearNotice(notice.id); restoreFocus(); }}><Icon name="close" /></button>
        </div>}
      </div>
      {designOpen && <DesignPanel {...appearance} close={() => setDesignOpen(false)} />}
    </div>
    {modal === 'commands' && <Palette close={() => setModal(null)} dark={dark} toggleTheme={toggleTheme} onCustomizeDock={() => setModal('dock')} onGo={goByKeyboard} />}
    {modal === 'demo' && <DemoData onClose={() => setModal(null)} />}
    {modal === 'dock' && <DockCustomizerModal close={() => setModal(null)} />}
    {modal === 'shortcuts' && <Modal title="Help and keyboard shortcuts" onClose={() => setModal(null)}>
      <div className="s-dialog-head"><h2>Help and keyboard shortcuts</h2><button className="s-icon-button" aria-label="Close shortcuts" onClick={() => setModal(null)}><Icon name="close" /></button></div>
      <dl className="s-shortcuts">{shortcuts.map(([key, action]) => <div key={key}><dt>{action}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>
      <div className="s-help-design"><button className="s-button" onClick={() => { setModal(null); setDesignOpen(true); }}><Icon name="design" />Design</button></div>
    </Modal>}
  </WorkspaceContext.Provider></TooltipProvider>;
}
