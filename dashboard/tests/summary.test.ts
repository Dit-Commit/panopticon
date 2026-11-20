import { describe, expect, it } from 'vitest';
import type { StoredEvent } from '../src/api/schema';
import { eventSentence } from '../src/sentinel/model';
import page from '../src/mocks/data/events-page.json';
import { ApiError, qs } from '../src/api/client';

const events = (page as { items: StoredEvent[] }).items;
const byType = (t: string) => events.find((e) => e.event_type === t)!;

describe('event summaries (one line per event type, never raw content)', () => {
  it('dlp_match lists the categories and the tool', () => {
    expect(eventSentence(byType('dlp_match'))).toBe('Maria Papadopoulou tried to share bank account numbers with ChatGPT. Sentinel masked the sensitive values before sending.');
  });
  it('names multiple data categories in plain language', () => {
    const e = { ...byType('dlp_match'), dlp_matches: [{ category: 'afm', count: 2 }, { category: 'amka', count: 1 }] } as StoredEvent;
    expect(eventSentence(e)).toBe('Maria Papadopoulou tried to share Greek tax IDs and Greek social security IDs with ChatGPT. Sentinel masked the sensitive values before sending.');
  });
  it('describes an upload and the outcome', () => {
    expect(eventSentence(byType('upload'))).toBe('Nikos Georgiou tried to upload a file to ChatGPT. Sentinel logged it.');
  });
  it('describes the network exposure in plain language', () => {
    expect(eventSentence(byType('local_ai_exposed'))).toBe('An AI service running on Nikos Georgiou was reachable by other devices on the network. Sentinel logged it.');
  });
  it('ai_access names the tool', () => {
    expect(eventSentence(byType('ai_access'))).toBe('Dimitris Lamprou tried to access Claude. Sentinel logged it.');
  });
  it('describes the AI client connection without protocol jargon', () => {
    const e = {
      ...byType('ai_access'),
      event_type: 'mcp_server',
      mcp: { client: 'Claude Desktop', name: 'filesystem', transport: 'stdio', target: 'npx' },
    } as unknown as StoredEvent;
    expect(eventSentence(e)).toBe('Claude Desktop on Dimitris Lamprou was configured to connect to an external tool or data source. Sentinel logged it.');
  });
  it('describes terminal activity without process-chain jargon', () => {
    const e = {
      ...byType('ai_access'),
      event_type: 'taint_flow',
      process_chain: ['bash', 'node:claude', 'python3'],
      evidence: [{ detector: 'taint', bits: 5, detail: 'Read label:customer-export' }],
    } as StoredEvent;
    expect(eventSentence(e)).toBe('A terminal AI agent on Dimitris Lamprou read a sensitive file and then contacted Claude. Sentinel logged it.');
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
