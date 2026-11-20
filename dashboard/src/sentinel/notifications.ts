/**
 * Action notices (Saved, Undo, errors): one small store with its own timers, so the rules are testable
 * without a browser. The live-event toast (liveActivity.ts) keeps its own burst logic but is shown in the same region.
 */
export type NoticeKind = 'info' | 'error';
export type Notice = { id: number; text: string; undo?: () => void; kind: NoticeKind; leaving?: boolean };

export const INFO_MS = 4_000;
export const UNDO_MS = 6_000;
export const EXIT_MS = 150;
export const MAX_NOTICES = 3;

/** Failures stay until closed. The callers write them as "Couldn’t …", so the wording decides. */
export function noticeKind(text: string): NoticeKind {
  return /^couldn['’]t\b|\bcould not\b|\bfailed\b/i.test(text) ? 'error' : 'info';
}

type Timer = { handle?: ReturnType<typeof setTimeout>; left: number; started: number; held: boolean };

export class NoticeStore {
  private items: Notice[] = [];
  private timers = new Map<number, Timer>();
  private exits = new Map<number, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private counter = 0;

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  get = () => this.items;
  private set(items: Notice[]) { this.items = items; this.listeners.forEach((listener) => listener()); }

  add(text: string, undo?: () => void, kind: NoticeKind = noticeKind(text)): number {
    const id = ++this.counter;
    this.set([...this.items, { id, text, undo, kind }]);
    // Past the limit the oldest fade out; they never wait for their own timer.
    const live = this.items.filter((item) => !item.leaving);
    for (const old of live.slice(0, Math.max(0, live.length - MAX_NOTICES))) this.dismiss(old.id);
    this.arm(id, kind === 'error' ? Infinity : undo ? UNDO_MS : INFO_MS);
    return id;
  }

  private arm(id: number, ms: number) {
    if (!Number.isFinite(ms)) return;
    const timer: Timer = { left: ms, started: Date.now(), held: false };
    timer.handle = setTimeout(() => this.dismiss(id), ms);
    this.timers.set(id, timer);
  }

  /** Hovered or focused: the clock stops and keeps what is left. */
  hold(id: number, held: boolean) {
    const timer = this.timers.get(id);
    if (!timer || timer.held === held) return;
    timer.held = held;
    if (held) {
      clearTimeout(timer.handle);
      timer.left = Math.max(0, timer.left - (Date.now() - timer.started));
    } else {
      timer.started = Date.now();
      timer.handle = setTimeout(() => this.dismiss(id), timer.left);
    }
  }

  /** Marks the notice as leaving (a 150 ms fade) and then removes it. */
  dismiss(id: number) {
    const timer = this.timers.get(id);
    if (timer) { clearTimeout(timer.handle); this.timers.delete(id); }
    const item = this.items.find((entry) => entry.id === id);
    if (!item || item.leaving || this.exits.has(id)) return;
    this.set(this.items.map((entry) => (entry.id === id ? { ...entry, leaving: true } : entry)));
    this.exits.set(id, setTimeout(() => {
      this.exits.delete(id);
      this.set(this.items.filter((entry) => entry.id !== id));
    }, EXIT_MS));
  }

  /** The notice the U key undoes: the newest one that can be undone. */
  latestUndo() {
    return [...this.items].reverse().find((item) => item.undo && !item.leaving);
  }
}
