import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { keys } from '../src/api/hooks';
import { TourProvider } from '../src/components/Tour';
import { Dock, searchHint } from '../src/sentinel/nav';

vi.hoisted(() => {
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});

const css = readFileSync(resolve(import.meta.dirname, '../src/sentinel/workspace.css'), 'utf-8');

function dock(openCount: number | null = null, route = '/alerts') {
  vi.stubGlobal('location', new URL('http://localhost/'));
  const client = new QueryClient();
  client.setQueryData(keys.agents({}), []);
  client.setQueryData(keys.demoMode, { show_demo: true });
  const noop = () => {};
  const node = createElement(Dock, {
    placement: 'bottom',
    chrome: { openCount, dark: false, onFind: noop, onWarmFind: noop, onTheme: noop, onHelp: noop, onDesign: noop, onCustomizeDock: noop, onDemo: noop, warm: noop },
  });
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [route] },
    createElement(QueryClientProvider, { client }, createElement(TourProvider, { children: node }))));
}

describe('dock redesign', () => {
  it('shows only the six primary destinations as links in the bar', () => {
    const html = dock();
    const bar = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    expect(bar.match(/<a /g)).toHaveLength(6);
    expect(bar).not.toContain('Event logs');
  });

  it('shows Try it as a visible outlined button in the dock, outside the More menu, opening a new tab', () => {
    const html = dock();
    const menuAt = html.indexOf('s-dock-menu');
    const link = html.slice(0, menuAt).match(/<a [^>]*class="s-try-it"[^>]*>/)?.[0] ?? '';
    expect(link).toContain(':3200/');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('data-tour="nav-try"');
    expect(html).toContain('aria-label="Try it (opens in a new tab)"');
    expect(html.slice(menuAt)).not.toContain('Try it');
  });

  it('puts the theme switch in the bar, next to Search, and not in the More menu', () => {
    const html = dock();
    const menuAt = html.indexOf('s-dock-menu');
    const button = html.slice(0, menuAt).match(/<button [^>]*class="[^"]*s-theme-toggle[^"]*"[^>]*>/)?.[0] ?? '';
    expect(button).toContain('aria-label="Switch to dark theme"');
    expect(button).toContain('aria-pressed="false"');
    expect(html.match(/Switch to dark theme/g)).toHaveLength(1);
    expect(html.indexOf('s-theme-toggle')).toBeGreaterThan(html.indexOf('s-dock-find'));
    expect(html.indexOf('s-theme-toggle')).toBeLessThan(html.indexOf('s-try-it'));
  });

  it('has no logo button in the bar', () => {
    expect(dock()).not.toContain('s-brand');
  });

  it('shows one count badge, on the Inbox, with an accessible count', () => {
    const html = dock(12);
    expect(html.match(/s-nav-badge/g)).toHaveLength(1);
    expect(html).toContain('aria-label="12 open incidents"');
  });

  it('marks the active item only with aria-current (colour comes from CSS), with no underline element', () => {
    const html = dock();
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain('s-dock-current');
  });

  it('renders the demo marker as a dot and one word', () => {
    expect(dock()).toMatch(/s-demo-marker-dot[\s\S]*>Demo</);
  });

  it('shows the platform shortcut in the search hint', () => {
    expect(searchHint('MacIntel')).toBe('⌘K');
    expect(searchHint('Linux x86_64')).toBe('Ctrl K');
    // The dock uses the platform it runs on: ⌘K on a Mac, Ctrl K elsewhere.
    expect(dock()).toContain(typeof navigator === 'undefined' ? 'Ctrl K' : searchHint(navigator.platform));
  });

  it('keeps clearance under pages through one token', () => {
    expect(css).toMatch(/--dock-clearance:\s*72px/);
    expect(css).toMatch(/\[data-dock="bottom"\] > \.s-main \{ padding-bottom: calc\(var\(--dock-clearance\)/);
  });
});
