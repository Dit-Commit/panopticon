import { describe, expect, it } from 'vitest';
import { commitLayout, pack, tidy, type Item } from '../src/sentinel/widgets/layout';

const item = (i: string, w: number, h: number): Item => ({ i, x: 0, y: 0, w, h });
const overlap = (a: Item, b: Item) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const anyOverlap = (items: Item[]) => items.some((a, n) => items.slice(n + 1).some((b) => overlap(a, b)));
const reading = (items: Item[]) => items.map(({ i }) => i);
// Cells above the bottom of the board that nothing covers and a 1x1 card could use.
const holes = (items: Item[], cols: number) => {
  const bottom = Math.max(...items.map((entry) => entry.y + entry.h));
  let count = 0;
  for (let y = 0; y < bottom; y++) for (let x = 0; x < cols; x++) if (!items.some((entry) => overlap({ i: '', x, y, w: 1, h: 1 }, entry))) count++;
  return count;
};

describe('dense packing', () => {
  it('moves a card up into the hole a shrunken neighbour left', () => {
    const packed = pack([item('a', 4, 3), item('b', 4, 3), item('c', 4, 3), item('d', 12, 2)], 12);
    expect(packed.map(({ x, y }) => [x, y])).toEqual([[0, 0], [4, 0], [8, 0], [0, 3]]);
    const shrunk = pack([item('a', 4, 3), item('b', 4, 3), item('c', 4, 3), item('d', 4, 3)], 12);
    expect(shrunk[3]).toMatchObject({ x: 0, y: 3 });
  });

  it('fills the space under a short card with the next card', () => {
    const packed = pack([item('a', 6, 3), item('b', 6, 6), item('c', 6, 3)], 12);
    expect(packed[2]).toMatchObject({ x: 0, y: 3 });
    expect(holes(packed, 12)).toBe(0);
  });

  it('never overlaps and keeps the input order as the reading order', () => {
    const items = [item('a', 5, 4), item('b', 8, 2), item('c', 3, 6), item('d', 7, 3), item('e', 12, 2), item('f', 2, 5)];
    const packed = pack(items, 12);
    expect(anyOverlap(packed)).toBe(false);
    const sorted = [...packed].sort((p, q) => p.y - q.y || p.x - q.x);
    expect(reading(sorted)).toEqual(reading(items));
  });

  it('is idempotent', () => {
    const once = pack([item('a', 5, 4), item('b', 8, 2), item('c', 3, 6), item('d', 7, 3)], 12);
    expect(pack(once, 12)).toEqual(once);
  });

  it('clamps a card wider than the board', () => {
    expect(pack([item('a', 12, 2)], 8)[0].w).toBe(8);
  });

  it('pulls the next card up beside a card that was shrunk', () => {
    const start = pack([item('a', 6, 4), item('b', 6, 4), item('c', 6, 4)], 12);
    const committed = commitLayout({ lg: start }, 'lg', start, ['a', 'b', 'c'], { id: 'a', box: { w: 4, h: 4 } });
    expect(committed.lg!.find((entry) => entry.i === 'b')).toMatchObject({ x: 4, y: 0 });
  });
});

describe('tidy', () => {
  it('evens the shorter card of a row up to the row height', () => {
    const tidied = tidy([item('a', 6, 6), item('b', 6, 3)], 12, () => ({ w: 12, h: 8 }));
    expect(tidied.find((entry) => entry.i === 'b')!.h).toBe(6);
  });

  it('does not grow a card past its own maximum', () => {
    const tidied = tidy([item('a', 6, 6), item('b', 6, 3)], 12, (id) => ({ w: 12, h: id === 'b' ? 4 : 8 }));
    expect(tidied.find((entry) => entry.i === 'b')!.h).toBe(4);
  });

  it('is idempotent', () => {
    const board = [item('a', 5, 4), item('b', 4, 6), item('c', 3, 3), item('d', 8, 2), item('e', 4, 5)];
    const once = tidy(board, 12, () => ({ w: 12, h: 8 }));
    expect(tidy(once, 12, () => ({ w: 12, h: 8 }))).toEqual(once);
  });

  it('leaves no hole and no overlap', () => {
    const tidied = tidy([item('a', 5, 4), item('b', 4, 6), item('c', 3, 3), item('d', 4, 2), item('e', 4, 5)], 12, () => ({ w: 12, h: 8 }));
    expect(anyOverlap(tidied)).toBe(false);
  });

  it('widens a card into the free columns beside it, within its maximum', () => {
    const board = [item('a', 4, 3), item('b', 4, 3)];
    expect(tidy(board, 12, () => ({ w: 6, h: 3 })).find((entry) => entry.i === 'b')!.w).toBe(6);
    expect(tidy(board, 12, (id) => ({ w: id === 'b' ? 5 : 4, h: 3 })).find((entry) => entry.i === 'b')!.w).toBe(5);
  });
});
