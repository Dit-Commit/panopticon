import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { DockCustomizerList } from './DockCustomizer';
import { Icon } from './icons';
import { motionPreference, stopMotion, transitionView } from './motion';
import { useMediaQuery } from './nav';
import { Tooltip } from './Tooltip';
import './design.css';

const options = {
  font: { inter: 'Inter / JetBrains Mono', plex: 'IBM Plex Sans / JetBrains Mono', noto: 'Noto Sans / Roboto Mono', roboto: 'Roboto / Roboto Mono' },
  theme: { indigo: 'Indigo', graphite: 'Graphite & teal', paper: 'Warm paper', contrast: 'High contrast' },
  icons: { sentinel: 'Sentinel line', lucide: 'Lucide outline', phosphor: 'Phosphor filled' },
  dock: { bottom: 'Bottom centre', left: 'Left vertical', top: 'Top floating' },
  density: { comfortable: 'Comfortable', compact: 'Compact' },
} as const;

const families = {
  inter: ['Inter Variable', 'JetBrains Mono Variable'],
  plex: ['IBM Plex Sans Variable', 'JetBrains Mono Variable'],
  noto: ['Noto Sans Variable', 'Roboto Mono Variable'],
  roboto: ['Roboto Variable', 'Roboto Mono Variable'],
} as const;

type Choice = keyof typeof options;
type Design = { [K in Choice]: keyof typeof options[K] };
const defaults: Design = { font: 'plex', theme: 'graphite', icons: 'sentinel', dock: 'bottom', density: 'comfortable' };
const names = Object.keys(options) as Choice[];
const key = (name: Choice) => name === 'density' ? 'sentinel.density' : `sentinel.design.${name}`;

function valid<K extends Choice>(name: K, value: string | null): value is Extract<Design[K], string> {
  return !!value && Object.hasOwn(options[name], value);
}

function fromUrl(params: URLSearchParams): Partial<Design> {
  return Object.fromEntries(names.flatMap((name) => {
    const value = params.get(name);
    return valid(name, value) ? [[name, value]] : [];
  }));
}

export function useDesign() {
  const location = useLocation();
  const navigate = useNavigate();
  const systemReduced = useMediaQuery(motionPreference);
  const [reduceMotion, setReduceMotion] = useState(() => document.documentElement.dataset.motion === 'reduce');
  useLayoutEffect(() => {
    if (reduceMotion) document.documentElement.dataset.motion = 'reduce';
    else delete document.documentElement.dataset.motion;
    try { localStorage.setItem('sentinel.reduceMotion', reduceMotion ? '1' : '0'); } catch { /* Session preference. */ }
    if (systemReduced || reduceMotion) stopMotion();
  }, [reduceMotion, systemReduced]);
  const fontRequest = useRef(0);
  const [requestedFont, setRequestedFont] = useState<Design['font']>();
  const [design, setDesign] = useState<Design>(() => {
    const stored = Object.fromEntries(names.flatMap((name) => {
      try {
        const value = localStorage.getItem(key(name));
        return valid(name, value) ? [[name, value]] : [];
      } catch { return []; }
    }));
    return { ...defaults, ...stored, ...fromUrl(new URLSearchParams(location.search)) };
  });
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!names.some((name) => params.has(name))) return;
    setDesign((current) => ({ ...current, ...fromUrl(params) }));
    names.forEach((name) => params.delete(name));
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);
  useLayoutEffect(() => {
    document.documentElement.dataset.font = design.font;
    document.documentElement.dataset.sentinelTheme = design.theme;
    document.documentElement.dataset.dock = design.dock;
    for (const name of names) {
      try { localStorage.setItem(key(name), design[name]); } catch { /* Apply session preferences when storage is unavailable. */ }
    }
  }, [design]);
  const change = <K extends Choice>(name: K, value: string) => {
    if (!valid(name, value)) return;
    const apply = () => setDesign((current) => ({ ...current, [name]: value }));
    if (name === 'font' && valid('font', value)) {
      const request = ++fontRequest.current;
      setRequestedFont(value);
      void Promise.allSettled(families[value].map((family) => document.fonts.load(`500 14px "${family}"`, 'Aa Αα 0123456789')))
        .then(() => {
          if (fontRequest.current !== request) return;
          transitionView('design', () => { apply(); setRequestedFont(undefined); });
        });
    } else if (design[name] !== value) {
      if (name === 'theme') transitionView('design', apply);
      else apply();
    }
  };
  return { design, change, requestedFont, reduceMotion, setReduceMotion, systemReduced };
}

const labels: Record<Choice, string> = { font: 'Font pairing', theme: 'Colour scheme', icons: 'Icon design', dock: 'Dock placement', density: 'Card density' };

function ServerDemoModeToggle() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['sentinel', 'demo-mode'],
    queryFn: () => api<{ show_demo: boolean }>('/demo-mode'),
    retry: false,
    staleTime: 60_000,
  });
  const toggle = useMutation({
    mutationFn: (show_demo: boolean) => api<{ show_demo: boolean }>('/demo-mode', { method: 'PUT', json: { show_demo } }),
    onSuccess: (next) => {
      qc.setQueryData(['sentinel', 'demo-mode'], next);
      void qc.invalidateQueries();
    },
  });
  if (query.isError || !query.data) return null;
  return (
    <label className="s-design-motion">
      <input
        type="checkbox"
        checked={query.data.show_demo}
        disabled={toggle.isPending}
        onChange={(event) => toggle.mutate(event.target.checked)}
      />
      Show sample &amp; demo data
    </label>
  );
}

export function DesignPanel({ design, change, requestedFont, reduceMotion, setReduceMotion, systemReduced, close }: ReturnType<typeof useDesign> & { close: () => void }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    panel.current?.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected && (document.activeElement === document.body || panel.current?.contains(document.activeElement))) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);
  return <aside className="s-design-panel s-paper" aria-labelledby="design-title" ref={panel} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
  }}>
    <header><div><h2 id="design-title">Design</h2><p>Changes apply to the dashboard as you try them.</p></div>
      <Tooltip content="Close design" placement="left">
        <button className="s-icon-button" aria-label="Close design" onClick={close}><Icon name="close" /></button>
      </Tooltip></header>
    <div className="s-design-options">
      {names.map((name) => <label key={name}><span>{labels[name]}</span>
        <select className="s-select" value={name === 'font' ? requestedFont ?? design.font : design[name]} onChange={(event) => change(name, event.target.value)}>
          {Object.entries(options[name]).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>)}
    </div>
    <label className="s-design-motion"><input type="checkbox" checked={systemReduced || reduceMotion}
      disabled={systemReduced} onChange={(event) => setReduceMotion(event.target.checked)} />Reduce motion</label>
    <ServerDemoModeToggle />
    {systemReduced && <p>Reduced motion follows your system setting.</p>}
    <details className="s-design-dock-section">
      <summary><Icon name="sliders" />Customize dock items</summary>
      <DockCustomizerList compact />
    </details>
    <div className="s-design-sample" role="group" aria-label="Type sample">
      <span>Μαρία Παπαδοπούλου</span><span className="s-design-figures">12,840 · 18:45</span>
    </div>
    <div className="s-design-sample" role="img" aria-label="Sample of the selected icon design"><Icon name="today" /><Icon name="inbox" /><Icon name="tools" /><Icon name="insights" /><Icon name="policies" /></div>
    <p className="s-design-mobile">Narrow screens keep the dock at the bottom.</p>
  </aside>;
}
