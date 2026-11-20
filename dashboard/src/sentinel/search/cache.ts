/** One remembered result per slot, reused while every dependency is the same object. Survives the palette closing. */
const slots = new Map<string, { deps: readonly unknown[]; value: unknown }>();

export function remember<T>(slot: string, deps: readonly unknown[], build: () => T): T {
  const hit = slots.get(slot);
  if (hit && hit.deps.length === deps.length && hit.deps.every((dep, i) => Object.is(dep, deps[i]))) return hit.value as T;
  const value = build();
  slots.set(slot, { deps, value });
  return value;
}

export function forgetRemembered() { slots.clear(); }
