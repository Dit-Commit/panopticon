/**
 * Every badge carries a text label and a shape/color cue, never color alone.
 * Text stays in ink tokens; the colored dot/icon carries the cue.
 */
import type { ActionTaken, EndpointStatus, SensorKind, Severity } from '../api/schema';
import { label } from '../lib/format';

const base =
  'inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-medium whitespace-nowrap text-ink';

const SEV_DOT: Record<Severity, string> = {
  low: 'bg-sev-low',
  medium: 'bg-sev-medium',
  high: 'bg-sev-high',
  critical: 'bg-sev-critical',
};
const SEV_BG: Record<Severity, string> = {
  low: 'bg-surface-2',
  medium: 'bg-sev-medium/12',
  high: 'bg-sev-high/15',
  critical: 'bg-sev-critical/15',
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  const strong = severity === 'critical' || severity === 'high';
  return (
    <span className={`${base} ${SEV_BG[severity]}`}>
      <span
        aria-hidden
        className={`${SEV_DOT[severity]} ${strong ? 'h-2.5 w-2.5 rotate-45 rounded-[2px]' : 'h-2 w-2 rounded-full'}`}
      />
      {label(severity)}
    </span>
  );
}

const ACTION_ICON: Record<ActionTaken, string> = {
  logged: '•',
  warned: '!',
  redacted: '✱',
  blocked: '⊘',
};
const ACTION_STYLE: Record<ActionTaken, string> = {
  logged: 'bg-surface-2 text-ink-2',
  warned: 'bg-sev-medium/12',
  redacted: 'bg-accent-soft',
  blocked: 'bg-sev-critical/15',
};

export function ActionBadge({ action }: { action: ActionTaken }) {
  return (
    <span className={`${base} ${ACTION_STYLE[action]}`}>
      <span aria-hidden className="font-bold leading-none">
        {ACTION_ICON[action]}
      </span>
      {label(action)}
    </span>
  );
}

// Filled dot = reporting, hollow dot = silent; the label says which.
const STATUS_STYLE: Record<EndpointStatus, { dot: string; bg: string }> = {
  online: { dot: 'bg-ok', bg: 'bg-ok/10' },
  degraded: { dot: 'bg-warn', bg: 'bg-warn/12' },
  offline: { dot: 'border-2 border-off bg-transparent', bg: 'bg-surface-2' },
};

export function StatusBadge({ status }: { status: EndpointStatus }) {
  const s = STATUS_STYLE[status];
  return (
    <span className={`${base} ${s.bg}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${s.dot}`} />
      {label(status)}
    </span>
  );
}

export function SourceBadge({ source }: { source: SensorKind }) {
  return <span className={`${base} bg-surface-2 text-ink-2`}>{label(source)}</span>;
}

export function SanctionedTag({ sanctioned }: { sanctioned: boolean | null | undefined }) {
  if (sanctioned === true)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-ink-2">
        <span aria-hidden className="text-ok">
          ✓
        </span>
        Sanctioned
      </span>
    );
  if (sanctioned === false)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-ink-2">
        <span aria-hidden className="text-sev-critical">
          ✕
        </span>
        Unsanctioned
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 text-xs text-ink-3">
      <span aria-hidden>?</span>
      Not in catalog
    </span>
  );
}
