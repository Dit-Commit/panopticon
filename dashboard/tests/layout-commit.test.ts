import { describe, expect, it } from 'vitest';
import {
  boardLayout, cardHeight, columnPitch, commitLayout, footprint, moveInOrder, resizePreview, snapFootprint, specFor, stepPreset,
  type Item, type Layouts,
} from '../src/sentinel/widgets/layout';

const spec = { min: { w: 3, h: 3 }, default: { w: 6, h: 5 }, max: { w: 10, h: 8 } };
const start = [
  { i: 'a', x: 0, y: 0, w: 5, h: 4 },
  { i: 'b', x: 0, y: 4, w: 8, h: 5 },
  { i: 'c', x: 8, y: 4, w: 3, h: 6 },
];
const tablet = [{ i: 'a', x: 0, y: 0, w: 4, h: 4 }];
const phone = [{ i: 'a', x: 0, y: 0, w: 1, h: 4 }];
const layouts: Layouts = { lg: start, md: tablet, sm: phone };

const order = (items: Item[]) => items.map(({ i }) => i);
const nextRowOffset = cardHeight(5) - cardHeight(4);

describe('committing a board layout', () => {
  it('persists a preview that differs from the order captured at pointer-down', () => {
    const preview = moveInOrder(order(start), 'c', 1);
    const committed = commitLayout(layouts, 'lg', start, preview);
    expect(order(boardLayout(committed, 'lg'))).toEqual(['a', 'c', 'b']);
  });

  it('does not commit when a gesture returns to its starting order', () => {
    const preview = moveInOrder(moveInOrder(order(start), 'a', 1), 'a', 0);
    expect(commitLayout(layouts, 'lg', start, preview)).toBe(layouts);
  });

  it('does not let a narrow card backfill in front of a preceding wide card', () => {
    const committed = commitLayout(layouts, 'lg', start, order(start), { id: 'b', box: { w: 9, h: 6 } });
    expect(committed.lg).toEqual([
      { i: 'a', x: 0, y: 0, w: 5, h: 4 },
      { i: 'b', x: 0, y: 4, w: 9, h: 6 },
      { i: 'c', x: 9, y: 4, w: 3, h: 6 },
    ]);
  });

  it('preserves explicit layouts for other breakpoints', () => {
    const committed = commitLayout(layouts, 'lg', start, ['b', 'c', 'a']);
    expect(committed.md).toBe(tablet);
    expect(committed.sm).toBe(phone);
  });

  it('stores a tablet edit without adding the absent phone layout', () => {
    const committed = commitLayout({ lg: start }, 'md', tablet, ['a'], { id: 'a', box: { w: 5, h: 4 } });
    expect(committed.lg).toBe(start);
    expect(committed.sm).toBeUndefined();
    expect(committed.md).toEqual([{ ...tablet[0], w: 5 }]);
  });

  it('stores only layout fields when committing a rendered card', () => {
    const card = { ...start[0], widget: { i: 'a', type: 'heatmap' } };
    const committed = commitLayout({ lg: [card] }, 'lg', [card], ['a'], { id: 'a', box: { w: 4, h: 4 } });
    expect(committed.lg).toEqual([{ ...start[0], w: 4 }]);
  });

  it('does not commit a resize that snaps to the same footprint', () => {
    const box = snapFootprint(start[0], spec, 100, { dx: 10, dy: -10 });
    expect(commitLayout(layouts, 'lg', start, order(start), { id: 'a', box })).toBe(layouts);
  });
});

describe('snapping free resize', () => {
  it('snaps to the nearest column and row using the grid geometry', () => {
    const pitch = columnPitch(1184, 12);
    expect(snapFootprint(start[0], spec, pitch, { dx: 150, dy: nextRowOffset * 1.2 })).toEqual({ w: 7, h: 5 });
  });

  it('uses actual card heights at the minimum-height boundary', () => {
    expect(snapFootprint({ w: 5, h: 3 }, spec, 100, { dx: 0, dy: 40 })).toEqual({ w: 5, h: 4 });
  });

  it('clamps a footprint below minimum size', () => {
    expect(snapFootprint(start[0], spec, 100, { dx: -1000, dy: -1000 })).toEqual(spec.min);
  });

  it('clamps a footprint above maximum size', () => {
    expect(snapFootprint(start[0], spec, 100, { dx: 1000, dy: 1000 })).toEqual(spec.max);
  });

  it('keeps the old height while tracking the right edge continuously', () => {
    expect(resizePreview(start[0], spec, 100, 'right', 37, 211)).toEqual({ dx: 37, dy: 0 });
  });

  it('keeps the old width while tracking the bottom edge continuously', () => {
    expect(resizePreview(start[0], spec, 100, 'bottom', 211, 37)).toEqual({ dx: 0, dy: 37 });
  });

  it('tracks both axes on the corner before snapping', () => {
    expect(resizePreview(start[0], spec, 100, 'corner', 37, 21)).toEqual({ dx: 37, dy: 21 });
  });

  it('scales a desktop footprint for an absent tablet layout', () => {
    expect(footprint(start[0], spec, 'md', true)).toEqual({ w: 3, h: 4 });
  });

  it('does not scale an explicit tablet footprint again', () => {
    expect(footprint(tablet[0], spec, 'md')).toEqual({ w: 4, h: 4 });
  });

  it('keeps phone footprints one column wide during resize', () => {
    const limits = specFor(spec, 'sm');
    const delta = resizePreview(phone[0], limits, 360, 'corner', 800, nextRowOffset);
    expect(snapFootprint(phone[0], limits, 360, delta)).toEqual({ w: 1, h: 5 });
  });

  it('keeps the scaled default at or above the module minimum', () => {
    const size = { w: 8, h: 6 };
    expect(specFor({ min: size, default: size, max: size }, 'md').default.w).toBe(6);
  });
});

describe('stepping through keyboard presets', () => {
  const small = { w: 3, h: 3 };
  const medium = { w: 4, h: 4 };
  const large = { w: 6, h: 5 };
  const presets = [small, medium, large];

  it('moves to a larger preset when stepping forward', () => {
    expect(stepPreset(presets, medium, 1)).toEqual(large);
  });

  it('moves to a smaller preset when stepping backward', () => {
    expect(stepPreset(presets, medium, -1)).toEqual(small);
  });

  it('steps from a free footprint instead of resetting to the first preset', () => {
    expect(stepPreset(presets, { w: 7, h: 5 }, -1)).toEqual(large);
  });
});
