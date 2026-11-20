import type { ActionTaken, AiTool, StoredEvent } from '../../../api/schema';
import { outcomeNames, outcomes, resolveEventTool, toolName, unknownTool, wasStopped } from '../../model';
import { chartBounds, filterChartEvents, type ChartBounds } from '../../weekly';

type FlowNode = { id: string; label: string; members: string[]; total: number; outcome?: ActionTaken };
type FlowPath = { key: string; team: FlowNode; tool: FlowNode; outcome: FlowNode & { outcome: ActionTaken }; count: number };

function rankNodes(counts: Map<string, number>, unknown: string, dimension: 'team' | 'tool') {
  const ranked = [...counts.keys()].filter((name) => name !== unknown)
    .sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  const nodes: FlowNode[] = ranked.slice(0, 5).map((name) => ({ id: name, label: name, members: [name], total: counts.get(name)! }));
  const rest = ranked.slice(5);
  if (rest.length) nodes.push({
    id: '\u0000other', label: `Other · ${rest.length} ${rest.length === 1 ? dimension : `${dimension}s`}`, members: rest,
    total: rest.reduce((total, name) => total + counts.get(name)!, 0),
  });
  if (counts.has(unknown)) nodes.push({
    id: '\u0000unknown', label: dimension === 'team' ? 'Unassigned' : unknownTool, members: [unknown], total: counts.get(unknown)!,
  });
  const byMember = new Map(nodes.flatMap((node) => node.members.map((name) => [name, node] as const)));
  return { nodes, byMember };
}

export function buildSensitiveFlow(events: StoredEvent[], catalog: AiTool[], bounds: ChartBounds) {
  const sensitive = filterChartEvents(events, catalog, new URLSearchParams({ ...chartBounds(bounds), scope: 'sensitive' }));
  const resolve = resolveEventTool(catalog);
  const teamCounts = new Map<string, number>();
  const toolCounts = new Map<string, number>();
  const stoppedTools = new Set<string>();
  let stopped = 0;
  let unidentifiedStops = 0;
  const outcomeNodes = outcomes.map((outcome) => ({
    id: outcome, label: outcomeNames[outcome], members: [outcome], total: 0, outcome,
  }));
  const rows = sensitive.map((event) => {
    const team = event.department || '';
    const tool = resolve(event)?.name ?? toolName(event);
    teamCounts.set(team, (teamCounts.get(team) ?? 0) + 1);
    toolCounts.set(tool, (toolCounts.get(tool) ?? 0) + 1);
    const outcome = outcomeNodes[outcomes.indexOf(event.action_taken)];
    outcome.total++;
    if (wasStopped(event)) {
      stopped++;
      if (tool === unknownTool) unidentifiedStops++;
      else stoppedTools.add(tool);
    }
    return { team, tool, outcome };
  });
  const teams = rankNodes(teamCounts, '', 'team');
  const tools = rankNodes(toolCounts, unknownTool, 'tool');
  const paths = new Map<string, FlowPath>();
  for (const row of rows) {
    const team = teams.byMember.get(row.team)!;
    const tool = tools.byMember.get(row.tool)!;
    const key = JSON.stringify([team.id, tool.id, row.outcome.id]);
    const path = paths.get(key);
    if (path) path.count++;
    else paths.set(key, { key, team, tool, outcome: row.outcome, count: 1 });
  }
  return {
    teams: teams.nodes, tools: tools.nodes, outcomes: outcomeNodes,
    paths: [...paths.values()].sort((a, b) =>
      teams.nodes.indexOf(a.team) - teams.nodes.indexOf(b.team)
      || tools.nodes.indexOf(a.tool) - tools.nodes.indexOf(b.tool)
      || outcomes.indexOf(a.outcome.outcome) - outcomes.indexOf(b.outcome.outcome)),
    total: sensitive.length, stopped, stoppedTools: stoppedTools.size, unidentifiedStops,
  };
}

export function flowPathFilters(path: FlowPath) {
  return { teamMember: path.team.members, toolMember: path.tool.members, outcome: path.outcome.outcome };
}

export function layoutSensitiveFlow(flow: ReturnType<typeof buildSensitiveFlow>, width: number, height: number) {
  const nodeWidth = 10;
  const x = [Math.min(160, width * .23), width / 2 - nodeWidth / 2, width - 108];
  const top = 46;
  const end = height - 12;
  const gap = 12;
  const columns = [flow.teams, flow.tools, flow.outcomes];
  const maxNodes = Math.max(1, ...columns.map((column) => column.length));
  const scale = flow.total ? Math.max(0, end - top - (maxNodes - 1) * gap) / flow.total : 0;
  const nodeColumns = columns.map((column, index) => {
    let cursor = top + (end - top - flow.total * scale - gap * Math.max(0, column.length - 1)) / 2;
    const nodes = column.map((node) => {
      const size = node.total * scale;
      const next = { ...node, x: x[index], y: cursor, height: size, labelY: cursor + size / 2 };
      cursor += size + gap;
      return next;
    });
    // Keep labels legible even for adjacent one-attempt nodes. Leaders point back to their true centers.
    for (let i = 1; i < nodes.length; i++) nodes[i].labelY = Math.max(nodes[i].labelY, nodes[i - 1].labelY + 20);
    if (nodes.length) nodes[nodes.length - 1].labelY = Math.min(end, nodes[nodes.length - 1].labelY);
    for (let i = nodes.length - 2; i >= 0; i--) nodes[i].labelY = Math.min(nodes[i].labelY, nodes[i + 1].labelY - 20);
    return nodes;
  });
  const offsets = nodeColumns.map((nodes) => new Map(nodes.map((node) => [node.id, node.y])));
  const paths = flow.paths.map((path) => {
    const size = path.count * scale;
    const [a, b, c] = [path.team, path.tool, path.outcome].map((node, index) => {
      const y = offsets[index].get(node.id)!;
      offsets[index].set(node.id, y + size);
      return y;
    });
    const [left, middle, right] = x;
    const curve = (x1: number, y1: number, x2: number, y2: number) => {
      const midpoint = (x1 + x2) / 2;
      return `C${midpoint} ${y1} ${midpoint} ${y2} ${x2} ${y2}`;
    };
    const edge = (offset: number) => [
      curve(left + nodeWidth, a + offset, middle, b + offset),
      `L${middle + nodeWidth} ${b + offset}`,
      curve(middle + nodeWidth, b + offset, right, c + offset),
    ].join(' ');
    return {
      ...path, height: size, anchor: { x: middle + nodeWidth / 2, y: b + size / 2 },
      center: `M${left + nodeWidth} ${a + size / 2} ${edge(size / 2)}`,
      ribbon: `M${left + nodeWidth} ${a} ${edge(0)} L${right} ${c + size}
        ${curve(right, c + size, middle + nodeWidth, b + size)} L${middle} ${b + size}
        ${curve(middle, b + size, left + nodeWidth, a + size)} Z`,
    };
  });
  return { nodeColumns, nodeWidth, paths, x };
}
