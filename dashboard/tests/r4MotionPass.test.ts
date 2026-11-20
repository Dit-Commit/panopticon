import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pillGeometry } from '../src/sentinel/dockPill';

const css = readFileSync('src/sentinel/motion.css', 'utf8');
const block = css.slice(css.indexOf('R4 motion pass'), css.indexOf('.s-dock-nav {'));
const read = (file: string) => readFileSync(`src/sentinel/${file}`, 'utf8');

describe('R4 motion pass', () => {
  it('keeps every new animation or transition inside no-preference and behind the app reduced-motion setting', () => {
    expect(block).toContain('@media (prefers-reduced-motion: no-preference)');
    const rules = block.split('\n').filter((line) => /animation:|transition:/.test(line));
    expect(rules.length).toBeGreaterThanOrEqual(6);
    for (const line of rules) expect(line).toContain(':root:not([data-motion="reduce"])');
  });
  it('fades the page in over 140 ms on route change without moving it (headers stay put, R4f)', () => {
    expect(block).toMatch(/\.s-route \{ animation: s-route-in 140ms/);
    expect(css).toMatch(/@keyframes s-route-in \{ from \{ opacity: 0; \} \}/);
    expect(css).not.toMatch(/@keyframes s-route-in \{[^}]*translate/);
  });
  it('does not morph the page title with a View Transition on route changes (R4f)', () => {
    expect(read('motion.ts')).toMatch(/if \(kind === 'route' \|\| !allowsMotion\(\)/);
  });
  it('restarts the route animation by keying the outlet wrapper on the pathname', () => {
    expect(read('workspace.tsx')).toMatch(/className="s-route" key=\{location\.pathname\}/);
  });
  it('lifts only clickable rows on hover, not whole widgets', () => {
    expect(block).toMatch(/:is\(\.s-incident, \.s-xlist-row\):hover \{ transform: translateY\(-1px\)/);
    expect(block).not.toMatch(/\.s-xwidget[^{]*:hover/);
  });
  it('restarts chart draw-ins when the range or the values change (keyed paths)', () => {
    expect(read('widgets/modules/heroActivity.tsx')).toMatch(/key=\{`\$\{layer\.key\}-\$\{range\}-\$\{mode\}`\}/);
    expect(read('widgets/modules/weeklyTrend.tsx')).toMatch(/key=\{`s\$\{redraw\}`\}/);
  });
  it('places the dock pill from the active link relative to the nav', () => {
    expect(pillGeometry({ left: 140, width: 82.34 }, { left: 40 })).toEqual({ x: 100, w: 82.3 });
    expect(pillGeometry(null, { left: 0 })).toBeNull();
    expect(pillGeometry({ left: 10, width: 0 }, { left: 0 })).toBeNull();
  });
});
