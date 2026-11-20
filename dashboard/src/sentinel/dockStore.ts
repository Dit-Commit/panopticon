import { useSyncExternalStore } from 'react';
import type { IconName } from './icons';
import { parseStoredJson } from './storage';

export type DockItemId = 'home' | 'inbox' | 'tools' | 'people' | 'devices' | 'policies' | 'logs' | 'mcp';

export type DockItemMeta = {
  id: DockItemId;
  label: string;
  to: string;
  icon: IconName;
  key: string;
  group: string;
  pinned?: boolean;
  defaultVisible: boolean;
};

export const maxDockVisible = 7;
const storageKey = 'sentinel.dock.v1';
const maxDockBytes = 16_000;

export const dockCatalog: DockItemMeta[] = [
  { id: 'home', label: 'Home', to: '/', icon: 'today', key: 'h', group: 'Act', pinned: true, defaultVisible: true },
  { id: 'inbox', label: 'Inbox', to: '/alerts', icon: 'inbox', key: 'i', group: 'Act', pinned: true, defaultVisible: true },
  { id: 'tools', label: 'AI tools', to: '/ai-tools', icon: 'tools', key: 'a', group: 'Discover', defaultVisible: true },
  { id: 'people', label: 'People', to: '/employees', icon: 'people', key: 'p', group: 'People & devices', defaultVisible: true },
  { id: 'devices', label: 'Devices', to: '/endpoints', icon: 'devices', key: 'd', group: 'People & devices', defaultVisible: true },
  { id: 'policies', label: 'Policies', to: '/policies', icon: 'policies', key: 'o', group: 'Govern', defaultVisible: true },
  { id: 'logs', label: 'Event logs', to: '/logs', icon: 'activity', key: 'l', group: 'Explore', defaultVisible: false },
  { id: 'mcp', label: 'MCP servers', to: '/mcp-servers', icon: 'stack', key: 'm', group: 'Explore', defaultVisible: false },
];

export const dockById = Object.fromEntries(dockCatalog.map((item) => [item.id, item])) as Record<DockItemId, DockItemMeta>;
const allIds = dockCatalog.map((item) => item.id);

export type DockState = {
  version: 1;
  order: DockItemId[];
  hidden: DockItemId[];
};

export function defaultDockState(): DockState {
  return {
    version: 1,
    order: [...allIds],
    hidden: dockCatalog.filter((item) => !item.defaultVisible).map((item) => item.id),
  };
}

function parseDockState(text: string): DockState | null {
  try {
    const raw = parseStoredJson(text, maxDockBytes);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      if (record.version === 1 && Array.isArray(record.order) && Array.isArray(record.hidden)) {
        const seen = new Set<DockItemId>();
        const order: DockItemId[] = [];
        for (const entry of record.order) {
          if (typeof entry === 'string' && Object.hasOwn(dockById, entry) && !seen.has(entry as DockItemId)) {
            seen.add(entry as DockItemId);
            order.push(entry as DockItemId);
          }
        }
        for (const id of allIds) {
          if (!seen.has(id)) order.push(id);
        }
        const hiddenSet = new Set<DockItemId>();
        for (const entry of record.hidden) {
          if (typeof entry === 'string' && Object.hasOwn(dockById, entry) && !dockById[entry as DockItemId].pinned) {
            hiddenSet.add(entry as DockItemId);
          }
        }
        // Reserve space for pinned entries even when they are at the end of the order.
        let optionalSlots = maxDockVisible - dockCatalog.filter((item) => item.pinned).length;
        for (const id of order) {
          if (dockById[id].pinned || hiddenSet.has(id)) continue;
          if (optionalSlots > 0) optionalSlots--;
          else hiddenSet.add(id);
        }
        return { version: 1, order, hidden: order.filter((id) => hiddenSet.has(id)) };
      }
    }
  } catch { /* Corrupted storage falls back to defaults. */ }
  return null;
}

export function readDockState(text: string | null): DockState {
  return (text === null ? null : parseDockState(text)) ?? defaultDockState();
}

let state: DockState | null = null;
let recoveryNotice = '';
let writeNotice = '';
const listeners = new Set<() => void>();

function current(): DockState {
  if (!state) {
    let text: string | null = null;
    try { text = localStorage.getItem(storageKey); } catch { /* Session fallback. */ }
    const parsed = text === null ? null : parseDockState(text);
    state = parsed ?? defaultDockState();
    if (!parsed && text !== null) {
      try {
        localStorage.setItem(`${storageKey}.rejected`, text);
        recoveryNotice = 'Saved dock settings were invalid. A recovery copy was kept in this browser.';
      } catch {
        recoveryNotice = 'Saved dock settings were invalid. The recovery copy could not be saved.';
      }
    }
  }
  return state;
}

function commit(next: DockState) {
  state = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    writeNotice = '';
  } catch {
    writeNotice = 'Dock changes could not be saved. They will be lost on reload.';
  }
  for (const listener of listeners) listener();
}

export const dockStore = {
  get: current,
  getNotice() { current(); return [recoveryNotice, writeNotice].filter(Boolean).join(' '); },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  resetForTest(next?: DockState) {
    state = next ?? null;
    recoveryNotice = '';
    writeNotice = '';
  },
  move(id: DockItemId, to: number) {
    const before = current();
    const order = [...before.order];
    const from = order.indexOf(id);
    const target = Math.max(0, Math.min(order.length - 1, to));
    if (from < 0 || from === target) return;
    order.splice(target, 0, ...order.splice(from, 1));
    commit({ ...before, order });
  },
  setVisible(id: DockItemId, visible: boolean) {
    const before = current();
    if (dockById[id].pinned && !visible) return false;
    const isHidden = before.hidden.includes(id);
    if (visible && !isHidden) return true;
    if (!visible && isHidden) return true;
    if (visible) {
      const visibleCount = before.order.length - before.hidden.length;
      if (visibleCount >= maxDockVisible) return false;
      commit({ ...before, hidden: before.hidden.filter((item) => item !== id) });
      return true;
    }
    commit({ ...before, hidden: [...before.hidden, id] });
    return true;
  },
  reset() {
    const previous = current();
    commit(defaultDockState());
    return () => commit(previous);
  },
  isDefault() {
    const now = current();
    const def = defaultDockState();
    return now.order.every((id, index) => id === def.order[index])
      && now.hidden.length === def.hidden.length
      && now.hidden.every((id) => def.hidden.includes(id));
  },
};

export function useDockState() {
  return useSyncExternalStore(dockStore.subscribe, dockStore.get, dockStore.get);
}

export function useDockNotice() {
  return useSyncExternalStore(dockStore.subscribe, dockStore.getNotice, dockStore.getNotice);
}

export function visibleDockItems(dock: DockState): DockItemMeta[] {
  const hidden = new Set(dock.hidden);
  return dock.order.filter((id) => !hidden.has(id)).map((id) => dockById[id]);
}

export function hiddenDockItems(dock: DockState): DockItemMeta[] {
  const hidden = new Set(dock.hidden);
  return dock.order.filter((id) => hidden.has(id)).map((id) => dockById[id]);
}
