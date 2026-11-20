import { useSyncExternalStore } from 'react';
import { parseStoredJson } from '../storage';
import { breakpointNames, columns, constrain, maxRows, place, specFor, type Breakpoint, type Item, type Layouts } from '../widgets/layout';
import { changedSettings, getWidget, specOf } from '../widgets/registry';
import type { Settings } from '../widgets/types';

export const maxWorkspaces = 6;
export const maxWidgets = 24;
export const maxWorkspaceName = 40;
export const maxWorkspaceBytes = 200_000;
const storageKey = 'sentinel.workspaces.v2';
const legacyKey = 'sentinel.workspaces.v1';
export const exportFormat = 'sentinel.workspace';

export type Instance = { i: string; type: string; settings: Settings };
export type Workspace = { id: string; name: string; template: TemplateId | null; widgets: Instance[]; layouts: Layouts };
export type WorkspaceState = { version: 2; active: string; workspaces: Workspace[] };

type Row = [type: string, x: number, y: number, w: number, h: number, settings?: Settings];
const board = (rows: Row[]) => ({
  widgets: rows.map(([type, , , , , settings]) => ({ i: type, type, settings: settings ?? {} })),
  layouts: { lg: rows.map(([type, x, y, w, h]) => ({ i: type, x, y, w, h })) },
});

/** Starting templates (R2). Two default boards: Overview (what to look at now) and Analysis (every chart). */
export const templates = {
  overview: {
    name: 'Overview', description: 'Four key numbers, the most important incidents, sensitive attempts per day, shadow AI tools, risky people, the outcome split, terminal agents and the live feed.',
    // Round 4 layout chosen by Marios (Fri 20): the calendar is back (dense history), the weekly trend stays in the gallery.
    build: () => board([
      ['kpi-strip', 0, 0, 12, 2],
      ['incident-cards', 0, 2, 7, 6], ['calendar-heat', 7, 2, 5, 6],
      ['shadow-ai', 0, 8, 6, 5], ['people-risk', 6, 8, 6, 5],
      ['outcome-mix', 0, 13, 8, 4], ['agents', 8, 13, 4, 4],
      ['live-feed', 0, 17, 12, 6],
    ]),
  },
  analysis: {
    name: 'Analysis', description: 'Volume over time, data categories, destinations, departments, hours of the week and EDR detections.',
    build: () => board([
      ['hero-activity', 0, 0, 12, 7],
      ['categories', 0, 7, 6, 6], ['destinations', 6, 7, 6, 6],
      ['departments', 0, 13, 6, 6], ['heatmap', 6, 13, 6, 6],
      ['edr', 0, 19, 12, 6],
    ]),
  },
} as const;
export type TemplateId = keyof typeof templates;
export const templateIds = Object.keys(templates) as TemplateId[];
export const defaultWorkspaceIds: TemplateId[] = ['overview', 'analysis'];
export const isTemplate = (value: unknown): value is TemplateId => typeof value === 'string' && Object.hasOwn(templates, value);

/** The Overview before round 3 (it had the triage widget and a taller key-numbers strip); an untouched saved copy gets the new one. */
const previousOverview = () => board([
  ['kpi-strip', 0, 0, 12, 3],
  ['incident-cards', 0, 3, 8, 7], ['calendar-heat', 8, 3, 4, 7],
  ['attention', 0, 10, 6, 7], ['live-feed', 6, 10, 6, 7],
]);

/** The first round-4 Overview (weekly trend, no calendar); an untouched saved copy gets the new one. */
const r4aOverview = () => board([
  ['kpi-strip', 0, 0, 12, 2],
  ['incident-cards', 0, 2, 6, 6], ['shadow-ai', 6, 2, 6, 6],
  ['outcome-mix', 0, 8, 12, 3],
  ['weekly-trend', 0, 11, 6, 6], ['agents', 6, 11, 6, 6],
  ['people-risk', 0, 17, 6, 6], ['live-feed', 6, 17, 6, 6],
]);

/** The default boards of round 3 (before the widget redesign); an untouched saved copy gets the new ones. */
const r3Defaults = {
  overview: () => board([
    ['kpi-strip', 0, 0, 12, 2],
    ['incident-cards', 0, 2, 8, 7], ['calendar-heat', 8, 2, 4, 7],
    ['live-feed', 0, 9, 12, 6],
  ]),
  analysis: () => board([
    ['hero-activity', 0, 0, 12, 7],
    ['daily', 0, 7, 6, 6], ['categories', 6, 7, 6, 6],
    ['heatmap', 0, 13, 6, 6], ['outcome-mix', 6, 13, 6, 6],
    ['destinations', 0, 19, 12, 6],
    ['edr', 0, 25, 6, 6], ['departments', 6, 25, 6, 6],
    ['sensitive-flow', 0, 31, 12, 9],
    ['adoption', 0, 40, 12, 6],
  ]),
};

/** The R1 default boards, kept only to recognise an untouched saved copy during migration. */
const legacyDefaults: Record<string, () => ReturnType<typeof board>> = {
  overview: () => board([
    ['hero-activity', 0, 0, 12, 7],
    ['attention', 0, 7, 6, 7], ['outcome-mix', 6, 7, 6, 5],
    ['stopped', 0, 14, 4, 5], ['coverage', 4, 14, 4, 5], ['policy-posture', 8, 14, 4, 5],
    ['live-feed', 0, 19, 6, 6], ['shadow-ai', 6, 19, 6, 6],
  ]),
  insights: () => board([
    ['heatmap', 0, 0, 6, 6], ['categories', 6, 0, 6, 6],
    ['departments', 0, 6, 6, 6], ['destinations', 6, 6, 6, 6],
    ['people-risk', 0, 12, 6, 5], ['mcp-servers', 6, 12, 6, 5],
    ['sensitive-flow', 0, 17, 12, 9],
  ]),
  edr: () => board([
    ['agents', 0, 0, 4, 5], ['coverage', 4, 0, 4, 5], ['attention', 8, 0, 4, 5, { rows: '3' }],
    ['edr', 0, 5, 12, 7],
    ['heatmap', 0, 12, 6, 6], ['departments', 6, 12, 6, 6],
  ]),
};
const isLegacyTemplate = (value: unknown): value is string => typeof value === 'string' && Object.hasOwn(legacyDefaults, value);

/** One column in reading order; the key-numbers strip gets three rows so its 2 x 2 tiles are not clipped. */
export function phoneLayout(lg: Item[]): Item[] {
  let y = 0;
  return [...lg].sort((a, b) => a.y - b.y || a.x - b.x).map((item) => {
    const h = item.i === 'kpi-strip' ? 3 : item.h;
    const placed = { i: item.i, x: 0, y, w: 1, h };
    y += h;
    return placed;
  });
}

/** A template's widgets, keeping only types the registry knows (a removed module never breaks a board). */
export function fromTemplate(template: TemplateId | null) {
  if (!template) return { widgets: [], layouts: { lg: [] } };
  const built = templates[template].build();
  const known = new Set(built.widgets.filter((widget) => getWidget(widget.type)).map((widget) => widget.i));
  const lg = built.layouts.lg.filter((item) => known.has(item.i));
  const widgets = built.widgets.filter((widget) => known.has(widget.i));
  // On a phone the key numbers stack two by two and need one more row than on a desktop; the rest keeps its height, one column.
  return { widgets, layouts: template === 'overview' ? { lg, sm: phoneLayout(lg) } : { lg } };
}

export function initialState(): WorkspaceState {
  return { version: 2, active: 'overview', workspaces: defaultWorkspaceIds.map((id) => ({ id, name: templates[id].name, template: id, ...fromTemplate(id) })) };
}

function boundedName(name: string, limit = maxWorkspaceName) {
  return name.trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
}

export function uniqueName(name: string, taken: string[]) {
  const clean = boundedName(name) || 'Workspace';
  if (!taken.includes(clean)) return clean;
  const base = clean.replace(/\s+\d+$/, '');
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = boundedName(base, maxWorkspaceName - suffix.length) + suffix;
    if (!taken.includes(candidate)) return candidate;
  }
}

export const newId = (prefix = 'ws') => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

// ---- Strict validation, shared by storage and import -------------------------------------------------------------

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).find((key) => !allowed.includes(key));
const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;

function readLayout(raw: unknown, breakpoint: Breakpoint, widgets: Instance[]): Result<Item[]> {
  if (!Array.isArray(raw)) return fail(`The ${breakpoint} layout must be a list.`);
  const cols = columns[breakpoint];
  const items: Item[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return fail(`A ${breakpoint} layout entry is not an object.`);
    const extra = onlyKeys(entry, ['i', 'x', 'y', 'w', 'h']);
    if (extra) return fail(`Unknown layout field “${extra}”.`);
    const { i, x, y, w, h } = entry;
    if (typeof i !== 'string' || !widgets.some((widget) => widget.i === i)) return fail(`The ${breakpoint} layout places an unknown widget.`);
    if (items.some((item) => item.i === i)) return fail(`The ${breakpoint} layout places “${i}” twice.`);
    if (![x, y, w, h].every((value) => Number.isInteger(value))) return fail(`Layout positions must be whole grid units (“${i}”).`);
    const box = { i, x: x as number, y: y as number, w: w as number, h: h as number };
    if (box.x < 0 || box.y < 0 || box.y > 400 || box.w < 1 || box.h < 1 || box.h > maxRows || box.x + box.w > cols) return fail(`“${i}” is outside the ${cols}-column grid.`);
    const type = widgets.find((widget) => widget.i === i)!.type;
    items.push(constrain(box, specFor(specOf(type), breakpoint), cols));
  }
  return { ok: true, value: items };
}

/** Validates one workspace (from storage or from an imported file). Unknown fields, widgets or setting values are errors. */
export function readWorkspace(raw: unknown, { exported = false } = {}): Result<Omit<Workspace, 'id'> & { id?: string }> {
  if (!isRecord(raw)) return fail('The file does not contain a workspace object.');
  if (exported) {
    if (raw.format !== exportFormat) return fail('This is not a Sentinel workspace file.');
    if (raw.version !== 1) return fail('This workspace file comes from an unsupported version.');
  }
  const extra = onlyKeys(raw, exported ? ['format', 'version', 'name', 'template', 'widgets', 'layouts', 'exported_at'] : ['id', 'name', 'template', 'widgets', 'layouts']);
  if (extra) return fail(`Unknown field “${extra}”.`);
  if (!exported && (typeof raw.id !== 'string' || !idPattern.test(raw.id))) return fail('A workspace id is invalid.');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > maxWorkspaceName) {
    return fail(`The workspace name must be 1 to ${maxWorkspaceName} characters.`);
  }
  // The retired Insights and EDR templates read as custom boards.
  if (raw.template !== null && raw.template !== undefined && !isTemplate(raw.template) && !isLegacyTemplate(raw.template)) return fail('Unknown template.');
  if (!Array.isArray(raw.widgets) || raw.widgets.length > maxWidgets) return fail(`A workspace holds a list of up to ${maxWidgets} widgets.`);
  const widgets: Instance[] = [];
  for (const entry of raw.widgets) {
    if (!isRecord(entry)) return fail('A widget entry is not an object.');
    const unknownField = onlyKeys(entry, ['i', 'type', 'settings']);
    if (unknownField) return fail(`Unknown widget field “${unknownField}”.`);
    if (typeof entry.i !== 'string' || !idPattern.test(entry.i) || widgets.some((widget) => widget.i === entry.i)) return fail('Widget ids must be unique short lowercase names.');
    const module = typeof entry.type === 'string' ? getWidget(entry.type) : undefined;
    if (!module) return fail(`Unknown widget type “${String(entry.type)}”.`);
    if (!module.multiple && widgets.some((widget) => widget.type === module.type)) return fail(`“${module.title}” can appear only once.`);
    const settings: Settings = {};
    const rawSettings = entry.settings ?? {};
    if (!isRecord(rawSettings)) return fail(`Settings for “${module.title}” must be an object.`);
    for (const [key, value] of Object.entries(rawSettings)) {
      const field = module.settings.find((option) => option.key === key);
      if (!field) return fail(`“${module.title}” has no setting “${key}”.`);
      if (typeof value !== 'string' || !field.options.some((option) => option.value === value)) return fail(`“${String(value)}” is not a valid ${field.label.toLowerCase()} for “${module.title}”.`);
      settings[key] = value;
    }
    widgets.push({ i: entry.i, type: module.type, settings: changedSettings(module.type, settings) });
  }
  if (!isRecord(raw.layouts)) return fail('The workspace has no layouts.');
  const unknownBreakpoint = onlyKeys(raw.layouts, breakpointNames);
  if (unknownBreakpoint) return fail(`Unknown screen size “${unknownBreakpoint}”.`);
  const layouts: Layouts = { lg: [] };
  for (const breakpoint of breakpointNames) {
    if (raw.layouts[breakpoint] === undefined) {
      if (breakpoint === 'lg') return fail('The workspace needs a desktop (lg) layout.');
      continue;
    }
    const layout = readLayout(raw.layouts[breakpoint], breakpoint, widgets);
    if (!layout.ok) return layout;
    // A widget the file forgot to place still appears, in the first free spot.
    const items = [...layout.value];
    for (const widget of widgets) {
      if (items.some((item) => item.i === widget.i)) continue;
      const spec = specFor(specOf(widget.type), breakpoint);
      items.push({ i: widget.i, ...spec.default, ...place(items, spec.default, columns[breakpoint]) });
    }
    layouts[breakpoint] = items;
  }
  return { ok: true, value: { ...(typeof raw.id === 'string' && { id: raw.id }), name: raw.name.trim(), template: isTemplate(raw.template) ? raw.template : null, widgets, layouts } };
}

export function exportWorkspace(workspace: Workspace) {
  return {
    format: exportFormat, version: 1, name: workspace.name, template: workspace.template, exported_at: new Date().toISOString(),
    widgets: workspace.widgets.map(({ i, type, settings }) => ({ i, type, settings: changedSettings(type, settings) })),
    layouts: workspace.layouts,
  };
}

const sameWidgets = (workspace: Pick<Workspace, 'widgets' | 'layouts'>, tpl: ReturnType<typeof board>) => {
  const widgets = (list: Instance[]) => list.map(({ i, type, settings }) => `${i}|${type}|${JSON.stringify(settings)}`).sort().join();
  const boxes = (list: Item[]) => list.map(({ i, x, y, w, h }) => `${i}|${x}|${y}|${w}|${h}`).sort().join();
  return widgets(workspace.widgets) === widgets(tpl.widgets) && boxes(workspace.layouts.lg) === boxes(tpl.layouts.lg);
};

/**
 * Version 1 -> 2 (R2: two default boards). Nothing a person customised is lost:
 * - an untouched default Overview becomes the new Overview; a changed one stays as it is;
 * - an untouched Insights or EDR board is replaced by one Analysis board (at the first such position);
 * - a changed Insights or EDR board stays as a custom board (its template link is dropped);
 * - custom boards are untouched. The active board follows a replaced one to Analysis.
 */
export function migrateV1(entries: { workspace: Workspace; legacy: string | null }[], active: unknown) {
  const out: Workspace[] = [];
  const dropped = new Set<string>();
  let analysisAt = -1;
  for (const { workspace, legacy } of entries) {
    const untouched = legacy !== null && isLegacyTemplate(legacy) && sameWidgets(workspace, legacyDefaults[legacy]());
    if (untouched && legacy === 'overview') out.push({ ...workspace, template: 'overview', ...fromTemplate('overview') });
    else if (untouched) {
      dropped.add(workspace.id);
      if (analysisAt < 0) analysisAt = out.length;
    } else out.push(workspace);
  }
  if (dropped.size && !out.some((workspace) => workspace.id === 'analysis')) {
    out.splice(analysisAt, 0, { id: 'analysis', name: uniqueName(templates.analysis.name, out.map((workspace) => workspace.name)), template: 'analysis', ...fromTemplate('analysis') });
  }
  const target = typeof active === 'string' && dropped.has(active) ? 'analysis' : active;
  return { workspaces: out, active: target };
}

function parseState(text: string): { value: WorkspaceState | null; rejected: boolean } {
  try {
    const raw = parseStoredJson(text, maxWorkspaceBytes);
    if (isRecord(raw) && (raw.version === 1 || raw.version === 2) && Array.isArray(raw.workspaces)) {
      const entries: { workspace: Workspace; legacy: string | null }[] = [];
      for (const entry of raw.workspaces.slice(0, maxWorkspaces)) {
        const result = readWorkspace(entry);
        if (result.ok && result.value.id && !entries.some(({ workspace }) => workspace.id === result.value.id)) {
          entries.push({ workspace: result.value as Workspace, legacy: isRecord(entry) && typeof entry.template === 'string' ? entry.template : null });
        }
      }
      // An untouched copy of the previous default Overview becomes the new default; a customised one is kept.
      for (const entry of entries) {
        if (entry.workspace.id === 'overview' && entry.workspace.template === 'overview'
          && (sameWidgets(entry.workspace, previousOverview()) || sameWidgets(entry.workspace, r3Defaults.overview()) || sameWidgets(entry.workspace, r4aOverview()))) {
          entry.workspace = { ...entry.workspace, ...fromTemplate('overview') };
        }
        if (entry.workspace.id === 'analysis' && entry.workspace.template === 'analysis' && sameWidgets(entry.workspace, r3Defaults.analysis())) {
          entry.workspace = { ...entry.workspace, ...fromTemplate('analysis') };
        }
      }
      const migrated = raw.version === 1 ? migrateV1(entries, raw.active) : { workspaces: entries.map(({ workspace }) => workspace), active: raw.active };
      const workspaces = migrated.workspaces;
      if (workspaces.length) {
        const active = typeof migrated.active === 'string' && workspaces.some((workspace) => workspace.id === migrated.active) ? migrated.active : workspaces[0].id;
        return { value: { version: 2, active, workspaces }, rejected: entries.length !== raw.workspaces.length || (raw.version === 2 && active !== raw.active) };
      }
    }
  } catch { /* A damaged entry falls back to the templates. */ }
  return { value: null, rejected: true };
}

export function readState(text: string | null): WorkspaceState {
  return (text === null ? null : parseState(text).value) ?? initialState();
}

// ---- The store ------------------------------------------------------------------------------------------------------

type History = { past: Workspace[]; future: Workspace[] };
let state: WorkspaceState | null = null;
let recoveryNotice = '';
let writeNotice = '';
const histories = new Map<string, History>();
const listeners = new Set<() => void>();

function current(): WorkspaceState {
  if (!state) {
    state = initialState();
    let key = storageKey;
    let text: string | null;
    try {
      text = localStorage.getItem(key);
      if (text === null) {
        key = legacyKey;
        text = localStorage.getItem(key);
      }
    } catch {
      return state;
    }
    if (text !== null) {
      const { value, rejected } = parseState(text);
      if (value) state = value;
      if (rejected) {
        try {
          localStorage.setItem(`${key}.rejected`, text);
          recoveryNotice = 'Some saved workspace data was invalid. A recovery copy was kept in this browser.';
        } catch {
          recoveryNotice = 'Some saved workspace data was invalid. The recovery copy could not be saved.';
        }
      }
      if (value && key === legacyKey) save(state);
    }
  }
  return state;
}

function save(next: WorkspaceState) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    writeNotice = '';
  } catch {
    writeNotice = 'Workspace changes could not be saved. They will be lost on reload.';
  }
}

function commit(next: WorkspaceState) {
  state = next;
  save(next);
  for (const listener of listeners) listener();
}
const history = (id: string) => histories.get(id) ?? { past: [], future: [] };
const replace = (id: string, workspace: Workspace) => ({ ...current(), workspaces: current().workspaces.map((entry) => entry.id === id ? workspace : entry) });

export const workspaceStore = {
  get: current,
  getNotice() { current(); return [recoveryNotice, writeNotice].filter(Boolean).join(' '); },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  /** Test hook: forget the in-memory copy. */
  reset(next?: WorkspaceState) { state = next ?? null; histories.clear(); recoveryNotice = ''; writeNotice = ''; },
  setActive(id: string) {
    if (current().active !== id && current().workspaces.some((workspace) => workspace.id === id)) commit({ ...current(), active: id });
  },
  /** Change a workspace. `record` adds the previous version to its undo history. */
  update(id: string, change: (workspace: Workspace) => Workspace, record = true) {
    const before = current().workspaces.find((workspace) => workspace.id === id);
    if (!before) return false;
    const after = change(before);
    if (after === before || after.id !== id || !readWorkspace(after).ok) return false;
    if (record) {
      const { past } = history(id);
      histories.set(id, { past: [...past.slice(-49), before], future: [] });
    }
    commit(replace(id, after));
    return true;
  },
  step(id: string, direction: 'undo' | 'redo') {
    const workspace = current().workspaces.find((entry) => entry.id === id);
    const { past, future } = history(id);
    if (!workspace) return false;
    if (direction === 'undo' && past.length) {
      histories.set(id, { past: past.slice(0, -1), future: [workspace, ...future] });
      commit(replace(id, { ...past.at(-1)!, name: workspace.name }));
      return true;
    }
    if (direction === 'redo' && future.length) {
      histories.set(id, { past: [...past, workspace], future: future.slice(1) });
      commit(replace(id, { ...future[0], name: workspace.name }));
      return true;
    }
    return false;
  },
  canStep(id: string) { const { past, future } = history(id); return { undo: past.length > 0, redo: future.length > 0 }; },
  /** Adds a workspace after the active one and opens it. Returns its id, or null at the cap. */
  add(workspace: Omit<Workspace, 'id' | 'name'> & { name: string; id?: string }) {
    const { workspaces, active } = current();
    if (workspaces.length >= maxWorkspaces) return null;
    const taken = workspaces.map((entry) => entry.id);
    const id = workspace.id && !taken.includes(workspace.id) ? workspace.id : (() => { let id = newId(); while (taken.includes(id)) id = newId(); return id; })();
    const created: Workspace = { ...workspace, id, name: uniqueName(workspace.name, workspaces.map((entry) => entry.name)) };
    if (!readWorkspace(created).ok) return null;
    const index = workspaces.findIndex((entry) => entry.id === active);
    commit({ ...current(), active: id, workspaces: [...workspaces.slice(0, index + 1), created, ...workspaces.slice(index + 1)] });
    return id;
  },
  duplicate(id: string) {
    const source = current().workspaces.find((workspace) => workspace.id === id);
    return source ? workspaceStore.add({
      ...structuredClone(source), id: undefined, name: `${boundedName(source.name, maxWorkspaceName - ' copy'.length)} copy`,
    }) : null;
  },
  rename(id: string, name: string) {
    const clean = boundedName(name);
    const { workspaces } = current();
    if (!clean) return;
    commit({ ...current(), workspaces: workspaces.map((workspace) => workspace.id === id
      ? { ...workspace, name: uniqueName(clean, workspaces.filter((entry) => entry.id !== id).map((entry) => entry.name)) } : workspace) });
  },
  move(id: string, to: number) {
    const workspaces = [...current().workspaces];
    const from = workspaces.findIndex((workspace) => workspace.id === id);
    const target = Math.max(0, Math.min(workspaces.length - 1, to));
    if (from < 0 || from === target) return;
    workspaces.splice(target, 0, ...workspaces.splice(from, 1));
    commit({ ...current(), workspaces });
  },
  /** Removes a workspace and returns a function that puts it back where it was (for the Undo toast). */
  remove(id: string) {
    const before = current();
    const index = before.workspaces.findIndex((workspace) => workspace.id === id);
    if (index < 0 || before.workspaces.length === 1) return null;
    const workspaces = before.workspaces.filter((workspace) => workspace.id !== id);
    const active = before.active === id ? workspaces[Math.min(index, workspaces.length - 1)].id : before.active;
    histories.delete(id);
    commit({ ...before, active, workspaces });
    const removed = before.workspaces[index];
    return () => {
      const now = current();
      if (now.workspaces.some((workspace) => workspace.id === id) || now.workspaces.length >= maxWorkspaces) return false;
      const restored = [...now.workspaces];
      restored.splice(Math.min(index, restored.length), 0, removed);
      commit({ ...now, active: id, workspaces: restored });
      return true;
    };
  },
  resetToTemplate(id: string) {
    workspaceStore.update(id, (workspace) => workspace.template ? { ...workspace, ...fromTemplate(workspace.template) } : { ...workspace, widgets: [], layouts: { lg: [] } });
  },
};

export function useWorkspaceState() {
  return useSyncExternalStore(workspaceStore.subscribe, workspaceStore.get, workspaceStore.get);
}

export function useWorkspaceNotice() {
  return useSyncExternalStore(workspaceStore.subscribe, workspaceStore.getNotice, workspaceStore.getNotice);
}

/** Where a retired workspace link (`insights`, `edr`) goes, or null when the link is fine as it is. */
export function retiredWorkspaceTarget(requested: string | null, existingIds: string[]) {
  return requested !== null && isLegacyTemplate(requested) && requested !== 'overview' && !existingIds.includes(requested) ? 'analysis' : null;
}
