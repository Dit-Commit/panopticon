import { useEffect, useState } from 'react';

const TZ = 'Europe/Athens';

const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const numberFmt = new Intl.NumberFormat('en-GB');
const compactFmt = new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 });

/** "16 Nov 2026, 11:58:02" in Athens time. */
export const formatDateTime = (isoString: string | null | undefined) =>
  isoString ? dateTimeFmt.format(new Date(isoString)) : '—';

/** "11:58" in Athens time. */
export const formatTime = (isoString: string) => timeFmt.format(new Date(isoString));

export const formatNumber = (n: number) => numberFmt.format(n);
export const formatCompact = (n: number) => (n < 10_000 ? numberFmt.format(n) : compactFmt.format(n));

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "just now", "42 s ago", "2 min ago", "3 h ago", "5 d ago". */
export function timeAgo(isoString: string | null | undefined, now = Date.now()) {
  if (!isoString) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(isoString)) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/** Re-render every `ms` so relative times stay current. */
export function useNow(ms = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export const employeeLabel = (name: string | null | undefined) => name || 'Unknown employee';

export const sanctionedLabel = (s: boolean | null | undefined) =>
  s === true ? 'Sanctioned' : s === false ? 'Unsanctioned' : 'Not in catalog';

const LABELS: Record<string, string> = {
  // event types
  ai_access: 'AI access',
  dlp_match: 'Sensitive data',
  upload: 'File upload',
  local_ai_exposed: 'Local AI exposed',
  agent_detected: 'AI agent detected',
  taint_flow: 'Taint flow',
  canary_touch: 'Canary touched',
  local_model: 'Local model',
  // dlp categories
  iban: 'IBAN',
  credit_card: 'Credit card',
  afm: 'AFM',
  amka: 'AMKA',
  api_key: 'API key',
  email: 'Email',
  source_code: 'Source code',
  // sensor kinds
  agent: 'Desktop agent',
  extension: 'Extension',
  demo: 'Demo agent',
  edr: 'EDR sensor',
  // os
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  chrome: 'Chrome',
  edge: 'Edge',
};

/** Human label for any enum value in the contract. */
export const label = (v: string) => LABELS[v] ?? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ');
