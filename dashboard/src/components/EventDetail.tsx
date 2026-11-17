import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useEvent } from '../api/hooks';
import type { StoredEvent } from '../api/schema';
import { employeeLabel, formatBytes, formatDateTime, label } from '../lib/format';
import { AccountTag, ActionBadge, SanctionedTag, SeverityBadge, SourceBadge } from './Badges';
import { Drawer } from './Drawer';
import { eventSummary, mcpOf } from './EventRow';
import { ErrorState, SkeletonRows } from './States';

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-ink-3">{name}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-3 uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** Everything the server stored about one event. Only masked data exists, so nothing here is raw content. */
export function EventDetail({ event: e, showAlertLink = true }: { event: StoredEvent; showAlertLink?: boolean }) {
  const mcp = mcpOf(e);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={e.severity} />
        <ActionBadge action={e.action_taken} />
        <SourceBadge source={e.source} />
        <span className="text-xs text-ink-3">Risk score {e.risk_score} / 100</span>
      </div>

      <p className="mt-3 text-sm font-medium text-ink">{eventSummary(e)}</p>

      {e.redacted_snippet && (
        <Section title="Masked snippet">
          <p className="rounded-md bg-surface-2 px-3 py-2 font-mono text-sm break-words text-ink">{e.redacted_snippet}</p>
          <p className="mt-1 text-xs text-ink-3">
            Masked on the device. The original text never leaves the employee’s laptop.
          </p>
        </Section>
      )}

      <Section title="Who and where">
        <dl className="divide-y divide-line">
          <Field name="Employee">
            {e.employee_id ? (
              <Link to={`/employees/${e.employee_id}`} className="font-medium text-accent hover:underline">
                {employeeLabel(e.employee_name)}
              </Link>
            ) : (
              <span className="text-ink-3 italic">Unknown employee</span>
            )}
          </Field>
          <Field name="Department">{e.department ?? '—'}</Field>
          <Field name="Device">{e.hostname}</Field>
          <Field name="Process">{e.process ?? '—'}</Field>
          <Field name="Occurred">{formatDateTime(e.occurred_at)}</Field>
          <Field name="Received">{formatDateTime(e.received_at)}</Field>
        </dl>
      </Section>

      <Section title="What">
        <dl className="divide-y divide-line">
          <Field name="Type">{label(e.event_type)}</Field>
          {mcp ? (
            // For an MCP server the "tool" is the AI client whose config file lists it; the catalog doesn't apply.
            <Field name="AI client">{mcp.client}</Field>
          ) : (
            <>
              <Field name="AI tool">
                {e.ai_tool ? (
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {e.ai_tool} <SanctionedTag sanctioned={e.sanctioned} />
                  </span>
                ) : (
                  '—'
                )}
              </Field>
              <Field name="Domain">{e.domain ?? '—'}</Field>
            </>
          )}
          {e.event_type !== 'mcp_server' && (
            <Field name="Account">
              <AccountTag account={e.account} />
            </Field>
          )}
          {!!e.dlp_matches?.length && (
            <Field name="Data found">
              <ul className="flex flex-wrap gap-1.5">
                {e.dlp_matches.map((m) => (
                  <li key={m.category} className="rounded-full border border-line bg-surface-2 px-2 py-0.5 text-xs">
                    {label(m.category)} × {m.count}
                  </li>
                ))}
              </ul>
            </Field>
          )}
          {e.upload && (
            <Field name="File">
              {e.upload.file_name} · {formatBytes(e.upload.size_bytes)}
              {e.upload.mime_type && <span className="text-ink-3"> · {e.upload.mime_type}</span>}
              <span className="block text-xs text-ink-3">
                {e.upload.scanned ? 'Contents were scanned.' : 'Contents were not scanned.'}
              </span>
            </Field>
          )}
          {e.local_ai && (
            <Field name="Model server">
              {e.local_ai.server ?? 'Unknown'} on {e.local_ai.bind_address}:{e.local_ai.port}
              <span className="block text-xs text-ink-3">Reachable from other machines on the network.</span>
            </Field>
          )}
          {mcp && (
            <Field name="MCP server">
              <span className="font-mono">{mcp.name}</span>
              <span className="block text-xs text-ink-3">
                {mcp.transport}
                {mcp.target ? ` · ${mcp.target}` : ''} · found in the client’s config file
              </span>
            </Field>
          )}
          {mcp && (
            <Field name="Allow list">
              {mcp.allowed === undefined ? (
                <span className="text-ink-3">The policy keeps no allow list</span>
              ) : mcp.allowed ? (
                <span>
                  <span aria-hidden className="text-ok">✓</span> On the allow list
                </span>
              ) : (
                <span>
                  <span aria-hidden className="text-sev-critical">✕</span> Not on the allow list (+20 risk)
                </span>
              )}
              {mcp.has_secret && (
                <span className="block text-xs text-ink">
                  ⚠ Its config entry holds a secret (key, token or password). Only this flag was sent, never the value.
                </span>
              )}
              <Link to={`/mcp-servers?q=${encodeURIComponent(mcp.name)}`} className="mt-1 block text-xs font-medium text-accent hover:underline">
                See every device with this server →
              </Link>
            </Field>
          )}
          {e.process_chain && (
            <Field name="Process chain">
              <span className="font-mono text-xs">{e.process_chain.join(' › ')}</span>
            </Field>
          )}
        </dl>
      </Section>

      {!!e.evidence?.length && (
        <Section title="Evidence, strongest first">
          <ul className="space-y-2">
            {e.evidence.map((ev, i) => (
              <li key={i} className="rounded-md border border-line px-3 py-2 text-sm">
                <span className="flex items-center justify-between gap-2 text-xs text-ink-3">
                  <span className="font-medium text-ink-2">{label(ev.detector)}</span>
                  <span className="tabular-nums">{ev.bits.toFixed(1)} bits</span>
                </span>
                <span className="text-ink">{ev.detail}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Record">
        <dl className="divide-y divide-line">
          <Field name="Policy version">v{e.policy_version}</Field>
          {e.content_hash && (
            <Field name="Content hash">
              <span className="font-mono text-xs" title={e.content_hash}>
                {e.content_hash.slice(0, 21)}…
              </span>
              <span className="block text-xs text-ink-3">Same hash means the same data was sent again.</span>
            </Field>
          )}
          <Field name="Event id">
            <span className="font-mono text-xs">{e.event_id}</span>
          </Field>
          <Field name="Sequence">#{e.seq}</Field>
          {showAlertLink && e.alert_id && (
            <Field name="Alert">
              <Link to={`/alerts?id=${e.alert_id}`} className="font-medium text-accent hover:underline">
                Open the alert →
              </Link>
            </Field>
          )}
        </dl>
      </Section>
    </div>
  );
}

/** Drawer that loads one event by id. `seed` shows instantly when the row is already on screen. */
export function EventDrawer({ eventId, seed, onClose }: { eventId: string; seed?: StoredEvent; onClose: () => void }) {
  const q = useEvent(eventId, seed);
  return (
    <Drawer title="Event details" onClose={onClose}>
      {q.data ? (
        <EventDetail event={q.data} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <SkeletonRows rows={8} />
      )}
    </Drawer>
  );
}
