import { useLayoutEffect, useRef } from 'react';
import { formatNumber } from '../lib/format';
import { allowsMotion, play } from './motion';

const seen = new Set<string>();

export function Metric({ name, value }: { name: string; value: number }) {
  const root = useRef<HTMLSpanElement>(null);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const previous = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const node = root.current;
    const from = previous.current;
    previous.current = value;
    let first = !seen.has(name);
    if (first) {
      seen.add(name);
      try {
        const key = `sentinel.metric.${name}`;
        first = !sessionStorage.getItem(key);
        sessionStorage.setItem(key, '1');
      } catch { /* The module remembers the first view. */ }
    }
    if (from === value) return;
    cleanup.current?.();
    if (!node || !allowsMotion() || (from === undefined && (!first || !value))) return;

    const steps = from === undefined ? [0, .28, .56, .82].map((part) => Math.round(value * part)) : [from];
    const ticks = document.createElement('span');
    ticks.className = 's-metric-ticks';
    ticks.setAttribute('aria-hidden', 'true');
    for (const number of [...new Set(steps), value]) {
      const tick = document.createElement('span');
      tick.textContent = formatNumber(number);
      ticks.append(tick);
    }
    const final = node.firstElementChild;
    node.append(ticks);
    const pace = from === undefined ? 'slow' : 'standard';
    const roll = play(ticks, [
      { transform: 'translateY(0)' },
      { transform: `translateY(-${(ticks.childElementCount - 1) * 100}%)` },
    ], pace, from === undefined ? 'even' : 'out');
    const hideFinal = play(final, [{ opacity: 0 }, { opacity: 0 }], pace);
    if (from !== undefined) play(node.querySelector('.s-metric-flash'), [{ opacity: .65 }, { opacity: 0 }]);
    if (roll) void roll.finished.then(() => ticks.remove(), () => ticks.remove());
    else ticks.remove();
    cleanup.current = () => {
      roll?.cancel();
      hideFinal?.cancel();
      ticks.remove();
    };
  }, [name, value]);
  return <span className="s-metric" ref={root}><span>{formatNumber(value)}</span><span className="s-metric-flash" aria-hidden="true" /></span>;
}
