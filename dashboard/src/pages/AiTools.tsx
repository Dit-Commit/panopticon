import { useState } from 'react';
import { ScrollBox } from '../components/ScrollBox';
import { Link } from 'react-router-dom';
import { useQueryParams } from '../lib/queryParams';
import { useAiTools, useUpdateAiTool } from '../api/hooks';
import type { AiTool, AiToolUpdate, DataRegion, RatingReason, RiskRating } from '../api/schema';
import { Card, PageHeader } from '../components/Card';
import { btn, btnPrimary, input, Select, TextField } from '../components/Controls';
import { Drawer } from '../components/Drawer';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { formatDateTime, formatNumber, label, timeAgo, useNow } from '../lib/format';

const RATING_DOT: Record<RiskRating, string> = { low: 'bg-sev-low', medium: 'bg-sev-medium', high: 'bg-sev-critical' };
const DOMAIN = /^[a-z0-9.-]+$/;
const REASON_TEXT: Record<RatingReason['reason'], string> = {
  trains_on_data: 'Trains on your data',
  trains_on_data_unknown: 'Training on data unknown',
  outside_eea: 'Stores data outside the EEA',
  region_unknown: 'Data region unknown',
  retention_over_30_days: 'Keeps prompts over 30 days',
  retention_unknown: 'Retention unknown',
};
const REGIONS: { value: DataRegion; label: string }[] = [
  { value: 'eea', label: 'EEA' },
  { value: 'us', label: 'United States' },
  { value: 'cn', label: 'China' },
  { value: 'other', label: 'Other' },
];

export default function AiTools() {
  const [params, setParams, latest] = useQueryParams();
  const q = params.get('q') ?? '';
  const approval = params.get('approval') ?? '';
  const now = useNow(60_000);
  const query = useAiTools();
  const [editing, setEditing] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    const next = latest();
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
  const catalog = all.filter((t) => t.in_catalog).length;
  const sanctioned = all.filter((t) => t.sanctioned).length;
  const shadow = all.filter((t) => !t.sanctioned && t.events_30d > 0).length;
  const editTool = editing ? all.find((t) => t.name === editing) : undefined;

  return (
    <>
      <PageHeader
        title="AI tools"
        description="Every AI service the sensors know, whether the company approved it, and how risky it is for company data."
        howIntro="How risky each AI service is, and which ones the company approved:"
        how={[
          {
            icon: 'ai',
            title: 'A catalog of AI services',
            text: 'Each tool has its web addresses, so sensors recognise it. A tool that isn’t in the catalog counts as high risk: that’s shadow AI.',
            example: 'ChatGPT = chatgpt.com, chat.openai.com',
          },
          {
            icon: 'eye',
            title: 'Risk from data facts',
            text: 'Trains on your data +15, stores it outside the EEA +10, keeps prompts over 30 days +5; unknown counts as yes. 0 is low, 5 to 15 medium, 20 and up high.',
            example: '15 + 10 + 5 = 30 → high',
          },
          {
            icon: 'policies',
            title: 'Approve here, block in Policies',
            text: 'A sanctioned tool adds no risk to its events. Blocking a tool is a policy setting: the browser extension then shows a block page instead.',
            example: 'Microsoft Copilot: sanctioned → +0',
          },
        ]}
      >
        Usage counts cover the last 30 days
      </PageHeader>

      {query.data && (
        <p className="mb-4 text-sm text-ink-2">
          <span className="font-semibold text-ink">{catalog}</span> tools in the catalog ·{' '}
          {all.length > catalog && (
            <>
              <span className="font-semibold text-ink">{all.length - catalog}</span> seen but not in the catalog ·{' '}
            </>
          )}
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
        {t.in_catalog ? (
          <button type="button" onClick={onEditDomains} className="mt-1 text-xs font-medium text-accent hover:underline">
            Edit details<span className="sr-only"> of {t.name}</span>
          </button>
        ) : (
          <span className="mt-1 block text-xs text-ink-3">Shadow AI: not in the catalog</span>
        )}
      </td>
      <td className="px-4 py-3">
        <span className="flex items-center gap-2 font-medium text-ink">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${RATING_DOT[t.risk_rating]}`} />
          {label(t.risk_rating)}
        </span>
        {t.rating_reasons.length > 0 ? (
          <ul className="mt-1 space-y-0.5 text-xs text-ink-3">
            {t.rating_reasons.map((r) => (
              <li key={r.reason}>
                {REASON_TEXT[r.reason] ?? label(r.reason)} <span className="tabular-nums">+{r.points}</span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="mt-1 block text-xs text-ink-3">No risky attributes</span>
        )}
      </td>
      <td className="px-4 py-3">
        <span className="flex items-center gap-2">
          <button
            id={switchId}
            type="button"
            role="switch"
            aria-checked={t.sanctioned}
            aria-label={`${t.name} is sanctioned`}
            disabled={busy || !t.in_catalog}
            title={t.in_catalog ? undefined : 'Not in the catalog yet, so it cannot be sanctioned'}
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

const triToString = (v: boolean | null) => (v === null ? '' : String(v));

/**
 * Domains decide which sites the sensors treat as this tool (PAC file, extension rules).
 * The three attributes decide its risk rating, which the server computes.
 */
function DomainsDrawer({ tool, onClose }: { tool: AiTool; onClose: () => void }) {
  const [text, setText] = useState(tool.domains.join('\n'));
  const [trains, setTrains] = useState(triToString(tool.trains_on_data));
  const [region, setRegion] = useState<string>(tool.data_region ?? '');
  const [retention, setRetention] = useState(tool.retention_days === null ? '' : String(tool.retention_days));
  const update = useUpdateAiTool();

  const domains = [...new Set(text.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const invalid = domains.filter((d) => !DOMAIN.test(d) || !d.includes('.') || d.length > 253);
  const retentionDays = retention.trim() === '' ? null : Number(retention);
  const retentionBad = retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays < 0 || retentionDays > 36500);
  const problem =
    domains.length === 0
      ? 'Enter at least one domain.'
      : invalid.length
        ? `Not a hostname: ${invalid.join(', ')}. Use names like chat.example.com, without https:// or a path.`
        : retentionBad
          ? 'Retention must be a whole number of days from 0 to 36500, or empty for unknown.'
          : null;

  // Send only what changed: every PATCH bumps the policy version.
  const changes: AiToolUpdate = {};
  if (domains.join('\n') !== tool.domains.join('\n')) changes.domains = domains;
  const trainsValue = trains === '' ? null : trains === 'true';
  if (trainsValue !== tool.trains_on_data) changes.trains_on_data = trainsValue;
  const regionValue = region === '' ? null : (region as DataRegion);
  if (regionValue !== tool.data_region) changes.data_region = regionValue;
  if (!retentionBad && retentionDays !== tool.retention_days) changes.retention_days = retentionDays;
  const unchanged = Object.keys(changes).length === 0;

  return (
    <Drawer
      title={`Edit ${tool.name}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnPrimary}
            disabled={!!problem || unchanged || update.isPending}
            onClick={() => update.mutate({ name: tool.name, ...changes }, { onSuccess: onClose })}
          >
            {update.isPending ? 'Saving…' : 'Save changes'}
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

      <h3 className="mt-6 mb-1 text-xs font-semibold tracking-wide text-ink-3 uppercase">Risk rating</h3>
      <p className="mb-3 text-xs text-ink-3">
        The server rates the tool from these answers: trains on your data +15, data outside the EEA +10, keeps
        prompts over 30 days +5. Unknown counts as the risky answer. 0 is low, 5–15 medium, 20+ high.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          id="trains"
          label="Trains on your data"
          value={trains}
          onChange={setTrains}
          allLabel="Unknown"
          options={[
            { value: 'true', label: 'Yes' },
            { value: 'false', label: 'No' },
          ]}
        />
        <Select id="region" label="Data region" value={region} onChange={setRegion} allLabel="Unknown" options={REGIONS} />
        <TextField id="retention" label="Retention (days)" placeholder="Unknown" value={retention} onChange={setRetention} />
      </div>
    </Drawer>
  );
}
