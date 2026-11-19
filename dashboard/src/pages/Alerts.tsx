import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAlertsPaged, useOverview, useSession, useUpdateAlert } from '../api/hooks';
import type { Alert, AlertStatus, Severity } from '../api/schema';
import { SeverityBadge } from '../components/Badges';
import { Card, PageHeader } from '../components/Card';
import { btn, btnPrimary, input, Select } from '../components/Controls';
import { Drawer } from '../components/Drawer';
import { EventDetail } from '../components/EventDetail';
import { eventSummary } from '../components/EventRow';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { employeeLabel, formatDateTime, label, timeAgo, useNow } from '../lib/format';

const STATUSES: AlertStatus[] = ['new', 'reviewed', 'dismissed'];
const SEV_RANK: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };
const DONE_TEXT: Record<AlertStatus, string> = { new: 'Reopened', reviewed: 'Marked as reviewed', dismissed: 'Dismissed' };

type Flash = { id: string; status: AlertStatus; previous: AlertStatus };

export default function Alerts() {
  const [params, setParams] = useSearchParams();
  const status = (STATUSES.find((s) => s === params.get('status')) ?? 'new') as AlertStatus;
  const severity = params.get('severity') ?? '';
  const selectedId = params.get('id');
  const now = useNow();
  const [flash, setFlash] = useState<Flash | null>(null);

  const overview = useOverview();
  const query = useAlertsPaged({ status, severity });
  const undo = useUpdateAlert();

  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const loaded = query.data?.pages.flatMap((p) => p.items) ?? [];
  // The queue is worked most severe first; the other tabs stay newest first.
  const items =
    status === 'new'
      ? [...loaded].sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.created_at.localeCompare(a.created_at))
      : loaded;
  const selected = selectedId ? items.find((a) => a.id === selectedId) : undefined;
  const missing = !!selectedId && !selected && query.isSuccess && !query.isFetching;

  return (
    <>
      <PageHeader
        title="Alerts"
        description="The events that need a person: everything scored high or critical. Open one, see what happened, mark it reviewed or dismiss it."
        howIntro="From an event to a decision by a person:"
        how={[
          {
            icon: 'analytics',
            title: 'Every event is scored',
            text: 'From 0 to 100: the most sensitive data in it (a card number weighs more than an email) plus how risky the AI tool is.',
            example: 'IBAN 35 + ChatGPT 30 = 65',
          },
          {
            icon: 'alerts',
            title: 'High or critical opens an alert',
            text: 'High is 50 to 74, critical 75 and up. Blocking doesn’t lower the score: a blocked attempt is still an attempt.',
            example: '65 → High → a new alert here',
          },
          {
            icon: 'employees',
            title: 'A person decides',
            text: 'Open it, read the masked snippet, then mark it reviewed or dismiss it, with a note. Who did it and when is kept.',
            example: 'Reviewed by analyst · “trained, no leak”',
          },
        ]}
      >
        Refreshes every 15 s
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div role="group" aria-label="Alert status" className="flex rounded-lg border border-line bg-surface p-0.5">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => set({ status: s === 'new' ? null : s, id: null })}
              className={`rounded-md px-3 py-1.5 text-sm ${
                status === s ? 'bg-accent-soft font-semibold text-ink' : 'text-ink-2 hover:bg-surface-2'
              }`}
            >
              {label(s)}
              {s === 'new' && overview.data && (
                <span className="ml-1.5 rounded-full bg-surface-2 px-1.5 py-0.5 text-xs text-ink-2 tabular-nums">
                  {overview.data.open_alerts}
                </span>
              )}
            </button>
          ))}
        </div>
        <Select
          id="severity"
          label="Severity"
          value={severity}
          onChange={(v) => set({ severity: v || null })}
          options={[
            { value: 'critical', label: 'Critical' },
            { value: 'high', label: 'High' },
          ]}
        />
      </div>

      {flash && (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-accent-soft px-4 py-2 text-sm text-ink">
          <span>✓ {DONE_TEXT[flash.status]}.</span>
          <span className="flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={undo.isPending}
              onClick={() => undo.mutate({ id: flash.id, status: flash.previous }, { onSuccess: () => setFlash(null) })}
            >
              Undo
            </button>
            <button type="button" className={btn} onClick={() => setFlash(null)} aria-label="Hide this message">
              ✕
            </button>
          </span>
        </div>
      )}
      {missing && (
        <p role="status" className="mb-3 rounded-lg border border-line bg-surface-2 px-4 py-2 text-sm text-ink-2">
          That alert isn’t in the “{label(status)}” list. It may have been reviewed or dismissed; check the other tabs.
        </p>
      )}

      <Card bodyClassName="">
        {query.isLoading ? (
          <div className="p-4">
            <SkeletonRows rows={6} />
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          status === 'new' ? (
            <EmptyState title="The queue is empty">No alerts are waiting for review{severity && ' at this severity'}.</EmptyState>
          ) : (
            <EmptyState title={`No ${status} alerts`} />
          )
        ) : (
          <>
            <ul className="divide-y divide-line">
              {items.map((a) => (
                <li key={a.id}>
                  <AlertRow alert={a} now={now} active={a.id === selectedId} onOpen={() => set({ id: a.id })} />
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <div className="border-t border-line p-3 text-center">
                <button type="button" className={btn} disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
                  {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </>
        )}
      </Card>

      {selected && (
        <AlertPanel
          key={selected.id}
          alert={selected}
          onClose={() => set({ id: null })}
          onDone={(next) => {
            setFlash({ id: selected.id, status: next, previous: selected.status });
            set({ id: null });
          }}
        />
      )}
    </>
  );
}

function AlertRow({ alert: a, now, active, onOpen }: { alert: Alert; now: number; active: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active || undefined}
      className={`flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-surface-2 sm:flex-row sm:items-start sm:gap-4 ${
        active ? 'bg-accent-soft' : ''
      }`}
    >
      <span className="flex shrink-0 items-center gap-2 sm:w-28 sm:flex-col sm:items-start">
        <SeverityBadge severity={a.severity} />
        <time dateTime={a.created_at} title={formatDateTime(a.created_at)} className="text-xs text-ink-3">
          {timeAgo(a.created_at, now)}
        </time>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">
          {employeeLabel(a.event.employee_name)}
          {a.event.department && <span className="font-normal text-ink-3"> · {a.event.department}</span>}
        </span>
        <span className="block truncate text-sm text-ink-2">{eventSummary(a.event)}</span>
        {a.event.redacted_snippet && (
          <span className="mt-1 block truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs text-ink-2">
            {a.event.redacted_snippet}
          </span>
        )}
        {a.status !== 'new' && (
          <span className="mt-1 block text-xs text-ink-3">
            {label(a.status)} by {a.reviewed_by ?? 'unknown'} · {timeAgo(a.reviewed_at, now)}
            {a.note && <> · “{a.note}”</>}
          </span>
        )}
      </span>
      <span className="shrink-0 text-xs text-ink-3">{a.event.hostname}</span>
    </button>
  );
}

/**
 * Reviewer name: with dashboard login on (D4) the server records the signed-in user and ignores
 * the body, so the name box is only shown when login is off; then it's free text, remembered here.
 */
const REVIEWER_KEY = 'panopticon.reviewer';
function savedReviewer() {
  try {
    return localStorage.getItem(REVIEWER_KEY) ?? '';
  } catch {
    return '';
  }
}

function AlertPanel({ alert: a, onClose, onDone }: { alert: Alert; onClose: () => void; onDone: (s: AlertStatus) => void }) {
  const [note, setNote] = useState(a.note ?? '');
  const [reviewer, setReviewer] = useState(savedReviewer);
  const update = useUpdateAlert();
  const signedInAs = useSession().data?.username ?? null;

  const act = (status: AlertStatus) => {
    const name = signedInAs ? '' : reviewer.trim();
    try {
      if (name) localStorage.setItem(REVIEWER_KEY, name);
    } catch {
      // storage unavailable; the name still goes with this request
    }
    update.mutate(
      { id: a.id, status, note: note.trim() || null, ...(name && status !== 'new' ? { reviewed_by: name } : {}) },
      { onSuccess: () => onDone(status) },
    );
  };

  return (
    <Drawer
      title={`${label(a.severity)} alert · ${employeeLabel(a.event.employee_name)}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          {a.status === 'new' ? (
            <>
              <button type="button" className={btnPrimary} disabled={update.isPending} onClick={() => act('reviewed')}>
                ✓ Mark reviewed
              </button>
              <button type="button" className={btn} disabled={update.isPending} onClick={() => act('dismissed')}>
                Dismiss
              </button>
            </>
          ) : (
            <>
              <button type="button" className={btnPrimary} disabled={update.isPending} onClick={() => act(a.status)}>
                Save note
              </button>
              <button type="button" className={btn} disabled={update.isPending} onClick={() => act('new')}>
                ↺ Reopen
              </button>
            </>
          )}
          {update.isPending && <span className="text-xs text-ink-3">Saving…</span>}
          {update.isError && (
            <span role="alert" className="text-xs text-ink">
              ⚠ {update.error.message}
            </span>
          )}
        </div>
      }
    >
      <p className="mb-4 text-xs text-ink-3">
        Raised {formatDateTime(a.created_at)}
        {a.status !== 'new' && (
          <>
            {' '}
            · {label(a.status)} by {a.reviewed_by ?? 'unknown'} on {formatDateTime(a.reviewed_at)}
          </>
        )}
      </p>

      <EventDetail event={a.event} showAlertLink={false} />

      <section className="mt-5 space-y-3">
        <h3 className="text-xs font-semibold tracking-wide text-ink-3 uppercase">Review</h3>
        <label htmlFor="alert-note" className="flex flex-col gap-1 text-xs text-ink-3">
          Note (optional)
          <textarea
            id="alert-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            rows={3}
            placeholder="What you found or did, for the next analyst"
            className={`${input} text-sm`}
          />
        </label>
        {signedInAs ? (
          <p className="text-xs text-ink-3">
            Recorded as reviewed by <span className="font-medium text-ink">{signedInAs}</span> (you are signed in).
          </p>
        ) : (
          <label htmlFor="alert-reviewer" className="flex flex-col gap-1 text-xs text-ink-3">
            Your name
            <input
              id="alert-reviewer"
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
              maxLength={100}
              placeholder="analyst"
              className={`${input} text-sm`}
            />
          </label>
        )}
      </section>
    </Drawer>
  );
}
