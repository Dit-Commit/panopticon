import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DockCustomizerList } from './DockCustomizer';
import { Icon } from './icons';
import { motionPreference, stopMotion } from './motion';
import { useMediaQuery } from './nav';
import { Tooltip } from './Tooltip';
import './design.css';

const options = {
  dock: { bottom: 'Bottom centre', left: 'Left vertical', top: 'Top floating' },
  density: { comfortable: 'Comfortable', compact: 'Compact' },
} as const;

type Choice = keyof typeof options;
type Design = { [K in Choice]: keyof typeof options[K] };
const defaults: Design = { dock: 'bottom', density: 'comfortable' };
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

/** The four old colour themes are gone: Slate is the only scheme. Drop the stale stored choice so nobody keeps an old value. */
function forgetOldTheme() {
  try { localStorage.removeItem('sentinel.design.theme'); } catch { /* Storage may be unavailable. */ }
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
  const [design, setDesign] = useState<Design>(() => {
    forgetOldTheme();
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
    // `theme` is the removed colour-theme choice: old links still carry it, so drop it from the URL too.
    const strip = [...names, 'theme'];
    if (!strip.some((name) => params.has(name))) return;
    setDesign((current) => ({ ...current, ...fromUrl(params) }));
    strip.forEach((name) => params.delete(name));
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);
  useLayoutEffect(() => {
    document.documentElement.dataset.sentinelTheme = 'slate';
    document.documentElement.dataset.dock = design.dock;
    for (const name of names) {
      try { localStorage.setItem(key(name), design[name]); } catch { /* Apply session preferences when storage is unavailable. */ }
    }
  }, [design]);
  const change = <K extends Choice>(name: K, value: string) => {
    if (!valid(name, value)) return;
    const apply = () => setDesign((current) => ({ ...current, [name]: value }));
    if (design[name] !== value) {
      apply();
    }
  };
  return { design, change, reduceMotion, setReduceMotion, systemReduced };
}

const labels: Record<Choice, string> = { dock: 'Dock placement', density: 'Card density' };

export function DesignPanel({ design, change, reduceMotion, setReduceMotion, systemReduced, close }: ReturnType<typeof useDesign> & { close: () => void }) {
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
        <select className="s-select" value={design[name]} onChange={(event) => change(name, event.target.value)}>
          {Object.entries(options[name]).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>)}
    </div>
    <label className="s-design-motion"><input type="checkbox" checked={systemReduced || reduceMotion}
      disabled={systemReduced} onChange={(event) => setReduceMotion(event.target.checked)} />Reduce motion</label>
    {systemReduced && <p>Reduced motion follows your system setting.</p>}
    <details className="s-design-dock-section">
      <summary><Icon name="sliders" />Customize dock items</summary>
      <DockCustomizerList compact />
    </details>
  </aside>;
}
