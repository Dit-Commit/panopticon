import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDockState, dockStore, maxDockVisible, readDockState, visibleDockItems } from '../src/sentinel/dockStore';
import { fromTemplate, initialState, maxWidgets, maxWorkspaceBytes, maxWorkspaceName, readState, workspaceStore } from '../src/sentinel/workspaces/store';

// The registry imports the browser motion preference at module load.
vi.hoisted(() => {
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});

const v1 = 'sentinel.workspaces.v1';
const v2 = 'sentinel.workspaces.v2';
const dockKey = 'sentinel.dock.v1';

function layout(name: string) {
  const state = initialState();
  state.workspaces[0].name = name;
  return state;
}

function storage() {
  const records = new Map<string, string>();
  const backend = {
    getItem: vi.fn((key: string) => records.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { records.set(key, value); }),
  };
  vi.stubGlobal('localStorage', backend);
  return backend;
}

beforeEach(() => {
  storage();
  workspaceStore.reset();
  dockStore.resetForTest();
});
afterEach(() => vi.unstubAllGlobals());

describe('workspace records', () => {
  it('migrates a validated v1 workspace to v2 when the latter is absent', () => {
    localStorage.setItem(v1, JSON.stringify(layout('Legacy board')));
    expect(workspaceStore.get().workspaces[0].name).toBe('Legacy board');
    expect(readState(localStorage.getItem(v2)).workspaces[0].name).toBe('Legacy board');
  });

  it('prefers the current key when both versions exist', () => {
    localStorage.setItem(v1, JSON.stringify(layout('Legacy board')));
    localStorage.setItem(v2, JSON.stringify(layout('Current board')));
    expect(workspaceStore.get().workspaces[0].name).toBe('Current board');
  });

  it('does not migrate an unsupported workspace version', () => {
    localStorage.setItem(v1, JSON.stringify({ ...layout('Unsupported'), version: 8 }));
    expect(workspaceStore.get().workspaces[0].name).toBe('Overview');
    expect(localStorage.getItem(v2)).toBeNull();
  });

  it('recovers the valid workspace from a mixed local record and keeps the original', () => {
    const raw = layout('Good board');
    raw.workspaces[1].widgets[0].type = 'invalid-widget';
    const serialized = JSON.stringify(raw);
    localStorage.setItem(v2, serialized);
    expect(workspaceStore.get().workspaces.map((board) => board.name)).toEqual(['Good board']);
    expect(localStorage.getItem(v2 + '.rejected')).toBe(serialized);
    expect(workspaceStore.getNotice()).toContain('A recovery copy was kept');
  });

  it('limits the byte size of valid JSON before reading a workspace record', () => {
    const raw = JSON.stringify({ ...layout('Oversized board'), extra: 'é'.repeat(maxWorkspaceBytes * 0.75) });
    expect(raw.length).toBeLessThan(maxWorkspaceBytes);
    expect(readState(raw).workspaces[0].name).toBe('Overview');
  });

  it('rejects a 25th card at the workspace write boundary', () => {
    const state = initialState();
    const full = Array.from({ length: maxWidgets }, (_, i) => ({ i: 'outcome-' + i, type: 'outcome-mix', settings: {} }));
    state.workspaces[0] = { ...state.workspaces[0], widgets: full, layouts: { lg: [] } };
    const id = state.workspaces[0].id;
    workspaceStore.reset(state);
    const accepted = workspaceStore.update(id, (board) => ({
      ...board, widgets: [...board.widgets, { i: 'extra', type: 'outcome-mix', settings: {} }],
    }));
    expect(accepted).toBe(false);
    expect(workspaceStore.get().workspaces[0].widgets).toHaveLength(maxWidgets);
    expect(workspaceStore.canStep(id).undo).toBe(false);
  });

  it('reserves space for the copy suffix when duplicating a 40-character name', () => {
    const name = 'A'.repeat(maxWorkspaceName);
    const source = workspaceStore.add({ ...fromTemplate(null), template: null, name })!;
    const copy = workspaceStore.duplicate(source)!;
    expect(readState(localStorage.getItem(v2)).workspaces.find((board) => board.id === copy)?.name)
      .toBe('A'.repeat(maxWorkspaceName - ' copy'.length) + ' copy');
  });

  it('reserves space for the numeric suffix when renaming to a taken 40-character name', () => {
    const name = 'B'.repeat(maxWorkspaceName);
    const source = workspaceStore.add({ ...fromTemplate(null), template: null, name })!;
    workspaceStore.rename('overview', name);
    const workspaces = readState(localStorage.getItem(v2)).workspaces;
    expect(workspaces.find((board) => board.id === source)?.name).toBe(name);
    expect(workspaces.find((board) => board.id === 'overview')?.name).toBe('B'.repeat(maxWorkspaceName - 2) + ' 2');
  });

  it('purges layout history when deleting a workspace', () => {
    workspaceStore.update('analysis', (board) => ({ ...board, layouts: { lg: [] } }));
    const restore = workspaceStore.remove('analysis')!;
    expect(restore()).toBe(true);
    expect(workspaceStore.canStep('analysis')).toEqual({ undo: false, redo: false });
  });

  it('reports a failed workspace write while retaining the current session edit', () => {
    const backend = storage();
    backend.setItem.mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
    workspaceStore.rename('overview', 'Unsaved edit');
    expect(workspaceStore.get().workspaces[0].name).toBe('Unsaved edit');
    expect(workspaceStore.getNotice()).toContain('Workspace changes could not be saved');
  });

  it('clears a workspace save failure after the next successful write', () => {
    const backend = storage();
    backend.setItem.mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
    workspaceStore.rename('overview', 'First edit');
    workspaceStore.rename('overview', 'Second edit');
    expect(workspaceStore.getNotice()).toBe('');
  });
});

describe('dock records', () => {
  it('reserves both pinned slots when optional items appear first in saved order', () => {
    const raw = defaultDockState();
    raw.order = [...raw.order.slice(2), 'home', 'inbox'];
    raw.hidden = [];
    const parsed = readDockState(JSON.stringify(raw));
    expect(visibleDockItems(parsed).map((item) => item.id)).toEqual(raw.order.filter((id) => id !== 'mcp'));
    expect(visibleDockItems(parsed)).toHaveLength(maxDockVisible);
  });

  it('preserves an invalid local dock record under the rejected key', () => {
    localStorage.setItem(dockKey, '{invalid');
    expect(dockStore.get()).toEqual(defaultDockState());
    expect(localStorage.getItem(dockKey + '.rejected')).toBe('{invalid');
    expect(dockStore.getNotice()).toContain('A recovery copy was kept');
  });

  it('bounds the parsed size of a dock record', () => {
    const raw = { ...defaultDockState(), hidden: [], extra: 'é'.repeat(9_000) };
    expect(readDockState(JSON.stringify(raw))).toEqual(defaultDockState());
  });

  it('reports dock storage writes that fail', () => {
    const backend = storage();
    backend.setItem.mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
    dockStore.setVisible('logs', true);
    expect(dockStore.getNotice()).toContain('Dock changes could not be saved');
  });
});
