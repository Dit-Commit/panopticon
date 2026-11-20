import type { McpServer } from '../api/schema';
import { normalizeMcpEntry } from './policy';

/** Local package names are known to the agent. The dashboard can match names and remote hosts. */
export function statusOfMcpServer(server: McpServer, list: string[] | null | undefined) {
  if (!list) return 'no_list';
  const keys = [server.name, server.transport !== 'stdio' ? server.target : '']
    .map(normalizeMcpEntry).filter(Boolean);
  return list.some((entry) => keys.includes(normalizeMcpEntry(entry))) ? 'allowed' : 'not_allowed';
}

export function mcpServerKey({ client, name, transport, target }: McpServer) {
  return JSON.stringify([client, name, transport, target]);
}
