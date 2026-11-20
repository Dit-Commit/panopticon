import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { keys } from '../src/api/hooks';
import { dockCatalog } from '../src/sentinel/dockStore';
import type { SearchItem } from '../src/sentinel/search/index';

const pages: SearchItem[] = dockCatalog.map((page) => ({
  id: 'page:' + page.id, title: page.label, kind: 'Page', path: page.to,
}));

let Palette: typeof import('../src/sentinel/search/Palette').Palette;

beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  ({ Palette } = await import('../src/sentinel/search/Palette'));
});

afterAll(() => vi.unstubAllGlobals());

function renderPalette(query = '', client = new QueryClient(), pasted = false) {
  try {
    return renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null, createElement(Palette, {
        opening: { trigger: null, text: query, pasted }, pages, dark: false, density: 'comfortable',
        dismiss: vi.fn(), go: vi.fn(), command: vi.fn(),
      }))));
  } finally {
    client.clear();
  }
}

// Matched characters are wrapped in <mark>; compare the visible text.
const plain = (html: string) => html.replace(/<\/?mark>/g, "");

function firstOption(html: string) {
  return html.match(/<li[^>]*role="option"[^>]*>.*?<\/li>/)?.[0];
}

describe('search palette render', () => {
  it('offers hidden pages and required actions while inventories are cold', () => {
    const html = renderPalette();
    for (const label of ['Event logs', 'MCP servers', 'New workspace', 'Take the tour', 'Connect this browser', 'How it works']) {
      expect(html).toContain(`>${label}<`);
    }
  });

  it('announces the sources still loading without hiding cold page matches', () => {
    const html = renderPalette('people');
    expect(firstOption(html)).toContain('People');
    expect(html).toContain('Loading · people, AI tools, sensors, MCP servers, policies');
  });

  it('renders pasted filters as individually removable chips', () => {
    const html = renderPalette('chatgpt dept:Finance outcome:blocked', new QueryClient(), true);
    expect(html).toContain('aria-label="Remove dept:Finance filter"');
    expect(html).toContain('aria-label="Remove outcome:blocked filter"');
    expect(html).toMatch(/value="chatgpt\s*"/);
  });

  it('shows enum autocomplete in the combobox listbox', () => {
    const html = renderPalette('status:rev');
    expect(html).toContain('aria-label="Filter suggestions"');
    expect(firstOption(html)).toContain('status:reviewed');
  });

  it('previews the six-board cap for the selected workspace command', () => {
    expect(renderPalette('new workspace')).toContain('Up to 6 workspaces.');
  });

  it('renders the supported toggle action from cached demo settings', () => {
    const client = new QueryClient();
    client.setQueryData(keys.demoMode, { show_demo: true });
    expect(plain(firstOption(renderPalette('hide demo data', client)))).toContain('Hide demo data');
  });

  it('shows a searchable fallback explanation when the demo endpoint is absent', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
    await client.fetchQuery({
      queryKey: keys.demoMode,
      queryFn: () => Promise.reject(new ApiError(404, 'Missing endpoint')),
      retry: false,
    }).catch(() => {});
    const html = renderPalette('turn off demo data', client);
    expect(plain(firstOption(html))).toContain('Demo data settings');
    expect(html).toContain('This server does not provide a live demo data switch.');
  });
});
