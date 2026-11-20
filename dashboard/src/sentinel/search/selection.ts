import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { qs } from '../../api/client';
import type { McpServer } from '../../api/schema';

export function mcpKey({ client, name, transport, target }: McpServer) {
  return JSON.stringify([client, name, transport, target]);
}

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
