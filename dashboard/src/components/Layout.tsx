import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';

const NAV = [
  { to: '/', label: 'Overview', end: true },
  { to: '/alerts', label: 'Alerts' },
  { to: '/logs', label: 'Logs' },
  { to: '/policies', label: 'Policies' },
  { to: '/endpoints', label: 'Endpoints' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/ai-tools', label: 'AI tools' },
  { to: '/mcp-servers', label: 'MCP servers' },
  { to: '/employees', label: 'Employees' },
];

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

function Brand() {
  return (
    <span className="flex items-center gap-2 font-semibold text-ink">
      <img src="/favicon.svg" alt="" className="h-6 w-6" />
      Panopticon
    </span>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useTheme();
  const location = useLocation();

  // Close the mobile menu on navigation.
  useEffect(() => setOpen(false), [location.pathname]);

  // Escape closes the mobile menu.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const themeButton = (
    <button
      type="button"
      onClick={() => setDark((d) => !d)}
      className="rounded-md border border-line px-2.5 py-1.5 text-xs font-medium text-ink-2 hover:bg-surface-2"
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      {dark ? '☀ Light' : '☾ Dark'}
    </button>
  );

  const nav = (
    <nav aria-label="Main">
      <ul className="space-y-0.5">
        {NAV.map((n) => (
          <li key={n.to}>
            <NavLink
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `block rounded-md px-3 py-2 text-sm ${
                  isActive ? 'bg-accent-soft font-semibold text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink'
                }`
              }
            >
              {n.label}
            </NavLink>
          </li>
        ))}
        {/* The demo's "Try it" page (agent T71): served by the try container on port 3200 of this host. */}
        <li>
          <a
            href={`${window.location.protocol}//${window.location.hostname}:3200/`}
            target="_blank"
            rel="noopener noreferrer"
            className="block rounded-md px-3 py-2 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink"
          >
            Try it <span aria-hidden="true">↗</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
      </ul>
    </nav>
  );

  return (
    <div className="min-h-screen lg:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface px-4 py-3 lg:hidden">
        <Brand />
        <div className="flex items-center gap-2">
          {themeButton}
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="mobile-nav"
            className="rounded-md border border-line px-2.5 py-1.5 text-xs font-medium text-ink"
          >
            {open ? '✕ Close' : '☰ Menu'}
          </button>
        </div>
      </header>
      {open && (
        <div id="mobile-nav" className="sticky top-[53px] z-20 border-b border-line bg-surface p-3 shadow-md lg:hidden">
          {nav}
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-line bg-surface p-4 lg:flex">
        <div className="mb-6 px-1">
          <Brand />
        </div>
        <div className="flex-1">{nav}</div>
        <div className="flex items-center justify-between px-1 pt-4">
          <span className="text-xs text-ink-3">v0.1.0</span>
          {themeButton}
        </div>
      </aside>

      <main id="main" className="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
        <Outlet />
      </main>
    </div>
  );
}
