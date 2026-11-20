import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { Placement } from '@floating-ui/react';
import { useAgents, useDemoMode, useLogout, useSession } from '../api/hooks';
import { useTour } from '../components/Tour';
import { formatNumber } from '../lib/format';
import { shouldShowDemoMarker } from './data';
import { dockCatalog, hiddenDockItems, useDockState, visibleDockItems, type DockItemMeta } from './dockStore';
import { pillGeometry } from './dockPill';
import { Icon } from './icons';
import { allowsMotion, play, transitionView } from './motion';
import { Tooltip } from './Tooltip';
import { imeKey, searchInputLimit, shortcutKey } from './search/input';
import type { SearchOpening } from './search/Palette';

export type NavRoute = DockItemMeta;
export const routes = dockCatalog;
/** Destinations without a dock item that keep a G shortcut: S opens the Analysis workspace (it was Insights); T is the old Today key. */
export const shortcutOnly: { label: string; to: string; key: string }[] = [
  { label: 'Analysis', to: '/?ws=analysis', key: 's' },
  { label: 'Home', to: '/', key: 't' },
];
export const moreRoutes = dockCatalog.filter((item) => !item.defaultVisible);
export const shortcutFor = (route: { key: string }) => `G ${route.key.toUpperCase()}`;

/** The shortcut hint shown beside the search field: the platform's own modifier key. */
export function searchHint(platform: string) { return /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl K'; }
const hint = typeof navigator === 'undefined' ? 'Ctrl K' : searchHint(navigator.platform);

export function pageTitle(pathname: string) {
  return dockCatalog.find((item) => item.to === pathname)?.label
    ?? (pathname === '/extension' ? 'Browser extension' : pathname === '/help' ? 'How Panopticon Sentinel works'
      : pathname.startsWith('/employees/') ? 'Person' : 'Page not found');
}

export function useMediaQuery(query: string) {
  return useSyncExternalStore((change) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, () => window.matchMedia(query).matches, () => false);
}

type Chrome = {
  openCount: number | null;
  dark: boolean;
  onFind: (opening: SearchOpening) => void;
  onWarmFind: () => void;
  onTheme: () => void;
  onHelp: () => void;
  onDesign: () => void;
  onCustomizeDock: () => void;
  onDemo: () => void;
  warm: (path: string) => void;
};

function Badge({ count, label }: { count: number | null; label?: string }) {
  if (!count) return null;
  return <span className="s-nav-badge" aria-label={label ?? `${formatNumber(count)} open`}>{count > 99 ? '99+' : formatNumber(count)}</span>;
}

function RouteLink({ route, chrome, placement, iconOnly }: { route: NavRoute; chrome: Chrome; placement: Placement; iconOnly: boolean }) {
  const badge = route.to === '/alerts' ? chrome.openCount : null;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const link = (
    <NavLink
      to={route.to}
      end={route.to === '/'}
      className="s-dock-link"
      onFocus={() => chrome.warm(route.to)}
      onMouseEnter={() => chrome.warm(route.to)}
      onClick={(event) => {
        if (event.defaultPrevented || pathname === route.to || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        transitionView('route', () => navigate(route.to));
      }}
    >
      {() => (
        <>
          <Icon name={route.icon} />
          <span className="s-nav-text">{route.label}</span>
          <Badge count={badge} label={badge ? `${formatNumber(badge)} open incidents` : undefined} />
        </>
      )}
    </NavLink>
  );
  return (
    <Tooltip content={`${route.label} (${shortcutFor(route)})`} placement={placement} disabled={!iconOnly}>
      {link}
    </Tooltip>
  );
}

function SearchTrigger({ compact, placement, open, warm }: {
  compact: boolean; placement: Placement; open: Chrome['onFind']; warm: Chrome['onWarmFind'];
}) {
  const field = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  if (compact) return <Tooltip content="Search (Ctrl / ⌘ K)" placement={placement}>
    <button type="button" className="s-dock-find" aria-label="Open command palette" aria-haspopup="dialog"
      aria-keyshortcuts="Control+k Meta+k" onMouseEnter={warm} onFocus={warm}
      onClick={(event) => open({ trigger: event.currentTarget })}>
      <Icon name="search" /><span>Search</span><kbd>{hint}</kbd>
    </button>
  </Tooltip>;

  function launch(text?: string, pasted?: boolean, trigger: HTMLElement | null = field.current) {
    if (field.current) field.current.value = '';
    open({ trigger, text, pasted });
  }

  return <div className="s-dock-find s-search-dock-field" onMouseEnter={warm}>
    <button type="button" tabIndex={-1} aria-label="Open command palette" aria-haspopup="dialog"
      onClick={(event) => launch(undefined, undefined, event.currentTarget)}>
      <Icon name="search" />
    </button>
    <input ref={field} type="text" aria-label="Search Sentinel" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k"
      placeholder="Search" autoComplete="off" spellCheck={false} maxLength={searchInputLimit} onFocus={warm} onClick={() => launch()}
      onChange={(event) => {
        if (!composing.current && !(event.nativeEvent as InputEvent).isComposing && event.currentTarget.value) launch(event.currentTarget.value);
      }}
      onPaste={(event) => {
        if (composing.current) return;
        event.preventDefault();
        launch(event.clipboardData.getData('text'), true);
      }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={(event) => {
        composing.current = false;
        if (event.currentTarget.value) launch(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || imeKey(event.nativeEvent, composing.current)) return;
        event.preventDefault();
        launch(event.currentTarget.value);
      }} />
    <kbd aria-hidden="true" onClick={() => launch()}>{hint}</kbd>
  </div>;
}

export function Dock({ chrome, placement }: { chrome: Chrome; placement: 'bottom' | 'left' | 'top' }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dock = useDockState();
  const session = useSession().data;
  const demoMode = useDemoMode().data;
  const sensors = useAgents({}, demoMode === undefined).data;
  const showDemoMarker = shouldShowDemoMarker(demoMode, sensors);
  const logout = useLogout();
  const tour = useTour();
  const visible = visibleDockItems(dock);
  const hiddenRoutes = hiddenDockItems(dock);
  const wrap = useRef<HTMLDivElement>(null);
  const overflow = useRef<HTMLDetailsElement>(null);
  const navList = useRef<HTMLUListElement>(null);
  const navBox = useRef<HTMLElement>(null);
  const [pillBox, setPillBox] = useState<{ x: number; w: number } | null>(null);
  const dockPath = useLocation().pathname;
  // The active pill follows the current page's link; the CSS slides it (transform + width) when the box changes.
  useLayoutEffect(() => {
    const box = navBox.current;
    if (!box) return;
    const measure = () => {
      const active = box.querySelector<HTMLElement>('.s-dock-link.active');
      const next = pillGeometry(active?.getBoundingClientRect(), box.getBoundingClientRect());
      setPillBox((previous) => previous?.x === next?.x && previous?.w === next?.w ? previous : next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [dockPath, visible.length]);
  const pill = pillBox ? { '--pill-x': `${pillBox.x}px`, '--pill-w': `${pillBox.w}px`, opacity: 1 } as CSSProperties : { opacity: 0 } as CSSProperties;
  const prevRects = useRef<Map<string, DOMRect>>(new Map());
  const phone = useMediaQuery('(max-width: 730px)');
  const compactFind = useMediaQuery('(max-width: 1050px)');
  const narrow = useMediaQuery('(max-width: 900px)');
  const position = phone ? 'bottom' : placement;
  const tipPlacement: Placement = position === 'top' ? 'bottom' : position === 'left' ? 'right' : 'top';
  const [hidden, setHidden] = useState(false);

  // Smooth FLIP reorder animation when dock items are reordered or toggled.
  const orderSignature = visible.map((item) => item.id).join(',');
  useLayoutEffect(() => {
    const list = navList.current;
    if (!list) return;
    const nodes = Array.from(list.querySelectorAll<HTMLElement>('[data-dock-id]'));
    const nextRects = new Map<string, DOMRect>();
    for (const node of nodes) {
      const id = node.dataset.dockId!;
      nextRects.set(id, node.getBoundingClientRect());
    }
    if (prevRects.current.size > 0 && allowsMotion()) {
      for (const node of nodes) {
        const id = node.dataset.dockId!;
        const before = prevRects.current.get(id);
        const after = nextRects.get(id);
        if (!before || !after) {
          play(node, [{ opacity: 0, transform: 'scale(.86)' }, { opacity: 1, transform: 'scale(1)' }], 'standard');
          continue;
        }
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          play(node, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], 'standard');
        }
      }
    }
    prevRects.current = nextRects;
  }, [orderSignature, position]);

  useEffect(() => {
    setHidden(false);
    if (overflow.current) overflow.current.open = false;
  }, [pathname, position]);

  useEffect(() => {
    let origin = Math.max(window.scrollY, 0);
    let near = false;
    const reveal = () => setHidden(false);
    function scroll() {
      const y = Math.max(window.scrollY, 0);
      const delta = y - origin;
      if (y <= 8 || delta < -8) reveal();
      else if (delta > 8 && position !== 'left' && !near && !wrap.current?.matches(':focus-within, :hover') && !overflow.current?.open) {
        setHidden(true);
      }
      if (y <= 8 || Math.abs(delta) > 8) origin = y;
    }
    function pointer(event: PointerEvent) {
      if (event.pointerType === 'touch') return;
      near = position === 'bottom' ? event.clientY >= window.innerHeight - 34 : position === 'top' && event.clientY <= 34;
      if (near) reveal();
    }
    function outside(event: PointerEvent) {
      if (overflow.current && !overflow.current.contains(event.target as Node)) overflow.current.open = false;
    }
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('pointermove', pointer, { passive: true });
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('pointermove', pointer);
      document.removeEventListener('pointerdown', outside);
    };
  }, [pathname, position]);

  const modeLabel = chrome.dark ? 'Switch to light theme' : 'Switch to dark theme';
  function fromOverflow(action: () => void) {
    const menu = overflow.current;
    menu?.querySelector('summary')?.focus();
    if (menu) menu.open = false;
    action();
  }

  const dockHidden = hidden && !tour.running;
  const demoMarker = showDemoMarker && <Tooltip content="Demo environment" placement={tipPlacement}>
    <button type="button" className="s-demo-marker" aria-label="Demo environment" data-tour="demo-data" onClick={chrome.onDemo}>
      <span className="s-demo-marker-dot" aria-hidden="true" />
      <span className="s-demo-marker-text" aria-hidden="true">Demo</span>
    </button>
  </Tooltip>;

  const tryIt = <Tooltip content="Try it (opens in a new tab)" placement={tipPlacement}>
    <a href={`${location.protocol}//${location.hostname}:3200/`} target="_blank" rel="noopener noreferrer" className="s-try-it" aria-label="Try it (opens in a new tab)" data-tour="nav-try">
      <span className="s-try-it-text" aria-hidden="true">Try it ↗</span>
      <Icon name="external" className="s-try-it-icon" />
    </a>
  </Tooltip>;

  return <>
    <div className="s-dock-wrap" ref={wrap} data-hidden={dockHidden || undefined} onFocusCapture={() => setHidden(false)}>
      <div className="s-dock">
        <nav aria-label="Main" data-tour="nav" className="s-dock-nav" ref={navBox}>
          <span className="s-dock-pill" aria-hidden="true" style={pill} />
          <ul ref={navList} className="s-dock-items">
            {visible.map((route) => {
              return (
                <li key={route.id} data-dock-id={route.id} className="s-dock-item">
                  <RouteLink route={route} chrome={chrome} placement={tipPlacement} iconOnly={position === 'left' || phone || narrow} />
                </li>
              );
            })}
          </ul>
        </nav>
        <SearchTrigger compact={compactFind || position === 'left'} placement={tipPlacement} open={chrome.onFind} warm={chrome.onWarmFind} />
        <Tooltip content={modeLabel} placement={tipPlacement}>
          <button type="button" className="s-icon-button s-theme-toggle" aria-label={modeLabel} aria-pressed={chrome.dark} data-tour="theme-toggle" onClick={chrome.onTheme}>
            <Icon name={chrome.dark ? 'sun' : 'moon'} />
          </button>
        </Tooltip>
        {!dockHidden && demoMarker}
        {tryIt}
        <details
          className="s-dock-overflow"
          ref={overflow}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && overflow.current?.open) {
              event.preventDefault();
              fromOverflow(() => {});
            }
          }}
        >
          <Tooltip content="More Sentinel options" placement={tipPlacement}>
            <summary className={`s-icon-button ${tour.nudge ? 'nudge' : ''}`} aria-label="More Sentinel options" data-tour="dock-menu"><Icon name="more" /></summary>
          </Tooltip>
          <div className="s-paper s-dock-menu">
            {hiddenRoutes.length > 0 && (
              <div className="s-dock-menu-group" role="group" aria-label="More pages">
                <span className="s-dock-menu-label">More pages</span>
                {hiddenRoutes.map((route) => (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => fromOverflow(() => transitionView('route', () => navigate(route.to)))}
                  >
                    <Icon name={route.icon} />
                    <span>{route.label}</span>
                    <kbd>{shortcutFor(route)}</kbd>
                  </button>
                ))}
              </div>
            )}
            <NavLink to="/extension" data-tour="nav-extension" onClick={() => fromOverflow(() => {})}><Icon name="extension" />Browser extension</NavLink>
            <NavLink to="/help" onClick={() => fromOverflow(() => {})}><Icon name="info" />How it works</NavLink>
            <button type="button" data-tour="tour-button" onClick={() => fromOverflow(tour.start)}><Icon name="help" />Take the tour</button>
            {demoMode?.show_demo === false && <button type="button" onClick={() => fromOverflow(chrome.onDemo)}><Icon name="sliders" />Demo data</button>}
            <button type="button" onClick={() => fromOverflow(chrome.onCustomizeDock)}><Icon name="sliders" />Customize dock</button>
            <button type="button" onClick={() => fromOverflow(chrome.onDesign)}><Icon name="design" />Design</button>
            <button type="button" onClick={() => fromOverflow(chrome.onHelp)}><Icon name="help" />Help and shortcuts</button>
            {session?.login_required && session.username && (
              <div className="s-dock-menu-account">
                <p className="px-2 py-1 text-xs text-ink-3 break-all">{session.username} · {session.role === 'reviewer' ? 'Reviewer' : 'Analyst'}</p>
                <button type="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
                  <Icon name="signOut" />{logout.isPending ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            )}
          </div>
        </details>
      </div>
    </div>
    {dockHidden && demoMarker && <div className="s-dock-demo-collapsed">{demoMarker}</div>}
  </>;
}

/** G then a letter goes to a page — works for all destinations, including items hidden from the dock. */
export function useGoShortcuts(enabled: boolean, onGo: () => void) {
  const navigate = useNavigate();
  const pending = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    function onKey(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const key = shortcutKey(event);
      if (pending.current && Date.now() - pending.current < 1500) {
        pending.current = 0;
        const route = dockCatalog.find((item) => item.key === key) ?? shortcutOnly.find((item) => item.key === key);
        if (route) {
          // Page shortcuts ignore prevented keys, so the second letter never acts there (D in the Inbox would dismiss).
          event.preventDefault();
          onGo();
          transitionView('route', () => navigate(route.to));
        }
        return;
      }
      if (key === 'g' && !event.repeat) pending.current = Date.now();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, navigate, onGo]);
}
