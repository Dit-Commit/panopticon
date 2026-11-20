import { describe, expect, it } from 'vitest';
import { injectEdgeGlider, makeGrid, population, reseedIfSparse, stampGlider, step, type Grid } from '../src/lib/life';
import { reducedMotion, startLife, type LifeEnv } from '../src/lib/lifeRunner';

const grid = (w: number, h: number, alive: [number, number][]): Grid => {
  const g = makeGrid(w, h);
  for (const [x, y] of alive) g.cells[y * w + x] = 1;
  return g;
};
const cellsOf = (g: Grid) => [...g.cells.keys()].filter((i) => g.cells[i]).map((i) => [i % g.w, Math.floor(i / g.w)]).sort();

describe('life step', () => {
  it('a blinker oscillates with period 2', () => {
    const a = grid(7, 7, [[2, 3], [3, 3], [4, 3]]);
    const b = step(a);
    expect(cellsOf(b)).toEqual(cellsOf(grid(7, 7, [[3, 2], [3, 3], [3, 4]])));
    expect(cellsOf(step(b))).toEqual(cellsOf(a));
  });
  it('a block is stable', () => {
    const a = grid(6, 6, [[2, 2], [3, 2], [2, 3], [3, 3]]);
    expect(cellsOf(step(a))).toEqual(cellsOf(a));
  });
  it('a glider moves one cell diagonally in 4 generations', () => {
    const a = makeGrid(10, 10);
    stampGlider(a, 2, 2);
    let g = a;
    for (let i = 0; i < 4; i++) g = step(g);
    const moved = makeGrid(10, 10);
    stampGlider(moved, 3, 3);
    expect(cellsOf(g)).toEqual(cellsOf(moved));
  });
  it('wraps around the edges (toroidal)', () => {
    // a horizontal blinker straddling the left/right edge
    const a = grid(6, 6, [[5, 3], [0, 3], [1, 3]]);
    expect(cellsOf(step(a))).toEqual(cellsOf(grid(6, 6, [[0, 2], [0, 3], [0, 4]])));
  });
});

describe('keeping it alive', () => {
  it('re-seeds a patch when the population is below the threshold, not otherwise', () => {
    const g = makeGrid(40, 40);
    expect(reseedIfSparse(g, 0.01, () => 0.2)).toBe(true);
    expect(population(g)).toBeGreaterThan(0);
    const before = population(g);
    expect(reseedIfSparse(g, 0.0001)).toBe(false);
    expect(population(g)).toBe(before);
  });
  it('injects a glider (5 cells) at an edge', () => {
    const g = makeGrid(30, 30);
    injectEdgeGlider(g, () => 0.1);
    expect(population(g)).toBe(5);
  });
});

describe('reduced motion', () => {
  const env = (reduce: boolean, raf: () => number): LifeEnv => ({
    matchMedia: () => ({ matches: reduce }),
    raf,
    caf: () => {},
    now: () => 0,
    isHidden: () => false,
    motionAttr: () => null,
    dpr: () => 1,
    addVisibility: () => () => {},
  });
  const canvas = { width: 0, height: 0, clientWidth: 200, clientHeight: 100, getContext: () => null } as unknown as HTMLCanvasElement;

  it('is detected from the media query and from data-motion', () => {
    expect(reducedMotion(env(true, () => 1))).toBe(true);
    expect(reducedMotion({ ...env(false, () => 1), motionAttr: () => 'reduce' })).toBe(true);
    expect(reducedMotion(env(false, () => 1))).toBe(false);
  });
  it('starts no animation loop under reduced motion', () => {
    let calls = 0;
    startLife(canvas, '#fff', env(true, () => ++calls)).stop();
    expect(calls).toBe(0);
  });
  it('starts the loop otherwise', () => {
    let calls = 0;
    startLife(canvas, '#fff', env(false, () => ++calls)).stop();
    expect(calls).toBe(1);
  });
});
