import { qs } from '../../api/client';
import type { AiTool, Alert, Employee, Endpoint, McpServer, PolicyRecord, StoredEvent } from '../../api/schema';
import { formatDateTime, formatNumber, label } from '../../lib/format';
import { dataCategories, dataName, eventRisk, eventTitle, incidents, incidentTitle, isSensitive, outcomeNames,
  resolveEventTool, statusNames, toolName, toolStatus } from '../model';
import { fixedValues, normalize, normalizeFacets, type Facets, type Field } from './filters';
import { mcpKey, mcpPath, sensorPath } from './selection';

export type Preview = [label: string, value: string];
export type SearchItem = {
  id: string;
  title: string;
  kind: 'Page' | 'Workspace' | 'Action' | 'Person' | 'Sensor' | 'AI tool' | 'MCP server' | 'Policy' | 'Incident';
  identifier?: string;
  /** Short second line shown under the title (see detail.ts). */
  detail?: string;
  subtitle?: string;
  description?: string;
  preview?: Preview[];
  path?: string;
  disabled?: boolean;
  facets?: Facets;
  keywords?: (string | null | undefined)[];
  members?: IncidentMember[];
};

type Sources = {
  people?: Employee[];
  sensors?: Endpoint[];
  tools?: AiTool[];
  servers?: McpServer[];
  policies?: PolicyRecord[];
  alerts: readonly (readonly Alert[] | undefined)[];
  events?: readonly StoredEvent[];
};

type IncidentMember = {
  event: StoredEvent;
  alert?: Alert;
  destination: string;
  facets: Facets;
};

const readable = formatNumber;
const date = (value: string | null) => value ? `${formatDateTime(value)} Athens` : '—';
const time = (value: string | null) => value ? Date.parse(value) : undefined;

export function catalogItems({ people, sensors, tools, servers, policies, alerts, events }: Sources): SearchItem[] {
  const byPerson = new Map(people?.map((person) => [person.id, person]));
  return [
    ...(people ?? []).map((person): SearchItem => ({
      id: `person:${person.id}`, kind: 'Person', title: person.name, identifier: person.id,
      path: `/employees/${encodeURIComponent(person.id)}`, subtitle: person.department,
      detail: `${person.department || 'No department'} · risk ${readable(person.risk_score)}`,
      keywords: [person.email, person.os_username, person.last_event_at],
      facets: { person: [person.name, person.id, person.email ?? '', person.os_username ?? ''], dept: [person.department], time: time(person.last_event_at) },
      preview: [['Department', person.department || '—'], ['Risk score', readable(person.risk_score)], ['Devices', readable(person.device_count)]],
    })),
    ...(sensors ?? []).map((sensor): SearchItem => {
      const owner = byPerson.get(sensor.employee_id ?? '');
      const name = sensor.employee_name || owner?.name || '';
      return {
        id: `sensor:${sensor.id}`, kind: 'Sensor', title: sensor.hostname, identifier: sensor.id,
        path: sensorPath(sensor.id), subtitle: label(sensor.kind),
        detail: `${sensor.hostname} · ${label(sensor.kind)} · ${label(sensor.status)}`,
        keywords: [name, owner?.department, sensor.os, sensor.os_version, sensor.status, sensor.last_seen],
        facets: { sensor: [sensor.kind], person: [name, owner?.email ?? '', owner?.os_username ?? '', sensor.employee_id ?? ''],
          dept: owner ? [owner.department] : [], time: time(sensor.last_seen) },
        preview: [['Owner', name || 'Unassigned'], ['Kind', label(sensor.kind)], ['OS', `${label(sensor.os)} ${sensor.os_version}`.trim()],
          ['Status', label(sensor.status)], ['Last seen', date(sensor.last_seen)]],
      };
    }),
    ...(tools ?? []).map((tool): SearchItem => ({
      id: `tool:${tool.name}`, kind: 'AI tool', title: tool.name, identifier: tool.domains[0],
      detail: `${toolStatus(tool)} · ${readable(tool.events_30d)} events in 30 d`,
      path: '/ai-tools' + qs({ filter: !tool.in_catalog && tool.events_30d > 0 ? 'review' : 'all', tool: tool.name }),
      keywords: [...tool.domains, toolStatus(tool), tool.risk_rating, String(tool.events_30d), String(tool.users_30d)],
      facets: { tool: [tool.name, ...tool.domains], time: time(tool.first_seen) },
      preview: [['Approval', toolStatus(tool)], ['Risk rating', label(tool.risk_rating)], ['Events over 30 days', readable(tool.events_30d)],
        ['People over 30 days', readable(tool.users_30d)]],
    })),
    ...(servers ?? []).map((server): SearchItem => ({
      id: `mcp:${mcpKey(server)}`, kind: 'MCP server', title: server.name, identifier: server.target || server.name,
      path: mcpPath(server), subtitle: server.client, keywords: [server.transport],
      facets: { time: time(server.last_seen) },
      preview: [['Client', server.client], ['Transport', server.transport], ['Target', server.target || '—'], ['Devices', readable(server.device_count)]],
    })),
    ...(policies ?? []).map((policy): SearchItem => {
      const mode = policy.mode ? label(policy.mode) : 'Inherited';
      const owner = policy.scope === 'employee' ? byPerson.get(policy.scope_id ?? '') : undefined;
      return {
        id: `policy:${policy.id}`, kind: 'Policy', title: `${policy.scope_name} policy`, identifier: policy.id,
        detail: `${label(policy.scope)} · ${mode} · v${readable(policy.version)}`,
        path: '/policies' + qs({ id: policy.id }), keywords: [policy.scope, policy.scope_name, policy.scope_id, mode],
        facets: {
          time: time(policy.updated_at), dept: [policy.scope === 'department' ? policy.scope_name : owner?.department ?? ''],
          person: policy.scope === 'employee' ? [policy.scope_name, policy.scope_id ?? '', owner?.email ?? '', owner?.os_username ?? ''] : [],
        },
        preview: [['Scope', `${label(policy.scope)} · ${policy.scope_name}`], ['Enforcement mode', mode], ['Version', readable(policy.version)]],
      };
    }),
    ...incidentItems(alerts, events ?? [], tools ?? [], byPerson),
  ];
}

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit',
});

function groupId(key: string) {
  // Keep metadata out of sessionStorage while preserving the ID when a group gains new detections.
  let hash = 0xcbf29ce484222325n;
  for (const char of key) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return `incident:${hash.toString(16)}`;
}

function compareMember(a: IncidentMember, b: IncidentMember) {
  return Number(!!b.alert) - Number(!!a.alert) || eventRisk(a.event, b.event) || a.event.event_id.localeCompare(b.event.event_id);
}

function compareAlert(a: Alert, b: Alert) {
  return (b.reviewed_at ?? b.created_at).localeCompare(a.reviewed_at ?? a.created_at)
    || a.id.localeCompare(b.id) || b.status.localeCompare(a.status);
}

function incidentItems(lists: Sources['alerts'], events: readonly StoredEvent[], tools: AiTool[], people: Map<string, Employee>) {
  const merged = new Map<string, { event: StoredEvent; alert?: Alert }>();
  for (const event of events) {
    if (isSensitive(event)) merged.set(event.event_id, { event });
  }
  for (const list of lists) {
    for (const alert of list ?? []) {
      const id = alert.event.event_id;
      const previous = merged.get(id)?.alert;
      if (!previous || compareAlert(alert, previous) < 0) merged.set(id, { alert, event: alert.event });
    }
  }

  const resolveTool = resolveEventTool(tools);
  const groups = new Map<string, { members: IncidentMember[]; repeated: boolean }>();
  const days = new Map<number, string>();
  for (const incident of incidents([...merged.values()])) {
    for (const { event, alert } of incident.entries) {
      const owner = people.get(event.employee_id ?? '');
      const categories = dataCategories(event).sort();
      const detected = toolName(event);
      const tool = resolveTool(event);
      const target = event.mcp?.target;
      const destination = target || tool?.name || event.ai_tool || event.domain || event.mcp?.client || '';
      const canonical = target || tool ? destination.toLowerCase()
        : [destination.toLowerCase(), event.domain?.toLowerCase()].filter(Boolean).join(' @ ');
      const occurred = Date.parse(event.occurred_at);
      const hour = Math.floor(occurred / 3_600_000);
      let day = days.get(hour);
      if (!day) {
        day = Number.isFinite(occurred) ? dayFormatter.format(occurred) : event.occurred_at;
        days.set(hour, day);
      }
      const person = event.employee_id || event.employee_name || event.hostname || event.agent_id;
      // Sentinel's generator grouping is deliberately broader. Partition it by person and destination
      // so a reused hostname or an ambiguous reported tool cannot merge different owners or targets.
      const key = JSON.stringify(incident.repeated
        ? ['generator', incident.key, person, canonical]
        : [day, event.employee_id || event.employee_name || event.agent_id, canonical, event.event_type, event.action_taken, categories]);
      const member: IncidentMember = {
        event, alert, destination, facets: {
          time: occurred,
          status: alert ? [alert.status] : [],
          outcome: [event.action_taken], sensor: [event.source],
          tool: [destination, event.domain ?? '', tool ? detected : event.ai_tool ?? '', ...(tool?.domains ?? [])],
          person: [event.employee_name ?? '', event.employee_id ?? '', owner?.name ?? '', owner?.email ?? '', owner?.os_username ?? ''],
          dept: [event.department || owner?.department || ''],
        },
      };
      const group = groups.get(key);
      if (group) group.members.push(member);
      else groups.set(key, { members: [member], repeated: incident.repeated });
    }
  }
  return [...groups].map(([key, { members, repeated }]): SearchItem => {
    members.sort(compareMember);
    const lead = members[0];
    const categories = [...new Set(members.flatMap(({ event }) => dataCategories(event)))].sort();
    const title = repeated && members.length > 1 ? incidentTitle({
      key, entries: members, lead, categories, last: '', first: '', repeated,
    }) : eventTitle(lead.destination ? { ...lead.event, ai_tool: lead.destination } : lead.event, categories);
    const who = lead.event.employee_name || lead.event.hostname;
    return {
      id: groupId(key), title, kind: 'Incident', subtitle: who,
      keywords: members.flatMap(memberKeywords),
      members,
    };
  });
}

function memberKeywords({ event, alert, destination, facets }: IncidentMember) {
  const categories = dataCategories(event);
  return [
    ...Object.values(facets).flatMap((value) => Array.isArray(value) ? value : []),
    ...categories, ...categories.map(dataName),
    event.event_id, alert?.id, event.hostname, destination, event.event_type.replaceAll('_', ' '),
    alert && statusNames[alert.status], outcomeNames[event.action_taken], event.severity,
  ];
}

export function incidentDetails(members: IncidentMember[]) {
  const { event, alert, destination } = members[0];
  const counts = { new: 0, reviewed: 0, dismissed: 0, event: 0 };
  let last = event.occurred_at;
  for (const member of members) {
    counts[member.alert?.status ?? 'event']++;
    if (member.event.occurred_at > last) last = member.event.occurred_at;
  }
  const statuses = [
    ...fixedValues.status.flatMap((status) => counts[status] ? [`${statusNames[status]} ${readable(counts[status])}`] : []),
    ...(counts.event ? [`Activity only ${readable(counts.event)}`] : []),
  ];
  return {
    path: '/alerts' + qs(alert ? { view: alert.status, id: alert.id } : { view: 'activity', event: event.event_id }),
    preview: [
      ['Person', event.employee_name || event.hostname || 'Unassigned device'], ['Destination', destination || 'Unknown'],
      ['Outcome', outcomeNames[event.action_taken]], ['Severity', label(event.severity)], ['Last detection', date(last)],
      ['Detections', readable(members.length)], ['Status', statuses.join(' · ')],
    ] satisfies Preview[],
  };
}

export type SearchText = { title: string; primaryWords: string[]; metadata: string; words: string[] };
export const metadataSeparator = '\u0000';
type IndexedItem = SearchText & {
  item: SearchItem;
  facets: Facets;
  members?: { entry: IncidentMember; facets: Facets; text: SearchText }[];
};

const words = (values: string[]) => [...new Set(values.flatMap((value) => value.split(/[^\p{L}\p{N}]+/u)).filter(Boolean))];
const unique = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => !!value).map(normalize))];

function prepareText(title: string, metadata: (string | null | undefined)[]): SearchText {
  const primary = normalize(title);
  const fields = unique(metadata);
  return {
    title: primary, primaryWords: words([primary]), words: words(fields),
    metadata: metadataSeparator + fields.join(metadataSeparator) + metadataSeparator,
  };
}

type FilterValue = { value: string; primary: boolean };

export function buildIndex(items: SearchItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const values: Record<Field, Map<string, FilterValue>> = {
    dept: new Map(), tool: new Map(), person: new Map(), status: new Map(), outcome: new Map(), sensor: new Map(),
  };
  for (const field of Object.keys(fixedValues) as (keyof typeof fixedValues)[]) {
    for (const value of fixedValues[field]) values[field].set(normalize(value), { value, primary: true });
  }
  const facetsOf = (facets: Facets = {}) => {
    for (const [name, choices] of Object.entries(facets)) {
      if (!Array.isArray(choices)) continue;
      const field = values[name as Field];
      const allowed = fixedValues[name as keyof typeof fixedValues] as readonly string[] | undefined;
      if (allowed) continue;
      choices.forEach((value, index) => {
        const key = normalize(value);
        if (key && (!field.has(key) || (index === 0 && !field.get(key)?.primary))) field.set(key, { value, primary: index === 0 });
      });
    }
    return normalizeFacets(facets);
  };
  const wordsByLength = new Map<number, Set<string>>();
  const indexText = (title: string, metadata: (string | null | undefined)[]) => {
    const text = prepareText(title, metadata);
    for (const word of [...text.primaryWords, ...text.words]) {
      if (word.length < 4) continue;
      let bucket = wordsByLength.get(word.length);
      if (!bucket) wordsByLength.set(word.length, bucket = new Set());
      bucket.add(word);
    }
    return text;
  };
  const entries = [...byId.values()].map((item): IndexedItem => {
    const text = indexText(item.title, [item.kind, item.identifier, item.subtitle, item.description, ...item.keywords ?? []]);
    return {
      ...text, item, facets: facetsOf(item.facets),
      members: item.members?.map((entry) => ({
        entry, facets: facetsOf(entry.facets), text: indexText(item.title, [item.kind, ...memberKeywords(entry)]),
      })),
    };
  });
  return { entries, byId, values, wordsByLength };
}

export type SearchIndex = ReturnType<typeof buildIndex>;
