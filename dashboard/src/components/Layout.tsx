import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useLogout, useSession } from '../api/hooks';
import { DemoDataButton } from './DemoData';
import { Icon, type IconName } from './Icons';
import { TourProvider, useTour } from './Tour';

type NavItem = { to: string; label: string; icon: IconName; end?: boolean };

/** Grouped by what an analyst does: watch, decide, look after the sensors. */
const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Monitor',
    items: [
      { to: '/', label: 'Overview', icon: 'overview', end: true },
      { to: '/alerts', label: 'Alerts', icon: 'alerts' },
      { to: '/logs', label: 'Logs', icon: 'logs' },
      { to: '/analytics', label: 'Analytics', icon: 'analytics' },
    ],
  },
  {
    title: 'Control',
    items: [
      { to: '/policies', label: 'Policies', icon: 'policies' },
      { to: '/ai-tools', label: 'AI tools', icon: 'ai' },
      { to: '/mcp-servers', label: 'MCP servers', icon: 'mcp' },
    ],
  },
  {
    title: 'Sensors & people',
    items: [
      { to: '/endpoints', label: 'Endpoints', icon: 'endpoints' },
      { to: '/employees', label: 'Employees', icon: 'employees' },
    ],
  },
];

const SIDEBAR_KEY = 'panopticon.sidebar';

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('theme', dark ? 'dark' : 'light');
    } catch {
      // storage unavailable; theme still applies for this session
    }
  }, [dark]);
  return [dark, setDark] as const;
}

function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === 'collapsed';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'open');
    } catch {
      // storage unavailable
    }
  }, [collapsed]);
  return [collapsed, setCollapsed] as const;
}

/** Who is signed in, and Sign out. Only when the server has dashboard login on (D4). */
function Account({ collapsed }: { collapsed: boolean }) {
  const session = useSession();
  const logout = useLogout();
  const s = session.data;
  if (!s?.login_required) return null;
  if (collapsed)
    return (
      <button
        type="button"
        onClick={() => logout.mutate()}
        disabled={logout.isPending}
        title={`Signed in as ${s.username}. Sign out`}
        className="w-full rounded-md border border-line py-2 text-xs font-medium text-ink-2 hover:bg-surface-2"
      >
        <span aria-hidden>⎋</span>
        <span className="sr-only">Sign out</span>
      </button>
    );
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-line px-2.5 py-2">
      <span className="min-w-0 text-xs">
        <span className="block truncate font-medium text-ink">{s.username}</span>
        <span className="block text-ink-3">{s.role === 'reviewer' ? 'Reviewer' : 'Analyst'}</span>
      </span>
      <button
        type="button"
        onClick={() => logout.mutate()}
        disabled={logout.isPending}
        className="shrink-0 rounded-md border border-line px-2 py-1 text-xs font-medium text-ink-2 hover:bg-surface-2"
      >
        Sign out
      </button>
    </div>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2 font-semibold text-ink">
      <img src="/favicon.svg" alt="" className="h-6 w-6 shrink-0" />
      <span className={compact ? 'sr-only' : ''}>Panopticon</span>
    </span>
  );
}

function ThemeButton({ dark, onToggle, iconOnly = false }: { dark: boolean; onToggle: () => void; iconOnly?: boolean }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border border-line py-1.5 text-xs font-medium text-ink-2 hover:bg-surface-2 hover:text-ink ${iconOnly ? 'w-full' : 'px-2.5'}`}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={iconOnly ? (dark ? 'Light theme' : 'Dark theme') : undefined}
    >
      <Icon name={dark ? 'sun' : 'moon'} className="h-4 w-4" />
      {!iconOnly && (dark ? 'Light' : 'Dark')}
    </button>
  );
}

/** "Take the tour", last in the sidebar and set apart. Pulses for a moment after the tour is closed early. */
function TourButton({ collapsed }: { collapsed: boolean }) {
  const tour = useTour();
  return (
    <button
      type="button"
      onClick={tour.start}
      data-tour="tour-button"
      title={collapsed ? 'Take the tour' : undefined}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-accent hover:bg-accent-soft ${
        collapsed ? 'justify-center px-0' : ''
      } ${tour.nudge ? 'nudge bg-accent-soft' : ''}`}
    >
      <Icon name="tour" className="h-4 w-4" />
      <span className={collapsed ? 'sr-only' : ''}>Take the tour</span>
    </button>
  );
}

function SidebarBody({
  collapsed,
  dark,
  onToggleTheme,
}: {
  collapsed: boolean;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const link = (n: NavItem) => (
    <li key={n.to}>
      <NavLink
        to={n.to}
        end={n.end}
        title={collapsed ? n.label : undefined}
        className={({ isActive }) =>
          `flex items-center gap-3 rounded-md py-2 text-sm transition-colors duration-150 ${collapsed ? 'justify-center px-0' : 'px-3'} ${
            isActive ? 'bg-accent-soft font-semibold text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink'
          }`
        }
      >
        <Icon name={n.icon} />
        <span className={collapsed ? 'sr-only' : 'truncate'}>{n.label}</span>
      </NavLink>
    </li>
  );

  return (
    <>
      <nav aria-label="Main" data-tour="nav" className="space-y-4">
        {GROUPS.map((g) => (
          <div key={g.title}>
            {collapsed ? (
              <div aria-hidden className="mx-2 mb-2 border-t border-line" />
            ) : (
              <p className="mb-1 px-3 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{g.title}</p>
            )}
            <ul className="space-y-0.5">{g.items.map(link)}</ul>
          </div>
        ))}
        <div>
          {!collapsed && <p className="mb-1 px-3 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">Try it</p>}
          <NavLink
            to="/extension"
            data-tour="nav-extension"
            title={collapsed ? 'Browser extension' : undefined}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg border py-2.5 text-sm transition-colors duration-150 ${collapsed ? 'justify-center px-0' : 'px-3'} ${
                isActive ? 'border-accent bg-accent-soft text-ink' : 'border-accent/40 bg-accent-soft/60 text-ink hover:border-accent hover:bg-accent-soft'
              }`
            }
          >
            <Icon name="extension" className="h-[18px] w-[18px] text-accent" />
            <span className={collapsed ? 'sr-only' : 'min-w-0'}>
              <span className="block truncate font-semibold">Browser extension</span>
              <span aria-hidden className="block truncate text-xs text-ink-2">
                Install, connect in 1 click
              </span>
            </span>
          </NavLink>
          {/* The demo's "Try it" page (agent T71): served by the try container on port 3200 of this host. */}
          <a
            href={`${window.location.protocol}//${window.location.hostname}:3200/`}
            target="_blank"
            rel="noopener noreferrer"
            data-tour="nav-try"
            title={collapsed ? 'Try it: type text, see the agent act (new tab)' : undefined}
            className={`mt-1 flex items-center gap-3 rounded-md py-2 text-sm text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink ${
              collapsed ? 'justify-center px-0' : 'px-3'
            }`}
          >
            <Icon name="tour" className="h-[18px] w-[18px]" />
            <span className={collapsed ? 'sr-only' : 'min-w-0'}>
              <span className="block truncate">
                Try it <span aria-hidden="true">↗</span>
              </span>
              <span aria-hidden className="block truncate text-xs text-ink-3">
                Type text, see the agent act
              </span>
            </span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </nav>

      <div className="mt-auto space-y-2 pt-6">
        <DemoDataButton collapsed={collapsed} />
        <Account collapsed={collapsed} />
        <div className={`flex items-center gap-2 ${collapsed ? 'flex-col' : 'justify-between px-1'}`}>
          <span className="text-xs text-ink-3">v0.1.0</span>
          <ThemeButton dark={dark} onToggle={onToggleTheme} iconOnly={collapsed} />
        </div>
      </div>
      <div className="mt-3 border-t border-line pt-3">
        <TourButton collapsed={collapsed} />
      </div>
    </>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useCollapsed();
  const [dark, setDark] = useTheme();
  const location = useLocation();
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  // Close the mobile menu on navigation.
  useEffect(() => setOpen(false), [location.pathname]);

  // Mobile menu: Escape closes it, the page behind doesn't scroll, focus goes in and comes back.
  useEffect(() => {
    if (!open) {
      if (wasOpen.current) menuButton.current?.focus({ preventScroll: true });
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    drawer.current?.querySelector<HTMLElement>('a[href], button')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [open]);

  const toggleTheme = () => setDark((d) => !d);

  return (
    <TourProvider>
      <div className="min-h-screen lg:flex">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>

        {/* Mobile top bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/95 px-4 py-3 backdrop-blur lg:hidden">
          <Brand />
          <div className="flex items-center gap-2">
            <ThemeButton dark={dark} onToggle={toggleTheme} />
            <button
              ref={menuButton}
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              aria-controls="mobile-nav"
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs font-medium text-ink"
            >
              <Icon name={open ? 'close' : 'menu'} className="h-4 w-4" />
              {open ? 'Close' : 'Menu'}
            </button>
          </div>
        </header>

        {/* Mobile menu: slides in from the left. Kept mounted so it can slide out; inert while closed. */}
        <div className={`fixed inset-0 z-40 lg:hidden ${open ? '' : 'pointer-events-none'}`}>
          <div
            aria-hidden
            onClick={() => setOpen(false)}
            className={`absolute inset-0 bg-black/40 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0'}`}
          />
          <div
            id="mobile-nav"
            ref={drawer}
            inert={!open}
            className={`absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-line bg-surface p-4 shadow-xl transition-[transform,visibility] duration-250 ease-out ${
              open ? 'visible translate-x-0' : 'invisible -translate-x-full'
            }`}
          >
            <div className="mb-5 flex items-center justify-between px-1">
              <Brand />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close menu"
                className="rounded-md p-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink"
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>
            <SidebarBody collapsed={false} dark={dark} onToggleTheme={toggleTheme} />
          </div>
        </div>

        {/* Desktop sidebar: collapses to icons (remembered). */}
        <aside
          className={`sticky top-0 hidden h-screen shrink-0 flex-col overflow-x-hidden overflow-y-auto border-r border-line bg-surface py-4 transition-[width] duration-200 ease-out lg:flex ${
            collapsed ? 'w-[4.25rem] px-2' : 'w-60 px-3'
          }`}
        >
          <div className={`mb-6 flex items-center gap-2 ${collapsed ? 'flex-col' : 'justify-between pl-2'}`}>
            <Brand compact={collapsed} />
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="rounded-md p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink"
            >
              <Icon name={collapsed ? 'expand' : 'collapse'} className="h-4 w-4" />
            </button>
          </div>
          <SidebarBody collapsed={collapsed} dark={dark} onToggleTheme={toggleTheme} />
        </aside>

        <main id="main" className="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
          {/* A ceiling on line length: zoomed out (or a 4K screen), pages stay readable. Fade only, no
              transform: a transformed parent would pin the pages' fixed drawers to it while it animates. */}
          <div key={location.pathname} className="fade-in mx-auto w-full max-w-[1600px]">
            <Outlet />
          </div>
        </main>
      </div>
    </TourProvider>
  );
}
