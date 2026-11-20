/**
 * Contract-aligned types for the Policies page.
 * Mirrors contract/schemas/policy.schema.json, common.schema.json, and dashboard.schema.json.
 */

export type PolicyScope = 'default' | 'department' | 'employee';
export type PolicyMode = 'monitor' | 'warn' | 'redact' | 'block';
export type FailMode = 'open' | 'closed';

export type DlpCategory =
  | 'iban'
  | 'credit_card'
  | 'afm'
  | 'amka'
  | 'api_key'
  | 'email'
  | 'person_name'
  | 'phone'
  | 'source_code'
  | 'address'
  | 'codename'
  | 'confidential_doc';

export type TenantRule = {
  header: string;
  value: string;
};

export type TenantMap = Record<string, TenantRule>;

export interface PolicyRecord {
  id: string;
  scope: PolicyScope;
  scope_id: string | null;
  scope_name: string;
  version: number;
  updated_at: string;
  mode: PolicyMode | null;
  fail_mode: FailMode | null;
  allowed_ai_tools: string[] | null;
  blocked_ai_tools: string[] | null;
  dlp_categories: DlpCategory[] | null;
  coach_message: string | null;
  approved_alternative?: string | null;
  allowed_mcp_servers?: string[] | null;
  keywords?: string[] | null;
  tenants?: TenantMap | null;
}

export interface PolicyCreateRequest {
  scope: 'department' | 'employee';
  scope_id: string;
  mode?: PolicyMode | null;
  fail_mode?: FailMode | null;
  allowed_ai_tools?: string[] | null;
  blocked_ai_tools?: string[] | null;
  dlp_categories?: DlpCategory[] | null;
  coach_message?: string | null;
  approved_alternative?: string | null;
  allowed_mcp_servers?: string[] | null;
  keywords?: string[] | null;
  tenants?: TenantMap | null;
}

export interface PolicyUpdateRequest {
  expected_version: number;
  mode: PolicyMode | null;
  fail_mode: FailMode | null;
  allowed_ai_tools: string[] | null;
  blocked_ai_tools: string[] | null;
  dlp_categories: DlpCategory[] | null;
  coach_message: string | null;
  approved_alternative?: string | null;
  allowed_mcp_servers?: string[] | null;
  keywords?: string[] | null;
  tenants?: TenantMap | null;
}

export interface DepartmentSummary {
  name: string;
  employee_count: number;
}

export interface EmployeeSummary {
  id: string;
  name: string;
  email: string | null;
  department: string;
  os_username: string | null;
  risk_score: number;
  device_count: number;
  last_event_at: string | null;
}

export interface AiToolSummary {
  name: string;
  domains: string[];
  risk_rating: 'low' | 'medium' | 'high';
  sanctioned: boolean;
  first_seen: string | null;
  events_30d: number;
  users_30d: number;
  in_catalog: boolean;
}

export interface McpServerSummary {
  client: string;
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  target: string;
  employee_count: number;
  device_count: number;
  first_seen: string;
  last_seen: string;
}

export const POLICY_FIELDS = [
  'mode',
  'dlp_categories',
  'allowed_ai_tools',
  'blocked_ai_tools',
  'allowed_mcp_servers',
  'coach_message',
  'approved_alternative',
  'fail_mode',
] as const;

export type PolicyField = (typeof POLICY_FIELDS)[number];

export interface PolicyDraft {
  mode: PolicyMode | null;
  fail_mode: FailMode | null;
  dlp_categories: DlpCategory[] | null;
  allowed_ai_tools: string[] | null;
  blocked_ai_tools: string[] | null;
  coach_message: string | null;
  approved_alternative: string | null;
  allowed_mcp_servers: string[] | null;
}

export type ScopeSelection =
  | { kind: 'default' }
  | { kind: 'department'; department: string }
  | { kind: 'employee'; employeeId: string; employeeName?: string; department?: string };

export interface InheritanceLayer {
  scope: PolicyScope;
  scopeId: string | null;
  label: string;
  record: PolicyRecord | null;
  overrideCount: number;
}

export interface ResolvedField<T> {
  value: T;
  sourceScope: PolicyScope;
  sourceName: string;
  inherited: boolean;
}

export type ResolvedPolicy = {
  mode: ResolvedField<PolicyMode | null>;
  fail_mode: ResolvedField<FailMode | null>;
  dlp_categories: ResolvedField<DlpCategory[] | null>;
  allowed_ai_tools: ResolvedField<string[] | null>;
  blocked_ai_tools: ResolvedField<string[] | null>;
  coach_message: ResolvedField<string | null>;
  approved_alternative: ResolvedField<string | null>;
  allowed_mcp_servers: ResolvedField<string[] | null>;
};

export interface FieldDiff {
  field: PolicyField;
  label: string;
  beforeInherited: boolean;
  afterInherited: boolean;
  beforeSource: string;
  afterSource: string;
  beforeSummary: string;
  afterSummary: string;
  added?: string[];
  removed?: string[];
}

export interface ConflictDiffItem {
  field: PolicyField;
  label: string;
  serverValue: PolicyDraft[PolicyField];
  localValue: PolicyDraft[PolicyField];
  serverSummary: string;
  localSummary: string;
  serverInherited: boolean;
  localInherited: boolean;
}

export type FieldErrors = Partial<Record<PolicyField, string[]>>;
export type FieldWarnings = Partial<Record<PolicyField, string>>;
