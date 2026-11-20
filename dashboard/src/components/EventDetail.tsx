import { useEvent } from '../api/hooks';
import type { StoredEvent } from '../api/schema';
import { EvidenceContent, EventBadges } from '../sentinel/presentation';
import { Drawer } from './Drawer';
import { ErrorState, SkeletonRows } from './States';

export function EventDrawer({ eventId, seed, onClose }: { eventId: string; seed?: StoredEvent; onClose: () => void }) {
  const query = useEvent(eventId, seed);
  return <Drawer title="Event details" onClose={onClose}>
    {query.data ? <div><EventBadges event={query.data} /><EvidenceContent event={query.data} showAlertLink /></div> : query.isError
      ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : <SkeletonRows rows={8} />}
  </Drawer>;
}
