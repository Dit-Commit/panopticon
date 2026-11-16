import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import { eventSummary } from '../src/components/EventRow';
import page from '../src/mocks/data/events-page.json';
import { ApiError, qs } from '../src/api/client';

const events = (page as { items: StoredEvent[] }).items;
const byType = (t: string) => events.find((e) => e.event_type === t)!;

describe('event summaries (one line per event type, never raw content)', () => {
  it('dlp_match lists the categories and the tool', () => {
    expect(eventSummary(byType('dlp_match'))).toBe('IBAN → ChatGPT');
  });
  it('several categories and counts', () => {
    const e = { ...byType('dlp_match'), dlp_matches: [{ category: 'afm', count: 2 }, { category: 'amka', count: 1 }] } as StoredEvent;
    expect(eventSummary(e)).toBe('2× AFM, AMKA → ChatGPT');
  });
  it('upload shows the file name and size', () => {
    expect(eventSummary(byType('upload'))).toBe('Uploaded q3-clients.csv (47.1 KB) → ChatGPT');
  });
  it('local_ai_exposed shows where the model server listens', () => {
    expect(eventSummary(byType('local_ai_exposed'))).toBe('Ollama listening on 0.0.0.0:11434');
  });
  it('ai_access names the tool', () => {
    expect(eventSummary(byType('ai_access'))).toBe('Opened Claude');
  });
  it('mcp_server (contract branch mcp-and-pii) names the server and the client', () => {
    const e = {
      ...byType('ai_access'),
      event_type: 'mcp_server',
      mcp: { client: 'Claude Desktop', name: 'filesystem', transport: 'stdio', target: 'npx' },
    } as unknown as StoredEvent;
    expect(eventSummary(e)).toBe('MCP server “filesystem” in Claude Desktop (stdio → npx)');
  });
  it('EDR events show the process chain and the strongest evidence', () => {
    const e = {
      ...byType('ai_access'),
      event_type: 'taint_flow',
      process_chain: ['bash', 'node:claude', 'python3'],
      evidence: [{ detector: 'taint', bits: 5, detail: 'Read label:customer-export' }],
    } as StoredEvent;
    expect(eventSummary(e)).toBe('Taint flow (bash › node:claude › python3): Read label:customer-export');
  });
});

describe('API client helpers', () => {
  it('builds query strings and drops empty values', () => {
    expect(qs({ a: 1, b: '', c: null, d: undefined, e: false, f: 'x y' })).toBe('?a=1&e=false&f=x+y');
    expect(qs({})).toBe('');
  });
  it('ApiError keeps the HTTP status for 409 handling', () => {
    const e = new ApiError(409, 'someone else changed this policy');
    expect(e).toBeInstanceOf(Error);
    expect(e.status).toBe(409);
  });
});
