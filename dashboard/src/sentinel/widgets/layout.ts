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
const minCardHeight = 180;
export const cardRowHeight = 52;
export const cardRowGap = 12;

export type Item = { i: string; x: number; y: number; w: number; h: number };
export type Layouts = { lg: Item[]; md?: Item[]; sm?: Item[] };

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Size limits in the units of a breakpoint. Widths scale with the column count; heights stay. */
export function specFor(spec: SizeSpec, breakpoint: Breakpoint): SizeSpec {
  const cols = columns[breakpoint];
  if (cols === 12) return spec;
  const scale = (box: Box, round: (value: number) => number): Box => ({ w: clamp(round(box.w * cols / 12), 1, cols), h: box.h });
  const min = scale(spec.min, Math.ceil);
  const max = scale(spec.max, Math.ceil);
  const fallback = scale(spec.default, Math.round);
  return { min, max, default: { ...fallback, w: clamp(fallback.w, min.w, max.w) } };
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

export const cardHeight = (h: number) => Math.max(minCardHeight, (cardRowHeight + cardRowGap) * h - cardRowGap);

export const columnPitch = (width: number, cols: number) => (width + gap) / cols;

/**
 * Dense packing that keeps the reading order. Each card goes to the first free spot that is not before the previous card, so no hole
 * is left that a later card could fill, and the visual order, the DOM order and the keyboard order are always the same list.
 * The input positions are ignored; only the order and the sizes count. Packing its own output returns the same thing.
 */
export function pack<T extends Item>(items: T[], cols: number): T[] {
  const taken: boolean[][] = [];
  const free = (x: number, y: number, w: number, h: number) => {
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) if (taken[row]?.[col]) return false;
    return true;
  };
  let fromY = 0;
  let fromX = 0;
  return items.map((item) => {
    const w = Math.min(item.w, cols);
    for (let y = fromY; ; y++) {
      for (let x = y === fromY ? fromX : 0; x + w <= cols; x++) {
        if (!free(x, y, w, item.h)) continue;
        for (let row = y; row < y + item.h; row++) for (let col = x; col < x + w; col++) (taken[row] ??= [])[col] = true;
        fromY = y;
        fromX = x;
        return { ...item, x, y, w };
      }
    }
  });
}

export function boardLayout(layouts: Layouts, breakpoint: Breakpoint) {
  return [...(layouts[breakpoint] ?? layouts.lg)].sort(readingOrder);
}

/** Derive absent breakpoint footprints from desktop, using the same scale and limits as the presets. */
export function footprint(box: Box, spec: SizeSpec, breakpoint: Breakpoint, derived = false): Box {
  const cols = columns[breakpoint];
  const { min, max } = specFor(spec, breakpoint);
  return { w: clamp(derived ? Math.round(box.w * cols / columns.lg) : box.w, min.w, max.w), h: clamp(box.h, min.h, max.h) };
}

export function moveInOrder(order: readonly string[], id: string, index: number): string[] {
  const next = [...order];
  const from = next.indexOf(id);
  if (from < 0) return next;
  next.splice(from, 1);
  next.splice(index, 0, id);
  return next;
}

/** Commit against the captured layout, even if the board already renders the preview order. */
export function commitLayout(layouts: Layouts, breakpoint: Breakpoint, start: Item[], order: readonly string[], resize?: { id: string; box: Box }): Layouts {
  const byId = new Map(start.map((item) => [item.i, item]));
  const changed = order.some((id, index) => id !== start[index]?.i);
  const resized = resize && byId.get(resize.id);
  const sizeChanged = resize && resized && (resized.w !== resize.box.w || resized.h !== resize.box.h);
  if (!changed && !sizeChanged) return layouts;
  const items = order.map((id) => {
    const item = byId.get(id)!;
    return resize?.id === id ? { ...item, ...resize.box } : item;
  });
  const packed = pack(items, columns[breakpoint]).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  return { ...layouts, [breakpoint]: packed };
}

export type ResizeAxis = 'corner' | 'right' | 'bottom';

/** Pointer deltas relative to the original footprint, including when content makes the card taller. */
export function resizePreview(start: Box, spec: SizeSpec, pitch: number, axis: ResizeAxis, dx: number, dy: number) {
  return {
    dx: axis === 'bottom' ? 0 : clamp(dx, (spec.min.w - start.w) * pitch, (spec.max.w - start.w) * pitch),
    dy: axis === 'right' ? 0 : clamp(dy, cardHeight(spec.min.h) - cardHeight(start.h), cardHeight(spec.max.h) - cardHeight(start.h)),
  };
}

export function snapFootprint(start: Box, spec: SizeSpec, pitch: number, delta: { dx: number; dy: number }): Box {
  const height = cardHeight(start.h) + delta.dy;
  let h = start.h;
  for (let row = spec.min.h; row <= spec.max.h; row++) {
    if (Math.abs(cardHeight(row) - height) < Math.abs(cardHeight(h) - height)) h = row;
  }
  return { w: clamp(Math.round(start.w + delta.dx / pitch), spec.min.w, spec.max.w), h };
}

export function stepPreset<T extends Box>(presets: T[], current: Box, step: 1 | -1): T | undefined {
  const exact = presets.findIndex(({ w, h }) => w === current.w && h === current.h);
  if (exact >= 0) return presets[exact + step];
  const area = current.w * current.h;
  return step > 0 ? presets.find(({ w, h }) => w * h > area) : [...presets].reverse().find(({ w, h }) => w * h < area);
}

export function distinctPresets(presets: Record<Size, Box>) {
  const seen = new Set<string>();
  return sizes.flatMap((size) => {
    const { w, h } = presets[size];
    const dimensions = `${w}x${h}`;
    if (seen.has(dimensions)) return [];
    seen.add(dimensions);
    return [{ size, w, h }];
  });
}

export function presetArrowStep(key: string): 1 | -1 | undefined {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 1;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return -1;
}

/** Vertical compaction, the same algorithm the grid runs after every drag. */
export function compact(items: Item[], cols: number): Item[] {
  return (verticalCompactor.compact(items.map((item) => ({ ...item })), cols) as Item[]).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
}

/**
 * Pack the board with no holes, then use the leftover space: a card grows sideways into free columns beside it and the shorter
 * cards of a row grow to the row's height, each within its own maximum. Growing can move cards, so it repeats until nothing
 * changes; sizes only grow, so it ends. Tidy twice is tidy once.
 */
export function tidy(items: Item[], cols: number, maxBox: (id: string) => Box = () => ({ w: cols, h: Number.MAX_SAFE_INTEGER })): Item[] {
  let board = pack([...items].sort(readingOrder), cols);
  for (let pass = 0; pass < 40; pass++) {
    const covered = (x: number, y: number, self: Item) => board.some((other) => other !== self && x >= other.x && x < other.x + other.w && y >= other.y && y < other.y + other.h);
    const rowHeights = new Map<number, number>();
    for (const item of board) rowHeights.set(item.y, Math.max(rowHeights.get(item.y) ?? 0, item.h));
    let grew = false;
    const grown = board.map((item) => {
      const limit = maxBox(item.i);
      let w = item.w;
      while (w < limit.w && item.x + w < cols && ![...Array(item.h).keys()].some((row) => covered(item.x + w, item.y + row, item))) w++;
      const h = Math.min(rowHeights.get(item.y)!, Math.max(item.h, limit.h));
      if (w === item.w && h === item.h) return item;
      grew = true;
      return { ...item, w, h };
    });
    if (!grew) break;
    board = pack(grown, cols);
  }
  return board;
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
  return tidy(scaled, cols, () => ({ w: 0, h: 0 }));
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
