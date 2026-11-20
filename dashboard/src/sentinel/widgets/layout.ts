import { verticalCompactor } from 'react-grid-layout/core';
import { sizes, type Box, type Size, type SizeSpec } from './types';

/** Grid geometry shared by the board, the keyboard commands and the import validator. */
export const breakpoints = { lg: 1100, md: 700, sm: 0 } as const;
export type Breakpoint = keyof typeof breakpoints;
export const breakpointNames: Breakpoint[] = ['lg', 'md', 'sm'];
export const columns: Record<Breakpoint, number> = { lg: 12, md: 8, sm: 1 };
export const rowHeight = 40;
export const gap = 16;
export const maxRows = 14;

export type Item = { i: string; x: number; y: number; w: number; h: number };
export type Layouts = { lg: Item[]; md?: Item[]; sm?: Item[] };

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Size limits in the units of a breakpoint. Widths scale with the column count; heights stay. */
export function specFor(spec: SizeSpec, breakpoint: Breakpoint): SizeSpec {
  const cols = columns[breakpoint];
  if (cols === 12) return spec;
  const scale = (box: Box, round: (value: number) => number): Box => ({ w: clamp(round(box.w * cols / 12), 1, cols), h: box.h });
  return { min: scale(spec.min, Math.ceil), default: scale(spec.default, Math.round), max: scale(spec.max, Math.ceil) };
}

export function constrain(item: Item, spec: SizeSpec, cols: number): Item {
  const w = clamp(item.w, Math.min(spec.min.w, cols), Math.min(spec.max.w, cols));
  const h = clamp(item.h, spec.min.h, spec.max.h);
  return { ...item, w, h, x: clamp(item.x, 0, cols - w), y: Math.max(0, item.y) };
}

/** Footprints for the S/M/L/XL buttons. A module can pin its own; the rest follow the limits. */
export function presetBox(spec: SizeSpec, presets: Partial<Record<Size, Box>> | undefined, size: Size): Box {
  const fallback: Record<Size, Box> = { S: { w: 3, h: 3 }, M: { w: 4, h: 4 }, L: { w: 6, h: 5 }, XL: { w: 12, h: 7 } };
  const box = presets?.[size] ?? fallback[size];
  return { w: clamp(box.w, spec.min.w, spec.max.w), h: clamp(box.h, spec.min.h, spec.max.h) };
}

/**
 * Which rendering a widget gets, from its drawn size in pixels. A wider screen gives a richer chart for the same footprint,
 * and a phone never gets the full chart in a 343 px column.
 */
export function sizeBucket(width: number, height: number): Size {
  if (width >= 980 && height >= 300) return 'XL';
  if (width >= 560 && height >= 250) return 'L';
  if (width >= 340 && height >= 200) return 'M';
  return 'S';
}
export const sizeIndex = (size: Size) => sizes.indexOf(size);

/** Pixel size of a footprint (for previews and announcements). */
export function pixelBox(box: Box, containerWidth: number, cols: number) {
  const column = (containerWidth - gap * (cols - 1)) / cols;
  return { width: Math.round(column * box.w + gap * (box.w - 1)), height: rowHeight * box.h + gap * (box.h - 1) };
}

const readingOrder = (a: Item, b: Item) => a.y - b.y || a.x - b.x;

/** Vertical compaction, the same algorithm the grid runs after every drag. */
export function compact(items: Item[], cols: number): Item[] {
  return (verticalCompactor.compact(items.map((item) => ({ ...item })), cols) as Item[]).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
}

/** First-fit packing in reading order: fills the holes beside short widgets that compaction alone leaves. */
export function tidy(items: Item[], cols: number): Item[] {
  const taken: boolean[][] = [];
  const free = (x: number, y: number, w: number, h: number) => {
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) if (taken[row]?.[col]) return false;
    return true;
  };
  return [...items].sort(readingOrder).map((item) => {
    const w = Math.min(item.w, cols);
    for (let y = 0; ; y++) {
      for (let x = 0; x + w <= cols; x++) {
        if (!free(x, y, w, item.h)) continue;
        for (let row = y; row < y + item.h; row++) for (let col = x; col < x + w; col++) (taken[row] ??= [])[col] = true;
        return { ...item, x, y, w };
      }
    }
  });
}

/** Where a new widget goes: the first gap that fits it, else the bottom. */
export function place(items: Item[], box: Box, cols: number): { x: number; y: number } {
  const w = Math.min(box.w, cols);
  const bottom = items.reduce((max, item) => Math.max(max, item.y + item.h), 0);
  const overlaps = (x: number, y: number) => items.some((item) => x < item.x + item.w && item.x < x + w && y < item.y + item.h && item.y < y + box.h);
  for (let y = 0; y <= bottom; y++) for (let x = 0; x + w <= cols; x++) if (!overlaps(x, y)) return { x, y };
  return { x: 0, y: bottom };
}

/** A layout for a breakpoint nobody edited: widths scale to its columns and the reading order is kept. */
export function derive(items: Item[], cols: number, specs: (id: string) => SizeSpec): Item[] {
  if (cols === 12) return items;
  const scaled = items.map((item) => {
    const spec = specs(item.i);
    const w = cols === 1 ? 1 : clamp(Math.round(item.w * cols / 12), Math.min(cols, Math.ceil(spec.min.w * cols / 12)), cols);
    return { ...item, w, x: Math.min(Math.round(item.x * cols / 12), cols - w) };
  });
  return tidy(scaled, cols);
}

export type Direction = 'up' | 'down' | 'left' | 'right' | 'first' | 'last';

/**
 * Keyboard move. Up and down jump past the nearest neighbour in the same columns, so one key press always changes the order;
 * left and right shift one column and push what they meet. Compaction follows, as after a drag.
 */
export function nudge(items: Item[], id: string, direction: Direction, cols: number): Item[] {
  const item = items.find((entry) => entry.i === id);
  if (!item) return items;
  const sharesColumns = (other: Item) => other.i !== id && other.x < item.x + item.w && item.x < other.x + other.w;
  // Doubling every row keeps the order and leaves odd rows free to slot the moved widget in between; compaction removes the gaps.
  let target: Partial<Item> = {};
  if (direction === 'left' || direction === 'right') {
    const x = clamp(item.x + (direction === 'left' ? -1 : 1), 0, cols - item.w);
    if (x === item.x) return items;
    target = { x, y: item.y * 2 };
  } else if (direction === 'first') target = { x: 0, y: -1 };
  else if (direction === 'last') target = { y: Number.MAX_SAFE_INTEGER };
  else {
    const neighbours = items.filter(sharesColumns).filter((other) => direction === 'up' ? other.y < item.y : other.y > item.y);
    if (!neighbours.length) return items;
    const nearest = neighbours.reduce((best, other) => direction === 'up'
      ? (other.y > best.y || (other.y === best.y && other.x > best.x) ? other : best)
      : (other.y < best.y || (other.y === best.y && other.x < best.x) ? other : best));
    target = { y: nearest.y * 2 + (direction === 'up' ? -1 : 1) };
  }
  const spread = items.map((entry) => entry.i === id ? { ...entry, y: entry.y * 2, ...target } : { ...entry, y: entry.y * 2 });
  return repack(spread, cols);
}

/** Keyboard resize by whole columns and rows within the widget's limits. */
export function resizeBy(items: Item[], id: string, dw: number, dh: number, spec: SizeSpec, cols: number): Item[] {
  return setBox(items, id, (item) => ({ w: item.w + dw, h: item.h + dh }), spec, cols);
}

export function setBox(items: Item[], id: string, box: (item: Item) => Box, spec: SizeSpec, cols: number): Item[] {
  const item = items.find((entry) => entry.i === id);
  if (!item) return items;
  const next = constrain({ ...item, ...box(item) }, spec, cols);
  if (next.w === item.w && next.h === item.h) return items;
  return repack(items.map((entry) => entry.i === id ? next : entry), cols);
}

/** Compaction that keeps the given reading order even where items overlap before it runs. */
function repack(items: Item[], cols: number): Item[] {
  const ordered = [...items].sort(readingOrder);
  const placed: Item[] = [];
  for (const item of ordered) {
    let y = 0;
    for (;;) {
      const hit = placed.find((other) => item.x < other.x + other.w && other.x < item.x + item.w && y < other.y + other.h && other.y < y + item.h);
      if (!hit) break;
      y = hit.y + hit.h;
    }
    placed.push({ ...item, y });
  }
  return compact(placed, cols);
}

export const sameLayout = (a: Item[], b: Item[]) => a.length === b.length
  && a.every((item) => { const other = b.find((entry) => entry.i === item.i); return !!other && other.x === item.x && other.y === item.y && other.w === item.w && other.h === item.h; });
