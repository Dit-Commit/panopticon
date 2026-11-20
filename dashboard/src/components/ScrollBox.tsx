import type { ReactNode } from 'react';

/**
 * A box that scrolls on its own (wide tables on phones, long lists). Keyboard users can Tab to
 * it and scroll with the arrow keys (WCAG 2.1.1; axe "scrollable-region-focusable").
 */
export function ScrollBox({ label, children, className = 'overflow-x-auto' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={`relative ${className}`}>
      {children}
    </div>
  );
}
