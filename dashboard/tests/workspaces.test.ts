import { beforeEach, describe, expect, it, vi } from 'vitest';

// The widget modules import browser helpers at load time; give Node the two globals they touch.
vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), clear: () => store.clear() },
  });
});
import { specFor } from '../src/sentinel/widgets/layout';
import { compact, derive, nudge, pack, place, resizeBy, sizeBucket, tidy, type Item } from '../src/sentinel/widgets/layout';
import { settingsFor, specOf, widgets } from '../src/sentinel/widgets/registry';
import { exportWorkspace, fromTemplate, initialState, maxWorkspaces, readState, readWorkspace, templateIds, workspaceStore } from '../src/sentinel/workspaces/store';

const order = (items: Item[]) => [...items].sort((a, b) => a.y - b.y || a.x - b.x).map((item) => item.i);
const overlaps = (items: Item[]) => items.some((a, i) => items.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));

describe('widget registry', () => {
  it('collects every module file, each with a renderer, limits and valid defaults', () => {
    expect(widgets.length).toBeGreaterThanOrEqual(15);
    for (const widget of widgets) {
      expect(widget.sizes.min.w).toBeLessThanOrEqual(widget.sizes.default.w);
      expect(widget.sizes.default.w).toBeLessThanOrEqual(widget.sizes.max.w);
      expect(widget.sizes.min.h).toBeLessThanOrEqual(widget.sizes.default.h);
      for (const field of widget.settings) expect(field.options.map((option) => option.value)).toContain(field.default);
    }
    expect(new Set(widgets.map((widget) => widget.type)).size).toBe(widgets.length);
  });
  it('fills defaults and drops unknown setting values', () => {
    expect(settingsFor('heatmap', { range: '30', metric: 'nonsense', extra: 'x' })).toEqual({ range: '30', metric: 'sensitive' });
  });
});

describe('grid layout helpers', () => {
  const board: Item[] = [
    { i: 'a', x: 0, y: 0, w: 6, h: 4 }, { i: 'b', x: 6, y: 0, w: 6, h: 4 },
    { i: 'c', x: 0, y: 4, w: 4, h: 3 }, { i: 'd', x: 8, y: 4, w: 4, h: 3 },
  ];
  it('moves down past the nearest neighbour and back up, keeping the grid free of overlaps', () => {
    const down = nudge(board, 'a', 'down', 12);
    expect(order(down).indexOf('c')).toBeLessThan(order(down).indexOf('a'));
    expect(overlaps(down)).toBe(false);
    const up = nudge(down, 'a', 'up', 12);
    expect(up.find((item) => item.i === 'a')).toMatchObject({ x: 0, y: 0 });
    expect(overlaps(up)).toBe(false);
  });
  it('moves to the top-left with Home and refuses to leave the grid sideways', () => {
    const first = nudge(board, 'd', 'first', 12);
    expect(first.find((item) => item.i === 'd')).toMatchObject({ x: 0, y: 0 });
    expect(overlaps(first)).toBe(false);
    expect(nudge(board, 'b', 'right', 12)).toBe(board);
  });
  it('resizes within the widget limits and pushes neighbours down', () => {
    const spec = { min: { w: 3, h: 3 }, default: { w: 6, h: 4 }, max: { w: 12, h: 6 } };
    const wider = resizeBy(board, 'c', 2, 0, spec, 12);
    expect(wider.find((item) => item.i === 'c')).toMatchObject({ w: 6 });
    expect(overlaps(wider)).toBe(false);
    expect(resizeBy(board, 'a', 0, 9, spec, 12).find((item) => item.i === 'a')!.h).toBe(6);
    expect(resizeBy(board, 'c', -9, 0, spec, 12).find((item) => item.i === 'c')!.w).toBe(3);
  });
  it('tidy fills the hole beside a short widget in reading order', () => {
    const tidied = tidy([{ i: 'x', x: 0, y: 0, w: 4, h: 3 }, { i: 'y', x: 0, y: 3, w: 4, h: 3 }], 12);
    expect(tidied.find((item) => item.i === 'y')).toMatchObject({ x: 4, y: 0 });
  });
  it('places a new widget in the first gap that fits', () => {
    expect(place(board, { w: 4, h: 3 }, 12)).toEqual({ x: 4, y: 4 });
    expect(place(board, { w: 6, h: 3 }, 12)).toEqual({ x: 0, y: 7 });
  });
  it('derives tablet and phone layouts that keep the reading order', () => {
    const phone = derive(board, 1, specOf);
    expect(order(phone)).toEqual(['a', 'b', 'c', 'd']);
    expect(phone.every((item) => item.w === 1)).toBe(true);
    expect(overlaps(derive(board, 8, specOf))).toBe(false);
  });
  it('picks the rendering from the drawn size', () => {
    expect(sizeBucket(305, 152)).toBe('S');
    expect(sizeBucket(412, 208)).toBe('M');
    expect(sizeBucket(625, 320)).toBe('L');
    expect(sizeBucket(1270, 376)).toBe('XL');
    expect(sizeBucket(343, 600)).toBe('M');
  });
  it('compaction floats widgets up into gaps', () => {
    expect(compact([{ i: 'x', x: 0, y: 5, w: 4, h: 3 }], 12)[0].y).toBe(0);
  });
});

const holes = (items: Item[], cols: number) => {
  const bottom = Math.max(...items.map((item) => item.y + item.h));
  let empty = 0;
  for (let y = 0; y < bottom; y++) for (let x = 0; x < cols; x++) {
    if (!items.some((item) => x >= item.x && x < item.x + item.w && y >= item.y && y < item.y + item.h)) empty++;
  }
  return empty;
};

describe('default boards have no holes', () => {
  for (const id of templateIds) {
    it(`${id} packs without a hole at lg (12 columns) and md (8 columns)`, () => {
      const lg = fromTemplate(id).layouts.lg;
      expect(holes(lg, 12)).toBe(0);
      expect(pack(lg, 12).map(({ i, x, y, w }) => ({ i, x, y, w }))).toEqual(order(lg).map((key) => { const it = lg.find((item) => item.i === key)!; return { i: key, x: it.x, y: it.y, w: it.w }; }));
      const md = derive(lg, 8, (key) => specFor(specOf(fromTemplate(id).widgets.find((widget) => widget.i === key)!.type), 'md'));
      expect(holes(md, 8)).toBe(0);
    });
  }
  it('Overview is key numbers, incidents, the calendar, shadow AI, people, outcome split, EDR tile and the live feed; hidden widgets stay registered', () => {
    const built = fromTemplate('overview');
    expect(built.widgets.map((widget) => widget.type)).toEqual(['kpi-strip', 'incident-cards', 'calendar-heat', 'shadow-ai', 'people-risk', 'outcome-mix', 'agents', 'live-feed']);
    expect(built.widgets.some((widget) => widget.type === 'weekly-trend')).toBe(false);
    expect(widgets.some((widget) => widget.type === 'weekly-trend' && !widget.hidden)).toBe(true);
    expect(widgets.some((widget) => widget.type === 'attention' && widget.hidden)).toBe(true);
    expect(widgets.some((widget) => widget.type === 'calendar-heat' && !widget.hidden)).toBe(true);
    expect(built.layouts.lg.length).toBeLessThanOrEqual(8);
  });
  it('the Overview phone layout stacks one column in reading order and gives the key numbers three rows', () => {
    const sm = fromTemplate('overview').layouts.sm!;
    expect(sm[0].i).toBe('kpi-strip');
    expect(sm.map((item) => item.i)).toHaveLength(8);
    expect(sm.every((item) => item.x === 0 && item.w === 1)).toBe(true);
    expect(sm[0].h).toBe(3);
    expect(holes(sm, 1)).toBe(0);
  });
  it('an untouched saved copy of the previous Overview gets the new one; a customised one is kept', () => {
    const previous = {
      id: 'overview', name: 'Overview', template: 'overview',
      widgets: ['kpi-strip', 'incident-cards', 'calendar-heat', 'attention', 'live-feed'].map((type) => ({ i: type, type, settings: {} })),
      layouts: { lg: [['kpi-strip', 0, 0, 12, 3], ['incident-cards', 0, 3, 8, 7], ['calendar-heat', 8, 3, 4, 7], ['attention', 0, 10, 6, 7], ['live-feed', 6, 10, 6, 7]]
        .map(([i, x, y, w, h]) => ({ i, x, y, w, h })) },
    };
    const stored = (workspace: unknown) => JSON.stringify({ version: 2, active: 'overview', workspaces: [workspace] });
    expect(readState(stored(previous)).workspaces[0].widgets.map((widget) => widget.type)).not.toContain('attention');
    const moved = { ...previous, layouts: { lg: previous.layouts.lg.map((item) => item.i === 'attention' ? { ...item, w: 4 } : item) } };
    expect(readState(stored(moved)).workspaces[0].widgets.map((widget) => widget.type)).toContain('attention');
  });
});

describe('workspaces', () => {
  beforeEach(() => {
    localStorage.clear();
    workspaceStore.reset(initialState());
  });
  it('starts with Overview and Analysis by default, Overview opening with the full-width key numbers', () => {
    const state = workspaceStore.get();
    expect(state.workspaces.map((workspace) => workspace.name)).toEqual(['Overview', 'Analysis']);
    expect(state.workspaces[0].layouts.lg.find((item) => item.i === 'kpi-strip')).toMatchObject({ x: 0, y: 0, w: 12 });
    for (const id of templateIds) expect(overlaps(fromTemplate(id).layouts.lg)).toBe(false);
  });
  it('moves the hero volume chart from Overview to Analysis', () => {
    expect(fromTemplate('overview').widgets.map((widget) => widget.type)).not.toContain('hero-activity');
    expect(fromTemplate('analysis').layouts.lg.find((item) => item.i === 'hero-activity')).toMatchObject({ x: 0, y: 0, w: 12 });
  });
  it('places every template widget exactly as designed (no size is clamped on load)', () => {
    for (const id of templateIds) {
      const built = fromTemplate(id);
      const read = readWorkspace({ id: 'x', name: 'x', template: id, ...built });
      expect(read.ok && read.value.layouts.lg).toEqual(built.layouts.lg);
    }
  });
  it('includes the EDR detections chart in Analysis and keeps the Sankey in the gallery only', () => {
    const types = fromTemplate('analysis').widgets.map((widget) => widget.type);
    expect(types).toContain('edr');
    expect(types).not.toContain('sensitive-flow');
    expect(widgets.some((widget) => widget.type === 'sensitive-flow' && !widget.hidden)).toBe(true);
    expect(types.length).toBeLessThanOrEqual(8);
  });
  it('creates, renames, duplicates, reorders and caps at six', () => {
    const id = workspaceStore.add({ name: 'EDR', template: 'analysis', ...fromTemplate('analysis') })!;
    expect(workspaceStore.get().active).toBe(id);
    expect(workspaceStore.get().workspaces.find((workspace) => workspace.id === id)!.name).toBe('EDR');
    workspaceStore.rename(id, '  Morning review ');
    expect(workspaceStore.get().workspaces.find((workspace) => workspace.id === id)!.name).toBe('Morning review');
    while (workspaceStore.get().workspaces.length < maxWorkspaces) {
      expect(workspaceStore.duplicate(id)).toBeTruthy();
    }
    expect(workspaceStore.get().workspaces).toHaveLength(maxWorkspaces);
    expect(workspaceStore.duplicate(id)).toBeNull();
    workspaceStore.move(id, 0);
    expect(workspaceStore.get().workspaces[0].id).toBe(id);
  });
  it('deletes with an undo that restores the workspace in place', () => {
    const restore = workspaceStore.remove('analysis')!;
    expect(workspaceStore.get().workspaces.map((workspace) => workspace.id)).toEqual(['overview']);
    expect(restore()).toBe(true);
    expect(workspaceStore.get().workspaces.map((workspace) => workspace.id)).toEqual(['overview', 'analysis']);
  });
  it('undoes and redoes layout changes, and resets to the template', () => {
    workspaceStore.update('analysis', (workspace) => ({ ...workspace, layouts: { lg: nudge(workspace.layouts.lg, 'destinations', 'first', 12) } }));
    expect(workspaceStore.get().workspaces[1].layouts.lg.find((item) => item.i === 'destinations')!.y).toBe(0);
    expect(workspaceStore.step('analysis', 'undo')).toBe(true);
    expect(workspaceStore.get().workspaces[1].layouts.lg.find((item) => item.i === 'destinations')!.y).toBe(7);
    expect(workspaceStore.step('analysis', 'redo')).toBe(true);
    workspaceStore.resetToTemplate('analysis');
    expect(workspaceStore.get().workspaces[1].layouts.lg).toEqual(fromTemplate('analysis').layouts.lg);
  });
  it('round-trips an export and validates imports strictly', () => {
    const exported = JSON.parse(JSON.stringify(exportWorkspace(workspaceStore.get().workspaces[1])));
    const imported = readWorkspace(exported, { exported: true });
    expect(imported.ok).toBe(true);
    const bad = (change: (value: typeof exported) => void, message: RegExp) => {
      const copy = structuredClone(exported);
      change(copy);
      const result = readWorkspace(copy, { exported: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(message);
    };
    bad((value) => { value.format = 'other'; }, /not a Sentinel workspace/);
    bad((value) => { value.widgets[0].type = 'rocket'; }, /Unknown widget type/);
    bad((value) => { value.widgets.push({ ...value.widgets[0] }); }, /unique/);
    bad((value) => { value.layouts.lg[0].x = 11; }, /outside/);
    bad((value) => { value.layouts.lg[0].w = 1.5; }, /whole grid units/);
    bad((value) => { value.widgets[0].settings = { range: '365' }; }, /not a valid time range/);
    bad((value) => { value.widgets[0].settings = { colour: 'red' }; }, /has no setting/);
    bad((value) => { value.surprise = true; }, /Unknown field/);
    bad((value) => { delete value.layouts.lg; }, /desktop/);
  });
  it('falls back to the templates when storage is damaged', () => {
    expect(readState('{not json').workspaces).toHaveLength(2);
    expect(readState(JSON.stringify({ version: 1, active: 'x', workspaces: [{ id: 'BAD ID', name: 'x', widgets: [], layouts: { lg: [] } }] })).active).toBe('overview');
  });
});
