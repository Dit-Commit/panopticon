import { injectEdgeGlider, makeGrid, reseedIfSparse, seedSoup, step, type Grid } from './life';

export interface LifeEnv {
  matchMedia: (q: string) => { matches: boolean };
  raf: (cb: (t: number) => void) => number;
  caf: (id: number) => void;
  now: () => number;
  isHidden: () => boolean;
  motionAttr: () => string | null; // value of <html data-motion>
  dpr: () => number;
  addVisibility: (cb: () => void) => () => void;
}

export const browserEnv = (): LifeEnv => ({
  matchMedia: (q) => window.matchMedia(q),
  raf: (cb) => requestAnimationFrame(cb),
  caf: (id) => cancelAnimationFrame(id),
  now: () => performance.now(),
  isHidden: () => document.hidden,
  motionAttr: () => document.documentElement.getAttribute('data-motion'),
  dpr: () => window.devicePixelRatio || 1,
  addVisibility: (cb) => {
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  },
});

export const reducedMotion = (env: LifeEnv): boolean =>
  env.motionAttr() === 'reduce' || env.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface LifeHandle {
  stop: () => void;
  /** Spawn a glider now (the server answered /api/health). */
  glider: () => void;
}

const CELL = 11; // css px per cell, gap included
const GAP = 2;
const STEP_MS = 100; // ~10 generations per second
const FADE = 0.22; // how much of the old frame is wiped each generation: lower = longer trail

/**
 * Runs Life on a canvas. No React state per frame: one rAF loop with a time accumulator, one
 * fixed typed array, one canvas. Static (one generation, no loop) under reduced motion.
 */
export function startLife(canvas: HTMLCanvasElement, accent: string, env: LifeEnv = browserEnv()): LifeHandle {
  const ctx = canvas.getContext('2d');
  let grid: Grid = makeGrid(1, 1);
  let next: Grid = makeGrid(1, 1);
  let raf = 0;
  let last = 0;
  let acc = 0;
  let sinceGlider = 0;
  let dpr = 1;
  const animate = !reducedMotion(env);

  const layout = () => {
    const cssW = canvas.clientWidth || 1;
    const cssH = canvas.clientHeight || 1;
    dpr = env.dpr();
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const w = Math.max(8, Math.ceil(cssW / CELL));
    const h = Math.max(8, Math.ceil(cssH / CELL));
    grid = makeGrid(w, h);
    next = makeGrid(w, h);
    seedSoup(grid, 0.08);
    paint(true);
  };

  const paint = (clear: boolean) => {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'destination-out'; // fade the trail instead of wiping it
    ctx.fillStyle = `rgba(0,0,0,${clear ? 1 : FADE})`;
    ctx.fillRect(0, 0, canvas.width / dpr, canvas.height / dpr);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.17;
    const s = CELL - GAP;
    const { w, h, cells } = grid;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (cells[y * w + x]) ctx.fillRect(x * CELL, y * CELL, s, s);
    ctx.globalAlpha = 1;
  };

  const advance = () => {
    step(grid, next);
    [grid, next] = [next, grid];
    reseedIfSparse(grid, 0.012);
    paint(false);
  };

  const frame = (t: number) => {
    raf = 0;
    if (env.isHidden()) return; // resumed by the visibility listener
    acc += Math.min(t - last, 500);
    last = t;
    while (acc >= STEP_MS) {
      acc -= STEP_MS;
      sinceGlider += STEP_MS;
      if (sinceGlider >= 4000) {
        sinceGlider = 0;
        injectEdgeGlider(grid);
      }
      advance();
    }
    raf = env.raf(frame);
  };

  const start = () => {
    if (!animate || raf) return;
    last = env.now();
    raf = env.raf(frame);
  };

  layout();
  const onResize = () => layout();
  const stopVis = env.addVisibility(() => {
    if (env.isHidden()) {
      if (raf) env.caf(raf);
      raf = 0;
    } else start();
  });
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  ro?.observe(canvas);
  start();

  return {
    stop: () => {
      if (raf) env.caf(raf);
      raf = 0;
      stopVis();
      ro?.disconnect();
    },
    glider: () => animate && injectEdgeGlider(grid),
  };
}
