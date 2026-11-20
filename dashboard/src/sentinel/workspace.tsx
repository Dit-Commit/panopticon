import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DemoData } from '../components/DemoData';
import { useTour } from '../components/Tour';
import { activityOptions, alertOptions, useReviewQueue } from './data';
import { DesignPanel, useDesign } from './design';
import { DockCustomizerModal } from './DockCustomizer';
import { Icon } from './icons';
import { incidents } from './model';
import { useLiveActivity, useLiveState } from './liveActivity';
import { LiveToast } from './LiveToast';
import { transitionView } from './motion';
import { MAX_NOTICES, NoticeStore, type Notice } from './notifications';
import { Dock, pageTitle, routes, shortcutFor, useGoShortcuts, useMediaQuery } from './nav';
import { TooltipProvider } from './Tooltip';
import { maxWorkspaces, workspaceStore } from './workspaces/store';
import { NewWorkspace } from './workspaces/Tabs';
import { Palette, type SearchOpening } from './search/Palette';
import { imeKey, shortcutKey } from './search/input';
import { warmSearch } from './search/sources';
import type { SearchItem } from './search/index';

export function stored(key: string, fallback = '') {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
export function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The session state remains available. */ }
}
export function editing(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

export type { Notice };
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

const searchPages = routes.map((route): SearchItem => ({
  id: `page:${route.id}`, kind: 'Page', title: route.label, path: route.to, subtitle: shortcutFor(route),
  keywords: [route.group, ...(route.id === 'logs' ? ['logs', 'events'] : [])],
  preview: [['Shortcut', shortcutFor(route)]],
}));

const shortcuts = [
  ['Ctrl / ⌘ K', 'Open universal search'], ['?', 'Show keyboard shortcuts'],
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
  const [modal, setModal] = useState<'shortcuts' | 'dock' | 'demo' | 'new-workspace' | null>(null);
  const [search, setSearch] = useState<SearchOpening | null>(null);
  const navigate = useNavigate();
  const tour = useTour();
  const [noticeStore] = useState(() => new NoticeStore());
  const notices = useSyncExternalStore(noticeStore.subscribe, noticeStore.get, noticeStore.get);
  const liveToast = useLiveState().toast;
  const main = useRef<HTMLElement>(null);
  const restoreToastFocus = useRef<HTMLElement | null>(null);
  const focusMainNext = useRef(false);
  const location = useLocation();
  const previousPath = useRef(location.pathname);
  const [announcement, setAnnouncement] = useState('');
  const client = useQueryClient();
  // At most three toasts in all, the live one included; the oldest notices go first.
  const waiting = notices.filter((item) => !item.leaving);
  const hidden = new Set(waiting.slice(0, Math.max(0, waiting.length - (MAX_NOTICES - (liveToast ? 1 : 0)))).map((item) => item.id));
  const shownNotices = notices.filter((item) => !hidden.has(item.id));
  const newest = waiting.at(-1);
  const openAlerts = useReviewQueue('new', true, 'head');
  useLiveActivity();
  const openCount = useMemo(() => {
    if (!openAlerts.data) return null;
    const loaded = incidents(openAlerts.data.map((alert) => ({ alert, event: alert.event }))).length;
    // Only the first page is read on load: with more behind it the badge says "99+", never a low guess.
    return openAlerts.hasMore ? Math.max(loaded, 100) : loaded;
  }, [openAlerts.data, openAlerts.hasMore]);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    remember('theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (imeKey(event) || event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && shortcutKey(event) === 'k' && !search && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        if (!event.repeat) setSearch({ trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
      } else if (!editing(event.target) && !event.altKey && !event.ctrlKey && !event.metaKey && !document.querySelector('dialog[open]')) {
        if (event.key === '?') { event.preventDefault(); setModal('shortcuts'); }
        const undoable = noticeStore.latestUndo();
        if (event.key.toLowerCase() === 'u' && undoable) { event.preventDefault(); undoNotice(undoable); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const goByKeyboard = useCallback(() => { focusMainNext.current = true; }, []);
  useGoShortcuts(true, goByKeyboard);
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
  const notify = useCallback((message: string, undo?: () => void) => noticeStore.add(message, undo), [noticeStore]);
  const clearNotice = useCallback((id: number) => noticeStore.dismiss(id), [noticeStore]);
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

  function searchGo(to: string) {
    if (location.pathname !== to.split(/[?#]/, 1)[0]) goByKeyboard();
    transitionView('route', () => navigate(to));
  }

  const context = useMemo(() => ({
    density, setDensity: (value: string) => change('density', value), showShortcuts: () => setModal('shortcuts'), notify, clearNotice,
  }), [density, notify, clearNotice]);
  const chrome = {
    openCount,
    dark,
    onFind: setSearch,
    onWarmFind: () => warmSearch(client),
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
        <div className="s-route" key={location.pathname}><Outlet /></div>
      </main>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      <div className="s-toast-region">
        <LiveToast />
        <div className="s-toast-stack" role="status" aria-live="polite" aria-atomic="false">{shownNotices.map((item) => {
          const current = item.id === newest?.id;
          const hold = (held: boolean) => noticeStore.hold(item.id, held);
          return <div className="s-toast" key={item.id} data-notice={item.id} data-kind={item.kind}
            data-stacked={current ? undefined : ''} data-leaving={item.leaving ? '' : undefined}
            onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)} onFocus={() => hold(true)}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hold(false); }}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); clearNotice(item.id); restoreFocus(); } }}
            onFocusCapture={(event) => {
              if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) restoreToastFocus.current = event.relatedTarget;
            }}>
            <Icon name={item.kind === 'error' ? 'warned' : item.undo ? 'check' : 'activity'} /><span>{item.text}</span>
            {item.undo && current && !item.leaving && <button className="s-toast-undo" onClick={() => undoNotice(item)}>Undo <kbd>U</kbd></button>}
            <button className="s-icon-button" aria-label="Close notification" onClick={() => { clearNotice(item.id); restoreFocus(); }}><Icon name="close" /></button>
          </div>;
        })}</div>
      </div>
      {designOpen && <DesignPanel {...appearance} close={() => setDesignOpen(false)} />}
    </div>
    {search && <Palette opening={search} pages={searchPages} dark={dark} density={density} dismiss={() => setSearch(null)} go={searchGo}
      command={(action) => {
        switch (action) {
          case 'new-workspace':
            if (workspaceStore.get().workspaces.length < maxWorkspaces) setModal('new-workspace');
            break;
          case 'tour': tour.start(); break;
          case 'demo': setModal('demo'); break;
          case 'customize-dock': setModal('dock'); break;
          case 'density': change('density', density === 'compact' ? 'comfortable' : 'compact'); break;
          case 'theme': toggleTheme(); break;
          case 'shortcuts': setModal('shortcuts'); break;
        }
      }} />}
    {modal === 'new-workspace' && <NewWorkspace close={() => setModal(null)} open={(id) => {
      workspaceStore.setActive(id);
      searchGo(`/?ws=${encodeURIComponent(id)}`);
    }} />}
    {modal === 'demo' && <DemoData onClose={() => setModal(null)} />}
    {modal === 'dock' && <DockCustomizerModal close={() => setModal(null)} />}
    {modal === 'shortcuts' && <Modal title="Help and keyboard shortcuts" onClose={() => setModal(null)}>
      <div className="s-dialog-head"><h2>Help and keyboard shortcuts</h2><button className="s-icon-button" aria-label="Close shortcuts" onClick={() => setModal(null)}><Icon name="close" /></button></div>
      <dl className="s-shortcuts">{shortcuts.map(([key, action]) => <div key={key}><dt>{action}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>
      <div className="s-help-design"><button className="s-button" onClick={() => { setModal(null); setDesignOpen(true); }}><Icon name="design" />Design</button></div>
    </Modal>}
  </WorkspaceContext.Provider></TooltipProvider>;
}
