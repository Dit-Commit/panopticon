import { readFileSync } from 'node:fs';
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
