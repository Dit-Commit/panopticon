/**
 * Every badge carries a text label and a shape/color cue, never color alone.
 * Text stays in ink tokens; the colored dot/icon carries the cue.
 */
import type { Account, ActionTaken, EndpointStatus, SensorKind, Severity } from '../api/schema';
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

/** The severity's shape cue: a diamond for high/critical, a dot otherwise. */
function SeverityMark({ severity }: { severity: Severity }) {
  const strong = severity === 'critical' || severity === 'high';
  return (
    <span
      aria-hidden
      className={`shrink-0 ${SEV_DOT[severity]} ${strong ? 'h-2.5 w-2.5 rotate-45 rounded-[2px]' : 'h-2 w-2 rounded-full'}`}
    />
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`${base} ${SEV_BG[severity]}`}>
      <SeverityMark severity={severity} />
      {label(severity)}
    </span>
  );
}

/** A severity filter chip: the whole pill is the button, pressed = filled with the severity's tint. */
export function SeverityToggle({ severity, pressed, onClick }: { severity: Severity; pressed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
        pressed
          ? `border-accent text-ink ${SEV_BG[severity]}`
          : 'border-line bg-surface text-ink-2 hover:border-ink-3 hover:bg-surface-2 hover:text-ink'
      }`}
    >
      <SeverityMark severity={severity} />
      {label(severity)}
      {pressed && (
        <span aria-hidden className="-mr-0.5 text-[10px] leading-none text-ink-2">
          ✕
        </span>
      )}
    </button>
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

// Which account the AI tool was used with. Icon + word, never colour alone.
const ACCOUNT_STYLE: Record<Account, { icon: string; cls: string; text: string; help: string }> = {
  corporate: { icon: '✓', cls: 'text-ok', text: 'Corporate', help: 'The company’s own workspace or tenant' },
  personal: { icon: '!', cls: 'text-sev-high', text: 'Personal', help: 'A private sign-in: the company has no say over the data' },
  anonymous: { icon: '⊘', cls: 'text-sev-critical', text: 'Anonymous', help: 'Not signed in at all' },
  unknown: { icon: '?', cls: 'text-ink-3', text: 'Unknown', help: 'The sensor couldn’t tell which account' },
};

export function AccountTag({ account }: { account: Account | null | undefined }) {
  if (!account) return <span className="text-xs text-ink-3" title="The sensor didn’t check the account">—</span>;
  const a = ACCOUNT_STYLE[account];
  return (
    <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-ink-2" title={a.help}>
      <span aria-hidden className={`font-bold ${a.cls}`}>
        {a.icon}
      </span>
      {a.text}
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
