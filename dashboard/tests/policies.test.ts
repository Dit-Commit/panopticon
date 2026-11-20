import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import {
  buildCreatePayload,
  buildEffectiveSummary,
  buildInheritanceLayers,
  buildUpdatePayload,
  COACH_MESSAGE_MAX,
  computeConflictDiff,
  computeDraftDiff,
  draftFromPolicy,
  MCP_LIST_MAX,
  mergeConflictDraft,
  normalizeMcpEntry,
  normalizeSearch,
  resolveSelectionPolicy,
  sameDraft,
  validatePolicyDraft,
} from '../src/policies/model';
import type { EmployeeSummary, PolicyRecord } from '../src/policies/types';
import policiesJson from '../src/mocks/data/policies.json';
import employeesJson from '../src/mocks/data/employees.json';

const mockPolicies = policiesJson as PolicyRecord[];
const mockEmployees = employeesJson as EmployeeSummary[];
const [defaultPolicy, financePolicy, nikosPolicy] = mockPolicies;

// ---------------------------------------------------------------- Inheritance (D6)

describe('policy inheritance resolution (Default -> Department -> Employee)', () => {
  it('resolves Default scope to its own baseline values', () => {
    const layers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    expect(layers).toHaveLength(1);
    const { effective } = resolveSelectionPolicy(layers, draftFromPolicy(defaultPolicy));
    expect(effective.mode).toEqual({
      value: 'warn',
      sourceScope: 'default',
      sourceName: 'Default',
      inherited: false,
    });
    expect(effective.blocked_ai_tools.value).toEqual(['DeepSeek']);
    expect(effective.allowed_mcp_servers.value).toEqual(['filesystem']);
  });

  it('resolves Department scope with field-by-field overrides and Default inheritance', () => {
    const layers = buildInheritanceLayers(
      { kind: 'department', department: 'Finance' },
      mockPolicies,
      mockEmployees,
    );
    expect(layers.map((l) => l.scope)).toEqual(['default', 'department']);
    const { effective } = resolveSelectionPolicy(layers, draftFromPolicy(financePolicy));
    expect(effective.mode).toMatchObject({ value: 'redact', sourceScope: 'department', inherited: false });
    expect(effective.blocked_ai_tools).toMatchObject({
      value: ['DeepSeek', 'Gemini'],
      sourceScope: 'department',
      inherited: false,
    });
    expect(effective.fail_mode).toMatchObject({
      value: 'closed',
      sourceScope: 'default',
      sourceName: 'Default',
      inherited: true,
    });
    expect(effective.dlp_categories.inherited).toBe(true);
  });

  it('resolves a virtual Department (without an override record yet) cleanly from Default', () => {
    const layers = buildInheritanceLayers(
      { kind: 'department', department: 'Engineering' },
      mockPolicies,
      mockEmployees,
    );
    expect(layers).toHaveLength(2);
    expect(layers[1].record).toBeNull();
    const { effective } = resolveSelectionPolicy(layers, draftFromPolicy(null));
    expect(effective.mode).toMatchObject({ value: 'warn', sourceScope: 'default', inherited: true });
    expect(effective.coach_message.inherited).toBe(true);
  });

  it('resolves Employee over Department over Default (3-layer chain)', () => {
    const maria = mockEmployees.find((e) => e.department === 'Finance')!;
    const layers = buildInheritanceLayers(
      { kind: 'employee', employeeId: maria.id, employeeName: maria.name, department: maria.department },
      mockPolicies,
      mockEmployees,
    );
    expect(layers.map((l) => l.scope)).toEqual(['default', 'department', 'employee']);

    // Maria overrides only fail_mode; mode should inherit from Finance, coach_message from Default.
    const draft = { ...draftFromPolicy(null), fail_mode: 'open' as const };
    const { effective } = resolveSelectionPolicy(layers, draft);
    expect(effective.mode).toMatchObject({ value: 'redact', sourceScope: 'department', sourceName: 'Finance', inherited: true });
    expect(effective.fail_mode).toMatchObject({ value: 'open', sourceScope: 'employee', inherited: false });
    expect(effective.coach_message).toMatchObject({ sourceScope: 'default', sourceName: 'Default', inherited: true });
  });

  it('treats an empty list as an explicit override, not inherit', () => {
    const layers = buildInheritanceLayers(
      { kind: 'department', department: 'Finance' },
      mockPolicies,
      mockEmployees,
    );
    const draft = { ...draftFromPolicy(financePolicy), blocked_ai_tools: [] };
    const { effective } = resolveSelectionPolicy(layers, draft);
    expect(effective.blocked_ai_tools).toMatchObject({
      value: [],
      sourceScope: 'department',
      inherited: false,
    });
  });

  it('resetting a field to null falls back to the parent layer', () => {
    const layers = buildInheritanceLayers(
      { kind: 'department', department: 'Finance' },
      mockPolicies,
      mockEmployees,
    );
    const resetDraft = { ...draftFromPolicy(financePolicy), mode: null };
    const { effective } = resolveSelectionPolicy(layers, resetDraft);
    expect(effective.mode).toMatchObject({ value: 'warn', sourceScope: 'default', inherited: true });
  });
});

// ---------------------------------------------------------------- Plain-English Effective Summary

describe('plain-English effective policy summary', () => {
  it('describes Default policy clearly with categories, tools, MCP, and fail mode', () => {
    const layers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const { effective } = resolveSelectionPolicy(layers, draftFromPolicy(defaultPolicy));
    const summary = buildEffectiveSummary(effective, 'Everyone', true);
    expect(summary.fullSentence).toContain('Everyone (Default):');
    expect(summary.fullSentence).toContain('warned');
    expect(summary.fullSentence).toContain('Microsoft Copilot');
    expect(summary.fullSentence).toContain('DeepSeek is blocked completely');
    expect(summary.fullSentence).toContain('filesystem');
    expect(summary.fullSentence).toContain('fail closed');
  });

  it('describes Monitor mode and empty DLP categories accurately', () => {
    const layers = buildInheritanceLayers(
      { kind: 'employee', employeeId: nikosPolicy.scope_id!, department: 'Engineering' },
      mockPolicies,
      mockEmployees,
    );
    const draft = { ...draftFromPolicy(nikosPolicy), dlp_categories: [], allowed_mcp_servers: [] };
    const { effective } = resolveSelectionPolicy(layers, draft);
    const summary = buildEffectiveSummary(effective, 'Nikos Georgiou', false);
    expect(summary.fullSentence).toContain('Nikos Georgiou:');
    expect(summary.fullSentence).toContain('no sensitive data categories are scanned');
    expect(summary.fullSentence).toContain('all MCP servers are flagged');
    expect(summary.fullSentence).toContain('fail open');
  });
});

// ---------------------------------------------------------------- Validation

describe('policy inline validation', () => {
  it('accepts valid Default and override drafts', () => {
    const defLayers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const defDraft = draftFromPolicy(defaultPolicy);
    const { effective: defEff } = resolveSelectionPolicy(defLayers, defDraft);
    expect(validatePolicyDraft(defDraft, defEff, true).errorCount).toBe(0);

    const finLayers = buildInheritanceLayers({ kind: 'department', department: 'Finance' }, mockPolicies, mockEmployees);
    const finDraft = draftFromPolicy(financePolicy);
    const { effective: finEff } = resolveSelectionPolicy(finLayers, finDraft);
    expect(validatePolicyDraft(finDraft, finEff, false).errorCount).toBe(0);
  });

  it('rejects null required fields on Default policy', () => {
    const defLayers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const bad = { ...draftFromPolicy(defaultPolicy), mode: null };
    const { effective } = resolveSelectionPolicy(defLayers, bad);
    const result = validatePolicyDraft(bad, effective, true);
    expect(result.errors.mode?.[0]).toMatch(/Default policy requires a value/);
    expect(result.errorCount).toBeGreaterThan(0);
  });

  it('catches cross-layer conflict when override blocks a tool allowed by Default', () => {
    const finLayers = buildInheritanceLayers({ kind: 'department', department: 'Finance' }, mockPolicies, mockEmployees);
    // Default allows Microsoft Copilot; Finance inherits allowed_ai_tools (null) and blocks Microsoft Copilot.
    const conflictingDraft = { ...draftFromPolicy(financePolicy), blocked_ai_tools: ['Microsoft Copilot'] };
    const { effective } = resolveSelectionPolicy(finLayers, conflictingDraft);
    const result = validatePolicyDraft(conflictingDraft, effective, false);
    expect(result.errors.blocked_ai_tools?.[0]).toMatch(/Cannot be both allowed and blocked: Microsoft Copilot/);
  });

  it('rejects coach message exceeding 280 characters and MCP duplicates/overflow', () => {
    const defLayers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const bad = {
      ...draftFromPolicy(defaultPolicy),
      coach_message: 'a'.repeat(COACH_MESSAGE_MAX + 1),
      allowed_mcp_servers: ['dup', 'dup'],
    };
    const { effective } = resolveSelectionPolicy(defLayers, bad);
    const result = validatePolicyDraft(bad, effective, true);
    expect(result.errors.coach_message?.[0]).toMatch(/280/);
    expect(result.errors.allowed_mcp_servers?.[0]).toMatch(/Duplicate/);

    const tooMany = {
      ...draftFromPolicy(defaultPolicy),
      allowed_mcp_servers: Array.from({ length: MCP_LIST_MAX + 1 }, (_, i) => `srv-${i}`),
    };
    const { effective: effMany } = resolveSelectionPolicy(defLayers, tooMany);
    expect(validatePolicyDraft(tooMany, effMany, true).errors.allowed_mcp_servers?.[0]).toMatch(/200/);
  });

  it('emits non-blocking warnings for empty categories and blank coach message in block mode', () => {
    const defLayers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const draft = { ...draftFromPolicy(defaultPolicy), mode: 'block' as const, dlp_categories: [], coach_message: '  ' };
    const { effective } = resolveSelectionPolicy(defLayers, draft);
    const result = validatePolicyDraft(draft, effective, true);
    expect(result.errorCount).toBe(0);
    expect(result.warnings.dlp_categories).toBeTruthy();
    expect(result.warnings.coach_message).toBeTruthy();
  });
});

// ---------------------------------------------------------------- Diffs, Conflict Merge & Payloads

describe('preview diffs, 409 conflict resolution, and payloads', () => {
  it('computes preview diffs with added/removed chips and inheritance transitions', () => {
    const layers = buildInheritanceLayers({ kind: 'department', department: 'Finance' }, mockPolicies, mockEmployees);
    const before = draftFromPolicy(financePolicy);
    const after = {
      ...before,
      mode: null, // reset to inherited
      blocked_ai_tools: ['DeepSeek', 'ChatGPT'], // removed Gemini, added ChatGPT
    };
    const { inherited } = resolveSelectionPolicy(layers, after);
    const diffs = computeDraftDiff(before, after, inherited, 'Finance', false);
    expect(diffs).toHaveLength(2);

    const modeDiff = diffs.find((d) => d.field === 'mode')!;
    expect(modeDiff.afterInherited).toBe(true);
    expect(modeDiff.beforeSummary).toBe('Redact');
    expect(modeDiff.afterSummary).toBe('Warn');

    const toolsDiff = diffs.find((d) => d.field === 'blocked_ai_tools')!;
    expect(toolsDiff.added).toEqual(['ChatGPT']);
    expect(toolsDiff.removed).toEqual(['Gemini']);
  });

  it('computes 409 conflict diffs and supports per-field merge resolution', () => {
    const layers = buildInheritanceLayers({ kind: 'default' }, mockPolicies, mockEmployees);
    const { inherited } = resolveSelectionPolicy(layers, draftFromPolicy(defaultPolicy));

    const serverLatest: PolicyRecord = {
      ...defaultPolicy,
      version: defaultPolicy.version + 1,
      mode: 'block',
      coach_message: 'Server updated message.',
    };
    const localDraft = {
      ...draftFromPolicy(defaultPolicy),
      mode: 'redact' as const,
      coach_message: 'My edited coach message.',
      fail_mode: 'open' as const,
    };

    const conflicts = computeConflictDiff(serverLatest, localDraft, inherited, true);
    expect(conflicts.map((c) => c.field)).toEqual(['mode', 'coach_message', 'fail_mode']);

    // Keep server's mode, keep local coach_message and fail_mode.
    const merged = mergeConflictDraft(draftFromPolicy(serverLatest), localDraft, {
      mode: 'server',
      coach_message: 'local',
      fail_mode: 'local',
    });
    expect(merged.mode).toBe('block');
    expect(merged.coach_message).toBe('My edited coach message.');
    expect(merged.fail_mode).toBe('open');
  });

  it('builds contract-compliant PUT and POST payloads and preserves optional fields', () => {
    const recordWithExtras: PolicyRecord = {
      ...defaultPolicy,
      keywords: ['Project Helios'],
      tenants: { Claude: { header: 'anthropic-allowed-org-ids', value: 'org-123' } },
    };
    const draft = draftFromPolicy(recordWithExtras);
    const putBody = buildUpdatePayload(draft, recordWithExtras.version, recordWithExtras);
    expect(putBody.expected_version).toBe(recordWithExtras.version);
    expect(putBody.keywords).toEqual(['Project Helios']);
    expect(putBody.tenants).toEqual({ Claude: { header: 'anthropic-allowed-org-ids', value: 'org-123' } });

    const createBody = buildCreatePayload(
      { kind: 'department', department: 'Engineering' },
      { ...draftFromPolicy(null), coach_message: 'Use approved tools only.' },
    );
    expect(createBody).toEqual({
      scope: 'department',
      scope_id: 'Engineering',
      coach_message: 'Use approved tools only.',
    });
  });

  it('normalizes Greek accented names and MCP entries cleanly', () => {
    expect(normalizeSearch('Νίκος Ραφτόπουλος')).toBe('νικος ραφτοπουλος');
    expect(normalizeSearch('Αγγελική Αθανασίου')).toContain(normalizeSearch('αγγελικη'));
    expect(normalizeMcpEntry('  API.GitHubCopilot.COM  ')).toBe('api.githubcopilot.com');
    expect(sameDraft(draftFromPolicy(defaultPolicy), draftFromPolicy(defaultPolicy))).toBe(true);
  });
});

// ---------------------------------------------------------------- MSW Contract Flow (Save, 409, Undo)

describe('policy contract workflow via API endpoints (save, 409 conflict, undo)', () => {
  let server: ReturnType<typeof setupServer>;

  beforeAll(async () => {
    (globalThis as { location?: URL }).location = new URL('http://localhost/');
    const { handlers } = await import('../src/mocks/handlers');
    server = setupServer(...handlers);
    server.listen({ onUnhandledRequest: 'error' });
  });

  afterAll(() => {
    server.close();
  });

  it('creates an Engineering override, updates coach_message with expected_version, handles 409, undoes with new version, and cleans up', async () => {
    // 1. Create Engineering override
    const createRes = await fetch('http://localhost/api/policies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        buildCreatePayload(
          { kind: 'department', department: 'Engineering' },
          { ...draftFromPolicy(null), coach_message: 'Engineering initial guidance.' },
        ),
      ),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as PolicyRecord;
    expect(created.scope_id).toBe('Engineering');
    expect(created.coach_message).toBe('Engineering initial guidance.');

    // 2. Save updated coach_message with expected_version
    const previousDraft = draftFromPolicy(created);
    const nextDraft = { ...previousDraft, coach_message: 'Engineering updated guidance.' };
    const putRes = await fetch(`http://localhost/api/policies/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildUpdatePayload(nextDraft, created.version, created)),
    });
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()) as PolicyRecord;
    expect(saved.version).toBeGreaterThan(created.version);
    expect(saved.coach_message).toBe('Engineering updated guidance.');

    // 3. Stale expected_version triggers HTTP 409
    const staleRes = await fetch(`http://localhost/api/policies/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildUpdatePayload(nextDraft, created.version, created)),
    });
    expect(staleRes.status).toBe(409);

    // 4. Undo re-applies previousDraft using saved.version
    const undoRes = await fetch(`http://localhost/api/policies/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildUpdatePayload(previousDraft, saved.version, saved)),
    });
    expect(undoRes.status).toBe(200);
    const undone = (await undoRes.json()) as PolicyRecord;
    expect(undone.version).toBeGreaterThan(saved.version);
    expect(undone.coach_message).toBe('Engineering initial guidance.');

    // 5. Delete override cleanly
    const delRes = await fetch(`http://localhost/api/policies/${created.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);
  });
});
