import { Component, createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { Tooltip } from '../Tooltip';
import { WidgetChromeContext, type WidgetChrome } from './chrome';
import { sizeBucket, type Direction } from './layout';
import { getWidget, settingsFor } from './registry';
import { sizes, type Box, type Settings, type Size, type WidgetModule } from './types';
import { WidgetUnavailable } from './states';

/** Board commands a card can call. One stable object, so cards stay memoised while the grid moves. */
export type GridCommands = {
  move: (i: string, direction: Direction) => void;
  resize: (i: string, dw: number, dh: number) => void;
  preset: (i: string, size: Size) => void;
  remove: (i: string) => void;
  focusSibling: (i: string, step: 1 | -1) => void;
  setSetting: (i: string, key: string, value: string) => void;
  resetSettings: (i: string) => void;
};
export const GridCommandsContext = createContext<GridCommands | null>(null);

let gridInteracting = false;
const settleListeners = new Set<() => void>();

/** Pauses card ResizeObserver work while a drag or resize gesture is active, then flushes once on release. */
export function setGridInteracting(active: boolean) {
  gridInteracting = active;
  if (!active) {
    for (const listener of settleListeners) listener();
  }
}

/** Measures the card without forced reflows; pauses completely during grid drag/resize so charts never re-render mid-gesture. */
function useMeasure(node: React.RefObject<HTMLElement | null>, fallback: Size) {
  const [bucket, setBucket] = useState<Size>(fallback);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    let timer = 0;
    let frame = 0;
    const commitSize = (rawWidth: number, rawHeight: number, immediate: boolean) => {
      const width = Math.round(rawWidth);
      const height = Math.round(rawHeight);
      if (!width && !height) return;
      setBucket(sizeBucket(width, height));
      window.clearTimeout(timer);
      const commit = () => setBox((previous) => previous.width === width && previous.height === height ? previous : { width, height });
      if (immediate) commit();
      else timer = window.setTimeout(commit, 120);
    };
    commitSize(element.clientWidth, element.clientHeight, true);
    const observer = new ResizeObserver((entries) => {
      if (gridInteracting) return;
      const rect = entries.at(-1)?.contentRect;
      if (!rect) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!gridInteracting) commitSize(rect.width, rect.height, false);
      });
    });
    observer.observe(element);
    const onSettle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => commitSize(element.clientWidth, element.clientHeight, true));
    };
    settleListeners.add(onSettle);
    return () => {
      settleListeners.delete(onSettle);
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [node]);
  return { bucket, ...box };
}

const WidgetBody = memo(function WidgetBody({ module, instance, size, width, height, settings, preview, setSetting }: {
  module: WidgetModule; instance: string; size: Size; width: number; height: number; settings: Settings; preview: boolean;
  setSetting: (key: string, value: string) => void;
}) {
  const data = module.useData(settings);
  return <>{module.render(data, { instance, size, width, height, settings, setSetting, preview })}</>;
});

class WidgetBodyBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed
      ? <WidgetUnavailable retry={() => this.setState({ failed: false })}>Couldn’t display this widget</WidgetUnavailable>
      : this.props.children;
  }
}

export function WidgetContent(props: React.ComponentProps<typeof WidgetBody>) {
  return <WidgetBodyBoundary key={props.module.type}><WidgetBody {...props} /></WidgetBodyBoundary>;
}

function SettingsPopover({ instance, module, settings, anchor, close, change, reset }: {
  instance: string; module: WidgetModule; settings: Settings; anchor: HTMLElement; close: (focus: boolean) => void;
  change: (key: string, value: string) => void; reset: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const width = panel.current?.offsetWidth ?? 280;
    const height = panel.current?.offsetHeight ?? 200;
    const below = rect.bottom + 8 + height < window.innerHeight - 80;
    setPosition({ top: below ? rect.bottom + 8 : Math.max(8, rect.top - 8 - height), left: Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) });
  }, [anchor]);
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('input:checked, input, button')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close(false);
    };
    const away = () => close(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', away, { passive: true });
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('scroll', away); };
  }, [anchor, close]);
  // Portalled: grid items are transformed, which would make a fixed panel move with them.
  return createPortal(<div ref={panel} className="s-paper s-widget-settings" role="dialog" aria-label={`${module.title} settings`}
    style={{ top: position?.top ?? -9999, left: position?.left ?? -9999 }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } }}>
    <h3>{module.title}</h3>
    {module.settings.map((field) => <fieldset key={field.key} className="s-segmented-field">
      <legend>{field.label}</legend>
      <div className="s-segmented">{field.options.map((option) => <label key={option.value}>
        <input type="radio" name={`${instance}-${field.key}`} value={option.value} checked={settings[field.key] === option.value}
          onChange={() => change(field.key, option.value)} />
        <span>{option.label}</span>
      </label>)}</div>
    </fieldset>)}
    <div className="s-widget-settings-foot">
      <button type="button" className="s-text-button" onClick={reset}>Reset to defaults</button>
      <button type="button" className="s-button" onClick={() => close(true)}>Done</button>
    </div>
  </div>, document.body);
}

/** One widget on the board: measured body, header actions, and in edit mode the grip bar and resize button. */
export const WidgetCard = memo(function WidgetCard({ i, type, settings: saved, editing, w, h, presets }: {
  i: string; type: string; settings: Settings; editing: boolean; w: number; h: number; presets: Record<Size, Box>;
}) {
  const box = { w, h };
  const module = getWidget(type)!;
  const commands = useContext(GridCommandsContext)!;
  const root = useRef<HTMLDivElement>(null);
  const measure = useMeasure(root, 'M');
  const settings = useMemo(() => settingsFor(type, saved), [type, saved]);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const setSetting = useMemo(() => (key: string, value: string) => commands.setSetting(i, key, value), [commands, i]);
  const closeSettings = useMemo(() => (focus: boolean) => setAnchor((current) => {
    if (focus) current?.focus({ preventScroll: true });
    return null;
  }), []);
  const chrome = useMemo<WidgetChrome>(() => ({
    title: module.title, hasSettings: module.settings.length > 0, settingsOpen: !!anchor,
    openSettings: (node) => setAnchor((current) => current ? null : node),
  }), [module, anchor]);
  useLayoutEffect(() => {
    const item = root.current?.parentElement;
    if (item) item.dataset.size = measure.bucket;
  }, [measure.bucket]);

  const distinctSizes = useMemo(() => {
    const seen = new Set<string>();
    return sizes.filter((size) => {
      const key = `${presets[size].w}x${presets[size].h}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [presets]);
  const preset = distinctSizes.find((size) => presets[size].w === box.w && presets[size].h === box.h)
    ?? distinctSizes.find((size) => presets[size].w === box.w)
    ?? distinctSizes[0];
  function gripKeys(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event;
    if (/^[1-4]$/.test(key)) { event.preventDefault(); commands.preset(i, sizes[Number(key) - 1]); return; }
    if (event.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) { event.preventDefault(); commands.focusSibling(i, key === 'ArrowUp' ? -1 : 1); return; }
    if (key === 'Delete' || key === 'Backspace') { event.preventDefault(); commands.remove(i); return; }
    const direction = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Home: 'first', End: 'last' } as const)[key as 'Home'];
    if (!direction) return;
    event.preventDefault();
    commands.move(i, direction);
  }
  function resizeKeys(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event;
    if (key === 'Home' || key === 'End') { event.preventDefault(); commands.preset(i, key === 'Home' ? 'S' : 'XL'); return; }
    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[key];
    if (!step) return;
    event.preventDefault();
    commands.resize(i, step[0], step[1]);
  }

  return <div ref={root} className="s-widget-frame">
    {editing && <div className="s-widget-bar s-widget-handle" role="group" aria-label={`${module.title} layout`}>
      <Tooltip content="Drag, or use the arrow keys">
        <button type="button" className="s-icon-button s-widget-grip" aria-label={`Move ${module.title}`}
          aria-describedby="s-grid-keyboard-help" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End 1 2 3 4 Alt+ArrowUp Alt+ArrowDown Delete"
          onKeyDown={gripKeys}><Icon name="drag" /></button>
      </Tooltip>
      <span className="s-widget-bar-title">{module.title}</span>
      <span className="s-widget-bar-size" aria-hidden="true">{box.w}×{box.h}</span>
      <div className="s-widget-sizes" role="group" aria-label={`Size of ${module.title}`} onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = distinctSizes.indexOf(preset) + (event.key === 'ArrowLeft' ? -1 : 1);
        if (!distinctSizes[next]) return;
        commands.preset(i, distinctSizes[next]);
        requestAnimationFrame(() => event.currentTarget?.querySelectorAll('button')[next]?.focus());
      }}>
        {distinctSizes.map((value) => <button key={value} type="button" aria-label={`${module.title} size ${value}`} aria-pressed={value === preset}
          tabIndex={value === preset ? 0 : -1} onClick={() => commands.preset(i, value)}>{value}</button>)}
      </div>
      <Tooltip content="Resize with arrow keys (arrows, Home, End)">
        <button type="button" className="s-icon-button s-widget-resize" aria-label={`Resize ${module.title}`}
          aria-describedby="s-grid-keyboard-help" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End" onKeyDown={resizeKeys}><Icon name="resize" /></button>
      </Tooltip>
      <Tooltip content="Remove widget">
        <button type="button" className="s-icon-button s-widget-remove" aria-label={`Remove ${module.title}`}
          onClick={() => commands.remove(i)}><Icon name="close" /></button>
      </Tooltip>
    </div>}
    <div className="s-widget-content">
      <WidgetChromeContext.Provider value={chrome}>
        <WidgetContent module={module} instance={i} size={measure.bucket} width={measure.width} height={measure.height}
          settings={settings} preview={false} setSetting={setSetting} />
      </WidgetChromeContext.Provider>
    </div>
    {anchor && <SettingsPopover instance={i} module={module} settings={settings} anchor={anchor} close={closeSettings}
      change={setSetting} reset={() => commands.resetSettings(i)} />}
  </div>;
});

/** A widget drawn at a fixed size for the gallery: real data, default settings, no interaction. */
export function WidgetPreview({ type, width, height }: { type: string; width: number; height: number }) {
  const module = getWidget(type)!;
  const settings = useMemo(() => settingsFor(type, {}), [type]);
  return <WidgetContent module={module} instance="preview" size={sizeBucket(width, height)} width={width} height={height}
    settings={settings} preview setSetting={() => {}} />;
}
