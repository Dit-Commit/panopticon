import type { ActionTaken, AiTool, Alert, StoredEvent } from '../api/schema';
import { athensStartOfDay, formatDay, formatTime, toIso } from '../lib/format';

export const outcomes = ['blocked', 'redacted', 'warned', 'logged'] as const;
export const outcomeNames: Record<ActionTaken, string> = {
  blocked: 'Blocked', redacted: 'Redacted', warned: 'Warned', logged: 'Logged',
};
export const wasStopped = (event: StoredEvent) => event.action_taken === 'blocked' || event.action_taken === 'redacted';
export const emptyOutcomes = (): Record<ActionTaken, number> => ({ blocked: 0, redacted: 0, warned: 0, logged: 0 });
export const weekStart = () => toIso(athensStartOfDay(Date.now(), -6));

const findings: Record<StoredEvent['event_type'], string> = {
  dlp_match: 'Sensitive data in a message', ai_access: 'AI tool used', upload: 'File upload',
  local_ai_exposed: 'Local AI reachable over the network', agent_detected: 'Terminal AI agent activity',
  taint_flow: 'Terminal agent contacted AI after reading a file', canary_touch: 'Decoy file opened',
  local_model: 'Local AI model activity', mcp_server: 'AI connection found in settings',
  sensor_silent: 'Device monitoring interrupted',
};

const names: Record<string, string> = {
  iban: 'bank account numbers', afm: 'Greek tax IDs', amka: 'Greek social security IDs',
  api_key: 'access keys', credit_card: 'card numbers', email: 'email addresses',
  confidential_doc: 'confidential documents', person_name: 'names', phone: 'phone numbers',
  source_code: 'source code', sensitive_file: 'sensitive files', decoy_file: 'decoy files',
};

const sentenceDataName = (category: string) => names[category] ?? category.replace(/_/g, ' ');
export const unknownTool = 'Tool not identified';
export const toolName = (event: StoredEvent) => event.ai_tool || event.mcp?.client || unknownTool;
export const personName = (event: StoredEvent) => event.employee_name || 'Unassigned device';
// Repeated high-volume traffic from the generator/scripted sensors groups into one incident per Athens day.
const demoWord = /(^|[^a-z])demo([^a-z]|$)/i;
const isGeneratorTraffic = (event: StoredEvent) => event.source === 'demo' || event.department?.toLowerCase() === 'demo'
  || demoWord.test(event.hostname ?? '') || /^demo\b/i.test(event.employee_name ?? '');
const rank = { critical: 3, high: 2, medium: 1, low: 0 };

export function findTool(catalog: AiTool[], reported: string, domain?: string | null) {
  return catalog.find((tool) => tool.name === reported) ?? (domain ?
    catalog.find((tool) => tool.in_catalog && tool.domains.some((host) => domain === host || domain.endsWith(`.${host}`))) :
    undefined);
}

export function toolStatus(tool?: AiTool) {
  return !tool?.in_catalog ? 'Unlisted tool' : tool.sanctioned ? 'Approved' : 'Unapproved';
}

export function resolveEventTool(catalog: AiTool[]) {
  const cache = new Map<string, AiTool | undefined>();
  return (event: StoredEvent) => {
    const name = toolName(event);
    const key = `${name}\n${event.domain ?? ''}`;
    if (!cache.has(key)) cache.set(key, findTool(catalog, name, event.domain));
    return cache.get(key);
  };
}

export function dataCategories(event: StoredEvent): string[] {
  const categories: string[] = (event.dlp_matches ?? []).map((match) => match.category);
  if (event.event_type === 'taint_flow' || event.evidence?.some((item) => item.detector === 'taint')) categories.push('sensitive_file');
  if (event.event_type === 'canary_touch' || event.evidence?.some((item) => item.detector === 'canary')) categories.push('decoy_file');
  return Array.from(new Set(categories));
}

export function dataName(category: string) {
  const name = sentenceDataName(category);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function isSensitive(event: StoredEvent) {
  return event.event_type === 'dlp_match' || !!event.dlp_matches?.length
    || event.event_type === 'taint_flow' || event.event_type === 'canary_touch'
    || !!event.evidence?.some(({ detector }) => detector === 'canary' || detector === 'taint');
}

export function eventTitle(event: StoredEvent, categories = dataCategories(event)) {
  if (event.event_type !== 'dlp_match' || !categories.length) return findings[event.event_type];
  const others = categories.length - 1;
  return `${dataName(categories[0])}${others ? ` and ${others} other data ${others === 1 ? 'type' : 'types'}` : ''} → ${toolName(event)}`;
}

const categoryList = new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' });

export function eventSentence(event: StoredEvent) {
  const { event_type, evidence, employee_name, hostname, action_taken } = event;
  const who = employee_name || hostname || 'a monitored device';
  const destination = event.ai_tool || 'an AI service';
  const data = categoryList.format(dataCategories(event).map(sentenceDataName));
  const action = {
    blocked: 'Sentinel stopped it.',
    warned: 'Sentinel showed a warning. Delivery is unconfirmed.',
    redacted: 'Sentinel masked the sensitive values before sending.',
    logged: 'Sentinel logged it.',
  }[action_taken];
  const sensitive = evidence?.find((item) => item.detector === 'taint')?.detail.split(' → ')[0];
  const file = sensitive === 'customer export' ? 'the customer export' : 'a sensitive file';
  const agent = `A terminal AI agent on ${who}`;
  const description: Record<StoredEvent['event_type'], string> = {
    dlp_match: `${who} tried to share ${data || 'sensitive information'} with ${destination}.`,
    ai_access: `${who} tried to access ${destination}.`,
    upload: `${who} tried to upload a file${data ? ` containing ${data}` : ''} to ${destination}.`,
    taint_flow: `${agent} read ${file} and then contacted ${destination}.`,
    agent_detected: sensitive ? `${agent} read ${file} and then contacted ${destination}.` : `${agent} showed signs of running tasks on its own.`,
    canary_touch: `A process on ${who} opened a decoy file used to detect suspicious access.`,
    local_model: `A process on ${who} showed signs of running an AI model on the device.`,
    local_ai_exposed: `An AI service running on ${who} was reachable by other devices on the network.`,
    mcp_server: `${event.mcp?.client || 'An AI app'} on ${who} was configured to connect to an external tool or data source.`,
    sensor_silent: `Part of Sentinel stopped reporting on ${who} while the device was still online.`,
  };
  return `${description[event_type]} ${action}`;
}

export type Entry = { event: StoredEvent; alert?: Alert };
export type Incident = {
  key: string; entries: Entry[]; lead: Entry; first: string; last: string;
  repeated: boolean; categories: string[];
};

export function eventRisk(a: StoredEvent, b: StoredEvent) {
  return rank[b.severity] - rank[a.severity] || b.risk_score - a.risk_score || b.occurred_at.localeCompare(a.occurred_at) || b.seq - a.seq;
}

const athensDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dayByUtcHour = new Map<string, string>();

function repeatKey(event: StoredEvent) {
  if (!event.ai_tool || !isGeneratorTraffic(event)) return null;
  // One generator on one device with one outcome is an incident for each Athens day.
  // Athens offsets are whole hours, so a UTC hour belongs to a single Athens calendar date.
  const hour = event.occurred_at.slice(0, 13);
  let day = dayByUtcHour.get(hour);
  if (!day) {
    day = athensDate.format(Date.parse(event.occurred_at));
    if (dayByUtcHour.size >= 1000) dayByUtcHour.clear();
    dayByUtcHour.set(hour, day);
  }
  return JSON.stringify([event.hostname || event.agent_id, event.ai_tool, event.action_taken, day]);
}

export function since(time: string, today = toIso(athensStartOfDay())) {
  return time >= today ? `since ${formatTime(time)} today` : `since ${formatDay(time)} at ${formatTime(time)}`;
}

export function incidents(entries: Entry[]): Incident[] {
  const grouped = new Map<string, Incident>();
  for (const entry of entries) {
    const { event } = entry;
    const repeat = repeatKey(event);
    const key = repeat ?? event.event_id;
    const group = grouped.get(key);
    if (!group) {
      grouped.set(key, {
        key, entries: [entry], lead: entry, first: event.occurred_at, last: event.occurred_at,
        repeated: repeat !== null, categories: dataCategories(event),
      });
      continue;
    }
    group.entries.push(entry);
    if (eventRisk(event, group.lead.event) < 0) group.lead = entry;
    if (event.occurred_at < group.first) group.first = event.occurred_at;
    if (event.occurred_at > group.last) group.last = event.occurred_at;
    for (const category of dataCategories(event)) if (!group.categories.includes(category)) group.categories.push(category);
  }
  return [...grouped.values()];
}

export function sortIncidents(a: Incident, b: Incident, recent = false) {
  return recent ? b.last.localeCompare(a.last) : Number(a.repeated) - Number(b.repeated) || eventRisk(a.lead.event, b.lead.event);
}

export function incidentTitle(incident: Incident) {
  const { event } = incident.lead;
  if (incident.entries.length > 1) {
    const target = event.ai_tool ? ` → ${toolName(event)}` : '';
    if (event.action_taken === 'blocked') return `Repeated sends stopped${target}`;
    if (event.source === 'edr') return `Repeated terminal activity${target}`;
    return `Repeated automated activity${target}`;
  }
  return eventTitle(event, incident.categories);
}

export function dataGroup(incident: Incident) {
  const groups = new Set(incident.categories.map((category) => {
    if (['iban', 'credit_card'].includes(category)) return 'Financial data';
    if (['afm', 'amka', 'email', 'phone', 'person_name'].includes(category)) return 'Personal data';
    if (category === 'api_key') return 'Access keys';
    if (category === 'decoy_file') return 'Decoy files';
    return 'Sensitive files';
  }));
  if (groups.size > 1) return 'Multiple data types';
  return [...groups][0] ?? 'No sensitive data found';
}

export const statusNames = { new: 'Open', reviewed: 'Resolved', dismissed: 'Dismissed' } as const;

export const agentEventTypes: StoredEvent['event_type'][] = ['agent_detected', 'taint_flow', 'canary_touch', 'local_model'];
export const isAgentEvent = (event: StoredEvent) => event.source === 'edr' && agentEventTypes.includes(event.event_type);

const acronyms = new Set(['vpn', 'api', 'ssh', 'aws', 'gcp', 'hr', 'crm', 'id', 'ids', 'pdf']);
// Sensor labels are short names such as "customer export" or "vpn_passwords". Anything that looks like a path stays private.
function plainLabel(raw?: string) {
  const text = raw?.trim().replace(/_/g, ' ');
  if (!text || /[/\\:()]/.test(text) || text.length > 40) return undefined;
  return text.split(/\s+/).map((word) => acronyms.has(word.toLowerCase()) ? word.toUpperCase() : word).join(' ');
}

/** One plain sentence about what a terminal AI agent did, from the EDR's event type, evidence and tool. */
export function agentSentence(event: StoredEvent) {
  const who = event.employee_name || event.hostname || 'a monitored machine';
  const tool = event.ai_tool || 'an AI service';
  const taint = event.evidence?.find((item) => item.detector === 'taint');
  const canary = event.evidence?.find((item) => item.detector === 'canary');
  const file = plainLabel(taint?.detail.split(' → ')[0]);
  const decoy = plainLabel(canary?.detail.match(/^canary (\S+)/)?.[1]);
  const read = file ? `read the ${file.toLowerCase()}` : 'read a sensitive file';
  const opened = `opened a decoy file${decoy ? ` (${decoy})` : ''}`;
  if (event.event_type === 'local_model') return `A program on ${who} loaded an AI model on the machine itself.`;
  if (event.event_type === 'canary_touch') return `A terminal agent on ${who} ${opened} planted to catch snooping.`;
  if (event.event_type === 'taint_flow' || taint) {
    return `A terminal agent on ${who} ${read}, then contacted ${tool}${event.event_type === 'agent_detected' && canary ? `, and ${opened}` : ''}.`;
  }
  if (canary) return `A terminal agent on ${who} ${opened} planted to catch snooping.`;
  return `A terminal agent on ${who} worked on its own, asking ${tool} and acting on the answers.`;
}
