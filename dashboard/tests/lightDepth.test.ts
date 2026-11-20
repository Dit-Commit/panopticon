import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/sentinel/design.css', 'utf8');
const light = css.slice(css.indexOf(':root {'), css.indexOf('.dark {'));
const token = (block: string, name: string) => block.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();

describe('light theme depth', () => {
  it('uses a page background darker than the card surface', () => {
    expect(token(light, '--bg')).toBe('#eef1f5');
    expect(token(light, '--surface')).toBe('#ffffff');
  });

  it('draws cards with a shadow and no border in light (border colour is transparent)', () => {
    expect(token(light, '--s-edge')).toBe('transparent');
  });

  it('keeps the card border in dark, where shadows do not show', () => {
    const dark = css.slice(css.indexOf('.dark {'));
    expect(token(dark, '--s-edge')).toBe('var(--border)');
  });

  it('makes the lowest calendar steps visibly darker than the zero swatch', () => {
    const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return r + g + b; };
    const [h0, h1, h2, h3] = ['0', '1', '2', '3'].map((n) => token(light, `--chart-heat-${n}`)!);
    expect(lum(h1)).toBeLessThan(lum(h0) - 60);
    expect(lum(h2)).toBeLessThan(lum(h1));
    expect(lum(h3)).toBeLessThan(lum(h2));
  });
});
