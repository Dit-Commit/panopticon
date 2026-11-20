const storageKey = 'sentinel.search.recents';
const maxRecents = 8;
const maxIdLength = 1024;

export function parseRecents(raw: string | null): string[] {
  if (!raw || raw.length > 16_384) return [];
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.ids) || value.ids.length > 64) return [];
    const ids: unknown[] = value.ids;
    return [...new Set(ids.filter((id: unknown): id is string =>
      typeof id === 'string' && id.length > 0 && id.length <= maxIdLength))].slice(0, maxRecents);
  } catch {
    return [];
  }
}

export function readRecents() {
  try { return parseRecents(sessionStorage.getItem(storageKey)); } catch { return []; }
}

export function recordRecent(ids: string[], id: string) {
  if (id.length > maxIdLength) return ids;
  const next = [id, ...ids.filter((previous) => previous !== id)].slice(0, maxRecents);
  try { sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, ids: next })); } catch { /* Private storage can be disabled. */ }
  return next;
}

export function emptyResults<T extends object>(ids: string[], byId: Map<string, T>, pages: T[]) {
  const recent = ids.flatMap((id) => {
    const result = byId.get(id);
    return result ? [result] : [];
  });
  if (!recent.length) return pages;
  const shown = new Set(recent);
  return [...recent, ...pages.filter((page) => !shown.has(page))].slice(0, 12);
}

export function selectedIndex<T extends { id: string }>(results: T[], id: string | null) {
  return Math.max(0, results.findIndex((result) => result.id === id));
}
