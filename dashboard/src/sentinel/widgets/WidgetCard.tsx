import { Component, createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { observeLayoutSize } from '../motion';
import { Tooltip } from '../Tooltip';
import { WidgetChromeContext, type WidgetChrome } from './chrome';
import { distinctPresets, presetArrowStep, sizeBucket, type Direction } from './layout';
import { getWidget, settingsFor } from './registry';
import { sizes, type Box, type Settings, type Size, type WidgetModule } from './types';
import { WidgetUnavailable } from './states';

/** Board commands a card can call. One stable object, so cards stay memoised while the grid moves. */
export type GridCommands = {
  move: (i: string, direction: Direction) => void;
  resize: (i: string, step: 1 | -1) => void;
  preset: (i: string, size: Size) => void;
  remove: (i: string) => void;
  focusSibling: (i: string, step: 1 | -1) => void;
  setSetting: (i: string, key: string, value: string) => void;
  resetSettings: (i: string) => void;
};
export const GridCommandsContext = createContext<GridCommands | null>(null);

export function focusAdjacentPreset(button: HTMLButtonElement, step: 1 | -1): Size | undefined {
  const target = (step === 1 ? button.nextElementSibling : button.previousElementSibling) as HTMLButtonElement | null;
  target?.focus({ preventScroll: true });
  return target ? target.value as Size : undefined;
}

/** Commit size and its rendering bucket together after the shared measurement pause. */
function useMeasure(node: React.RefObject<HTMLElement | null>, fallback: Size) {
  const [measure, setMeasure] = useState({ width: 0, height: 0, bucket: fallback });
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    return observeLayoutSize(element, (width, height) => {
      if (width || height) setMeasure({ width, height, bucket: sizeBucket(width, height) });
    });
  }, [node]);
  return measure;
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

  const distinctSizes = useMemo(() => distinctPresets(presets).map(({ size }) => size), [presets]);
  const preset = distinctSizes.find((size) => presets[size].w === box.w && presets[size].h === box.h);
  const [presetFocus, setPresetFocus] = useState<Size | null>(null);
  const tabbablePreset = presetFocus ?? preset ?? distinctSizes[0];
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
    const step = presetArrowStep(key);
    if (!step) return;
    event.preventDefault();
    commands.resize(i, step);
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
      <div className="s-widget-sizes" role="group" aria-label={`Size of ${module.title}`}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPresetFocus(null); }}>
        {distinctSizes.map((value) => <button key={value} type="button" value={value} aria-label={`${module.title} size ${value}`} aria-pressed={value === preset}
          tabIndex={value === tabbablePreset ? 0 : -1} onFocus={() => setPresetFocus(value)} onClick={() => commands.preset(i, value)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const size = focusAdjacentPreset(event.currentTarget, event.key === 'ArrowRight' ? 1 : -1);
            if (size) commands.preset(i, size);
          }}>{value}</button>)}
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
