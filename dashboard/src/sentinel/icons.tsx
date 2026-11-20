import type { SVGProps } from 'react';

/*
 * One hand-drawn line set. 24 x 24 grid, artwork inside a 3.5..20.5 live area, 1.5 px stroke,
 * round caps and joins, no fill (except tiny dots, drawn as small closed circles), 1 px corner
 * radius on boxes. Colour is always currentColor.
 */

/** A small circle as a path: used for dots so they keep the same stroke weight as the lines. */
const dot = (x: number, y: number, r = 0.9) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0 ${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const circle = (r: number, x = 12, y = 12) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0 ${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const square = (x: number, y: number, s: number) =>
  `M${x + 1} ${y}h${s - 2}a1 1 0 0 1 1 1v${s - 2}a1 1 0 0 1-1 1h${-(s - 2)}a1 1 0 0 1-1-1v${-(s - 2)}a1 1 0 0 1 1-1Z`;

const paths = {
  logo: `${circle(8.5)}${dot(12, 12, 2)}`,
  today: 'M4 11 12 4l8 7M6 9.5V19a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9.5M10 20v-5h4v5',
  inbox: 'M4 13V6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v7v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5Zm0 0h4.5l1 2.5h5l1-2.5H20',
  tools: `${circle(3.5)}M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3`,
  people: `${circle(3.25, 9.5, 8)}M3.5 19.5v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1M16 4.8a3.25 3.25 0 0 1 0 6.1M20.5 19.5v-1a4 4 0 0 0-3-3.9`,
  devices: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 20h6M12 16v4',
  policies: 'M12 3.5 5 6v5.5c0 4.2 3 7.2 7 9 4-1.8 7-4.8 7-9V6l-7-2.5ZM9 12l2.2 2.2L15 10.4',
  search: `${circle(6.5, 11, 11)}M16 16l4.5 4.5`,
  sun: `${circle(3.75)}M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1`,
  moon: 'M20 14.2A8 8 0 0 1 9.8 4 8 8 0 1 0 20 14.2Z',
  help: `${circle(8.5)}M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.2.8-1.2 1.6M12 16.4h.01`,
  arrow: 'M5 12h14m-5.5-5.5L19 12l-5.5 5.5',
  chevron: 'm9.5 6 6 6-6 6',
  down: 'm6 9.5 6 6 6-6',
  up: 'm6 14.5 6-6 6 6',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  stop: `${circle(8.5)}M6 6l12 12`,
  warning: 'M12 4 3.5 19h17L12 4ZM12 10v4M12 16.5h.01',
  dot: circle(3),
  mask: 'M4.5 7h15M4.5 17h9M7 10.5h10a.5.5 0 0 1 .5.5v2a.5.5 0 0 1-.5.5H7a.5.5 0 0 1-.5-.5v-2a.5.5 0 0 1 .5-.5Z',
  critical: 'M12 3.5 20.5 12 12 20.5 3.5 12 12 3.5Z',
  close: 'm6.5 6.5 11 11m0-11-11 11',
  filter: 'M4 7h16M7 12h10M10 17h4',
  undo: 'M9 5.5 4.5 10 9 14.5M4.5 10H14a5 5 0 0 1 0 10h-3',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  stack: 'm12 4 8.5 4.5L12 13 3.5 8.5 12 4ZM3.5 12.5 12 17l8.5-4.5M3.5 16 12 20.5l8.5-4.5',
  clock: `${circle(8.5)}M12 7.5V12l3 2`,
  insights: 'M4 4v16h16M8.5 16v-4M12.5 16V8M16.5 16v-6',
  more: `${dot(5, 12, 1)}${dot(12, 12, 1)}${dot(19, 12, 1)}`,
  design: `M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.9 1.8-1.8 0-1.5-1-1.7-1-2.7 0-.8.7-1.3 1.5-1.3H17a3.5 3.5 0 0 0 3.5-3.5C20.5 6.7 16.7 3.5 12 3.5Z${dot(7.5, 11.5, .5)}${dot(10, 7.5, .5)}${dot(14.5, 7.5, .5)}`,
  add: 'M12 5v14M5 12h14',
  drag: [8.5, 15.5].flatMap((x) => [6, 12, 18].map((y) => dot(x, y, .75))).join(''),
  resize: 'M10 20 20 10M15 20l5-5',
  table: `${square(4, 4.5, 16)}M4 9.5h16M4 14.5h16M10 9.5v10`,
  expand: 'M4.5 9V5.5H8M16 5.5h3.5V9M19.5 15v3.5H16M8 18.5H4.5V15',
  sliders: 'M4 8h8m4 0h4M4 16h4m4 0h8M14 5.5v5M10 13.5v5',
  copy: `${square(9.5, 9.5, 10)}M15 8.5V6a1 1 0 0 0-1-1H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2.5`,
  download: 'M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14',
  upload: 'M12 15V4m-4.5 4.5L12 4l4.5 4.5M5 19.5h14',
  info: `${circle(8.5)}M12 11v5M12 7.9h.01`,
  edit: 'M5 19l.8-3.8L16 5a1.5 1.5 0 0 1 2.1 0l.9.9a1.5 1.5 0 0 1 0 2.1L8.8 18.2 5 19ZM14.5 6.5l3 3',
  trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12a1 1 0 0 0 1 .9h7.4a1 1 0 0 0 1-.9l.8-12M10 11v5M14 11v5',
  external: 'M13.5 4.5h6v6M19.5 4.5l-8 8M17.5 14v4.5a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1H10',
  extension: 'M5 5h4.5a2 2 0 1 1 4 0H18v4.5a2 2 0 1 1 0 4V18h-4.5a2 2 0 1 0-4 0H5v-4.5a2 2 0 1 0 0-4V5Z',
  signOut: 'M10 4.5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h4M14 8l4 4-4 4M18 12H9.5',
  grid: `${square(4, 4, 7)}${square(13, 4, 7)}${square(4, 13, 7)}${square(13, 13, 7)}`,
} as const;

/** Outcome and severity glyphs share the set: the same drawings under the words the product uses. */
const aliases = {
  blocked: paths.stop,
  redacted: paths.mask,
  warned: paths.warning,
  logged: paths.dot,
} as const;

const all: Record<string, string> = { ...paths, ...aliases };

export type IconName = keyof typeof paths | keyof typeof aliases;
export const iconNames = Object.keys(all) as IconName[];

export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={all[name]} /></svg>;
}
