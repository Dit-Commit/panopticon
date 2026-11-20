import type { SVGProps } from 'react';

/*
 * Logo marks for "Panopticon Sentinel". A panopticon is a ring of cells around one watchtower.
 * Drawn on a 32 grid so they stay clear at 16 px (favicon) and 32 px (dock). currentColor only.
 */
const ring = (r: number) => `M${16 - r} 16a${r} ${r} 0 1 0 ${2 * r} 0 ${r} ${r} 0 1 0 ${-2 * r} 0Z`;

/** An open arc on the ring of radius r between two angles (degrees, clockwise from the right). */
const arc = (r: number, from: number, to: number) => {
  const pt = (d: number) => `${(16 + r * Math.cos((d * Math.PI) / 180)).toFixed(2)} ${(16 + r * Math.sin((d * Math.PI) / 180)).toFixed(2)}`;
  return `M${pt(from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${pt(to)}`;
};

export const logoMarks = {
  /** Ring and tower: the building and the watchtower. Used in the app. */
  tower: { stroke: ring(12), fill: ring(3.6), width: 2.4 },
  /** Cell ring: the ring is broken into four cells around the tower. */
  cells: { stroke: [0, 90, 180, 270].map((a) => arc(12, a - 33, a + 33)).join(''), fill: ring(3.6), width: 2.4 },
  /** Sightlines: a dot with two concentric arcs, like a watch sweeping the ring. */
  arcs: { stroke: 'M7 16a9 9 0 0 1 9-9M25 16a9 9 0 0 1-9 9M3.5 16A12.5 12.5 0 0 1 16 3.5M28.5 16A12.5 12.5 0 0 1 16 28.5', fill: ring(3.2), width: 2.4 },
} as const;
export type LogoVariant = keyof typeof logoMarks;

export function Logo({ variant = 'cells', size = 24, ...props }: { variant?: LogoVariant; size?: number } & SVGProps<SVGSVGElement>) {
  const m = logoMarks[variant];
  return <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" fill="none" {...props}>
    <path d={m.stroke} stroke="currentColor" strokeWidth={m.width} strokeLinecap="round" strokeLinejoin="round" />
    <path d={m.fill} fill="currentColor" />
  </svg>;
}
