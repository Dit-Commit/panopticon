import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

import { distinctPresets, presetArrowStep } from '../src/sentinel/widgets/layout';
import { focusAdjacentPreset } from '../src/sentinel/widgets/WidgetCard';

const small = { w: 3, h: 4 };
const large = { w: 6, h: 6 };

describe('keyboard resize controls', () => {
  it('uses ArrowUp to request the previous preset', () => {
    expect(presetArrowStep('ArrowUp')).toBe(-1);
  });

  it('uses ArrowDown to request the next preset', () => {
    expect(presetArrowStep('ArrowDown')).toBe(1);
  });

  it('only exposes preset buttons with distinct footprints', () => {
    expect(distinctPresets({ S: small, M: small, L: large, XL: large }).map(({ size }) => size)).toEqual(['S', 'L']);
  });

  it('focuses the adjacent preset synchronously while the key target is available', () => {
    const focus = vi.fn();
    const current = { nextElementSibling: { value: 'L', focus } } as unknown as HTMLButtonElement;
    expect(focusAdjacentPreset(current, 1)).toBe('L');
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it('keeps focus at the end of the preset group', () => {
    const current = { nextElementSibling: null } as HTMLButtonElement;
    expect(focusAdjacentPreset(current, 1)).toBeUndefined();
  });
});
