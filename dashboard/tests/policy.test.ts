import { describe, expect, it } from 'vitest';
import type { PolicyRecord } from '../src/api/schema';
import { chainFor, draftOf, resolve, sameDraft, validateDraft } from '../src/lib/policy';
import policiesJson from '../src/mocks/data/policies.json';

const all = policiesJson as PolicyRecord[];
const [def, finance, nikos] = all; // default, Finance override, Nikos (Engineering) override
const departmentOf = (id: string) => (id === nikos.scope_id ? 'Engineering' : 'Finance');

describe('policy inheritance (contract decision D6)', () => {
  it('the default resolves to its own values', () => {
    const r = resolve(chainFor(def, all, departmentOf));
    expect(r.mode).toEqual({ value: 'warn', from: 'Everyone' });
    expect(r.blocked_ai_tools.value).toEqual(['DeepSeek']);
  });

  it('a department override wins field by field; null inherits', () => {
    const r = resolve(chainFor(finance, all, departmentOf));
    expect(r.mode).toEqual({ value: 'redact', from: 'Finance' });
    expect(r.blocked_ai_tools).toEqual({ value: ['DeepSeek', 'Gemini'], from: 'Finance' });
    expect(r.fail_mode).toEqual({ value: 'closed', from: 'Everyone' });
    expect(r.dlp_categories.from).toBe('Everyone');
  });

  it('an employee override sits on top of their department and the default', () => {
    const person: PolicyRecord = { ...nikos, scope_id: 'someone-in-finance', scope_name: 'Finance person', mode: null };
    const r = resolve(chainFor(person, all, () => 'Finance'));
    expect(r.mode).toEqual({ value: 'redact', from: 'Finance' }); // employee inherits → department
    expect(r.fail_mode).toEqual({ value: 'open', from: 'Finance person' }); // employee's own value
    expect(r.coach_message.from).toBe('Everyone');
  });

  it('an employee in a department without an override inherits straight from the default', () => {
    const r = resolve(chainFor(nikos, all, departmentOf));
    expect(r.mode).toEqual({ value: 'monitor', from: 'Nikos Georgiou' });
    expect(r.blocked_ai_tools).toEqual({ value: ['DeepSeek'], from: 'Everyone' });
  });

  it('an empty list is a value, not "inherit"', () => {
    const open: PolicyRecord = { ...finance, blocked_ai_tools: [] };
    expect(resolve(chainFor(open, all, departmentOf)).blocked_ai_tools).toEqual({ value: [], from: 'Finance' });
  });
});

describe('policy validation', () => {
  it('accepts the example policies', () => {
    expect(validateDraft(draftOf(def), true)).toEqual([]);
    expect(validateDraft(draftOf(finance), false)).toEqual([]);
  });

  it("the default policy can't inherit", () => {
    expect(validateDraft({ ...draftOf(def), mode: null }, true)[0]).toMatch(/default policy needs a value/);
  });

  it('a tool cannot be both allowed and blocked', () => {
    expect(validateDraft({ ...draftOf(finance), allowed_ai_tools: ['Gemini'] }, false)[0]).toMatch(/both allowed and blocked: Gemini/);
  });

  it('the message is at most 280 characters', () => {
    expect(validateDraft({ ...draftOf(def), coach_message: 'x'.repeat(281) }, true)).toHaveLength(1);
  });

  it('the suggested alternative cannot be a blocked tool', () => {
    expect(validateDraft({ ...draftOf(def), approved_alternative: 'DeepSeek' }, true)[0]).toMatch(/\(DeepSeek\) is blocked/);
  });

  // Review 2026-11-18: these used to pass, because only the override's own fields were checked.
  const financePerson: PolicyRecord = { ...nikos, scope_id: 'someone-in-finance', scope_name: 'Finance person' };
  const inheritedFor = (p: PolicyRecord) => resolve(chainFor(p, all, () => 'Finance').slice(1));

  it("an override can't suggest a tool its department blocks", () => {
    const d = { ...draftOf(financePerson), approved_alternative: 'Gemini' };
    const errors = validateDraft(d, false, inheritedFor(financePerson));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/\(Gemini\) is blocked \(inherited from Finance\)/);
  });

  it("an override can't allow a tool its department blocks", () => {
    const d = { ...draftOf(financePerson), allowed_ai_tools: ['Gemini'] };
    expect(validateDraft(d, false, inheritedFor(financePerson))[0]).toMatch(/both allowed and blocked: Gemini\. Blocked \(inherited from Finance\)/);
  });

  it("an inherited suggestion that the override itself blocks is caught", () => {
    const d = { ...draftOf(financePerson), blocked_ai_tools: ['Microsoft Copilot'], approved_alternative: null };
    const errors = validateDraft(d, false, inheritedFor(financePerson));
    // Two problems: Copilot is also on the inherited allow list, and it's the inherited suggestion.
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/both allowed and blocked: Microsoft Copilot\. Allowed \(inherited from Everyone\)/);
    expect(errors[1]).toMatch(/\(Microsoft Copilot \(inherited from Everyone\)\) is blocked/);
  });

  it('an override that only inherits is fine', () => {
    const d = { ...draftOf(financePerson), allowed_ai_tools: null, blocked_ai_tools: null, approved_alternative: null };
    expect(validateDraft(d, false, inheritedFor(financePerson))).toEqual([]);
  });

  it('detects changes', () => {
    expect(sameDraft(draftOf(def), draftOf(def))).toBe(true);
    expect(sameDraft(draftOf(def), { ...draftOf(def), mode: 'block' })).toBe(false);
  });
});
