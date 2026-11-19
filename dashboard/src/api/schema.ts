/** Friendly names over the generated contract types (src/api/types.ts, never edit that file). */
import type { components } from './types';

type S = components['schemas'];

export type StoredEvent = S['stored_event'];
export type EventPage = S['event_page'];
export type Overview = S['overview'];
export type Alert = S['alert'];
export type AlertList = S['alert_list'];
export type AlertUpdate = S['alert_update_request'];
export type Endpoint = S['endpoint'];
export type Employee = S['employee'];
export type EmployeeDetail = S['employee_detail'];
export type AiTool = S['ai_tool'];
export type AiToolUpdate = S['ai_tool_update_request'];
export type RiskRating = S['risk_rating'];
export type DataRegion = S['data_region'];
export type RatingReason = S['rating_reason'];
export type McpServer = S['mcp_server'];
export type Account = S['account'];
export type McpInfo = NonNullable<StoredEvent['mcp']>;
export type PolicyRecord = S['record'];
export type PolicyCreate = S['create_request'];
export type PolicyUpdate = S['update_request'];
export type EffectivePolicy = S['effective'];
export type PolicyMode = S['policy_mode'];
export type FailMode = S['fail_mode'];
export type Timeseries = S['timeseries'];
export type Breakdown = S['breakdown'];
export type DepartmentList = S['department_list'];

export type Severity = S['severity'];
export type ActionTaken = S['action_taken'];
export type EventType = S['event_type'];
export type SensorKind = S['sensor_kind'];
export type DlpCategory = S['dlp_category'];
export type AlertStatus = S['alert_status'];
export type EvidenceItem = S['evidence_item'];
export type EndpointStatus = Endpoint['status'];

export const SEVERITIES: Severity[] = ['low', 'medium', 'high', 'critical'];
export const SENSOR_KINDS: SensorKind[] = ['agent', 'extension', 'demo', 'edr'];
export const ACCOUNTS: Account[] = ['corporate', 'personal', 'anonymous', 'unknown'];
export const ENDPOINT_STATUSES: EndpointStatus[] = ['online', 'degraded', 'offline'];
export const EDR_EVENT_TYPES: EventType[] = ['agent_detected', 'taint_flow', 'canary_touch', 'local_model'];

// Dashboard login (D4): off by default; GET /api/session says which.
export type Session = S['session'];
export type LoginRequest = S['login_request'];
export type EmployeeReveal = S['employee_reveal'];
export type DashboardRole = NonNullable<Session['role']>;

/**
 * PROPOSAL, not in the contract yet (docs/proposals/demo-data-switch.md): GET /api/demo and
 * POST /api/demo/stop. Written by hand until the server team adds them to contract/; then this
 * becomes S['demo_status'] like the rest. A server without them answers 404, and the dashboard
 * falls back to the manual steps.
 */
export type DemoStatus = {
  /** Demo data is on: seeded laptops kept alive, demo traffic running. */
  active: boolean;
  /** Seeded laptops still in the database. */
  seeded_sensors: number;
  /** Sensors of kind "demo" (the agent-headless container). */
  demo_sensors: number;
};
