import type { StoredEvent } from '../api/schema';
import { ScrollBox } from './ScrollBox';
import { employeeLabel, formatDateTime, label, timeAgo } from '../lib/format';
import { AccountTag, SeverityBadge } from './Badges';
import { eventSentence } from '../sentinel/model';
import { Outcome } from '../sentinel/presentation';
import { Tooltip } from '../sentinel/Tooltip';

/**
 * Events as a table that scrolls inside its own box. The summary cell holds a real button,
 * so keyboard users can Tab to a row and press Enter; mouse users can click anywhere on it.
 */
export function EventTable({
  events,
  onOpen,
  now,
  hideEmployee = false,
}: {
  events: StoredEvent[];
  onOpen: (e: StoredEvent) => void;
  now: number;
  hideEmployee?: boolean;
}) {
  // Device sits under Source (one column less), so the table fits a laptop screen without scrolling.
  const heads = ['Time', 'Severity', ...(hideEmployee ? [] : ['Employee']), 'AI tool', 'What happened', 'Action', 'Account', 'Source · device'];
  return (
    <ScrollBox label="Events table">
      <table className="w-full min-w-[940px] text-left text-sm">
        <thead className="bg-surface-2 text-xs text-ink-3">
          <tr>
            {heads.map((h) => (
              <th key={h} scope="col" className="px-4 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {events.map((e) => (
            <tr key={e.event_id} onClick={() => onOpen(e)} className="cursor-pointer align-top hover:bg-surface-2/60">
              <td className="px-4 py-2.5 whitespace-nowrap text-ink-2">
                <Tooltip content={formatDateTime(e.occurred_at)}>
                  <time dateTime={e.occurred_at}>
                    {timeAgo(e.occurred_at, now)}
                  </time>
                </Tooltip>
              </td>
              <td className="px-4 py-2.5">
                <SeverityBadge severity={e.severity} />
              </td>
              {!hideEmployee && (
                <td className="px-4 py-2.5">
                  <span className={e.employee_name ? 'text-ink' : 'text-ink-3 italic'}>{employeeLabel(e.employee_name)}</span>
                  {e.department && <span className="block text-xs text-ink-3">{e.department}</span>}
                </td>
              )}
              <td className="px-4 py-2.5 whitespace-nowrap text-ink-2">
                {e.ai_tool || e.mcp?.client || <span className="text-ink-3">—</span>}
              </td>
              <td className="max-w-[340px] px-4 py-2.5">
                <Tooltip content="Open details">
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onOpen(e);
                    }}
                    className="block w-full truncate text-left font-medium text-ink hover:text-accent"
                  >
                    {eventSentence(e)}
                  </button>
                </Tooltip>
                {e.redacted_snippet && (
                  <span className="block truncate font-mono text-xs text-ink-3">{e.redacted_snippet}</span>
                )}
              </td>
              <td className="px-4 py-2.5">
                <Outcome action={e.action_taken} />
              </td>
              <td className="px-4 py-2.5">
                <AccountTag account={e.account} />
              </td>
              <td className="px-4 py-2.5 whitespace-nowrap text-ink-2">
                {label(e.source)}
                <span className="block text-xs text-ink-3">{e.hostname}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollBox>
  );
}
