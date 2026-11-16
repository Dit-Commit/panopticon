import type { StoredEvent } from '../api/schema';
import { employeeLabel, formatBytes, formatDateTime, label, timeAgo } from '../lib/format';
import { ActionBadge, SeverityBadge } from './Badges';

/** One-line description of what happened, per event type. Never shows raw content. */
/** The `mcp` object from contract branch contract/mcp-and-pii; typed loosely until `npm run types` picks it up. */
export type McpInfo = { client: string; name: string; transport: string; target: string };
export const mcpOf = (e: StoredEvent): McpInfo | undefined => (e as StoredEvent & { mcp?: McpInfo }).mcp;

export function eventSummary(e: StoredEvent): string {
  const tool = e.ai_tool ?? e.domain ?? 'unknown tool';
  if ((e.event_type as string) === 'mcp_server') {
    const m = mcpOf(e);
    return m ? `MCP server “${m.name}” in ${m.client} (${m.transport}${m.target ? ` → ${m.target}` : ''})` : 'MCP server found';
  }
  switch (e.event_type) {
    case 'dlp_match': {
      const cats = (e.dlp_matches ?? []).map((m) => (m.count > 1 ? `${m.count}× ${label(m.category)}` : label(m.category)));
      return `${cats.join(', ') || 'Sensitive data'} → ${tool}`;
    }
    case 'upload':
      return e.upload
        ? `Uploaded ${e.upload.file_name} (${formatBytes(e.upload.size_bytes)}) → ${tool}`
        : `File upload → ${tool}`;
    case 'local_ai_exposed':
      return e.local_ai
        ? `${e.local_ai.server ?? 'Model server'} listening on ${e.local_ai.bind_address}:${e.local_ai.port}`
        : 'Local model server exposed';
    case 'ai_access':
      return `Opened ${tool}`;
    default: {
      // EDR events
      const chain = e.process_chain?.join(' › ');
      const top = e.evidence?.[0]?.detail;
      return `${label(e.event_type)}${chain ? ` (${chain})` : ''}${top ? `: ${top}` : ''}`;
    }
  }
}

export function EventRow({ event: e, fresh, now }: { event: StoredEvent; fresh?: boolean; now: number }) {
  return (
    <li className={`flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-3 ${fresh ? 'flash-in' : ''}`}>
      <div className="flex shrink-0 items-center gap-2 sm:w-28 sm:flex-col sm:items-start">
        <SeverityBadge severity={e.severity} />
        <time
          dateTime={e.occurred_at}
          title={formatDateTime(e.occurred_at)}
          className="text-xs text-ink-3 tabular-nums"
        >
          {timeAgo(e.occurred_at, now)}
        </time>
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink">
          <span className="font-medium">{employeeLabel(e.employee_name)}</span>
          {e.department && <span className="text-ink-3"> · {e.department}</span>}
        </p>
        <p className="truncate text-sm text-ink-2" title={eventSummary(e)}>
          {eventSummary(e)}
        </p>
        {e.redacted_snippet && (
          <p lang="und" className="mt-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs text-ink-2">
            {e.redacted_snippet}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-end">
        <ActionBadge action={e.action_taken} />
        <span className="text-xs text-ink-3">{e.hostname}</span>
      </div>
    </li>
  );
}
