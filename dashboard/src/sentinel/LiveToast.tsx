import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { keys } from '../api/hooks';
import { Icon } from './icons';
import { attemptLink, liveStore, useLiveState } from './liveActivity';
import { transitionView } from './motion';

/** The one grouped toast for fresh stopped sensitive attempts. Not a live region itself: the burst is announced once, below. */
export function LiveToast() {
  const { toast, announcement } = useLiveState();
  const navigate = useNavigate();
  const client = useQueryClient();
  return <>
    {toast && <div className="s-toast s-live-toast" key={toast.id} data-live-toast={toast.count} data-outcome={toast.latest.action_taken}
      onPointerEnter={() => liveStore.hold(true)} onPointerLeave={() => liveStore.hold(false)}
      onFocus={() => liveStore.hold(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) liveStore.hold(false); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); liveStore.dismiss(); } }}>
      <Icon name="activity" /><span>{toast.text}</span>
      <button className="s-toast-undo" onClick={() => {
        client.setQueryData(keys.event(toast.latest.event_id), toast.latest);
        liveStore.dismiss();
        transitionView('route', () => navigate(attemptLink(toast.latest)));
      }}>Open attempt</button>
      <button className="s-icon-button" aria-label="Close notification" onClick={() => liveStore.dismiss()}><Icon name="close" /></button>
    </div>}
    <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
  </>;
}
