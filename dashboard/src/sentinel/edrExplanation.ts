import { EDR_EVENT_TYPES, type EvidenceItem, type StoredEvent } from '../api/schema';

// edr/config/fusion.toml — threshold_bits.value
export const DEFAULT_FUSION_THRESHOLD_BITS = 10;
// edr/config/fusion.toml — half_life_s.value
export const DEFAULT_FUSION_HALF_LIFE_SECONDS = 600;
// edr/config/fusion.toml — counts.value
export const DEFAULT_FUSION_DETECTORS = ['agent_loop', 'taint', 'canary'] as const;
// edr/config/fusion.toml — weights.value.canary
export const DEFAULT_FUSION_CANARY_BITS = 4;
// edr/config/sensitive.toml — taint_bits
export const DEFAULT_TAINT_BITS = 8;
// edr/config/sensitive.toml — read_first_window_s
export const DEFAULT_TAINT_READ_FIRST_WINDOW_SECONDS = 120;
// edr/config/canaries.toml — canary_bits
export const DEFAULT_CANARY_BITS = 20;
// edr/config/fusion.toml — local_model_bits.value (unverified placeholder)
export const DEFAULT_LOCAL_MODEL_BITS = 10;

export const isEdrDetection = (event: StoredEvent) => event.source === 'edr' && EDR_EVENT_TYPES.includes(event.event_type);

export const edrDetectionTitles = {
  agent_detected: 'AI agent detected',
  taint_flow: 'Sensitive read and AI connection',
  canary_touch: 'Decoy file opened',
  local_model: 'Local model file detected',
};

export const detectorNames: Record<EvidenceItem['detector'], string> = {
  agent_loop: 'Repeated agent actions',
  lineage: 'Related processes',
  taint: 'Sensitive-file activity',
  canary: 'Decoy-file access',
  model_load: 'Model-file access',
};

const sensitiveLabels = new Set(['customer export', 'env file', 'ssh key', 'cloud credentials', 'kube config', 'private key']);
const decoyLabels = new Map([
  ['aws_credentials_backup', 'AWS credentials backup'],
  ['ssh_key_backup', 'SSH key backup'],
  ['vpn_passwords', 'VPN passwords'],
]);
const modelFormats = new Map([['gguf', 'GGUF'], ['safetensors', 'Safetensors']]);
const agentNames = new Map([['node:claude', 'Claude Code'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['node:codex', 'Codex']]);
const fileSuffix = /\.(?:csv|json|jsonl|toml|ya?ml|txt|log|env|ini|key|pem|db|pdf|gguf|safetensors)$/i;
const identityToken = /^(?:[a-z0-9][a-z0-9._+-]+:)?[a-z0-9][a-z0-9._+-]*$/i;
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function safeIdentity(value: unknown) {
  return typeof value === 'string' && value.length <= 64 && identityToken.test(value)
    && !value.includes('..') && !fileSuffix.test(value) ? value : undefined;
}

export function safeEdrName(value: unknown) {
  return typeof value === 'string' && value.length <= 64 && /^[\p{L}\p{N}][\p{L}\p{N} .’'+_()-]*$/u.test(value)
    && !value.includes('..') && !fileSuffix.test(value) ? value : undefined;
}

export function safeEdrHost(value: unknown) {
  return typeof value === 'string' && value.length <= 253 && value.split('.').every((part) => hostLabel.test(part))
    && !fileSuffix.test(value) ? value : undefined;
}

type TaintFlow = {
  source: string;
  actor: string;
  actorLabel: 'Reported reader' | 'Reported process' | 'Agent tree' | 'Process tree';
  endpoint: string;
};

function taintFlow(detail: string | undefined, process: string | undefined, endpoint: string): TaintFlow {
  const parts = detail?.split(' → ');
  const [label, attribution] = parts ?? [];
  const tree = attribution?.match(/^agent tree (.*) \(container-level\)$/);
  const reader = safeIdentity(attribution);
  // The last field of the wire detail can be clipped. The endpoint comes from event.domain.
  if (parts?.length === 3 && (tree || reader)) {
    const source = sensitiveLabels.has(label) ? label : 'Sensitive file';
    if (tree) return { source, actor: safeIdentity(tree[1]) ?? 'Process tree', actorLabel: 'Agent tree', endpoint };
    if (reader) return { source, actor: reader, actorLabel: 'Reported reader', endpoint };
  }
  if (process && !attribution?.startsWith('agent tree ')) {
    return { source: 'Sensitive file', actor: process, actorLabel: 'Reported process', endpoint };
  }
  return { source: 'Sensitive file', actor: 'Process tree', actorLabel: 'Process tree', endpoint };
}

const clueList = new Intl.ListFormat('en-GB', { type: 'conjunction' });

function describeDetection(event: StoredEvent) {
  if (!isEdrDetection(event)) return undefined;
  const evidence = Array.isArray(event.evidence) ? event.evidence : [];
  const process = safeIdentity(event.process);
  const lineage = Array.isArray(event.process_chain) ? Array.from(event.process_chain, safeIdentity) : [];
  const chain = lineage.some(Boolean) ? lineage : process ? [process] : [];
  const tool = safeEdrName(event.ai_tool);
  const domain = safeEdrHost(event.domain);
  const detailFor = (detector: EvidenceItem['detector']) => {
    const detail = evidence.find((item) => item?.detector === detector && typeof item.detail === 'string')?.detail;
    return typeof detail === 'string' ? detail : undefined;
  };

  let sentence: string;
  let flow: TaintFlow | undefined;
  switch (event.event_type) {
    case 'taint_flow': {
      const endpoint = domain ?? tool;
      flow = taintFlow(detailFor('taint'), process ?? chain.at(-1), endpoint ?? 'AI service');
      const chainIdentity = [...chain].reverse().find((name) => name && agentNames.has(name));
      const identity = agentNames.get(flow.actor) ?? (chainIdentity && agentNames.get(chainIdentity));
      const subject = identity ? `${identity}’s process tree` : 'The process tree';
      const file = flow.source === 'Sensitive file' ? 'a sensitive file' : `the ${flow.source}`;
      sentence = `${subject} read ${file} and had a connection to ${endpoint ?? 'an AI service'}.`;
      break;
    }
    case 'canary_touch': {
      const label = detailFor('canary')?.match(/^canary (.+?) opened (?:by |in (?:agent tree |container of ))/)?.[1];
      const decoy = label && decoyLabels.get(label);
      sentence = decoy ? `A decoy file labeled “${decoy}” was opened.` : 'A decoy file was opened.';
      break;
    }
    case 'local_model': {
      const detail = detailFor('model_load');
      const format = detail && modelFormats.get(detail);
      sentence = format ? `A ${format} model file was accessed on the device.` : 'A local model file was accessed.';
      break;
    }
    default: {
      const clues = new Set(evidence.filter(isReportedFinding).map(({ detector }) => detectorNames[detector].toLowerCase()));
      sentence = clues.size
        ? `The sensor detected an AI agent based on ${clueList.format([...clues])}.`
        : 'The sensor detected an AI agent.';
    }
  }
  return { sentence, chain, flow };
}

export const edrSentence = (event: StoredEvent) => describeDetection(event)?.sentence;

function isReportedFinding(item: EvidenceItem | null | undefined): item is EvidenceItem {
  return !!item && Object.hasOwn(detectorNames, item.detector) && Number.isFinite(item.bits);
}

type Segment = { from: number; to: number };

function stack(values: number[]) {
  let min = 0;
  let max = 0;
  const segments: Segment[] = [];
  for (const bits of values) {
    if (bits > 0) {
      segments.push({ from: max, to: max + bits });
      max += bits;
    } else if (bits < 0) {
      segments.push({ from: min + bits, to: min });
      min += bits;
    }
  }
  return { min, max, segments };
}

export function explainEdrEvent(event: StoredEvent) {
  const description = describeDetection(event);
  if (!description) return undefined;

  const evidence = Array.isArray(event.evidence) ? event.evidence : [];
  const groups = new Map<EvidenceItem['detector'], number[]>();
  let sum = 0;
  for (const item of evidence) {
    if (!isReportedFinding(item)) continue;
    sum += item.bits;
    const values = groups.get(item.detector);
    if (values) values.push(item.bits);
    else groups.set(item.detector, [item.bits]);
  }
  const rows = Array.from(groups, ([detector, values]) => ({
    label: detectorNames[detector],
    values,
    bits: values.reduce((total, bits) => total + bits, 0),
    ...stack(values),
  }));

  const fused = event.event_type === 'agent_detected';
  const threshold = fused ? DEFAULT_FUSION_THRESHOLD_BITS : undefined;
  // Each detector is contiguous on each side of zero. The total label is the signed sum.
  const detectorSides = rows.flatMap(({ min, max }) => [min, max]);
  const total = fused && rows.length ? { bits: sum, ...stack(detectorSides) } : undefined;
  const min = total?.min ?? Math.min(0, ...rows.map((row) => row.min));
  const max = Math.max(threshold ?? 0, total?.max ?? 0, ...rows.map((row) => row.max));
  return {
    ...description,
    eventType: event.event_type,
    rows,
    total,
    threshold,
    axis: { min, max },
    capped: fused && evidence.length === 8,
  };
}

export type EdrExplanationModel = NonNullable<ReturnType<typeof explainEdrEvent>>;
