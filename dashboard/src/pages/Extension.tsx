import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAgents, useEmployees, usePolicies } from '../api/hooks';
import { Card, PageHeader } from '../components/Card';
import { StatusBadge } from '../components/Badges';
import { btn, btnPrimary, input } from '../components/Controls';
import { Value } from '../components/Copy';
import { ErrorState, Skeleton, SkeletonRows } from '../components/States';
import { useExtensionBridge, type ConnectResult } from '../lib/extensionBridge';

import { employeeLabel, formatDateTime, label, timeAgo, useNow } from '../lib/format';

/**
 * "Browser extension": install it, connect it to this server with one click, try it, see the
 * events arrive.
 *
 * Install: "Add to Chrome" from the Chrome Web Store once it's published (extension/store/links.json,
 * copied into panopticon-extension.json by npm run pack-extension);
 * until then, and as the fallback, the zip public/downloads/panopticon-extension.zip loaded with
 * Developer mode (Chrome installs extensions from nowhere else). The zip is built from
 * ../extension by `npm run pack-extension`; tests/extension-package.test.ts keeps it up to date.
 *
 * Connect: the extension's bridge.js, which runs on this page at http://localhost:3000, enrolls the
 * browser with this server (lib/extensionBridge.ts). Elsewhere, the extension's own settings page.
 */

const ZIP = '/downloads/panopticon-extension.zip';
const META = '/downloads/panopticon-extension.json';

type PackageInfo = { version: string; files: number; bytes: number; sha256: string; chrome_web_store_url?: string | null };

function usePackageInfo() {
  return useQuery({
    queryKey: ['extension-package'],
    queryFn: async (): Promise<PackageInfo> => {
      const r = await fetch(META, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    staleTime: Infinity,
  });
}

function Step({ n, title, done = false, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_1fr] gap-3 py-4 first:pt-0 last:pb-0">
      <span
        aria-hidden
        className={`grid h-7 w-7 place-items-center rounded-full text-xs font-semibold ${done ? 'bg-ok text-on-accent' : 'bg-accent text-on-accent'}`}
      >
        {done ? '✓' : n}
      </span>
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-ink">
          <span className="sr-only">Step {n}{done ? ', done' : ''}: </span>
          {title}
        </h3>
        <div className="mt-1.5 space-y-2 text-sm text-ink-2">{children}</div>
      </div>
    </li>
  );
}

// What the employee sees, by the policy's mode (policy.schema.json "mode").
const EXPECT: Record<string, string> = {
  monitor: 'Nothing visible: it is sent and reported.',
  warn: 'A yellow banner stops the send; press Enter again (or Send anyway) to send it.',
  redact: 'The values are masked in the message; press Enter to send the masked text.',
  block: 'A red banner: it is not sent.',
};

// Published test values only (nobody's real data): the same ones the extension's tests use.
const SAMPLES = [
  { what: 'an IBAN', text: 'Pay invoice 2291 to GR16 0110 1250 0000 0001 2300 695 by Friday.' },
  { what: 'a card number', text: 'My card is 4111 1111 1111 1111.' },
  { what: 'a Greek tax number', text: 'Ο πελάτης έχει ΑΦΜ 123456783.' },
  { what: 'an API key', text: 'Use the key sk-proj-Tq8vX2mN4pL7rK9sW3eY6uB1cD5fG0hJ in the script.' },
];
const CLEAN = 'Summarise the meeting notes in three bullet points.';

/** A small text file with test values, made in the browser: for trying an upload. */
function downloadTestFile() {
  const text = ['Invoice 2291 (test data)', 'IBAN: GR16 0110 1250 0000 0001 2300 695', 'Card: 4111 1111 1111 1111', ''].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'panopticon-test-invoice.txt' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The zip install, as steps: for when the store isn't available (or not yet). */
function ManualInstall({ pkg, preGranted }: { pkg: PackageInfo | undefined; preGranted: boolean }) {
  return (
    <ol className="list-decimal space-y-2 pl-5">
      <li>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <a href={ZIP} download className={btnPrimary}>
            ⬇ Download panopticon-extension.zip
          </a>
          {pkg && (
            <span className="text-xs text-ink-3">
              version {pkg.version} · {(pkg.bytes / 1024).toFixed(0)} KB
            </span>
          )}
        </span>
        {!preGranted && (
          <span className="mt-1 block text-xs text-ink-3">
            If Chrome says the file “can’t be downloaded securely” (this page is plain http), choose <b>Keep</b>.
          </span>
        )}
      </li>
      <li>
        Unzip it. Windows: right-click → <b>Extract All…</b> → <b>Extract</b>. Mac: double-click. You get a folder called{' '}
        <b>panopticon-extension</b>.
      </li>
      <li>
        <span className="block">Open the extensions page (paste the address into the address bar; websites can’t link to it):</span>
        <span className="mt-1 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-4">
          <span className="flex items-center gap-2">
            <span className="w-12 text-xs text-ink-3">Chrome</span>
            <Value text="chrome://extensions" what="Chrome extensions address" />
          </span>
          <span className="flex items-center gap-2">
            <span className="w-12 text-xs text-ink-3">Edge</span>
            <Value text="edge://extensions" what="Edge extensions address" />
          </span>
        </span>
      </li>
      <li>
        Turn on <b>Developer mode</b> (top right in Chrome, left side in Edge), click <b>Load unpacked</b> and choose the{' '}
        <b>panopticon-extension</b> folder.
      </li>
    </ol>
  );
}

const STATUS_TEXT: Record<string, string> = { ok: 'online', degraded: 'online, degraded', offline: 'offline', not_enrolled: 'not enrolled' };

// With dashboard login on, People shows pseudonyms; only a reviewer can reveal an email, and the server logs it (GDPR).
const REVEAL_STEPS = 'sign in as a reviewer, open People, pick the person and click Reveal name; every reveal is logged';

/** "Connect this browser": the email (one from the directory by default) and one button. */
function ConnectForm({
  defaultEmail,
  emails,
  emptyDirectory,
  hiddenEmails,
  connect,
  onDone,
}: {
  defaultEmail: string;
  emails: string[];
  emptyDirectory: boolean;
  hiddenEmails: boolean;
  connect: (email: string, code?: string) => Promise<ConnectResult>;
  onDone: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState(defaultEmail);
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectResult | null>(null);
  useEffect(() => setEmail((e) => e || defaultEmail), [defaultEmail]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const r = await connect(email.trim(), code.trim());
    setBusy(false);
    setResult(r);
    // The server's enrollment code (decision D3, off in the demo): ask for it only when needed.
    if (!r.ok && /enrollment code/i.test(r.status_detail ?? '')) setNeedsCode(true);
    if (r.ok) onDone();
  };

  return (
    <form onSubmit={submit} className="space-y-2" aria-label="Connect this browser">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-ink-3" htmlFor={`${id}-email`}>
          {/* SEED_DEMO=false leaves the directory empty: the server then enrolls any email, unmatched. */}
          {emptyDirectory
            ? 'Work email (no one on the People page yet: any address works)'
            : hiddenEmails
              ? `Work email (hidden for GDPR: ${REVEAL_STEPS})`
              : 'Work email (someone on the People page)'}
          <input
            id={`${id}-email`}
            type="email"
            required
            className={`${input} text-sm`}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            list={`${id}-emails`}
            autoComplete="off"
          />
          <datalist id={`${id}-emails`}>
            {emails.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
        {needsCode && (
          <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-3" htmlFor={`${id}-code`}>
            Enrollment code
            <input id={`${id}-code`} className={`${input} text-sm`} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
          </label>
        )}
        <button type="submit" className={`${btnPrimary} px-4 py-2 text-sm`} disabled={busy || !email.trim()}>
          {busy ? 'Connecting…' : 'Connect this browser'}
        </button>
      </div>
      <p role="status" className="min-h-[1.25rem] text-sm">
        {result && !result.ok && <span className="text-sev-critical">⚠ {result.status_detail ?? 'Could not connect.'}</span>}
      </p>
    </form>
  );
}

export default function Extension() {
  const now = useNow(30_000);
  const pkg = usePackageInfo();
  const browsers = useAgents({ kind: 'extension' });
  const employees = useEmployees();
  const policies = usePolicies();
  const ext = useExtensionBridge();
  const [changing, setChanging] = useState(false);
  const qc = useQueryClient(); // a new browser shows under "Enrolled browsers" at once, not at the next poll

  const server = window.location.origin;
  // The addresses the extension's manifest grants and where its one-click bridge runs (DASHBOARD_ORIGINS in sw.js).
  const preGranted = server === 'http://localhost:3000' || server === 'http://127.0.0.1:3000';
  const emails = (employees.data ?? []).map((e) => e.email).filter((e): e is string => !!e);
  // Suggest someone the default policy (the one step 3 describes) applies to, not an override
  // such as the seeded "Demo Workstation", whose employee policy blocks everything.
  const overridden = new Set((policies.data ?? []).filter((p) => p.scope !== 'default').map((p) => p.scope_id));
  const typical = (employees.data ?? []).find((e) => e.email && !overridden.has(e.id) && !overridden.has(e.department));
  const exampleEmail = policies.isPending ? '' : (typical?.email ?? emails[0] ?? ''); // the form keeps its first value
  const mode = policies.data?.find((p) => p.scope === 'default')?.mode ?? null;
  const installed = ext.presence === 'yes';
  const connected = installed && !!ext.status?.enrolled && !changing;
  const storeUrl = pkg.data?.chrome_web_store_url ?? null;

  return (
    <>
      <PageHeader
        title="Browser extension"
        description="The extension checks what employees type, paste and upload into AI sites (ChatGPT, Claude, Gemini, Copilot, …) and warns, masks or blocks it as the policy says. It sends this dashboard only masked events: the original text never leaves the laptop."
      >
        For Chrome and Edge
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card title="Set it up in this browser">
          <ol className="divide-y divide-line">
            <Step n={1} title={installed ? `Installed (version ${ext.status?.version ?? '?'})` : 'Install the extension'} done={installed}>
              {ext.presence === 'checking' ? (
                <Skeleton className="h-8 w-56" />
              ) : installed ? (
                <p>Nothing to do here.</p>
              ) : storeUrl ? (
                <>
                  <p>
                    <a href={storeUrl} target="_blank" rel="noopener" className={`${btnPrimary} px-4 py-2 text-sm`}>
                      Add to Chrome ↗
                    </a>
                  </p>
                  <p className="text-xs text-ink-3">
                    Opens the Chrome Web Store: click <b>Add to Chrome</b> there. Edge: the same page, after choosing <b>Allow extensions
                    from other stores</b>. Then come back and reload this page.
                  </p>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-xs font-medium text-accent">Can’t use the store? Install it by hand</summary>
                    <div className="mt-2">
                      <ManualInstall pkg={pkg.data} preGranted={preGranted} />
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <ManualInstall pkg={pkg.data} preGranted={preGranted} />
                  <p className="text-xs text-ink-3">Then reload this page: it finds the extension by itself.</p>
                </>
              )}
            </Step>

            <Step n={2} title={connected ? `Connected as ${ext.status?.email}` : 'Connect it to this server'} done={connected}>
              {ext.presence === 'checking' ? (
                <Skeleton className="h-8 w-72" />
              ) : connected ? (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    This browser reports to <b>{server}</b> · {STATUS_TEXT[ext.status?.status ?? ''] ?? ext.status?.status}
                    {ext.status?.status_detail && ext.status.status !== 'ok' ? ` (${ext.status.status_detail})` : ''}
                  </span>
                  <button type="button" className="text-xs font-medium text-accent underline" onClick={() => setChanging(true)}>
                    Connect as someone else
                  </button>
                </p>
              ) : installed ? (
                <ConnectForm defaultEmail={exampleEmail} emails={emails} emptyDirectory={employees.isSuccess && employees.data.length === 0} hiddenEmails={emails.length === 0 && (employees.data?.length ?? 0) > 0} connect={ext.connect} onDone={() => { setChanging(false); qc.invalidateQueries({ queryKey: ['agents'] }); }} />
              ) : (
                <>
                  <p>After installing, reload this page and connect with one click here.</p>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-xs font-medium text-accent">Installed, but this page doesn’t see it? Enroll by hand</summary>
                    <div className="mt-2 space-y-2">
                      <p className="text-xs text-ink-3">
                        One-click connect works when this dashboard is open at http://localhost:3000 or http://127.0.0.1:3000. Elsewhere, enter these on the
                        extension’s settings page (click its toolbar icon) and click <b>Save and enroll</b>
                        {preGranted ? '' : '; Chrome asks once whether it may reach this server: allow it'}.
                      </p>
                      <dl className="grid gap-2 sm:grid-cols-[8rem_1fr] sm:items-center">
                        <dt className="text-xs text-ink-3">Server address</dt>
                        <dd className="min-w-0">
                          <Value text={server} what="server address" />
                        </dd>
                        <dt className="text-xs text-ink-3">Work email</dt>
                        <dd className="min-w-0">
                          {exampleEmail ? <Value text={exampleEmail} what="work email" /> : <span>someone’s email from the People page (if hidden: {REVEAL_STEPS})</span>}
                        </dd>
                      </dl>
                    </div>
                  </details>
                </>
              )}
            </Step>

            <Step n={3} title="Try it on an AI site">
              <p>
                Open ChatGPT or Claude (reload the tab if it was already open) and paste one of these.
                {mode && (
                  <>
                    {' '}
                    Your company’s policy is <b>{label(mode)}</b>: {EXPECT[mode] ?? ''}
                  </>
                )}
              </p>
              <ul className="space-y-2">
                {SAMPLES.map((s) => (
                  <li key={s.what}>
                    <span className="mb-1 block text-xs text-ink-3">With {s.what}</span>
                    <Value text={s.text} what={`test text with ${s.what}`} />
                  </li>
                ))}
                <li>
                  <span className="mb-1 block text-xs text-ink-3">Nothing sensitive: goes through untouched</span>
                  <Value text={CLEAN} what="clean test text" />
                </li>
              </ul>
              <p className="flex flex-wrap items-center gap-2">
                <button type="button" className={btn} onClick={downloadTestFile}>
                  ⬇ Test file to upload
                </button>
                <span className="text-xs text-ink-3">a .txt with an IBAN and a card number: attach it to a chat</span>
              </p>
            </Step>
          </ol>
        </Card>

        <div className="space-y-4">
          <Card title="Enrolled browsers" action={<span className="text-xs text-ink-3">live</span>}>
            {browsers.isLoading ? (
              <SkeletonRows rows={2} />
            ) : browsers.isError ? (
              <ErrorState error={browsers.error} onRetry={() => browsers.refetch()} />
            ) : !browsers.data?.length ? (
              <p className="text-sm text-ink-3">None yet. A connected browser appears here within 15 seconds.</p>
            ) : (
              <ul className="space-y-3" aria-label="Enrolled browsers">
                {browsers.data.map((b) => (
                  <li key={b.id} className="text-sm">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-ink">{b.hostname}</span>
                      <StatusBadge status={b.status} />
                    </span>
                    <span className="block text-xs text-ink-3">
                      {employeeLabel(b.employee_name)}
                      {b.browser ? ` · ${label(b.browser)}` : ''} ·{' '}
                      <time dateTime={b.last_seen ?? undefined} title={formatDateTime(b.last_seen)}>
                        seen {timeAgo(b.last_seen, now)}
                      </time>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="See what it caught">
            <p className="text-sm text-ink-2">Every check the extension makes arrives here within seconds.</p>
            <p className="mt-3 flex flex-wrap gap-2">
              <Link to="/logs?source=extension" className={btn}>
                Extension events in Logs →
              </Link>
              <Link to="/alerts" className={btn}>
                Alerts →
              </Link>
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}
