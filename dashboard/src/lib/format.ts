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

/** "16 Nov 2026, 11:58:02" in Athens time. */
export const formatDateTime = (isoString: string | null | undefined) =>
  isoString ? dateTimeFmt.format(new Date(isoString)) : '—';

/** "11:58" in Athens time. */
export const formatTime = (isoString: string) => timeFmt.format(new Date(isoString));
const weekdayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' });
const athensWeekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const athensWeekday = (isoString: string) => athensWeekdays.indexOf(weekdayFmt.format(new Date(isoString)));

export const formatNumber = (n: number) => numberFmt.format(n);
/** 1,284 / 12.9K / 4.2M / 1.5B. Own suffixes: Intl's compact notation gives "k" or "K" depending on the ICU build. */
export function formatCompact(n: number) {
  const one = (x: number) => Math.round(x * 10) / 10;
  if (n < 10_000) return numberFmt.format(n);
  // Round first, then pick the suffix: 999,960 rounds to 1000K, which is 1M (same one tier up).
  const thousands = one(n / 1_000);
  if (thousands < 1_000) return `${thousands}K`;
  const millions = one(n / 1_000_000);
  if (millions < 1_000) return `${millions}M`;
  return `${one(n / 1_000_000_000)}B`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "just now", "42 s ago", "2 min ago", "3 h ago", "5 d ago". */
export function timeAgo(isoString: string | null | undefined, now = Date.now()) {
  if (!isoString) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(isoString)) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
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

// ---------------------------------------------------------------- Athens time maths

/** UTC ISO string without milliseconds, the contract's timestamp format. */
export const toIso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hourCycle: 'h23',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function athensParts(ms: number) {
  const p: Record<string, string> = {};
  for (const { type, value } of partsFmt.formatToParts(new Date(ms))) p[type] = value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second, weekday: p.weekday };
}

/** UTC instant of an Athens wall-clock time (handles the DST offset). */
function athensWallToUtc(y: number, m: number, d: number, h = 0) {
  const guess = Date.UTC(y, m - 1, d, h);
  const p = athensParts(guess);
  const offset = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - guess;
  return guess - offset;
}

/** 00:00 Athens on the day containing `ms`, shifted by `addDays`. */
export function athensStartOfDay(ms = Date.now(), addDays = 0) {
  const p = athensParts(ms);
  return athensWallToUtc(p.y, p.m, p.d + addDays);
}

/** Start of the Athens hour containing `ms`. */
export function athensStartOfHour(ms = Date.now()) {
  return Math.floor(ms / 3_600_000) * 3_600_000; // Athens offsets are whole hours
}

/** Monday 00:00 Athens of the week containing `ms`. */
export function athensStartOfWeek(ms = Date.now()) {
  const p = athensParts(ms);
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday);
  return athensWallToUtc(p.y, p.m, p.d - dow);
}

/** "2026-11-16" from an <input type="date"> → 00:00 Athens that day (plus `addDays`). */
export function athensDateInputToUtc(value: string, addDays = 0) {
  const [y, m, d] = value.split('-').map(Number);
  return athensWallToUtc(y, m, d + addDays);
}

const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short' });
const dayLongFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: '2-digit', month: 'short' });

/** "16 Nov" */
export const formatDay = (isoString: string) => dayFmt.format(new Date(isoString));
/** "Mon, 16 Nov" */
export const formatDayLong = (isoString: string) => dayLongFmt.format(new Date(isoString));

/** Same bands the server uses for severity: 0–24 low, 25–49 medium, 50–74 high, 75–100 critical. */
export function riskLevel(score: number): 'low' | 'medium' | 'high' | 'critical' {
  return score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low';
}

export const employeeLabel =(name: string | null | undefined) => name || 'Unknown employee';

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
  mcp_server: 'MCP server',
  sensor_silent: 'Sensor went silent',
  // dlp categories
  iban: 'IBAN',
  credit_card: 'Credit card',
  afm: 'AFM',
  amka: 'AMKA',
  api_key: 'API key',
  email: 'Email',
  source_code: 'Source code',
  person_name: 'Person name',
  phone: 'Phone number',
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
  // policy
  monitor: 'Monitor',
  warn: 'Warn',
  redact: 'Redact',
  block: 'Block',
  open: 'Open (allow)',
  closed: 'Closed (block)',
  // breakdown dimensions
  ai_tool: 'AI tool',
  dlp_category: 'Data category',
  action_taken: 'Action',
};

/** Human label for any enum value in the contract. */
export const label = (v: string) => LABELS[v] ?? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ');
