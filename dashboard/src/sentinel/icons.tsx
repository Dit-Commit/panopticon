import { createContext, lazy, Suspense, useContext, type SVGProps } from 'react';

const AlternateIcon = lazy(() => import('./iconSets'));
export const IconDesign = createContext<'sentinel' | 'lucide' | 'phosphor'>('sentinel');

const paths = {
  logo: 'M2 12s3.6-6.2 10-6.2S22 12 22 12s-3.6 6.2-10 6.2S2 12 2 12Z M12 9a3 3 0 1 0 .01 6A3 3 0 0 0 12 9Z',
  today: 'M3 11.5 12 4l9 7.5M5.5 10v10h13V10M10 20v-6h4v6',
  inbox: 'M4 5h16l2 10v4H2v-4L4 5ZM2 15h6l1.5 2h5l1.5-2h6',
  tools: 'M12 2v5m0 10v5M2 12h5m10 0h5M7 12a5 5 0 1 1 10 0 5 5 0 0 1-10 0Z',
  people: 'M5 20v-2a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4v2m2-6a4 4 0 0 1 3 4v2M10.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM17 4a3.5 3.5 0 0 1 0 7',
  devices: 'M3 5h18v12H3V5Zm9 12v4m-4 0h8',
  policies: 'M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Zm-3-10 2 2 4-4',
  search: 'M15.5 15.5 21 21m-3-10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5m-3 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  moon: 'M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z',
  help: 'M9.5 9a2.5 2.5 0 1 1 3.2 2.4c-.5.2-.7.6-.7 1.1v.7m0 3.3h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  check: 'm5 12 4 4L19 6',
  stop: 'M5 19 19 5m3 7a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  warning: 'M12 3 2 21h20L12 3Zm0 7v4m0 3v.04',
  dot: 'M12 8a4 4 0 1 0 .01 8 4 4 0 0 0 0-8Z',
  mask: 'M3 12h18m-15 4h12M7 8h10',
  close: 'm6 6 12 12M6 18 18 6',
  filter: 'M4 6h16M7 12h10m-7 6h4',
  undo: 'M8 5 3 10l5 5m-5-5h11a5 5 0 0 1 0 10h-3',
  activity: 'M2 12h5l3-7 4 14 3-7h5',
  stack: 'm12 2 10 5-10 5L2 7l10-5Zm10 10-10 5-10-5m20 5-10 5-10-5',
  clock: 'M12 6v6l4 2m6-2a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  insights: 'M4 20V4m0 16h17M8 16v-4m5 4V7m5 9V9',
  more: 'M4 12h.01m8 0h.01m8 0h.01',
  design: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.3-3.5 1 1 0 0 1 .7-1.8h2.5A3.5 3.5 0 0 0 21 12 9 9 0 0 0 12 3ZM7 11h.01M10 7h.01M15 7h.01M18 11h.01',
  add: 'M12 5v14M5 12h14',
  drag: 'M9 5h.01m6 0h.01M9 12h.01m6 0h.01M9 19h.01m6 0h.01',
  resize: 'M10 20 20 10m-5 10 5-5m0 5h.01',
  up: 'm6 15 6-6 6 6',
  table: 'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11',
  expand: 'M5 9V5h4m6 0h4v4m0 6v4h-4m-6 0H5v-4',
  sliders: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  download: 'M12 4v11m-5-5 5 5 5-5M4 20h16',
  upload: 'M12 16V5m-5 5 5-5 5 5M4 20h16',
  info: 'M12 11v6m0-9.5v.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  edit: 'M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4',
  trash: 'M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
};

export type IconName = keyof typeof paths;
export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  const design = useContext(IconDesign);
  const line = <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={paths[name]} /></svg>;
  return design === 'sentinel' || name === 'logo' ? line : <Suspense fallback={line}><AlternateIcon name={name} design={design} {...props} /></Suspense>;
}
