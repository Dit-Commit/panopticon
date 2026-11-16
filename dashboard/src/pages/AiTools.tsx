import { useState } from 'react';
import { ScrollBox } from '../components/ScrollBox';
import { Link, useSearchParams } from 'react-router-dom';
import { useAiTools, useUpdateAiTool } from '../api/hooks';
import type { AiTool, RiskRating } from '../api/schema';
import { Card, PageHeader } from '../components/Card';
import { btn, btnPrimary, input, Select, TextField } from '../components/Controls';
import { Drawer } from '../components/Drawer';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { formatDateTime, formatNumber, label, timeAgo, useNow } from '../lib/format';

const RATINGS: RiskRating[] = ['low', 'medium', 'high'];
const RATING_DOT: Record<RiskRating, string> = { low: 'bg-sev-low', medium: 'bg-sev-medium', high: 'bg-sev-critical' };
const DOMAIN = /^[a-z0-9.-]+$/;

export default function AiTools() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const approval = params.get('approval') ?? '';
  const now = useNow(60_000);
  const query = useAiTools();
  const [editing, setEditing] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const all = query.data ?? [];
  const needle = q.trim().toLowerCase();
  const tools = all.filter(
    (t) =>
      (!needle || t.name.toLowerCase().includes(needle) || t.domains.some((d) => d.includes(needle))) &&
      (!approval || String(t.sanctioned) === approval),
  );
  const sanctioned = all.filter((t) => t.sanctioned).length;
  const shadow = all.filter((t) => !t.sanctioned && t.events_30d > 0).length;
  const editTool = editing ? all.find((t) => t.name === editing) : undefined;

  return (
    <>
      <PageHeader title="AI tools">Usage counts cover the last 30 days</PageHeader>

      {query.data && (
        <p className="mb-4 text-sm text-ink-2">
          <span className="font-semibold text-ink">{all.length}</span> tools in the catalog ·{' '}
          <span className="font-semibold text-ink">{sanctioned}</span> sanctioned ·{' '}
          <span className="font-semibold text-ink">{shadow}</span> unsanctioned and in use
        </p>
      )}

      <Card
        bodyClassName=""
        title="Inventory"
        action={
          <div className="flex flex-wrap items-end gap-2">
            <TextField id="q" type="search" label="Search" placeholder="Tool or domain" value={q} onChange={(v) => set('q', v)} />
            <Select
              id="approval"
              label="Approval"
              value={approval}
              onChange={(v) => set('approval', v)}
              options={[
                { value: 'true', label: 'Sanctioned' },
                { value: 'false', label: 'Unsanctioned' },
              ]}
            />
          </div>
        }
      >
        {query.isLoading ? (
          <div className="p-4">
            <SkeletonRows rows={5} />
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : all.length === 0 ? (
          <EmptyState title="The catalog is empty">AI tools are loaded with the server’s reference data.</EmptyState>
        ) : tools.length === 0 ? (
          <EmptyState title="No tools match">
            <button type="button" className="text-accent underline" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          </EmptyState>
        ) : (
          <ScrollBox label="AI tool inventory">
            <table className="w-full min-w-[880px] text-left text-sm">
              <thead className="bg-surface-2 text-xs text-ink-3">
                <tr>
                  {['Tool', 'Domains', 'Risk rating', 'Approval', 'Users', 'Events'].map((h) => (
                    <th key={h} scope="col" className={`px-4 py-2 font-medium ${h === 'Users' || h === 'Events' ? 'text-right' : ''}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tools.map((t) => (
                  <ToolRow key={t.name} tool={t} now={now} onEditDomains={() => setEditing(t.name)} />
                ))}
              </tbody>
            </table>
          </ScrollBox>
        )}
      </Card>

      <p className="mt-3 text-xs text-ink-3">
        Changes reach every sensor at its next heartbeat (about 30 seconds). A sanctioned tool adds no tool risk to an
        event’s score; sensitive data sent to it is still detected.
      </p>

      {editTool && <DomainsDrawer key={editTool.name} tool={editTool} onClose={() => setEditing(null)} />}
    </>
  );
}

function ToolRow({ tool: t, now, onEditDomains }: { tool: AiTool; now: number; onEditDomains: () => void }) {
  const update = useUpdateAiTool();
  const busy = update.isPending;
  const switchId = `sanction-${t.name}`;

  return (
    <tr className="align-top hover:bg-surface-2/60">
      <th scope="row" className="px-4 py-3 text-left font-medium text-ink">
        {t.name}
        <span className="block text-xs font-normal text-ink-3" title={formatDateTime(t.first_seen)}>
          {t.first_seen ? `First seen ${timeAgo(t.first_seen, now)}` : 'Never seen'}
        </span>
        {update.isError && (
          <span role="alert" className="mt-1 block text-xs font-normal text-ink">
            ⚠ Not saved: {update.error.message}
          </span>
        )}
      </th>
      <td className="px-4 py-3">
        <ul className="flex max-w-[280px] flex-wrap gap-1">
          {t.domains.map((d) => (
            <li key={d} className="rounded-full border border-line bg-surface-2 px-2 py-0.5 font-mono text-xs text-ink-2">
              {d}
            </li>
          ))}
        </ul>
        <button type="button" onClick={onEditDomains} className="mt-1 text-xs font-medium text-accent hover:underline">
          Edit domains<span className="sr-only"> of {t.name}</span>
        </button>
      </td>
      <td className="px-4 py-3">
        <span className="flex items-center gap-2">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${RATING_DOT[t.risk_rating]}`} />
          <select
            aria-label={`Risk rating of ${t.name}`}
            value={t.risk_rating}
            disabled={busy}
            onChange={(e) => update.mutate({ name: t.name, risk_rating: e.target.value as RiskRating })}
            className={input}
          >
            {RATINGS.map((r) => (
              <option key={r} value={r}>
                {label(r)}
              </option>
            ))}
          </select>
        </span>
      </td>
      <td className="px-4 py-3">
        <span className="flex items-center gap-2">
          <button
            id={switchId}
            type="button"
            role="switch"
            aria-checked={t.sanctioned}
            aria-label={`${t.name} is sanctioned`}
            disabled={busy}
            onClick={() => update.mutate({ name: t.name, sanctioned: !t.sanctioned })}
            className={`relative h-5 w-9 shrink-0 rounded-full border border-line transition-colors disabled:opacity-50 ${
              t.sanctioned ? 'bg-ok' : 'bg-surface-2'
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-[left] ${
                t.sanctioned ? 'left-[18px]' : 'left-0.5 border border-line'
              }`}
            />
          </button>
          <label htmlFor={switchId} className="text-xs whitespace-nowrap text-ink">
            {busy ? 'Saving…' : t.sanctioned ? '✓ Sanctioned' : '✕ Unsanctioned'}
          </label>
        </span>
      </td>
      <td className="px-4 py-3 text-right text-ink-2 tabular-nums">{formatNumber(t.users_30d)}</td>
      <td className="px-4 py-3 text-right tabular-nums">
        {t.events_30d > 0 ? (
          <Link
            to={`/logs?ai_tool=${encodeURIComponent(t.name)}&range=30d`}
            className="font-medium text-accent hover:underline"
            title={`See ${t.name} events in Logs`}
          >
            {formatNumber(t.events_30d)}
          </Link>
        ) : (
          <span className="text-ink-3">0</span>
        )}
      </td>
    </tr>
  );
}

/** Domains decide which sites the sensors treat as this tool (PAC file, extension rules). */
function DomainsDrawer({ tool, onClose }: { tool: AiTool; onClose: () => void }) {
  const [text, setText] = useState(tool.domains.join('\n'));
  const update = useUpdateAiTool();

  const domains = [...new Set(text.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const invalid = domains.filter((d) => !DOMAIN.test(d) || !d.includes('.') || d.length > 253);
  const unchanged = domains.join('\n') === tool.domains.join('\n');
  const problem =
    domains.length === 0
      ? 'Enter at least one domain.'
      : invalid.length
        ? `Not a hostname: ${invalid.join(', ')}. Use names like chat.example.com, without https:// or a path.`
        : null;

  return (
    <Drawer
      title={`Domains of ${tool.name}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnPrimary}
            disabled={!!problem || unchanged || update.isPending}
            onClick={() => update.mutate({ name: tool.name, domains }, { onSuccess: onClose })}
          >
            {update.isPending ? 'Saving…' : 'Save domains'}
          </button>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          {update.isError && (
            <span role="alert" className="text-xs text-ink">
              ⚠ {update.error.message}
            </span>
          )}
        </div>
      }
    >
      <label htmlFor="tool-domains" className="flex flex-col gap-1 text-xs text-ink-3">
        One hostname per line
        <textarea
          id="tool-domains"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={Math.max(5, domains.length + 2)}
          spellCheck={false}
          aria-invalid={!!problem}
          aria-describedby="tool-domains-help"
          className={`${input} font-mono text-sm`}
        />
      </label>
      <p id="tool-domains-help" className={`mt-2 text-xs ${problem ? 'text-ink' : 'text-ink-3'}`}>
        {problem ? `⚠ ${problem}` : 'Sensors watch these sites as this tool. Subdomains are matched too.'}
      </p>
    </Drawer>
  );
}
