import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/sentinel/widgets/grid.css', 'utf8');
describe('widget entrance and draw-in motion', () => {
  const tail = css.slice(css.indexOf('R4: widgets rise in'));
  it('only runs inside prefers-reduced-motion: no-preference and never when the app reduces motion', () => {
    const block = tail.slice(0, tail.indexOf('@keyframes s-rise'));
    expect(block).toContain('prefers-reduced-motion: no-preference');
    for (const line of block.split('\n').filter((row) => row.includes('animation'))) expect(line).toContain(':not([data-motion="reduce"])');
  });
  it('plays once (no iteration-count or infinite) and fills backwards so nothing stays transformed', () => {
    expect(tail).not.toMatch(/infinite|iteration/);
    expect(tail).toMatch(/s-rise 260ms[^;]*backwards/);
  });
  it('staggers by 40 ms', () => {
    expect(tail).toContain('animation-delay: 40ms');
    expect(tail).toContain('animation-delay: 80ms');
  });
});

describe('keyframe names', () => {
  // Keyframes are global: with two definitions the bundle keeps one, decided by CSS order, which
  // differs between dev and the production build. A stray s-draw in motion.css made the hero line
  // slide sideways instead of drawing in, but only in production.
  it('are defined once across every stylesheet', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.css'));
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const file of files) {
      for (const [, name] of readFileSync(join('src', file), 'utf8').matchAll(/@keyframes\s+([\w-]+)/g)) {
        if (seen.has(name)) clashes.push(`${name}: ${seen.get(name)} and ${file}`);
        else seen.set(name, file);
      }
    }
    expect(clashes).toEqual([]);
  });
});
