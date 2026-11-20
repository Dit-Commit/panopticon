import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useBlocker, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import {
  useAiTools,
  useCreatePolicy,
  useDeletePolicy,
  useDepartments,
  useEmployees,
  useMcpServers,
  usePolicies,
  useUpdatePolicy,
} from '../api/hooks';
import type { FailMode, PolicyMode, PolicyRecord } from '../api/schema';
import { Card, PageHeader } from '../components/Card';
import { btn, btnPrimary, input } from '../components/Controls';
import { Drawer } from '../components/Drawer';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { formatDateTime, label, timeAgo, useNow } from '../lib/format';
import {
  chainFor,
  DLP_CATEGORIES,
  draftOf,
  MCP_ENTRY_MAX,
  MCP_LIST_MAX,
  normalizeMcpEntry,
  POLICY_FIELDS,
  resolve,
  sameDraft,
  validateDraft,
  type PolicyDraft,
  type PolicyField,
  type Resolved,
} from '../lib/policy';

// ---------------------------------------------------------------- vocabulary

const MODES: { value: PolicyMode; icon: string; title: string; help: string }[] = [
  { value: 'monitor', icon: '○', title: 'Monitor', help: 'Log everything, stop nothing. The employee sees nothing.' },
  { value: 'warn', icon: '!', title: 'Warn', help: 'Show the message; the employee can still send.' },
  { value: 'redact', icon: '✱', title: 'Redact', help: 'Mask the sensitive values, then send. The employee still gets an answer.' },
  { value: 'block', icon: '⊘', title: 'Block', help: 'Stop the send and show the message.' },
];
const FAIL_MODES: { value: FailMode; title: string; help: string }[] = [
  { value: 'closed', title: 'Block (fail closed)', help: 'Safer. A file that can’t be read, or a scan that times out, is blocked.' },
  { value: 'open', title: 'Allow and report (fail open)', help: 'Fewer interruptions. The send goes through and the sensor reports itself degraded.' },
];
const CATEGORY_HELP: Partial<Record<string, string>> = {
  iban: 'Bank account numbers, checked with mod-97',
  credit_card: 'Card numbers, checked with Luhn',
  afm: 'Greek tax number (ΑΦΜ), 9 digits with a check digit',
  amka: 'Greek social security number (ΑΜΚΑ), 11 digits',
  api_key: 'OpenAI, Anthropic, AWS, GitHub and similar keys',
  email: 'Email addresses (low weight in scoring)',
  person_name: 'Names of people (desktop agent only, via Presidio)',
  phone: 'Greek and international phone numbers (desktop agent only, via Presidio)',
  address: 'Street addresses (desktop agent only, via Presidio)',
  codename: 'Company codenames and project names: the policy keyword list, and found from context by the desktop agent (GLiNER)',
  confidential_doc: 'Passages copied from fingerprinted confidential documents (desktop agent only)',
  source_code: 'Not detected by the sensors yet (stretch goal)',
};
const FIELD_TITLE: Record<PolicyField, string> = {
  mode: 'What happens when sensitive data is found',
  fail_mode: 'When a scan fails',
  dlp_categories: 'Data to protect',
  allowed_ai_tools: 'Allowed AI tools',
  blocked_ai_tools: 'Blocked AI tools',
  coach_message: 'Message employees see',
  approved_alternative: 'Suggested alternative',
  allowed_mcp_servers: 'Allowed MCP servers',
};

const SCOPE_LABEL = { default: 'Everyone', department: 'Department', employee: 'Employee' } as const;

// ---------------------------------------------------------------- page

export default function Policies() {
  const [params, setParams] = useSearchParams();
  const now = useNow(60_000);
  const policies = usePolicies();
  const employees = useEmployees();
  const departments = useDepartments();
  const tools = useAiTools();
  const [dirty, setDirty] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const list = policies.data ?? [];
  const selectedId = params.get('id') ?? list.find((p) => p.scope === 'default')?.id ?? null;
  const selected = list.find((p) => p.id === selectedId);

  // Leaving the page with unsaved edits asks first: reload or closing the tab (beforeunload),
  // and any link inside the app (the sidebar, "Employee page →", back/forward). Switching
  // between policies on this page stays on /policies and has its own question (select()).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('You have unsaved policy changes. Leave this page and discard them?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  const select = (id: string) => {
    if (id === selectedId) return;
    if (dirty && !window.confirm('You have unsaved changes. Discard them?')) return;
    setDirty(false);
    setNotice(null);
    setParams({ id }, { replace: true });
  };

  const departmentOf = (empId: string) => employees.data?.find((e) => e.id === empId)?.department;
  const appliesTo = (p: PolicyRecord) => {
    if (p.scope === 'default') return 'Every employee without a more specific override';
    if (p.scope === 'department') {
      const n = departments.data?.find((d) => d.name === p.scope_id)?.employee_count;
      return n === undefined ? `Everyone in ${p.scope_id}` : `${n} ${n === 1 ? 'employee' : 'employees'} in ${p.scope_id}`;
    }
    const dept = departmentOf(p.scope_id ?? '');
    return `Only ${p.scope_name}${dept ? ` (${dept})` : ''}`;
  };

  const toolNames = useMemo(() => {
    const names = new Set((tools.data ?? []).map((t) => t.name));
    for (const p of list) for (const t of [...(p.allowed_ai_tools ?? []), ...(p.blocked_ai_tools ?? [])]) names.add(t);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [tools.data, list]);

  return (
    <>
      <PageHeader
        title="Policies"
        description="What the sensors do when they find sensitive data: log it, warn the employee, mask it, or block the send. For everyone, a department or one person."
        howIntro="One place to decide; every sensor follows within seconds:"
        how={[
          {
            icon: 'policies',
            title: 'One default, then overrides',
            text: 'Set what happens for everyone, then override it for a department or one person. The most specific setting wins; anything left unset is inherited.',
            example: 'Everyone: Warn · Finance: Block',
          },
          {
            icon: 'sensor',
            title: 'Sensors pick it up in 30 s',
            text: 'Each sensor checks in every 30 seconds and downloads the policy when its version changed. No restart, nothing to install.',
            example: 'policy v12 → v13 on every sensor',
          },
          {
            icon: 'device',
            title: 'Enforced on the device',
            text: 'Block stops the send, redact masks the data, warn asks the employee, log only records. It happens before anything leaves the laptop.',
            example: 'Block: “This message contains 1 card number”',
          },
        ]}
      >
        A saved change reaches sensors in about 30 seconds
      </PageHeader>

      {policies.isLoading ? (
        <Card>
          <SkeletonRows rows={6} />
        </Card>
      ) : policies.isError ? (
        <Card>
          <ErrorState error={policies.error} onRetry={() => policies.refetch()} />
        </Card>
      ) : list.length === 0 ? (
        <Card>
          <EmptyState title="No policies found">The server creates the default policy on its first start.</EmptyState>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(240px,300px)_1fr]">
          <PolicyList
            list={list}
            selectedId={selectedId}
            onSelect={select}
            onAdd={() => setAdding(true)}
            now={now}
          />
          {selected ? (
            <PolicyEditor
              key={`${selected.id}:${selected.version}`}
              policy={selected}
              chain={chainFor(selected, list, departmentOf)}
              appliesTo={appliesTo(selected)}
              toolNames={toolNames}
              now={now}
              notice={notice}
              onNotice={setNotice}
              onDirtyChange={setDirty}
              onDeleted={() => {
                setDirty(false);
                setParams({}, { replace: true });
              }}
              onReload={() => {
                setDirty(false);
                setNotice(null);
                policies.refetch();
              }}
            />
          ) : (
            <Card>
              <EmptyState title="That policy no longer exists">Someone may have removed it. Pick another one from the list.</EmptyState>
            </Card>
          )}
        </div>
      )}

      {adding && (
        <AddOverride
          list={list}
          onClose={() => setAdding(false)}
          onCreated={(p) => {
            setAdding(false);
            setDirty(false);
            setNotice(`Override for ${p.scope_name} created. Everything inherits until you change it.`);
            setParams({ id: p.id }, { replace: true });
          }}
          onOpenExisting={(id) => {
            setAdding(false);
            select(id);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- list

function overriddenCount(p: PolicyRecord) {
  return POLICY_FIELDS.filter((f) => p[f] !== null && p[f] !== undefined).length;
}

function ModeTag({ mode }: { mode: PolicyMode | null | undefined }) {
  if (!mode) return <span className="text-xs text-ink-3">inherits mode</span>;
  const m = MODES.find((x) => x.value === mode)!;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink">
      <span aria-hidden className="font-bold">
        {m.icon}
      </span>
      {m.title}
    </span>
  );
}

function PolicyList({
  list,
  selectedId,
  onSelect,
  onAdd,
  now,
}: {
  list: PolicyRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  now: number;
}) {
  const groups: { title: string; items: PolicyRecord[] }[] = [
    { title: 'Default', items: list.filter((p) => p.scope === 'default') },
    { title: 'Department overrides', items: list.filter((p) => p.scope === 'department') },
    { title: 'Employee overrides', items: list.filter((p) => p.scope === 'employee') },
  ];
  return (
    <Card
      bodyClassName="p-2"
      title="Scopes"
      action={
        <button type="button" className={btn} onClick={onAdd}>
          + Add override
        </button>
      }
    >
      <nav aria-label="Policies">
        {groups.map((g) => (
          <div key={g.title} className="mb-2 last:mb-0">
            <h3 className="px-2 pt-2 pb-1 text-xs font-semibold tracking-wide text-ink-3 uppercase">{g.title}</h3>
            {g.items.length === 0 ? (
              <p className="px-2 pb-1 text-xs text-ink-3">None yet</p>
            ) : (
              <ul>
                {g.items.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-current={p.id === selectedId || undefined}
                      onClick={() => onSelect(p.id)}
                      className={`w-full rounded-md px-2 py-2 text-left ${
                        p.id === selectedId ? 'bg-accent-soft' : 'hover:bg-surface-2'
                      }`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-ink">{p.scope_name}</span>
                        <ModeTag mode={p.mode} />
                      </span>
                      <span className="mt-0.5 block text-xs text-ink-3">
                        v{p.version} · changed {timeAgo(p.updated_at, now)}
                        {p.scope !== 'default' && ` · ${overriddenCount(p)} of ${POLICY_FIELDS.length} set`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </nav>
    </Card>
  );
}

// ---------------------------------------------------------------- editor

function PolicyEditor({
  policy,
  chain,
  appliesTo,
  toolNames,
  now,
  notice,
  onNotice,
  onDirtyChange,
  onDeleted,
  onReload,
}: {
  policy: PolicyRecord;
  chain: PolicyRecord[];
  appliesTo: string;
  toolNames: string[];
  now: number;
  notice: string | null;
  onNotice: (s: string | null) => void;
  onDirtyChange: (d: boolean) => void;
  onDeleted: () => void;
  onReload: () => void;
}) {
  const isDefault = policy.scope === 'default';
  const original = useMemo(() => draftOf(policy), [policy]);
  const [draft, setDraft] = useState<PolicyDraft>(original);
  const update = useUpdatePolicy();
  const remove = useDeletePolicy();
  const mcpServers = useMcpServers();
  // Names and hosts seen on devices: one click adds them to the allow list.
  const mcpSuggestions = useMemo(() => {
    const seen = new Set<string>();
    for (const s of mcpServers.data ?? []) {
      seen.add(normalizeMcpEntry(s.name));
      if (s.transport !== 'stdio' && s.target) seen.add(normalizeMcpEntry(s.target));
    }
    return [...seen];
  }, [mcpServers.data]);

  const dirty = !sameDraft(draft, original);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const parents = chain.slice(1);
  const inherited = resolve(parents); // what each field would be if this scope inherited it
  const effective = resolve([{ ...policy, ...draft }, ...parents]);
  const errors = validateDraft(draft, isDefault, inherited);
  const conflict = update.error instanceof ApiError && update.error.status === 409;
  const parentName = parents[0]?.scope_name ?? 'Everyone';

  const set = <K extends PolicyField>(field: K, value: PolicyDraft[K]) => {
    onNotice(null);
    update.reset();
    setDraft((d) => ({ ...d, [field]: value }));
  };

  const save = () => {
    update.mutate(
      { id: policy.id, expected_version: policy.version, ...draft },
      {
        onSuccess: (saved) => {
          onDirtyChange(false);
          onNotice(`Saved as version ${saved.version}. Sensors pick it up at their next heartbeat (about 30 seconds).`);
        },
      },
    );
  };

  const del = () => {
    if (!window.confirm(`Remove the override for ${policy.scope_name}? They go back to ${parentName}'s settings.`)) return;
    remove.mutate(policy.id, { onSuccess: onDeleted });
  };

  /** One setting, with the "inherit" switch for overrides. */
  const field = (f: PolicyField, editor: ReactNode, shown: ReactNode) => {
    const inheriting = !isDefault && draft[f] === null && f !== 'approved_alternative';
    const inheritAlt = !isDefault && f === 'approved_alternative' && draft[f] === null;
    const canInherit = !isDefault;
    const inheritOn = inheriting || inheritAlt;
    const id = `inherit-${f}`;
    return (
      <section className="border-t border-line py-4 first:border-t-0 first:pt-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{FIELD_TITLE[f]}</h3>
          {canInherit && (
            <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-xs text-ink-2">
              <input
                id={id}
                type="checkbox"
                checked={inheritOn}
                onChange={(e) =>
                  set(
                    f,
                    (e.target.checked
                      ? null
                      : (inherited[f].value ?? (f === 'approved_alternative' ? (toolNames[0] ?? null) : emptyValue(f)))) as PolicyDraft[typeof f],
                  )
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Use {inherited[f].from || parentName}’s setting
            </label>
          )}
        </div>
        {inheritOn ? (
          <div className="rounded-md border border-dashed border-line bg-surface-2 px-3 py-2 text-sm text-ink-3">
            <span className="mb-1 block text-xs">Inherited from {inherited[f].from || parentName}:</span>
            {shown}
          </div>
        ) : (
          editor
        )}
      </section>
    );
  };

  return (
    <Card bodyClassName="">
      <div className="border-b border-line px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wide text-ink-3 uppercase">{SCOPE_LABEL[policy.scope]}</p>
            <h2 className="text-lg font-semibold text-ink">{policy.scope_name}</h2>
            <p className="text-xs text-ink-3">
              {appliesTo} · v{policy.version} · changed{' '}
              <time dateTime={policy.updated_at} title={formatDateTime(policy.updated_at)}>
                {timeAgo(policy.updated_at, now)}
              </time>
            </p>
          </div>
          {policy.scope === 'employee' && policy.scope_id && (
            <Link to={`/employees/${policy.scope_id}`} className="text-xs font-medium text-accent hover:underline">
              Employee page →
            </Link>
          )}
        </div>
        {!isDefault && (
          <p className="mt-2 text-xs text-ink-2">
            Settings left on “Use … setting” follow {parentName}. Change one to override it for {policy.scope_name} only.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px]">
        <div className="px-4 py-4">
          {field(
            'mode',
            <fieldset>
              <legend className="sr-only">{FIELD_TITLE.mode}</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {MODES.map((m) => (
                  <label
                    key={m.value}
                    className={`flex cursor-pointer gap-2 rounded-lg border p-3 ${
                      draft.mode === m.value ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
                    }`}
                  >
                    <input
                      type="radio"
                      name="mode"
                      value={m.value}
                      checked={draft.mode === m.value}
                      onChange={() => set('mode', m.value)}
                      className="mt-0.5 accent-[var(--accent)]"
                    />
                    <span>
                      <span className="block text-sm font-medium text-ink">
                        <span aria-hidden className="mr-1 font-bold">
                          {m.icon}
                        </span>
                        {m.title}
                      </span>
                      <span className="block text-xs text-ink-3">{m.help}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>,
            <ModeTag mode={inherited.mode.value} />,
          )}

          {field(
            'dlp_categories',
            <fieldset>
              <legend className="sr-only">{FIELD_TITLE.dlp_categories}</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {DLP_CATEGORIES.map((c) => {
                  const on = (draft.dlp_categories ?? []).includes(c);
                  return (
                    <label key={c} className="flex cursor-pointer gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          set(
                            'dlp_categories',
                            on
                              ? (draft.dlp_categories ?? []).filter((x) => x !== c)
                              : DLP_CATEGORIES.filter((x) => x === c || (draft.dlp_categories ?? []).includes(x)),
                          )
                        }
                        className="mt-0.5 accent-[var(--accent)]"
                      />
                      <span>
                        <span className="block text-sm text-ink">{label(c)}</span>
                        <span className="block text-xs text-ink-3">{CATEGORY_HELP[c]}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {(draft.dlp_categories ?? []).length === 0 && (
                <p className="mt-2 text-xs text-ink">⚠ Nothing is protected: sensors will only log which AI tools are used.</p>
              )}
            </fieldset>,
            <Chips items={(inherited.dlp_categories.value ?? []).map(label)} empty="Nothing protected" />,
          )}

          {field(
            'allowed_ai_tools',
            <ToolPicker
              legend={FIELD_TITLE.allowed_ai_tools}
              help="Opening these is only logged. Sensitive data sent to them is still checked."
              names={toolNames}
              value={draft.allowed_ai_tools ?? []}
              other={draft.blocked_ai_tools ?? []}
              otherLabel="blocked"
              onChange={(v) => set('allowed_ai_tools', v)}
            />,
            <Chips items={inherited.allowed_ai_tools.value ?? []} empty="None" />,
          )}

          {field(
            'blocked_ai_tools',
            <ToolPicker
              legend={FIELD_TITLE.blocked_ai_tools}
              help="Sensors refuse these sites completely, whatever is sent."
              names={toolNames}
              value={draft.blocked_ai_tools ?? []}
              other={draft.allowed_ai_tools ?? []}
              otherLabel="allowed"
              onChange={(v) => set('blocked_ai_tools', v)}
            />,
            <Chips items={inherited.blocked_ai_tools.value ?? []} empty="None" />,
          )}

          {field(
            'allowed_mcp_servers',
            <McpAllowList
              value={draft.allowed_mcp_servers ?? null}
              canHaveNoList={isDefault}
              suggestions={mcpSuggestions}
              onChange={(v) => set('allowed_mcp_servers', v)}
            />,
            inherited.allowed_mcp_servers.value ? (
              <Chips items={inherited.allowed_mcp_servers.value} empty="Empty list: no MCP server is allowed" />
            ) : (
              <span className="text-ink-3">No list: MCP servers aren’t checked against one</span>
            ),
          )}

          {field(
            'fail_mode',
            <fieldset className="space-y-2">
              <legend className="sr-only">{FIELD_TITLE.fail_mode}</legend>
              {FAIL_MODES.map((m) => (
                <label key={m.value} className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="fail_mode"
                    checked={draft.fail_mode === m.value}
                    onChange={() => set('fail_mode', m.value)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="block text-sm text-ink">{m.title}</span>
                    <span className="block text-xs text-ink-3">{m.help}</span>
                  </span>
                </label>
              ))}
            </fieldset>,
            <span className="text-ink-2">{FAIL_MODES.find((m) => m.value === inherited.fail_mode.value)?.title ?? '—'}</span>,
          )}

          {field(
            'coach_message',
            <div>
              <label htmlFor="coach" className="sr-only">
                {FIELD_TITLE.coach_message}
              </label>
              <textarea
                id="coach"
                rows={3}
                maxLength={280}
                value={draft.coach_message ?? ''}
                onChange={(e) => set('coach_message', e.target.value)}
                placeholder="Client and payment data must not go into public AI tools."
                className={`${input} w-full text-sm`}
              />
              <p className="mt-1 flex justify-between text-xs text-ink-3">
                <span>Shown in the banner and the block page on warn, redact and block.</span>
                <span className="tabular-nums">{(draft.coach_message ?? '').length}/280</span>
              </p>
            </div>,
            <span className="text-ink-2">“{inherited.coach_message.value}”</span>,
          )}

          {field(
            'approved_alternative',
            <div>
              <label htmlFor="alt" className="sr-only">
                {FIELD_TITLE.approved_alternative}
              </label>
              <select
                id="alt"
                value={draft.approved_alternative ?? ''}
                onChange={(e) => set('approved_alternative', e.target.value || null)}
                className={`${input} text-sm`}
              >
                {isDefault && <option value="">None</option>}
                {!isDefault && !draft.approved_alternative && <option value="">Choose a tool…</option>}
                {toolNames.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-ink-3">The banner and block page link to it: “Use {draft.approved_alternative || '…'} instead”.</p>
            </div>,
            <span className="text-ink-2">{inherited.approved_alternative.value ?? 'None'}</span>,
          )}
        </div>

        <EffectivePanel effective={effective} scopeName={policy.scope_name} isDefault={isDefault} />
      </div>

      <footer className="sticky bottom-0 border-t border-line bg-surface px-4 py-3">
        {conflict ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink">
            <span>⚠ Someone else changed this policy since you opened it. Reload to see their version; your edits here will be lost.</span>
            <button type="button" className={btnPrimary} onClick={onReload}>
              Reload
            </button>
          </div>
        ) : (
          <>
            {errors.length > 0 && dirty && (
              <ul role="alert" className="mb-2 space-y-0.5 text-xs text-ink">
                {errors.map((e) => (
                  <li key={e}>⚠ {e}</li>
                ))}
              </ul>
            )}
            {notice && !dirty && (
              <p role="status" className="mb-2 text-xs text-ink-2">
                ✓ {notice}
              </p>
            )}
            {(update.isError || remove.isError) && (
              <p role="alert" className="mb-2 text-xs text-ink">
                ⚠ {(update.error ?? remove.error)?.message}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnPrimary} disabled={!dirty || errors.length > 0 || update.isPending} onClick={save}>
                {update.isPending ? 'Saving…' : 'Save changes'}
              </button>
              <button type="button" className={btn} disabled={!dirty || update.isPending} onClick={() => setDraft(original)}>
                Discard
              </button>
              {dirty && <span className="text-xs text-ink-3">Unsaved changes</span>}
              {!isDefault && (
                <button type="button" className={`${btn} ml-auto`} disabled={remove.isPending} onClick={del}>
                  {remove.isPending ? 'Removing…' : 'Remove override'}
                </button>
              )}
            </div>
          </>
        )}
      </footer>
    </Card>
  );
}

/** Value to start from when an override stops inheriting a field that resolves to nothing. */
function emptyValue(f: PolicyField) {
  if (f === 'allowed_ai_tools' || f === 'blocked_ai_tools' || f === 'dlp_categories' || f === 'allowed_mcp_servers') return [];
  if (f === 'coach_message') return '';
  return null;
}

function Chips({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <span className="text-ink-3">{empty}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <li key={i} className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-ink-2">
          {i}
        </li>
      ))}
    </ul>
  );
}

function ToolPicker({
  legend,
  help,
  names,
  value,
  other,
  otherLabel,
  onChange,
}: {
  legend: string;
  help: string;
  names: string[];
  value: string[];
  other: string[];
  otherLabel: string;
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset>
      <legend className="sr-only">{legend}</legend>
      <p className="mb-2 text-xs text-ink-3">{help}</p>
      {names.length === 0 ? (
        <p className="text-xs text-ink-3">The AI tool catalog is empty.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {names.map((t) => {
            const on = value.includes(t);
            const taken = other.includes(t);
            return (
              <label
                key={t}
                title={taken ? `${t} is ${otherLabel}; remove it there first` : undefined}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                  on ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2'
                } ${taken ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-surface-2'}`}
              >
                <input
                  type="checkbox"
                  checked={on}
                  disabled={taken}
                  onChange={() => onChange(on ? value.filter((x) => x !== t) : [...value, t].sort((a, b) => a.localeCompare(b)))}
                  className="accent-[var(--accent)]"
                />
                {t}
                {taken && <span className="sr-only"> ({otherLabel})</span>}
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

/**
 * The MCP servers employees may use. Each entry is a server name from the client's config,
 * the host of its URL, or its package name. Sensors compare in lower case, exactly, and send
 * allowed true/false with each mcp_server event; a server not on the list scores +20.
 * Default policy: null = no list (nothing is checked). Overrides inherit with null instead.
 */
function McpAllowList({
  value,
  canHaveNoList,
  suggestions,
  onChange,
}: {
  value: string[] | null;
  canHaveNoList: boolean;
  suggestions: string[];
  onChange: (v: string[] | null) => void;
}) {
  const [text, setText] = useState('');
  const list = value ?? [];
  const entry = normalizeMcpEntry(text);
  const problem = !entry
    ? null
    : entry.length > MCP_ENTRY_MAX
      ? `At most ${MCP_ENTRY_MAX} characters.`
      : list.includes(entry)
        ? 'Already on the list.'
        : list.length >= MCP_LIST_MAX
          ? `The list is full (${MCP_LIST_MAX}).`
          : null;
  const add = (e: string) => {
    const v = normalizeMcpEntry(e);
    if (!v || list.includes(v) || list.length >= MCP_LIST_MAX || v.length > MCP_ENTRY_MAX) return;
    onChange([...list, v].sort((a, b) => a.localeCompare(b)));
  };
  const unused = suggestions.filter((s) => !list.includes(s)).slice(0, 16);

  return (
    <fieldset>
      <legend className="sr-only">Allowed MCP servers</legend>
      <p className="mb-2 text-xs text-ink-3">
        MCP servers give AI clients (Claude Desktop, Cursor, VS Code) access to files and services. The desktop agent
        reports every one it finds; a server that isn’t on this list adds 20 to the event’s risk. Enter a server’s
        name, its URL’s host, or its package name (for example <code className="font-mono">@modelcontextprotocol/server-filesystem</code>).
      </p>

      {canHaveNoList && (
        <div className="mb-3 flex flex-wrap gap-2">
          {[
            { on: value === null, title: 'No list', help: 'Don’t check MCP servers against a list', pick: () => onChange(null) },
            { on: value !== null, title: 'Only these servers', help: 'Anything else is flagged', pick: () => onChange(value ?? []) },
          ].map((o) => (
            <label
              key={o.title}
              className={`flex cursor-pointer gap-2 rounded-lg border px-3 py-2 ${o.on ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'}`}
            >
              <input type="radio" name="mcp-list-mode" checked={o.on} onChange={o.pick} className="mt-0.5 accent-[var(--accent)]" />
              <span>
                <span className="block text-sm text-ink">{o.title}</span>
                <span className="block text-xs text-ink-3">{o.help}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {value !== null && (
        <>
          {list.length === 0 ? (
            <p className="mb-2 text-xs text-ink">⚠ The list is empty, so no MCP server is allowed: every one found is flagged.</p>
          ) : (
            <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Allowed MCP servers">
              {list.map((m) => (
                <li key={m} className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent-soft py-0.5 pr-1 pl-2.5 font-mono text-xs text-ink">
                  {m}
                  <button
                    type="button"
                    aria-label={`Remove ${m}`}
                    onClick={() => onChange(list.filter((x) => x !== m))}
                    className="rounded-full px-1.5 py-0.5 text-ink-2 hover:bg-surface"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form
            className="flex flex-wrap items-start gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (entry && !problem) {
                add(entry);
                setText('');
              }
            }}
          >
            <label htmlFor="mcp-add" className="sr-only">
              Add an MCP server
            </label>
            <input
              id="mcp-add"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="filesystem, api.githubcopilot.com, …"
              spellCheck={false}
              aria-invalid={!!problem}
              aria-describedby="mcp-add-help"
              className={`${input} w-64 max-w-full font-mono`}
            />
            <button type="submit" className={btn} disabled={!entry || !!problem}>
              Add
            </button>
          </form>
          <p id="mcp-add-help" className="mt-1 text-xs text-ink-3">
            {problem ? `⚠ ${problem}` : `Compared in lower case. ${list.length}/${MCP_LIST_MAX} entries.`}
          </p>

          {unused.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-xs text-ink-3">Seen on employees’ devices. Click to allow:</p>
              <ul className="flex flex-wrap gap-1.5">
                {unused.map((s) => (
                  <li key={s}>
                    <button
                      type="button"
                      onClick={() => add(s)}
                      className="rounded-full border border-dashed border-line px-2.5 py-0.5 font-mono text-xs text-ink-2 hover:border-accent hover:bg-surface-2 hover:text-ink"
                    >
                      + {s}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

/** What this scope's sensors actually enforce, with the scope each value comes from. */
function EffectivePanel({ effective: e, scopeName, isDefault }: { effective: Resolved; scopeName: string; isDefault: boolean }) {
  const row = (title: string, value: ReactNode, from: string) => (
    <div className="py-2">
      <dt className="flex items-center justify-between gap-2 text-xs text-ink-3">
        {title}
        {!isDefault && (
          <span className={`rounded-full px-1.5 text-[11px] ${from === scopeName ? 'bg-accent-soft text-ink' : 'bg-surface-2'}`}>
            {from === scopeName ? 'set here' : `from ${from}`}
          </span>
        )}
      </dt>
      <dd className="mt-0.5 text-sm text-ink">{value}</dd>
    </div>
  );
  return (
    <aside aria-label="What actually applies" className="border-t border-line bg-surface-2/50 px-4 py-4 xl:border-t-0 xl:border-l">
      <h3 className="text-sm font-semibold text-ink">What applies to {scopeName}</h3>
      <p className="mb-2 text-xs text-ink-3">Including your unsaved changes.</p>
      <dl className="divide-y divide-line">
        {row('Mode', <ModeTag mode={e.mode.value} />, e.mode.from)}
        {row('Data protected', <Chips items={(e.dlp_categories.value ?? []).map(label)} empty="Nothing" />, e.dlp_categories.from)}
        {row('Allowed tools', <Chips items={e.allowed_ai_tools.value ?? []} empty="None" />, e.allowed_ai_tools.from)}
        {row('Blocked tools', <Chips items={e.blocked_ai_tools.value ?? []} empty="None" />, e.blocked_ai_tools.from)}
        {row(
          'MCP allow list',
          e.allowed_mcp_servers.value ? (
            <Chips items={e.allowed_mcp_servers.value} empty="Empty: none allowed" />
          ) : (
            <span className="text-ink-3">No list</span>
          ),
          e.allowed_mcp_servers.from || 'Everyone',
        )}
        {row('If a scan fails', e.fail_mode.value === 'open' ? 'Allow and report' : 'Block', e.fail_mode.from)}
        {row('Suggested instead', e.approved_alternative.value ?? 'None', e.approved_alternative.from)}
        {row('Message', <span className="text-ink-2">“{e.coach_message.value}”</span>, e.coach_message.from)}
      </dl>
    </aside>
  );
}

// ---------------------------------------------------------------- add override

function AddOverride({
  list,
  onClose,
  onCreated,
  onOpenExisting,
}: {
  list: PolicyRecord[];
  onClose: () => void;
  onCreated: (p: PolicyRecord) => void;
  onOpenExisting: (id: string) => void;
}) {
  const [scope, setScope] = useState<'department' | 'employee'>('department');
  const [scopeId, setScopeId] = useState('');
  const departments = useDepartments();
  const employees = useEmployees();
  const create = useCreatePolicy();

  const existing = list.find((p) => p.scope === scope && p.scope_id === scopeId);
  const byDept = useMemo(() => {
    const m = new Map<string, { id: string; name: string }[]>();
    for (const e of employees.data ?? []) m.set(e.department, [...(m.get(e.department) ?? []), { id: e.id, name: e.name }]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [employees.data]);
  const has = (s: string, id: string) => list.some((p) => p.scope === s && p.scope_id === id);

  return (
    <Drawer
      title="Add an override"
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          {existing ? (
            <button type="button" className={btnPrimary} onClick={() => onOpenExisting(existing.id)}>
              Open the existing override
            </button>
          ) : (
            <button
              type="button"
              className={btnPrimary}
              disabled={!scopeId || create.isPending}
              onClick={() => create.mutate({ scope, scope_id: scopeId }, { onSuccess: onCreated })}
            >
              {create.isPending ? 'Creating…' : 'Create override'}
            </button>
          )}
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          {create.isError && (
            <span role="alert" className="text-xs text-ink">
              ⚠ {create.error.message}
            </span>
          )}
        </div>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        An override changes some settings for one department or one person. It starts by inheriting everything, so
        creating it changes nothing until you edit it.
      </p>

      <fieldset className="mb-4">
        <legend className="mb-2 text-xs font-semibold tracking-wide text-ink-3 uppercase">For</legend>
        <div className="flex gap-2">
          {(['department', 'employee'] as const).map((s) => (
            <label
              key={s}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                scope === s ? 'border-accent bg-accent-soft' : 'border-line'
              }`}
            >
              <input
                type="radio"
                name="scope"
                checked={scope === s}
                onChange={() => {
                  setScope(s);
                  setScopeId('');
                  create.reset();
                }}
                className="accent-[var(--accent)]"
              />
              {s === 'department' ? 'A department' : 'One employee'}
            </label>
          ))}
        </div>
      </fieldset>

      <label htmlFor="scope-id" className="flex flex-col gap-1 text-xs text-ink-3">
        {scope === 'department' ? 'Department' : 'Employee'}
        {scope === 'department' ? (
          <select id="scope-id" value={scopeId} onChange={(e) => setScopeId(e.target.value)} className={`${input} text-sm`}>
            <option value="">Choose…</option>
            {(departments.data ?? []).map((d) => (
              <option key={d.name} value={d.name}>
                {d.name} ({d.employee_count}){has('department', d.name) ? ': has an override' : ''}
              </option>
            ))}
          </select>
        ) : (
          <select id="scope-id" value={scopeId} onChange={(e) => setScopeId(e.target.value)} className={`${input} text-sm`}>
            <option value="">Choose…</option>
            {byDept.map(([dept, people]) => (
              <optgroup key={dept} label={dept}>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {has('employee', p.id) ? ': has an override' : ''}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </label>
      {(departments.isError || employees.isError) && (
        <p role="alert" className="mt-2 text-xs text-ink">
          ⚠ Couldn’t load the list. Close and try again.
        </p>
      )}
      {existing && (
        <p role="status" className="mt-3 text-sm text-ink">
          {existing.scope_name} already has an override. Open it to change it.
        </p>
      )}
    </Drawer>
  );
}
