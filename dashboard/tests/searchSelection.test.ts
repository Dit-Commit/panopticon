import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { keys } from '../src/api/hooks';
import type { Endpoint, McpServer } from '../src/api/schema';
import agents from '../src/mocks/data/agents.json';
import servers from '../src/mocks/data/mcp-servers.json';
import Endpoints from '../src/pages/Endpoints';
import McpServers from '../src/pages/McpServers';
import { mcpPath, sensorPath } from '../src/sentinel/search/selection';
import { TooltipProvider } from '../src/sentinel/Tooltip';

function renderPage(url: string, Page: ComponentType, seed: (client: QueryClient) => void) {
  const client = new QueryClient();
  seed(client);
  try {
    return renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, { initialEntries: [url] },
        createElement(TooltipProvider, { children: createElement(Page) }))));
  } finally {
    client.clear();
  }
}

function currentRows(html: string) {
  return html.match(/<tr[^>]*aria-current="true"[^>]*>.*?<\/tr>/g) ?? [];
}

it('Devices reveals the exact linked sensor even when the table filter excludes it', () => {
  const baseline = agents[0] as Endpoint;
  const edr = { ...baseline, id: 'sensor-edr', kind: 'edr', os_version: 'selected-version' } satisfies Endpoint;
  const html = renderPage(sensorPath(edr.id) + '&kind=agent', Endpoints, (client) => {
    client.setQueryData(keys.agents({}), [baseline, edr]);
    client.setQueryData(keys.agents({ kind: 'agent', status: '' }), [baseline]);
  });
  const rows = currentRows(html);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain('selected-version');
  expect(rows[0]).toContain('tabindex="-1"');
});

it('Devices explicitly labels a stale sensor deep link', () => {
  const html = renderPage(sensorPath('deleted'), Endpoints, (client) => client.setQueryData(keys.agents({}), agents));
  expect(html).toContain('The linked sensor is unavailable.');
  expect(currentRows(html)).toEqual([]);
});

it('MCP servers reveals the exact tuple when names match and the search filter excludes it', () => {
  const baseline = servers[0] as McpServer;
  const first = { ...baseline, name: 'Shared name', target: 'other.example.test' };
  const second = { ...first, target: 'selected.example.test' };
  const html = renderPage(mcpPath(second) + '&q=unrelated', McpServers, (client) => {
    client.setQueryData(keys.mcpServers({}), [first, second]);
    client.setQueryData(keys.policies, []);
    client.setQueryData(keys.employees({}), []);
  });
  const rows = currentRows(html);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain('selected.example.test');
  expect(rows[0]).toContain('tabindex="-1"');
});

it('MCP servers explicitly labels a stale tuple deep link', () => {
  const missing = { ...servers[0] as McpServer, name: 'Deleted' };
  const html = renderPage(mcpPath(missing), McpServers, (client) => {
    client.setQueryData(keys.mcpServers({}), servers);
    client.setQueryData(keys.policies, []);
    client.setQueryData(keys.employees({}), []);
  });
  expect(html).toContain('The linked MCP server is unavailable.');
  expect(currentRows(html)).toEqual([]);
});
