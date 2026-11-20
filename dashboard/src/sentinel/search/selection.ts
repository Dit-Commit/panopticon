import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { qs } from '../../api/client';
import type { McpServer } from '../../api/schema';

// One key for an MCP discovery row, shared with the MCP widget and page (lib/mcpDiscovery).
import { mcpServerKey } from '../../lib/mcpDiscovery';

export const mcpKey = mcpServerKey;

export const sensorPath = (id: string) => '/endpoints' + qs({ agent: id });
export const mcpPath = (server: McpServer) => '/mcp-servers' + qs({ server: mcpKey(server) });

/** Focus once per URL visit or when an asynchronously loaded row first becomes available. */
export function useSelectedRow(ready: boolean) {
  const row = useRef<HTMLTableRowElement>(null);
  const { key } = useLocation();
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      row.current?.focus({ preventScroll: true });
      row.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, key]);
  return row;
}
