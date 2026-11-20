import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT_MS, INFO_MS, MAX_NOTICES, NoticeStore, UNDO_MS, noticeKind } from '../src/sentinel/notifications';

const shown = (store: NoticeStore) => store.get().filter((item) => !item.leaving).map((item) => item.text);

describe('action notices', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('dismisses an info notice after about 4 s, with a 150 ms exit', () => {
    const store = new NoticeStore();
    store.add('Saved');
    vi.advanceTimersByTime(INFO_MS - 1);
    expect(shown(store)).toEqual(['Saved']);
    vi.advanceTimersByTime(1);
    expect(shown(store)).toEqual([]);
    expect(store.get()).toHaveLength(1);
    vi.advanceTimersByTime(EXIT_MS);
    expect(store.get()).toEqual([]);
  });

  it('keeps a notice with Undo for about 6 s', () => {
    const store = new NoticeStore();
    store.add('Resolved', () => {});
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(shown(store)).toEqual(['Resolved']);
    vi.advanceTimersByTime(1);
    expect(shown(store)).toEqual([]);
  });

  it('pauses while hovered or focused and resumes with the time that was left', () => {
    const store = new NoticeStore();
    const id = store.add('Saved');
    vi.advanceTimersByTime(3_000);
    store.hold(id, true);
    vi.advanceTimersByTime(60_000);
    expect(shown(store)).toEqual(['Saved']);
    store.hold(id, false);
    vi.advanceTimersByTime(INFO_MS - 3_000 - 1);
    expect(shown(store)).toEqual(['Saved']);
    vi.advanceTimersByTime(1);
    expect(shown(store)).toEqual([]);
  });

  it('keeps errors until they are closed', () => {
    const store = new NoticeStore();
    const id = store.add('Couldn’t save the policy.');
    vi.advanceTimersByTime(10 * 60_000);
    expect(shown(store)).toEqual(['Couldn’t save the policy.']);
    store.dismiss(id);
    vi.advanceTimersByTime(EXIT_MS);
    expect(store.get()).toEqual([]);
  });

  it('recognises failure wording as an error', () => {
    expect(noticeKind('Couldn’t undo the decision.')).toBe('error');
    expect(noticeKind("Couldn't restore override.")).toBe('error');
    expect(noticeKind('Dock reset to defaults.')).toBe('info');
  });

  it('stacks at most 3; the oldest leave first', () => {
    const store = new NoticeStore();
    for (const text of ['a', 'b', 'c', 'd']) store.add(text);
    expect(shown(store)).toEqual(['b', 'c', 'd']);
    expect(MAX_NOTICES).toBe(3);
    vi.advanceTimersByTime(EXIT_MS);
    expect(store.get().map((item) => item.text)).toEqual(['b', 'c', 'd']);
  });

  it('offers the newest undoable notice to the U key', () => {
    const store = new NoticeStore();
    const first = vi.fn();
    store.add('one', first);
    store.add('plain');
    expect(store.latestUndo()?.undo).toBe(first);
  });
});
