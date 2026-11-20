import { timeAgo } from '../../lib/format';
import type { SearchItem } from './index';

/**
 * The short second line under a search result. An identifier is shown only when nothing better exists
 * (and never when it is a UUID), because a person reading results cannot use a UUID.
 */
export function detailLine(item: SearchItem, now = Date.now()): string | undefined {
  const lead = item.members?.[0];
  if (item.kind === 'Incident' && lead) {
    const who = lead.event.employee_name || lead.event.hostname || 'Unassigned device';
    return `${who} · ${timeAgo(lead.event.occurred_at, now)}`;
  }
  if (item.detail) return item.detail;
  const id = item.identifier;
  return id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : undefined;
}
