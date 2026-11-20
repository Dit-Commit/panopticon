import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

import { boardLayout, commitLayout, moveInOrder } from '../src/sentinel/widgets/layout';
import { initialState, workspaceStore } from '../src/sentinel/workspaces/store';

const overview = () => workspaceStore.get().workspaces.find(({ id }) => id === 'overview')!;

function drop() {
  const { id, layouts } = overview();
  const start = boardLayout(layouts, 'lg');
  const preview = moveInOrder(start.map(({ i }) => i), 'coverage', 1);
  const committed = commitLayout(layouts, 'lg', start, preview);
  workspaceStore.update(id, (workspace) => ({ ...workspace, layouts: committed }));
  return preview;
}

beforeEach(() => workspaceStore.reset(initialState()));

describe('saving a widget drop', () => {
  it('restores the saved reading order from storage on reload', () => {
    const preview = drop();
    workspaceStore.reset();
    expect(boardLayout(overview().layouts, 'lg').map(({ i }) => i)).toEqual(preview);
  });

  it('restores the starting layout with one undo entry', () => {
    const start = overview().layouts;
    drop();
    expect(workspaceStore.step('overview', 'undo')).toBe(true);
    expect(overview().layouts).toBe(start);
    expect(workspaceStore.canStep('overview').undo).toBe(false);
  });
});
