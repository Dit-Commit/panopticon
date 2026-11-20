// Conway's Game of Life on a flat Uint8Array (1 = alive), toroidal: the edges wrap around.
// Pure functions, no DOM, so the rules are unit-tested.

export interface Grid {
  w: number;
  h: number;
  cells: Uint8Array;
}

export const makeGrid = (w: number, h: number): Grid => ({ w, h, cells: new Uint8Array(w * h) });

/** Next generation. Writes into `out` (same size) so the loop allocates nothing. */
export function step(g: Grid, out: Grid = makeGrid(g.w, g.h)): Grid {
  const { w, h, cells } = g;
  for (let y = 0; y < h; y++) {
    const up = ((y + h - 1) % h) * w;
    const mid = y * w;
    const down = ((y + 1) % h) * w;
    for (let x = 0; x < w; x++) {
      const l = (x + w - 1) % w;
      const r = (x + 1) % w;
      const n = cells[up + l] + cells[up + x] + cells[up + r] + cells[mid + l] + cells[mid + r] + cells[down + l] + cells[down + x] + cells[down + r];
      out.cells[mid + x] = n === 3 || (n === 2 && cells[mid + x] === 1) ? 1 : 0;
    }
  }
  return out;
}

export const population = (g: Grid): number => g.cells.reduce((a, c) => a + c, 0);

/** Random soup: each cell alive with probability `density`. `rand` is injectable for tests. */
export function seedSoup(g: Grid, density: number, rand: () => number = Math.random): void {
  for (let i = 0; i < g.cells.length; i++) g.cells[i] = rand() < density ? 1 : 0;
}

/** Sprinkle a random patch (rectangle of up to size x size cells) with live cells. */
export function seedPatch(g: Grid, size: number, density: number, rand: () => number = Math.random): void {
  const pw = Math.min(size, g.w);
  const ph = Math.min(size, g.h);
  const x0 = Math.floor(rand() * g.w);
  const y0 = Math.floor(rand() * g.h);
  for (let dy = 0; dy < ph; dy++)
    for (let dx = 0; dx < pw; dx++) if (rand() < density) g.cells[((y0 + dy) % g.h) * g.w + ((x0 + dx) % g.w)] = 1;
}

/** If fewer than `minFraction` of the cells are alive, re-seed a small patch. True if it did. */
export function reseedIfSparse(g: Grid, minFraction: number, rand: () => number = Math.random): boolean {
  if (population(g) >= g.cells.length * minFraction) return false;
  seedPatch(g, Math.max(8, Math.round(Math.min(g.w, g.h) / 3)), 0.35, rand);
  return true;
}

// A glider travelling down-right (+x, +y), as [dx, dy]. Mirrored for the other three directions.
const GLIDER: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [2, 1],
  [0, 2],
  [1, 2],
  [2, 2],
];

/** Stamp a glider with its 3x3 box at (x, y), moving in direction (sx, sy), each -1 or +1. */
export function stampGlider(g: Grid, x: number, y: number, sx: 1 | -1 = 1, sy: 1 | -1 = 1): void {
  for (const [dx, dy] of GLIDER) {
    const cx = (((sx === 1 ? dx : 2 - dx) + x) % g.w + g.w) % g.w;
    const cy = (((sy === 1 ? dy : 2 - dy) + y) % g.h + g.h) % g.h;
    g.cells[cy * g.w + cx] = 1;
  }
}

/** A glider at a random edge heading inwards (toward the middle of the grid). */
export function injectEdgeGlider(g: Grid, rand: () => number = Math.random): void {
  const side = Math.floor(rand() * 4); // 0 top, 1 bottom, 2 left, 3 right
  const along = rand();
  let x: number, y: number;
  if (side < 2) {
    x = Math.floor(along * (g.w - 3));
    y = side === 0 ? 0 : g.h - 3;
  } else {
    x = side === 2 ? 0 : g.w - 3;
    y = Math.floor(along * (g.h - 3));
  }
  const sx: 1 | -1 = x + 1 < g.w / 2 ? 1 : -1;
  const sy: 1 | -1 = y + 1 < g.h / 2 ? 1 : -1;
  stampGlider(g, x, y, sx, sy);
}
