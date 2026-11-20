import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { EvidenceItem, StoredEvent } from '../src/api/schema';
import { explainEdrEvent } from '../src/sentinel/edrExplanation';
import { agentSentence, eventSentence, eventTitle, incidentTitle, type Incident } from '../src/sentinel/model';
import { EvidenceContent } from '../src/sentinel/presentation';

const time = '2026-11-20T10:00:00Z';
const lineage = ['systemd', 'bash', 'node:claude', 'python3'];
const finding = (detector: EvidenceItem['detector'], bits: number, detail = 'Raw sensor-only text'): EvidenceItem =>
  ({ detector, bits, detail });

function event(fields: Partial<StoredEvent> = {}): StoredEvent {
  return {
    event_id: '9e338d6f-045a-4787-b32a-6376cebca97f',
    agent_id: 'c4e8b1d2-7a3f-4e9b-8d1c-5f6a7b8c9d0e',
    occurred_at: time, received_at: time, seq: 1, policy_version: 4, source: 'edr',
    event_type: 'agent_detected', severity: 'high', action_taken: 'logged', risk_score: 55,
    hostname: 'engineering-01', employee_id: null, employee_name: null, department: null,
    alert_id: null, dlp_matches: [],
    ...fields,
  };
}

function taint(detail: string, fields: Partial<StoredEvent> = {}) {
  return event({
    event_type: 'taint_flow',
    ai_tool: 'Claude',
    domain: 'api.anthropic.com',
    process: 'python3',
    process_chain: lineage,
    evidence: [finding('taint', 8, detail)],
    ...fields,
  });
}

function renderEvidence(event: StoredEvent, incident?: Incident) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EvidenceContent, { event, incident })));
}

describe('EDR evidence', () => {
  it('only explains the four EDR detection types from the EDR sensor', () => {
    expect(explainEdrEvent(event({ source: 'agent' }))).toBeUndefined();
    expect(explainEdrEvent(event({ event_type: 'sensor_silent' }))).toBeUndefined();
  });

  it('names the reported clues for a fused detection without claiming a sequence', () => {
    const e = event({ evidence: [finding('agent_loop', 11.5), finding('taint', 5.25), finding('canary', 3.5)] });
    expect(explainEdrEvent(e)?.sentence).toBe(
      'The sensor detected an AI agent based on repeated agent actions, sensitive-file activity and decoy-file access.',
    );
  });

  it('stacks repeated detector findings without rounding their contributions', () => {
    const model = explainEdrEvent(event({
      evidence: [finding('taint', 5.125), finding('canary', 3.25), finding('taint', 2.0625)],
    }))!;
    expect(model.rows).toMatchObject([
      { label: 'Sensitive-file activity', values: [5.125, 2.0625], bits: 7.1875, segments: [{ from: 0, to: 5.125 }, { from: 5.125, to: 7.1875 }] },
      { label: 'Decoy-file access', values: [3.25], bits: 3.25 },
    ]);
  });

  it('stacks the fused total by detector and uses the reported canary value', () => {
    const model = explainEdrEvent(event({ evidence: [finding('canary', 3.25), finding('taint', 8)] }))!;
    expect(model.total).toMatchObject({ bits: 11.25, segments: [{ from: 0, to: 3.25 }, { from: 3.25, to: 11.25 }] });
  });

  it('puts signed contributions on opposite sides of zero on the same linear axis', () => {
    const model = explainEdrEvent(event({
      evidence: [finding('agent_loop', 10.5), finding('taint', -1.625), finding('agent_loop', -0.25), finding('canary', 0)],
    }))!;
    expect(model.axis).toEqual({ min: -1.875, max: 10.5 });
    expect(model.rows[0].segments).toEqual([{ from: 0, to: 10.5 }, { from: -0.25, to: 0 }]);
    expect(model.total).toMatchObject({ bits: 8.625, min: -1.875, max: 10.5 });
  });

  it('shows the capped eight findings even below the default fusion threshold', () => {
    const e = event({ evidence: Array.from({ length: 8 }, () => finding('agent_loop', 0.75)) });
    const model = explainEdrEvent(e)!;
    expect(model).toMatchObject({ capped: true, total: { bits: 6 }, threshold: 10, axis: { min: 0, max: 10 } });
    expect(eventTitle(e)).toBe('AI agent detected');
    const html = renderEvidence(e);
    expect(html).toContain('Up to 8 findings reported');
    expect(html).toContain('Default fusion threshold · 10 bits');
  });

  it('shows a single strong loop crossing the default fusion threshold', () => {
    const model = explainEdrEvent(event({ evidence: [finding('agent_loop', 11.5)] }))!;
    expect(model).toMatchObject({ threshold: 10, total: { bits: 11.5, segments: [{ from: 0, to: 11.5 }] } });
  });

  it('draws exactly one threshold marker on the fused total row', () => {
    const html = renderEvidence(event({ evidence: [finding('agent_loop', 11), finding('taint', 7.75)] }));
    expect(html.match(/class="s-edr-threshold"/g)).toHaveLength(1);
    expect(html.indexOf('Reported fusion evidence')).toBeLessThan(html.indexOf('class="s-edr-threshold"'));
  });

  it.each([
    ['taint_flow', 'taint', 8],
    ['canary_touch', 'canary', 20],
    ['local_model', 'model_load', 10],
  ] as const)('shows the %s score as standalone evidence without a threshold marker', (event_type, detector, bits) => {
    const e = event({ event_type, evidence: [finding(detector, bits)] });
    expect(explainEdrEvent(e)).toMatchObject({ total: undefined, threshold: undefined, rows: [{ bits }] });
    expect(renderEvidence(e)).not.toContain('Default fusion threshold');
  });

  it('describes a reported decoy label without attributing the open to an enrolled agent', () => {
    const model = explainEdrEvent(event({
      event_type: 'canary_touch',
      evidence: [finding('canary', 20, 'canary aws_credentials_backup opened by python3')],
    }))!;
    expect(model.sentence).toBe('A decoy file labeled “AWS credentials backup” was opened.');
  });

  it('reports a local model file format and marks the default score as unverified', () => {
    const e = event({ event_type: 'local_model', evidence: [finding('model_load', 9.75, 'gguf')] });
    expect(explainEdrEvent(e)?.sentence).toBe('A GGUF model file was accessed on the device.');
    expect(renderEvidence(e)).toContain('Default score · 10 bits · unverified placeholder');
  });

  it('renders separate no-data states for a partial event without lineage or evidence', () => {
    const e = event({ process_chain: [], process: null, evidence: [] });
    const html = renderEvidence(e);
    expect(html).toContain('Process lineage unavailable');
    expect(html).toContain('No evidence bits reported.');
    expect(html).not.toContain('class="s-edr-threshold"');
  });

  it('keeps valid findings from a partially populated evidence array', () => {
    const evidence = [null, { detector: 'taint', bits: NaN }, finding('canary', 0)] as unknown as EvidenceItem[];
    expect(explainEdrEvent(event({ evidence }))?.rows).toMatchObject([{ label: 'Decoy-file access', bits: 0, values: [0] }]);
  });

  it('preserves all 16 identities in root-to-subject order', () => {
    const chain = Array.from({ length: 16 }, (_, i) => `process-${i + 1}`);
    expect(explainEdrEvent(event({ process_chain: chain }))?.chain).toEqual(chain);
  });

  it('uses the reported process as a single lineage chip if the array is missing', () => {
    expect(explainEdrEvent(event({ process: 'python3:http.server' }))?.chain).toEqual(['python3:http.server']);
  });

  it('puts the evidence table inside its own screen-reader-only wrapper', () => {
    const html = renderEvidence(event({ evidence: [finding('agent_loop', 12)] }));
    expect(html).toContain('<div class="sr-only"><table><caption>Reported bits by detector and finding</caption>');
  });
});

describe('taint attribution', () => {
  it('reports the source, reader and endpoint for process-level evidence', () => {
    const e = taint('customer export → python3 → api.anthropic.com');
    expect(explainEdrEvent(e)?.flow).toEqual({
      source: 'customer export', actorLabel: 'Reported reader', actor: 'python3', endpoint: 'api.anthropic.com',
    });
    expect(renderEvidence(e)).toContain('<code>python3</code><small>Reader</small>');
  });

  it('uses process-tree wording when the reader and connector could differ', () => {
    const e = taint('customer export → python3 → api.anthropic.com', { action_taken: 'blocked' });
    const sentence = 'Claude Code’s process tree read the customer export and had a connection to api.anthropic.com.';
    expect(eventSentence(e)).toBe(sentence);
    expect(agentSentence(e)).toBe(sentence);
    expect(eventTitle(e)).toBe('Sensitive read and AI connection');
  });

  it('labels container-level evidence as an agent tree', () => {
    const model = explainEdrEvent(taint('customer export → agent tree node:claude (container-level) → api.anthropic.com'))!;
    expect(model.flow).toMatchObject({ actorLabel: 'Agent tree', actor: 'node:claude' });
  });

  it('takes the endpoint from the event domain when the detail is truncated', () => {
    const e = taint('customer export → python3 → api.ant');
    expect(explainEdrEvent(e)?.flow?.endpoint).toBe('api.anthropic.com');
  });

  it('falls back to the reported process and AI tool if the detail shape is missing', () => {
    const e = taint('customer export → python3', { domain: null });
    expect(explainEdrEvent(e)?.flow).toEqual({
      source: 'Sensitive file', actor: 'python3', actorLabel: 'Reported process', endpoint: 'Claude',
    });
  });

  it('does not infer a reader from a truncated container attribution', () => {
    const e = taint('customer export → agent tree node:claude (container-lev');
    expect(explainEdrEvent(e)?.flow).toMatchObject({ actor: 'Process tree', actorLabel: 'Process tree' });
  });
});

describe('EDR display privacy and grouping', () => {
  const privateEvent = taint('../secret.csv → /bin/private → raw-only.example', {
    process_chain: ['systemd', 'C:secrets', 'C:\\Users\\Private', 'customer.csv', '/usr/bin/private'],
    process: '/usr/bin/private',
    domain: 'https://api.anthropic.com/private',
    ai_tool: 'private/tool',
    hostname: '/private/host',
    redacted_snippet: '/private/snippet',
  });

  it('keeps path-like fields and raw evidence out of the derived model', () => {
    const model = explainEdrEvent(privateEvent)!;
    expect(model.chain).toEqual(['systemd', undefined, undefined, undefined, undefined]);
    expect(model.flow).toEqual({ source: 'Sensitive file', actor: 'Process tree', actorLabel: 'Process tree', endpoint: 'AI service' });
    expect(JSON.stringify(model)).not.toMatch(/secret\.csv|\/bin\/private|raw-only|customer\.csv|private\/tool|api\.anthropic/);
  });

  it.each([
    ['canary_touch', 'canary', 'canary customer_export opened by python3', 'A decoy file was opened.'],
    ['local_model', 'model_load', '~/private/model.gguf', 'A local model file was accessed.'],
  ] as const)('discards unknown format or label strings for %s', (event_type, detector, detail, sentence) => {
    expect(explainEdrEvent(event({ event_type, evidence: [finding(detector, 8, detail)] }))?.sentence).toBe(sentence);
  });

  it('keeps raw evidence and paths out of shared evidence and the technical disclosure', () => {
    const html = renderEvidence(privateEvent);
    expect(html).not.toMatch(/secret\.csv|\/bin\/private|raw-only|customer\.csv|private\/tool|api\.anthropic|\/private\//);
    expect(html).toContain('Technical evidence');
    expect(html).toContain('Occurred');
    expect(html).toContain('Received');
    expect(html).toContain('Policy version');
  });

  it('renders the selected group attempt rather than the lead event', () => {
    const lead = event({ evidence: [finding('agent_loop', 12)] });
    const selected = taint('customer export → python3 → api.anthropic.com', { event_id: 'alternate-attempt' });
    const incident = {
      key: 'group', entries: [{ event: lead }, { event: selected }], lead: { event: lead },
      first: time, last: time, repeated: true, categories: ['sensitive_file'],
    };
    const html = renderEvidence(selected, incident);
    expect(html).toContain('Claude Code’s process tree read the customer export');
    expect(html).not.toContain('Reported fusion evidence');
  });

  it('describes blocked EDR groups as repeated detections', () => {
    const selected = taint('customer export → python3 → api.anthropic.com', { action_taken: 'blocked' });
    const entry = { event: selected };
    expect(incidentTitle({ key: 'group', entries: [entry, entry], lead: entry, first: time, last: time, repeated: true, categories: [] }))
      .toBe('Repeated EDR detections · Claude');
  });
});
