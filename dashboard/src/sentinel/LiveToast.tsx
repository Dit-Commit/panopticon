import type { CSSProperties } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { keys } from '../api/hooks';
import { Icon } from './icons';
import { timeAgo } from '../lib/format';
import { attemptLink, liveStore, TOAST_MS, toastParts, useLiveState } from './liveActivity';
import { transitionView } from './motion';

/** The one grouped toast for fresh stopped sensitive attempts. Not a live region itself: the burst is announced once, below. */
export function LiveToast() {
  const { toast, announcement } = useLiveState();
  const navigate = useNavigate();
  const client = useQueryClient();
  return <>
    {toast && <div className="s-toast s-live-toast" key={toast.id} data-live-toast={toast.count} data-outcome={toast.latest.action_taken}
      style={{ '--toast-ms': `${TOAST_MS}ms` } as CSSProperties}
      onPointerEnter={() => liveStore.hold(true)} onPointerLeave={() => liveStore.hold(false)}
      onFocus={() => liveStore.hold(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) liveStore.hold(false); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); liveStore.dismiss(); } }}>
      <ToastBody toast={toast} />
      <button className="s-toast-undo" onClick={() => {
        client.setQueryData(keys.event(toast.latest.event_id), toast.latest);
        liveStore.dismiss();
        transitionView('route', () => navigate(attemptLink(toast.latest)));
      }}>Open attempt</button>
      <button className="s-icon-button" aria-label="Close notification" onClick={() => liveStore.dismiss()}><Icon name="close" /></button>
      <i className="s-toast-timer" aria-hidden="true" />
    </div>}
    <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
  </>;
}

function ToastBody({ toast }: { toast: NonNullable<ReturnType<typeof useLiveState>['toast']> }) {
  const parts = toastParts(toast.count, toast.latest);
  const stopped = toast.latest.action_taken === 'blocked' || toast.latest.action_taken === 'redacted';
  return <>
    <span className="s-toast-badge" data-tone={stopped ? 'stopped' : toast.latest.action_taken === 'warned' ? 'warned' : 'logged'} aria-hidden="true"><Icon name={stopped ? 'stop' : 'warned'} /></span>
    <span className="s-toast-text">
      <strong><b className="s-toast-outcome">{parts.outcome}</b> · {parts.headline}</strong>
      <small>{parts.who} · {timeAgo(toast.latest.occurred_at)}</small>
    </span>
  </>;
}
