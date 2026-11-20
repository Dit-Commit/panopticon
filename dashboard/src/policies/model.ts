import {
  POLICY_FIELDS,
  type ConflictDiffItem,
  type DlpCategory,
  type EmployeeSummary,
  type FailMode,
  type FieldDiff,
  type FieldErrors,
  type FieldWarnings,
  type InheritanceLayer,
  type PolicyCreateRequest,
  type PolicyDraft,
  type PolicyField,
  type PolicyMode,
  type PolicyRecord,
  type PolicyScope,
  type PolicyUpdateRequest,
  type ResolvedField,
  type ResolvedPolicy,
  type ScopeSelection,
} from './types';

export const MCP_LIST_MAX = 200;
export const MCP_ENTRY_MAX = 253;
export const COACH_MESSAGE_MAX = 280;

export const OPTIONAL_ON_DEFAULT: readonly PolicyField[] = ['approved_alternative', 'allowed_mcp_servers'];

export const CORE_DLP_CATEGORIES: readonly DlpCategory[] = [
  'iban',
  'credit_card',
  'afm',
  'amka',
  'api_key',
  'email',
  'person_name',
  'phone',
  'source_code',
];

export const EXTENDED_DLP_CATEGORIES: readonly DlpCategory[] = ['address', 'codename', 'confidential_doc'];

export const ALL_DLP_CATEGORIES: readonly DlpCategory[] = [...CORE_DLP_CATEGORIES, ...EXTENDED_DLP_CATEGORIES];

export interface ModeMeta {
  value: PolicyMode;
  title: string;
  outcome: 'logged' | 'warned' | 'redacted' | 'blocked';
  oneLiner: string;
  verbPhrase: string;
}

export const MODE_META: readonly ModeMeta[] = [
  {
    value: 'monitor',
    title: 'Monitor',
    outcome: 'logged',
    oneLiner: 'Log detections silently; employees see no interruption.',
    verbPhrase: 'logged silently',
  },
  {
    value: 'warn',
    title: 'Warn',
    outcome: 'warned',
    oneLiner: 'Show a warning with guidance; employees can still proceed.',
    verbPhrase: 'warned',
  },
  {
    value: 'redact',
    title: 'Redact',
    outcome: 'redacted',
    oneLiner: 'Mask detected sensitive values automatically before sending.',
    verbPhrase: 'redacted before sending',
  },
  {
    value: 'block',
    title: 'Block',
    outcome: 'blocked',
    oneLiner: 'Stop the request immediately and display the coaching message.',
    verbPhrase: 'blocked',
  },
];

export const FAIL_MODE_META: readonly { value: FailMode; title: string; shortLabel: string; oneLiner: string }[] = [
  {
    value: 'closed',
    title: 'Fail closed (block)',
    shortLabel: 'Fail closed',
    oneLiner: 'Safer: block the send if a file is unreadable or scanning times out.',
  },
  {
    value: 'open',
    title: 'Fail open (allow & report)',
    shortLabel: 'Fail open',
    oneLiner: 'Fewer interruptions: allow the send and flag the sensor as degraded.',
  },
];

export interface CategoryMeta {
  id: DlpCategory;
  label: string;
  plural: string;
  group: 'financial' | 'identity' | 'secrets';
  help: string;
  badge?: string;
}

export const DLP_CATEGORY_META: Record<DlpCategory, CategoryMeta> = {
  iban: {
    id: 'iban',
    label: 'IBAN',
    plural: 'IBANs',
    group: 'financial',
    help: 'Bank account numbers validated with mod-97.',
  },
  credit_card: {
    id: 'credit_card',
    label: 'Card numbers',
    plural: 'card numbers',
    group: 'financial',
    help: 'Payment card numbers validated with Luhn.',
  },
  afm: {
    id: 'afm',
    label: 'AFM (Greek tax ID)',
    plural: 'AFM tax IDs',
    group: 'identity',
    help: '9-digit Greek tax identification numbers with check digit.',
  },
  amka: {
    id: 'amka',
    label: 'AMKA (Social security)',
    plural: 'AMKA numbers',
    group: 'identity',
    help: '11-digit Greek social security numbers.',
  },
  api_key: {
    id: 'api_key',
    label: 'API keys & tokens',
    plural: 'API keys',
    group: 'secrets',
    help: 'OpenAI, Anthropic, AWS, GitHub, and similar credentials.',
  },
  email: {
    id: 'email',
    label: 'Email addresses',
    plural: 'email addresses',
    group: 'identity',
    help: 'Work and personal email addresses (lower risk weight).',
  },
  person_name: {
    id: 'person_name',
    label: 'Person names',
    plural: 'person names',
    group: 'identity',
    help: 'Detected on desktop devices via Presidio.',
    badge: 'Desktop agent',
  },
  phone: {
    id: 'phone',
    label: 'Phone numbers',
    plural: 'phone numbers',
    group: 'identity',
    help: 'Greek and international phone numbers via Presidio.',
    badge: 'Desktop agent',
  },
  source_code: {
    id: 'source_code',
    label: 'Source code',
    plural: 'source code',
    group: 'secrets',
    help: 'Reserved category for proprietary code detection.',
    badge: 'Experimental',
  },
  address: {
    id: 'address',
    label: 'Street addresses',
    plural: 'street addresses',
    group: 'identity',
    help: 'Physical addresses detected on desktop devices.',
    badge: 'Desktop agent',
  },
  codename: {
    id: 'codename',
    label: 'Project codenames',
    plural: 'project codenames',
    group: 'secrets',
    help: 'Custom project and client keywords.',
    badge: 'Desktop agent',
  },
  confidential_doc: {
    id: 'confidential_doc',
    label: 'Confidential documents',
    plural: 'confidential documents',
    group: 'secrets',
    help: 'Fingerprinted internal documents.',
    badge: 'Desktop agent',
  },
};

export const CATEGORY_GROUPS: readonly { id: 'financial' | 'identity' | 'secrets'; title: string }[] = [
  { id: 'financial', title: 'Financial data' },
  { id: 'identity', title: 'Greek & personal identifiers' },
  { id: 'secrets', title: 'Credentials & code' },
];

export const FIELD_META: Record<
  PolicyField,
  {
    title: string;
    shortTitle: string;
    intent: 'enforcement' | 'access' | 'guidance' | 'resilience';
    description: string;
  }
> = {
  mode: {
    title: 'Enforcement mode',
    shortTitle: 'Mode',
    intent: 'enforcement',
    description: 'Action sensors take when sensitive data is detected in a prompt or upload.',
  },
  dlp_categories: {
    title: 'Data categories',
    shortTitle: 'Data categories',
    intent: 'enforcement',
    description: 'Types of sensitive information sensors scan for before traffic leaves the device.',
  },
  allowed_ai_tools: {
    title: 'Allowed AI tools',
    shortTitle: 'Allowed AI tools',
    intent: 'access',
    description: 'Tools permitted for normal work. Sensitive data sent to them is still scanned.',
  },
  blocked_ai_tools: {
    title: 'Blocked AI tools',
    shortTitle: 'Blocked AI tools',
    intent: 'access',
    description: 'Tools refused completely by sensors regardless of prompt content.',
  },
  allowed_mcp_servers: {
    title: 'Allowed MCP servers',
    shortTitle: 'MCP allow list',
    intent: 'access',
    description: 'Approved MCP server names, URL hosts, or package names. Unlisted servers add +20 risk.',
  },
  coach_message: {
    title: 'Coach message',
    shortTitle: 'Coach message',
    intent: 'guidance',
    description: 'Plain-text note shown to employees in the tray popup or browser banner.',
  },
  approved_alternative: {
    title: 'Approved alternative',
    shortTitle: 'Suggested tool',
    intent: 'guidance',
    description: 'Sanctioned AI tool recommended alongside the coaching message.',
  },
  fail_mode: {
    title: 'Fail mode',
    shortTitle: 'Fail mode',
    intent: 'resilience',
    description: 'Fallback behavior when scanning times out, errors, or encounters an unreadable payload.',
  },
};

// ---------------------------------------------------------------- helpers

export function normalizeMcpEntry(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Accent-insensitive, case-insensitive normalization for Greek & Latin search. */
export function normalizeSearch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

export function emptyDraft(): PolicyDraft {
  return {
    mode: null,
    fail_mode: null,
    dlp_categories: null,
    allowed_ai_tools: null,
    blocked_ai_tools: null,
    coach_message: null,
    approved_alternative: null,
    allowed_mcp_servers: null,
  };
}

export function draftFromPolicy(policy: PolicyRecord | null | undefined): PolicyDraft {
  if (!policy) return emptyDraft();
  return {
    mode: policy.mode ?? null,
    fail_mode: policy.fail_mode ?? null,
    dlp_categories: policy.dlp_categories ? [...policy.dlp_categories] : null,
    allowed_ai_tools: policy.allowed_ai_tools ? [...policy.allowed_ai_tools] : null,
    blocked_ai_tools: policy.blocked_ai_tools ? [...policy.blocked_ai_tools] : null,
    coach_message: policy.coach_message ?? null,
    approved_alternative: policy.approved_alternative ?? null,
    allowed_mcp_servers: policy.allowed_mcp_servers !== undefined && policy.allowed_mcp_servers !== null
      ? [...policy.allowed_mcp_servers]
      : null,
  };
}

export function countOverrides(policy: PolicyRecord | null | undefined): number {
  if (!policy || policy.scope === 'default') return 0;
  return POLICY_FIELDS.filter((f) => policy[f] !== null && policy[f] !== undefined).length;
}

export function countDraftOverrides(draft: PolicyDraft): number {
  return POLICY_FIELDS.filter((f) => draft[f] !== null && draft[f] !== undefined).length;
}

export function sameFieldValue<K extends PolicyField>(a: PolicyDraft[K], b: PolicyDraft[K]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
  }
  return false;
}

export function sameDraft(a: PolicyDraft, b: PolicyDraft): boolean {
  return POLICY_FIELDS.every((f) => sameFieldValue(a[f], b[f]));
}

export function defaultOverrideValue<K extends PolicyField>(
  field: K,
  parentValue: PolicyDraft[K],
  fallbackTool?: string | null,
): PolicyDraft[K] {
  if (parentValue !== null && parentValue !== undefined) {
    return (Array.isArray(parentValue) ? [...parentValue] : parentValue) as PolicyDraft[K];
  }
  switch (field) {
    case 'mode':
      return 'warn' as PolicyDraft[K];
    case 'fail_mode':
      return 'closed' as PolicyDraft[K];
    case 'dlp_categories':
    case 'allowed_ai_tools':
    case 'blocked_ai_tools':
    case 'allowed_mcp_servers':
      return [] as unknown as PolicyDraft[K];
    case 'coach_message':
      return '' as PolicyDraft[K];
    case 'approved_alternative':
      return (fallbackTool ?? null) as PolicyDraft[K];
  }
}

// ---------------------------------------------------------------- inheritance resolution (D6)

export function findPolicyForSelection(selection: ScopeSelection, policies: PolicyRecord[]): PolicyRecord | null {
  if (selection.kind === 'default') {
    return policies.find((p) => p.scope === 'default') ?? null;
  }
  if (selection.kind === 'department') {
    return policies.find((p) => p.scope === 'department' && p.scope_id === selection.department) ?? null;
  }
  return policies.find((p) => p.scope === 'employee' && p.scope_id === selection.employeeId) ?? null;
}

export function scopeDisplayName(
  selection: ScopeSelection,
  record: PolicyRecord | null,
  employees: EmployeeSummary[],
): string {
  if (selection.kind === 'default') return record?.scope_name || 'Everyone';
  if (selection.kind === 'department') return selection.department;
  const emp = employees.find((e) => e.id === selection.employeeId);
  return emp?.name ?? selection.employeeName ?? record?.scope_name ?? 'Employee';
}

export function departmentForSelection(selection: ScopeSelection, employees: EmployeeSummary[]): string | undefined {
  if (selection.kind === 'department') return selection.department;
  if (selection.kind === 'employee') {
    return employees.find((e) => e.id === selection.employeeId)?.department ?? selection.department;
  }
  return undefined;
}

/**
 * Returns the inheritance ladder from broadest → most specific:
 *   Default → [Department] → [Employee]
 */
export function buildInheritanceLayers(
  selection: ScopeSelection,
  policies: PolicyRecord[],
  employees: EmployeeSummary[],
): InheritanceLayer[] {
  const defaultRec = policies.find((p) => p.scope === 'default') ?? null;
  const layers: InheritanceLayer[] = [
    {
      scope: 'default',
      scopeId: null,
      label: defaultRec?.scope_name || 'Default',
      record: defaultRec,
      overrideCount: 0,
    },
  ];

  if (selection.kind === 'department') {
    const deptRec = policies.find((p) => p.scope === 'department' && p.scope_id === selection.department) ?? null;
    layers.push({
      scope: 'department',
      scopeId: selection.department,
      label: selection.department,
      record: deptRec,
      overrideCount: countOverrides(deptRec),
    });
  } else if (selection.kind === 'employee') {
    const deptName = departmentForSelection(selection, employees);
    if (deptName) {
      const deptRec = policies.find((p) => p.scope === 'department' && p.scope_id === deptName) ?? null;
      layers.push({
        scope: 'department',
        scopeId: deptName,
        label: deptName,
        record: deptRec,
        overrideCount: countOverrides(deptRec),
      });
    }
    const empRec = policies.find((p) => p.scope === 'employee' && p.scope_id === selection.employeeId) ?? null;
    layers.push({
      scope: 'employee',
      scopeId: selection.employeeId,
      label: scopeDisplayName(selection, empRec, employees),
      record: empRec,
      overrideCount: countOverrides(empRec),
    });
  }

  return layers;
}

interface ResolutionSource {
  scope: PolicyScope;
  name: string;
  draft: PolicyDraft;
}

/**
 * Resolves effective values field by field (contract decision D6).
 * `sources` must be ordered from MOST specific first to LEAST specific (Default) last.
 */
export function resolveFromSources(sources: ResolutionSource[]): ResolvedPolicy {
  const targetScope = sources[0]?.scope ?? 'default';
  const result = {} as Record<PolicyField, ResolvedField<unknown>>;

  for (const field of POLICY_FIELDS) {
    const winner = sources.find((src) => src.draft[field] !== null && src.draft[field] !== undefined);
    const fallback = sources[sources.length - 1];
    const resolvedScope = winner?.scope ?? fallback?.scope ?? 'default';
    const resolvedName = winner?.name ?? fallback?.name ?? 'Default';
    const isOverriddenHere =
      sources.length > 0 && sources[0].draft[field] !== null && sources[0].draft[field] !== undefined;

    result[field] = {
      value: winner ? winner.draft[field] : null,
      sourceScope: resolvedScope,
      sourceName: resolvedScope === 'default' ? 'Default' : resolvedName,
      inherited: targetScope !== 'default' && !isOverriddenHere,
    };
  }

  return result as unknown as ResolvedPolicy;
}

export function resolveSelectionPolicy(
  layers: InheritanceLayer[],
  activeDraft: PolicyDraft,
): { effective: ResolvedPolicy; inherited: ResolvedPolicy } {
  // layers is broadest -> most specific; reverse for precedence (most specific -> broadest)
  const parentLayers = layers.slice(0, -1);
  const currentLayer = layers[layers.length - 1];

  const parentSources: ResolutionSource[] = [...parentLayers]
    .reverse()
    .map((layer) => ({
      scope: layer.scope,
      name: layer.scope === 'default' ? 'Default' : layer.label,
      draft: draftFromPolicy(layer.record),
    }));

  const activeSource: ResolutionSource = {
    scope: currentLayer?.scope ?? 'default',
    name: currentLayer?.scope === 'default' ? 'Default' : (currentLayer?.label ?? 'Default'),
    draft: activeDraft,
  };

  const inherited = parentSources.length > 0 ? resolveFromSources(parentSources) : resolveFromSources([activeSource]);
  const effective = resolveFromSources([activeSource, ...parentSources]);

  return { effective, inherited };
}

// ---------------------------------------------------------------- plain-English summary

const listFmt = new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' });

export function formatCategoryLabel(cat: DlpCategory): string {
  return DLP_CATEGORY_META[cat]?.label ?? cat.replace(/_/g, ' ');
}

export function formatCategoryPlural(cat: DlpCategory): string {
  return DLP_CATEGORY_META[cat]?.plural ?? cat.replace(/_/g, ' ');
}

export function formatModeLabel(mode: PolicyMode | null | undefined): string {
  if (!mode) return 'Not set';
  return MODE_META.find((m) => m.value === mode)?.title ?? mode;
}

export function formatFailModeLabel(fm: FailMode | null | undefined): string {
  if (!fm) return 'Not set';
  return FAIL_MODE_META.find((f) => f.value === fm)?.title ?? fm;
}

export interface PlainEnglishSummary {
  headline: string;
  clauses: string[];
  fullSentence: string;
}

/**
 * Generates an executive, plain-English effective policy summary for the selected scope.
 * Example: "Engineering: sensitive data (IBANs, card numbers, AFM tax IDs, AMKA numbers, and API keys)
 * sent to AI tools is warned; Microsoft Copilot is allowed; DeepSeek is blocked; scan failures block sends."
 */
export function buildEffectiveSummary(
  effective: ResolvedPolicy,
  scopeName: string,
  isDefault: boolean,
): PlainEnglishSummary {
  const modeMeta = MODE_META.find((m) => m.value === effective.mode.value);
  const cats = effective.dlp_categories.value ?? [];
  const allowedTools = effective.allowed_ai_tools.value ?? [];
  const blockedTools = effective.blocked_ai_tools.value ?? [];
  const mcpServers = effective.allowed_mcp_servers.value;
  const failMode = effective.fail_mode.value;
  const alt = effective.approved_alternative.value;

  const subject = isDefault ? 'Everyone (Default)' : scopeName;
  const clauses: string[] = [];

  // 1. Sensitive data enforcement clause
  if (cats.length === 0) {
    clauses.push('no sensitive data categories are scanned (sensors only log AI tool usage)');
  } else {
    const catNames =
      cats.length <= 4
        ? listFmt.format(cats.map(formatCategoryPlural))
        : `${cats.slice(0, 3).map(formatCategoryPlural).join(', ')}, and ${cats.length - 3} more`;
    const targetPhrase = allowedTools.length > 0 && blockedTools.length === 0 ? 'AI tools' : 'unapproved AI tools';
    const actionPhrase = modeMeta?.verbPhrase ?? 'monitored';
    const altSuffix =
      alt && effective.mode.value && effective.mode.value !== 'monitor' ? ` (suggesting ${alt})` : '';
    clauses.push(`sensitive data (${catNames}) sent to ${targetPhrase} is ${actionPhrase}${altSuffix}`);
  }

  // 2. Blocked / allowed AI tools clause
  if (blockedTools.length > 0 && allowedTools.length > 0) {
    clauses.push(
      `${listFmt.format(blockedTools)} ${blockedTools.length === 1 ? 'is' : 'are'} blocked completely while ${listFmt.format(allowedTools)} ${allowedTools.length === 1 ? 'is' : 'are'} explicitly allowed`,
    );
  } else if (blockedTools.length > 0) {
    clauses.push(`${listFmt.format(blockedTools)} ${blockedTools.length === 1 ? 'is' : 'are'} blocked completely`);
  } else if (allowedTools.length > 0) {
    clauses.push(`${listFmt.format(allowedTools)} ${allowedTools.length === 1 ? 'is' : 'are'} explicitly allowed; no AI tools are blocked`);
  } else {
    clauses.push('no AI tools are blocked');
  }

  // 3. MCP allow list clause
  if (mcpServers !== null && mcpServers !== undefined) {
    if (mcpServers.length === 0) {
      clauses.push('all MCP servers are flagged (empty allow list)');
    } else if (mcpServers.length <= 3) {
      clauses.push(`only ${listFmt.format(mcpServers)} MCP ${mcpServers.length === 1 ? 'server is' : 'servers are'} allowed`);
    } else {
      clauses.push(`only ${mcpServers.length} approved MCP servers are allowed`);
    }
  } else {
    clauses.push('MCP servers have no allow-list restriction');
  }

  // 4. Fail mode clause
  if (failMode === 'open') {
    clauses.push('scan errors fail open (allow & report)');
  } else {
    clauses.push('scan errors fail closed (block)');
  }

  const headline = `${subject}: ${clauses[0]}.`;
  const fullSentence = `${subject}: ${clauses.join('; ')}.`;

  return { headline, clauses, fullSentence };
}

// ---------------------------------------------------------------- validation

export function validatePolicyDraft(
  draft: PolicyDraft,
  effective: ResolvedPolicy,
  isDefault: boolean,
): { errors: FieldErrors; warnings: FieldWarnings; errorCount: number } {
  const errors: FieldErrors = {};
  const warnings: FieldWarnings = {};

  const pushError = (field: PolicyField, message: string) => {
    errors[field] = [...(errors[field] ?? []), message];
  };

  if (isDefault) {
    for (const f of POLICY_FIELDS) {
      if (!OPTIONAL_ON_DEFAULT.includes(f) && (draft[f] === null || draft[f] === undefined)) {
        pushError(f, `Default policy requires a value for ${FIELD_META[f].shortTitle.toLowerCase()}.`);
      }
    }
  }

  // Tool overlap: check both direct draft AND effective resolved overlap
  const effAllowed = effective.allowed_ai_tools.value ?? [];
  const effBlocked = effective.blocked_ai_tools.value ?? [];
  const overlap = effAllowed.filter((t) => effBlocked.includes(t));
  if (overlap.length > 0) {
    const msg = `Cannot be both allowed and blocked: ${overlap.join(', ')}.`;
    if (draft.allowed_ai_tools !== null) pushError('allowed_ai_tools', msg);
    if (draft.blocked_ai_tools !== null) pushError('blocked_ai_tools', msg);
    if (draft.allowed_ai_tools === null && draft.blocked_ai_tools === null) {
      pushError('blocked_ai_tools', msg);
    }
  }

  // Approved alternative vs blocked tools
  const effAlt = effective.approved_alternative.value;
  if (effAlt && effBlocked.includes(effAlt)) {
    const msg = `${effAlt} is blocked, so it cannot be the suggested alternative.`;
    if (draft.approved_alternative !== null) {
      pushError('approved_alternative', msg);
    } else {
      pushError('blocked_ai_tools', msg);
    }
  }

  // Coach message length
  if (draft.coach_message !== null && draft.coach_message.length > COACH_MESSAGE_MAX) {
    pushError('coach_message', `Coach message must be at most ${COACH_MESSAGE_MAX} characters.`);
  }

  // MCP allow list
  if (draft.allowed_mcp_servers !== null) {
    const mcp = draft.allowed_mcp_servers;
    if (mcp.length > MCP_LIST_MAX) {
      pushError('allowed_mcp_servers', `At most ${MCP_LIST_MAX} MCP servers can be listed.`);
    }
    if (mcp.some((m) => !m || m.length > MCP_ENTRY_MAX)) {
      pushError('allowed_mcp_servers', `Each MCP entry must be 1–${MCP_ENTRY_MAX} characters.`);
    }
    if (new Set(mcp).size !== mcp.length) {
      pushError('allowed_mcp_servers', 'Duplicate entries are not allowed in the MCP allow list.');
    }
  }

  // Helpful non-blocking warnings
  if ((effective.dlp_categories.value ?? []).length === 0) {
    warnings.dlp_categories = 'No data categories are protected — sensors will only log AI tool visits.';
  }
  if (
    effective.mode.value &&
    effective.mode.value !== 'monitor' &&
    !(effective.coach_message.value ?? '').trim()
  ) {
    warnings.coach_message = `Employees will see an empty banner in ${formatModeLabel(effective.mode.value).toLowerCase()} mode.`;
  }
  if (effective.allowed_mcp_servers.value && effective.allowed_mcp_servers.value.length === 0) {
    warnings.allowed_mcp_servers = 'Empty allow list: every discovered MCP server will be flagged (+20 risk).';
  }

  const errorCount = Object.values(errors).reduce((sum, list) => sum + (list?.length ?? 0), 0);
  return { errors, warnings, errorCount };
}

// ---------------------------------------------------------------- formatting & diffs

export function formatFieldValueSummary(field: PolicyField, value: PolicyDraft[PolicyField]): string {
  switch (field) {
    case 'mode':
      return formatModeLabel(value as PolicyMode | null);
    case 'fail_mode':
      return formatFailModeLabel(value as FailMode | null);
    case 'dlp_categories': {
      const list = (value as DlpCategory[] | null) ?? [];
      return list.length === 0 ? 'None' : list.map(formatCategoryLabel).join(', ');
    }
    case 'allowed_ai_tools':
    case 'blocked_ai_tools': {
      const list = (value as string[] | null) ?? [];
      return list.length === 0 ? 'None' : list.join(', ');
    }
    case 'allowed_mcp_servers': {
      if (value === null) return 'No list (unrestricted)';
      const list = value as string[];
      return list.length === 0 ? 'Empty list (allow none)' : list.join(', ');
    }
    case 'coach_message': {
      const text = (value as string | null) ?? '';
      return text.trim() ? `“${text}”` : '(Empty message)';
    }
    case 'approved_alternative':
      return (value as string | null) || 'None';
  }
}

export function computeDraftDiff(
  beforeDraft: PolicyDraft,
  afterDraft: PolicyDraft,
  parentResolved: ResolvedPolicy,
  scopeName: string,
  isDefault: boolean,
): FieldDiff[] {
  const diffs: FieldDiff[] = [];

  for (const field of POLICY_FIELDS) {
    if (sameFieldValue(beforeDraft[field], afterDraft[field])) continue;

    const beforeInherited = !isDefault && beforeDraft[field] === null;
    const afterInherited = !isDefault && afterDraft[field] === null;
    const parentField = parentResolved[field];

    const beforeEffectiveVal = beforeInherited ? parentField.value : beforeDraft[field];
    const afterEffectiveVal = afterInherited ? parentField.value : afterDraft[field];

    const diff: FieldDiff = {
      field,
      label: FIELD_META[field].title,
      beforeInherited,
      afterInherited,
      beforeSource: beforeInherited ? `Inherited from ${parentField.sourceName}` : isDefault ? 'Default' : `Overridden in ${scopeName}`,
      afterSource: afterInherited ? `Reset to inherited (${parentField.sourceName})` : isDefault ? 'Default' : `Overridden in ${scopeName}`,
      beforeSummary: formatFieldValueSummary(field, beforeEffectiveVal),
      afterSummary: formatFieldValueSummary(field, afterEffectiveVal),
    };

    if (
      field === 'dlp_categories' ||
      field === 'allowed_ai_tools' ||
      field === 'blocked_ai_tools' ||
      field === 'allowed_mcp_servers'
    ) {
      const beforeArr = Array.isArray(beforeEffectiveVal) ? beforeEffectiveVal.map(String) : [];
      const afterArr = Array.isArray(afterEffectiveVal) ? afterEffectiveVal.map(String) : [];
      const added = afterArr.filter((item) => !beforeArr.includes(item));
      const removed = beforeArr.filter((item) => !afterArr.includes(item));
      if (field === 'dlp_categories') {
        diff.added = added.map((c) => formatCategoryLabel(c as DlpCategory));
        diff.removed = removed.map((c) => formatCategoryLabel(c as DlpCategory));
      } else {
        diff.added = added;
        diff.removed = removed;
      }
    }

    diffs.push(diff);
  }

  return diffs;
}

export function computeConflictDiff(
  serverRecord: PolicyRecord,
  localDraft: PolicyDraft,
  parentResolved: ResolvedPolicy,
  isDefault: boolean,
): ConflictDiffItem[] {
  const serverDraft = draftFromPolicy(serverRecord);
  const items: ConflictDiffItem[] = [];

  for (const field of POLICY_FIELDS) {
    if (sameFieldValue(serverDraft[field], localDraft[field])) continue;
    const serverInherited = !isDefault && serverDraft[field] === null;
    const localInherited = !isDefault && localDraft[field] === null;
    const parentVal = parentResolved[field].value;

    items.push({
      field,
      label: FIELD_META[field].title,
      serverValue: serverDraft[field],
      localValue: localDraft[field],
      serverInherited,
      localInherited,
      serverSummary: serverInherited
        ? `Inherited (${formatFieldValueSummary(field, parentVal)})`
        : formatFieldValueSummary(field, serverDraft[field]),
      localSummary: localInherited
        ? `Inherited (${formatFieldValueSummary(field, parentVal)})`
        : formatFieldValueSummary(field, localDraft[field]),
    });
  }

  return items;
}

export function mergeConflictDraft(
  serverDraft: PolicyDraft,
  localDraft: PolicyDraft,
  choices: Partial<Record<PolicyField, 'local' | 'server'>>,
): PolicyDraft {
  const merged: Record<string, unknown> = {};
  for (const field of POLICY_FIELDS) {
    const pick = choices[field] ?? 'local';
    const val = pick === 'server' ? serverDraft[field] : localDraft[field];
    merged[field] = Array.isArray(val) ? [...val] : val;
  }
  return merged as unknown as PolicyDraft;
}

// ---------------------------------------------------------------- API payloads

export function buildUpdatePayload(
  draft: PolicyDraft,
  expectedVersion: number,
  existingRecord?: PolicyRecord | null,
): PolicyUpdateRequest {
  const payload: PolicyUpdateRequest = {
    expected_version: expectedVersion,
    mode: draft.mode,
    fail_mode: draft.fail_mode,
    allowed_ai_tools: draft.allowed_ai_tools,
    blocked_ai_tools: draft.blocked_ai_tools,
    dlp_categories: draft.dlp_categories,
    coach_message: draft.coach_message,
    approved_alternative: draft.approved_alternative,
    allowed_mcp_servers: draft.allowed_mcp_servers,
  };
  // Preserve optional contract fields not edited here if present on the record.
  if (existingRecord && 'keywords' in existingRecord && existingRecord.keywords !== undefined) {
    payload.keywords = existingRecord.keywords;
  }
  if (existingRecord && 'tenants' in existingRecord && existingRecord.tenants !== undefined) {
    payload.tenants = existingRecord.tenants;
  }
  return payload;
}

export function buildCreatePayload(
  selection: Extract<ScopeSelection, { kind: 'department' | 'employee' }>,
  draft: PolicyDraft,
): PolicyCreateRequest {
  const payload: PolicyCreateRequest = {
    scope: selection.kind,
    scope_id: selection.kind === 'department' ? selection.department : selection.employeeId,
  };
  if (draft.mode !== null) payload.mode = draft.mode;
  if (draft.fail_mode !== null) payload.fail_mode = draft.fail_mode;
  if (draft.allowed_ai_tools !== null) payload.allowed_ai_tools = draft.allowed_ai_tools;
  if (draft.blocked_ai_tools !== null) payload.blocked_ai_tools = draft.blocked_ai_tools;
  if (draft.dlp_categories !== null) payload.dlp_categories = draft.dlp_categories;
  if (draft.coach_message !== null) payload.coach_message = draft.coach_message;
  if (draft.approved_alternative !== null) payload.approved_alternative = draft.approved_alternative;
  if (draft.allowed_mcp_servers !== null) payload.allowed_mcp_servers = draft.allowed_mcp_servers;
  return payload;
}
