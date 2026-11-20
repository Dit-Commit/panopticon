import { describe, expect, it, vi } from 'vitest';
import type { AiTool, Alert, Employee, Endpoint, McpServer, PolicyRecord, StoredEvent } from '../src/api/schema';
import tools from '../src/mocks/data/ai-tools.json';
import agents from '../src/mocks/data/agents.json';
import policies from '../src/mocks/data/policies.json';
import servers from '../src/mocks/data/mcp-servers.json';
import events from '../src/mocks/data/events-page.json';
import { buildIndex, catalogItems, incidentDetails, type SearchItem } from '../src/sentinel/search/index';
import { makeFilter, parseFilters } from '../src/sentinel/search/filters';
import { filterSuggestions, match } from '../src/sentinel/search/match';
import { mcpKey } from '../src/sentinel/search/selection';

const original = events.items[0] as StoredEvent;
const chatgpt = tools.find(({ name }) => name === 'ChatGPT') as AiTool;
const example = (id: number, patch: Partial<StoredEvent> = {}): StoredEvent => ({
  ...original, event_id: `event-${id}`, seq: id, hostname: 'test-laptop', employee_id: 'person-1',
  employee_name: 'Maria', department: 'Finance', alert_id: null, action_taken: 'blocked', ...patch,
});
const alert = (event: StoredEvent, status: Alert['status'] = 'new'): Alert => ({
  id: `alert-${event.event_id}`, event, status, severity: event.severity, created_at: event.received_at,
  reviewed_at: status === 'new' ? null : '2026-11-16T11:00:00Z', reviewed_by: null, note: null,
});
const person: Employee = {
  id: 'person-1', name: 'Αλέξης Παππάς', department: 'Finance', email: null, os_username: null,
  risk_score: 24, device_count: 2, last_event_at: null,
};

const indexed = (patch: Partial<Parameters<typeof catalogItems>[0]>) =>
  buildIndex(catalogItems({ alerts: [], ...patch }));
const rows = (index: ReturnType<typeof indexed>, text: string) => match(index, text, []).results;

describe('universal search inventory', () => {
  it('finds a pseudonymized Greek name with and without accents', () => {
    const index = indexed({ people: [person] });
    for (const spelling of ['Αλέξης Παππάς', 'αλεξησ παππασ']) {
      expect(rows(index, spelling)[0].item.path).toBe('/employees/person-1');
    }
  });

  it('does not index null usernames or emails as text', () => {
    expect(rows(indexed({ people: [person] }), 'null')).toEqual([]);
  });

  it('includes person department, risk and device count in the preview', () => {
    expect(rows(indexed({ people: [person] }), person.id)[0].item.preview).toEqual([
      ['Department', 'Finance'], ['Risk score', '24'], ['Devices', '2'],
    ]);
  });

  it('searches a non-null OS username and mail address', () => {
    const index = indexed({ people: [{ ...person, os_username: 'directory-username', email: 'directory@example.test' }] });
    expect(rows(index, 'directory-username')[0].item.id).toBe('person:person-1');
    expect(rows(index, 'directory@example.test')[0].item.id).toBe('person:person-1');
  });

  it('links to the exact sensor when two sensors share a hostname', () => {
    const baseline = agents[0] as Endpoint;
    const sensors = [{ ...baseline, id: 'sensor-one', kind: 'agent' }, { ...baseline, id: 'sensor-two', kind: 'edr' }] as Endpoint[];
    const results = rows(indexed({ sensors }), baseline.hostname);
    expect(results.map(({ item }) => item.path)).toEqual(['/endpoints?agent=sensor-one', '/endpoints?agent=sensor-two']);
  });

  it('indexes sensor owner metadata without fetching the sensor detail', () => {
    const sensor = { ...agents[0] as Endpoint, employee_id: person.id, employee_name: null };
    const index = indexed({ people: [person], sensors: [sensor] });
    const result = rows(index, 'Αλέξης').find(({ item }) => item.kind === 'Sensor');
    expect(result?.item.preview).toContainEqual(['Owner', person.name]);
  });

  it('uses the Review view for active unlisted tools', () => {
    const tool = { ...chatgpt, in_catalog: false, events_30d: 4 };
    expect(rows(indexed({ tools: [tool] }), tool.name)[0].item.path).toBe('/ai-tools?filter=review&tool=ChatGPT');
  });

  it('uses the All view for catalog tools', () => {
    expect(rows(indexed({ tools: [chatgpt] }), 'chatgpt.com')[0].item.path).toBe('/ai-tools?filter=all&tool=ChatGPT');
  });

  it('round-trips the exact MCP client, name, transport and target tuple', () => {
    const first = { ...servers[0] as McpServer, name: 'lookup|service', client: 'Editor & helper' };
    const second = { ...first, target: 'different.target.test' };
    const index = indexed({ servers: [first, second] });
    const destinations = rows(index, first.name).map(({ item }) => new URL(item.path!, 'https://dashboard.test').searchParams.get('server'));
    expect(destinations).toHaveLength(2);
    expect(destinations).toEqual(expect.arrayContaining([mcpKey(first), mcpKey(second)]));
    expect([first, second].find((server) => mcpKey(server) === destinations.find((key) => key === mcpKey(second)))).toBe(second);
  });

  it('opens a policy by record ID and previews its version', () => {
    const policy = policies[0] as PolicyRecord;
    const result = rows(indexed({ policies: [policy] }), policy.id)[0];
    expect(result.item.path).toBe(`/policies?id=${policy.id}`);
    expect(result.item.preview).toContainEqual(['Version', String(policy.version)]);
  });
});

describe('universal search incident grouping', () => {
  it('counts a detection found in events and alerts only once', () => {
    const event = example(1);
    const index = indexed({ events: [event, event], alerts: [[alert(event, 'reviewed')]] });
    const result = rows(index, 'chatgpt')[0];
    expect(result.members).toHaveLength(1);
    expect(incidentDetails(result.members!).path).toBe('/alerts?view=reviewed&id=alert-event-1');
  });

  it('picks the latest reviewed alert when stale queue caches disagree', () => {
    const event = example(1);
    const indexedEvents = indexed({ alerts: [[alert(event, 'new')], [alert(event, 'reviewed')]] });
    const result = rows(indexedEvents, 'chatgpt')[0];
    expect(incidentDetails(result.members!).preview).toContainEqual(['Status', 'Resolved 1']);
  });

  it('collapses 400 distinct identical detections into one row', () => {
    const flood = Array.from({ length: 400 }, (_, index) => example(index));
    const results = rows(indexed({ events: flood }), 'chatgpt');
    expect(results).toHaveLength(1);
    expect(results[0].members).toHaveLength(400);
  });

  it('collapses Sentinel generator traffic with different detection categories', () => {
    const first = example(1, { source: 'demo' });
    const second = example(2, { source: 'demo', dlp_matches: [{ category: 'credit_card', count: 1 }] });
    const [result] = rows(indexed({ events: [first, second] }), 'chatgpt');
    expect(result.item.title).toBe('Repeated sends stopped → ChatGPT');
    expect(result.members).toHaveLength(2);
  });

  it('keeps different people separate even when the title and hostname are identical', () => {
    const events = [example(1), example(2, { employee_id: 'person-2' })];
    expect(rows(indexed({ events }), 'chatgpt')).toHaveLength(2);
  });

  it('keeps different outcomes separate', () => {
    const events = [example(1), example(2, { action_taken: 'warned' })];
    expect(rows(indexed({ events }), 'chatgpt')).toHaveLength(2);
  });

  it('keeps distinct unknown destinations separate despite the same reported name', () => {
    const events = [
      example(1, { ai_tool: 'Local assistant', domain: 'one.test' }),
      example(2, { ai_tool: 'Local assistant', domain: 'two.test' }),
    ];
    expect(rows(indexed({ events }), 'local assistant')).toHaveLength(2);
  });

  it('groups canonical tool aliases and matches both spellings', () => {
    const events = [example(1), example(2, { ai_tool: 'OpenAI Chat', domain: chatgpt.domains[0] })];
    const results = rows(indexed({ events, tools: [chatgpt] }), 'openai chat').filter(({ item }) => item.kind === 'Incident');
    expect(results).toHaveLength(1);
    expect(results[0].members).toHaveLength(2);
  });

  it('uses a sorted set of sensitive categories as part of the grouping key', () => {
    const iban = { category: 'iban', count: 1 } as const;
    const email = { category: 'email', count: 1 } as const;
    const events = [
      example(1, { dlp_matches: [iban, email] }),
      example(2, { dlp_matches: [email, iban] }),
      example(3, { dlp_matches: [email] }),
    ];
    expect(rows(indexed({ events }), 'chatgpt').map(({ members }) => members!.length).sort()).toEqual([1, 2]);
  });

  it('starts a new detection group at Athens midnight', () => {
    const events = [example(1, { occurred_at: '2026-11-16T21:59:59Z' }), example(2, { occurred_at: '2026-11-16T22:00:00Z' })];
    expect(rows(indexed({ events }), 'chatgpt')).toHaveLength(2);
  });

  it('chooses the same group ID and representative regardless of source ordering', () => {
    const events = [example(1), example(2)];
    const a = rows(indexed({ events }), 'chatgpt')[0];
    const b = rows(indexed({ events: [...events].reverse() }), 'chatgpt')[0];
    expect(a.item.id).toBe(b.item.id);
    expect(incidentDetails(a.members!).path).toBe(incidentDetails(b.members!).path);
  });

  it('preserves the group ID when an alert becomes available for an event', () => {
    const event = example(1);
    const eventResult = rows(indexed({ events: [event] }), 'chatgpt')[0];
    const alertResult = rows(indexed({ alerts: [[alert(event)]] }), 'chatgpt')[0];
    expect(eventResult.item.id).toBe(alertResult.item.id);
  });

  it('previews the count of detections in each status and activity', () => {
    const data = [example(1), example(2), example(3), example(4)];
    const index = indexed({
      events: data, alerts: [[alert(data[0])], [alert(data[1], 'reviewed')], [alert(data[2], 'dismissed')]],
    });
    expect(incidentDetails(rows(index, 'chatgpt')[0].members!).preview).toContainEqual(
      ['Status', 'Open 1 · Resolved 1 · Dismissed 1 · Activity only 1'],
    );
  });

  it('links event-only detections to Activity by event ID', () => {
    expect(incidentDetails(rows(indexed({ events: [example(1)] }), 'chatgpt')[0].members!).path)
      .toBe('/alerts?view=activity&event=event-1');
  });

  it('does not surface or match evidence snippets', () => {
    const sample = 'private sample text';
    const event = example(1, { redacted_snippet: sample, evidence: [{ detector: 'taint', bits: 4, detail: sample }] });
    const index = indexed({ events: [event] });
    expect(rows(index, sample)).toEqual([]);
    expect(JSON.stringify(incidentDetails(rows(index, 'chatgpt')[0].members!))).not.toContain(sample);
  });

  it('combines free text with filters and opens the matching status within a group', () => {
    const data = [example(1), example(2, { source: 'edr' })];
    const { text, filters } = parseFilters('chatgpt sensor:edr dept:Finance status:reviewed', true);
    const index = indexed({ alerts: [[alert(data[0])], [alert(data[1], 'reviewed')]] });
    const [result] = match(index, text, filters).results;
    expect(result.members).toHaveLength(1);
    expect(incidentDetails(result.members!).path).toBe('/alerts?view=reviewed&id=alert-event-2');
  });

  it('does not combine free text from one detection with a different detection’s status', () => {
    const index = indexed({ alerts: [[alert(example(1))], [alert(example(2), 'reviewed')]] });
    expect(match(index, 'alert-event-1', [makeFilter('status', 'reviewed')]).results).toEqual([]);
  });
});

describe('universal search matching', () => {
  const flood = Array.from({ length: 400 }, (_, index) => example(index));
  const index = indexed({ events: flood, tools: [chatgpt] });

  it('ranks the exact tool name before a 400-event flood', () => {
    expect(rows(index, 'chatgpt')[0].item.kind).toBe('AI tool');
  });

  it('finds ChatGPT with a missing character', () => {
    expect(rows(index, 'chagpt')[0].item.title).toBe('ChatGPT');
  });

  it('accepts one transposed pair for a long token', () => {
    expect(rows(index, 'cahtgpt')[0].item.title).toBe('ChatGPT');
  });

  it('requires exact, prefix or substring matching for terms shorter than four characters', () => {
    const choices = buildIndex([{ id: 'test', title: 'Cat', kind: 'Page' }]);
    expect(rows(choices, 'car')).toEqual([]);
  });

  it('ranks an exact label before prefix, substring and metadata matches', () => {
    const items: SearchItem[] = [
      { id: 'metadata', title: 'Terms', kind: 'Page', keywords: ['data'] },
      { id: 'substring', title: 'Personal data', kind: 'Page' },
      { id: 'prefix', title: 'Data policy', kind: 'Page' },
      { id: 'exact', title: 'Data', kind: 'Page' },
    ];
    expect(rows(buildIndex(items), 'data').map(({ item }) => item.id)).toEqual(['exact', 'prefix', 'substring', 'metadata']);
  });

  it('caps incidents at four while another category matches', () => {
    const events = Array.from({ length: 16 }, (_, index) => example(index, { employee_id: `person-${index}` }));
    const results = rows(indexed({ events, tools: [chatgpt] }), 'chatgpt');
    expect(results.filter(({ item }) => item.kind === 'Incident')).toHaveLength(4);
  });

  it('returns up to 12 incident rows when no other category matches', () => {
    const events = Array.from({ length: 16 }, (_, index) => example(index, { employee_id: `person-${index}` }));
    const result = match(indexed({ events }), 'chatgpt', []);
    expect(result).toMatchObject({ total: 16 });
    expect(result.results).toHaveLength(12);
  });

  it('autocompletes the loaded person name with an unaccented prefix', () => {
    const index = indexed({ people: [person] });
    expect(filterSuggestions(index, parseFilters('person:αλε').draft).map(({ value }) => value)).toEqual([person.name]);
  });

  it('autocompletes an enum before the corresponding data has loaded', () => {
    expect(filterSuggestions(buildIndex([]), parseFilters('outcome:rea').draft)).toEqual([]);
    expect(filterSuggestions(buildIndex([]), parseFilters('status:rev').draft).map(({ value }) => value)).toEqual(['reviewed']);
  });

  it('offers human names before identifier aliases for a bare filter key', () => {
    const people = [person, { ...person, id: 'person-2', name: 'Maria' }];
    const suggestions = filterSuggestions(indexed({ people }), parseFilters('person:').draft);
    expect(suggestions.slice(0, 2).map(({ value }) => value)).toEqual([person.name, 'Maria']);
  });

  it('does not fetch while matching warmed queries', () => {
    const request = vi.spyOn(globalThis, 'fetch');
    try {
      for (const query of ['c', 'ch', 'cha', 'chag', 'chagp', 'chagpt']) rows(index, query);
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  // Wall-clock budget: alone it passes with room to spare, but in the full parallel run other test
  // files share the CPU and can push one sample over. Retries keep the budget without that noise.
  it('keeps warmed matching p95 under 20 ms on a 3,000-record fixture', { retry: 2 }, () => {
    const varied = Array.from({ length: 2600 }, (_, offset) => example(offset + 400, {
      employee_id: `employee-${offset}`, employee_name: `Employee ${offset}`,
      hostname: `device-${offset}`, department: offset % 3 === 0 ? 'Engineering' : 'Finance',
      ai_tool: ['Gemini', 'Claude', 'ChatGPT'][offset % 3],
      domain: ['gemini.google.com', 'claude.ai', 'chatgpt.com'][offset % 3],
      source: offset % 2 ? 'extension' : 'edr',
    }));
    const events = [...flood, ...varied];
    const warmed = indexed({ events, tools: [chatgpt], people: [person] });
    const cases = ['chatgpt', 'chagpt', 'employee 842', 'device-270', 'zzzzzzz', 'chatgpt dept:Finance sensor:edr']
      .map((query) => parseFilters(query, true));
    expect(events).toHaveLength(3000);
    expect(warmed.entries.length).toBeGreaterThan(2500);
    for (const { text, filters } of cases) match(warmed, text, filters);
    const timings = Array.from({ length: 96 }, (_, i) => {
      const { text, filters } = cases[i % cases.length];
      const start = performance.now();
      match(warmed, text, filters);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    const p95 = timings[Math.ceil(timings.length * .95) - 1];
    console.info(`Universal search · 3,000 records · warmed matching p95 ${p95.toFixed(2)} ms`);
    expect(p95).toBeLessThan(20);
  });
});
