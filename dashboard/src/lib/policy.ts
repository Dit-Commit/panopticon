/**
 * Policy inheritance, the same way the server resolves it (contract decision D6):
 * most specific scope wins, field by field; null in an override means "inherit".
 *   employee override → department override → default ("Everyone")
 * Used by the Policies page ("what actually applies") and by the mock backend.
 */
import type { DlpCategory, PolicyRecord } from '../api/schema';

export const POLICY_FIELDS = [
  'mode',
  'fail_mode',
  'dlp_categories',
  'allowed_ai_tools',
  'blocked_ai_tools',
  'coach_message',
  'approved_alternative',
  'allowed_mcp_servers',
] as const;
/** Fields the default policy may leave empty: no suggested tool, and no MCP allow list. */
const OPTIONAL_ON_DEFAULT: readonly PolicyField[] = ['approved_alternative', 'allowed_mcp_servers'];
export const MCP_LIST_MAX = 200;
export const MCP_ENTRY_MAX = 253;
export type PolicyField = (typeof POLICY_FIELDS)[number];

/** The editable part of a policy record. */
export type PolicyDraft = Pick<PolicyRecord, PolicyField>;

export const DLP_CATEGORIES: DlpCategory[] = ['iban', 'credit_card', 'afm', 'amka', 'api_key', 'email', 'person_name', 'phone', 'source_code'];

export function draftOf(p: PolicyRecord): PolicyDraft {
  return {
    mode: p.mode ?? null,
    fail_mode: p.fail_mode ?? null,
    dlp_categories: p.dlp_categories ?? null,
    allowed_ai_tools: p.allowed_ai_tools ?? null,
    blocked_ai_tools: p.blocked_ai_tools ?? null,
    coach_message: p.coach_message ?? null,
    approved_alternative: p.approved_alternative ?? null,
    allowed_mcp_servers: p.allowed_mcp_servers ?? null,
  };
}

/** An allow-list entry as the sensors compare it: trimmed, lower case. */
export const normalizeMcpEntry = (s: string) => s.trim().toLowerCase();

/** The records that feed a scope, most specific first, ending with the default. */
export function chainFor(
  target: PolicyRecord,
  all: PolicyRecord[],
  departmentOf: (employeeId: string) => string | undefined,
): PolicyRecord[] {
  const def = all.find((p) => p.scope === 'default');
  const dept = (name: string | undefined) =>
    name ? all.find((p) => p.scope === 'department' && p.scope_id === name) : undefined;
  if (target.scope === 'default') return [target];
  if (target.scope === 'department') return [target, def].filter(Boolean) as PolicyRecord[];
  return [target, dept(departmentOf(target.scope_id ?? '')), def].filter(Boolean) as PolicyRecord[];
}

export type Resolved = { [K in PolicyField]: { value: NonNullable<PolicyDraft[K]> | null; from: string } };

/** Field by field: the first record in the chain with a non-null value wins. */
export function resolve(chain: Pick<PolicyRecord, PolicyField | 'scope_name'>[]): Resolved {
  const out = {} as Record<PolicyField, { value: unknown; from: string }>;
  for (const f of POLICY_FIELDS) {
    const hit = chain.find((p) => p[f] !== null && p[f] !== undefined);
    out[f] = { value: hit ? hit[f] : null, from: hit?.scope_name ?? '' };
  }
  return out as Resolved;
}

/** Problems that would make the server reject the save, or make the policy contradict itself. */
export function validateDraft(d: PolicyDraft, isDefault: boolean): string[] {
  const errors: string[] = [];
  if (isDefault) {
    for (const f of POLICY_FIELDS) {
      if (!OPTIONAL_ON_DEFAULT.includes(f) && d[f] === null) errors.push(`The default policy needs a value for every setting (${f}).`);
    }
  }
  const mcp = d.allowed_mcp_servers ?? [];
  if (mcp.length > MCP_LIST_MAX) errors.push(`The MCP allow list can hold at most ${MCP_LIST_MAX} entries.`);
  if (mcp.some((m) => !m || m.length > MCP_ENTRY_MAX)) errors.push(`MCP allow list entries must be 1–${MCP_ENTRY_MAX} characters.`);
  if (new Set(mcp).size !== mcp.length) errors.push('The MCP allow list has the same entry twice.');
  const both = (d.allowed_ai_tools ?? []).filter((t) => (d.blocked_ai_tools ?? []).includes(t));
  if (both.length) errors.push(`A tool can't be both allowed and blocked: ${both.join(', ')}.`);
  if ((d.coach_message ?? '').length > 280) errors.push('The message can be at most 280 characters.');
  if (d.approved_alternative && (d.blocked_ai_tools ?? []).includes(d.approved_alternative))
    errors.push(`The suggested alternative (${d.approved_alternative}) is also blocked.`);
  return errors;
}

export const sameDraft = (a: PolicyDraft, b: PolicyDraft) =>
  POLICY_FIELDS.every((f) => JSON.stringify(a[f]) === JSON.stringify(b[f]));
