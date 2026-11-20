import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Instance, Workspace } from '../workspaces/store';
import { breakpoints, columns, presetBox, specFor, tidy, type Breakpoint, type Item, type Layouts } from './layout';
import { changedSettings, getWidget, settingsFor, specOf } from './registry';
import { sizes, type Size } from './types';
import { GridCommandsContext, setGridInteracting, WidgetCard, type GridCommands } from './WidgetCard';
import { allowsMotion } from '../motion';
import './grid.css';

export type GridChange = { widgets?: Instance[]; layouts: Layouts; message: string };

/** Returns the valid, distinct preset sizes for a widget so every preset keeps all content visible. */
export function validPresetsFor(type: string, breakpoint: Breakpoint): { size: Size; w: number; h: number }[] {
  const module = getWidget(type);
  const spec = specOf(type);
  const seen = new Set<string>();
  const out: { size: Size; w: number; h: number }[] = [];
  for (const size of sizes) {
    const raw = presetBox(spec, module?.presets, size);
    const scaled = specFor({ min: raw, default: raw, max: raw }, breakpoint).default;
    const key = `${scaled.w}x${scaled.h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ size, w: scaled.w, h: scaled.h });
  }
  return out;
}

/** Rebuilds dense, non-overlapping layouts from an ordered widget list + per-widget sizes. */
function packFromOrder(widgets: Instance[], sizesById: Map<string, { w: number; h: number }>, cols: number, breakpoint: Breakpoint): Item[] {
  const raw: Item[] = widgets.map((widget, idx) => {
    const fallback = specFor(specOf(widget.type), breakpoint).default;
    const box = sizesById.get(widget.i) ?? fallback;
    return { i: widget.i, x: 0, y: idx, w: Math.min(box.w, cols), h: box.h };
  });
  return tidy(raw, cols);
}

/**
 * Apple/macOS-style Bento Grid:
 * - Pure CSS Grid (12 / 8 / 1 cols, grid-auto-flow: dense) with content-safe preset sizes.
 * - Zero-lag pointer drag runs outside React's render loop (GPU translate3d) with GPU FLIP
 *   transitions for neighbours when tiles reorder or change preset size.
 */
export function Grid({ workspace, editing, onChange }: {
  workspace: Workspace;
  editing: boolean;
  onChange: (change: GridChange) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1270);
  const [status, setStatus] = useState('');
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragHeight, setDragHeight] = useState<number>(0);

  // Measure container width with a lightweight ResizeObserver.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setWidth((prev) => (Math.abs(prev - next) < 2 ? prev : next));
    };
    update();
    let timer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 100);
    });
    ro.observe(el);
    return () => { ro.disconnect(); window.clearTimeout(timer); };
  }, []);

  const breakpoint: Breakpoint = width >= breakpoints.lg ? 'lg' : width >= breakpoints.md ? 'md' : 'sm';
  const cols = columns[breakpoint];

  // Reading-order widget list from the saved layout.
  const orderedWidgets = useMemo(() => {
    const layout = workspace.layouts[breakpoint] ?? workspace.layouts.lg;
    const pos = new Map(layout.map((item) => [item.i, item]));
    const known = workspace.widgets.filter((widget) => getWidget(widget.type));
    const sorted = [...known].sort((a, b) => {
      const ia = pos.get(a.i);
      const ib = pos.get(b.i);
      if (!ia || !ib) return 0;
      return ia.y - ib.y || ia.x - ib.x;
    });
    if (!dragOrder) return sorted;
    const byId = new Map(sorted.map((w) => [w.i, w]));
    return dragOrder.map((id) => byId.get(id)).filter((w): w is Instance => !!w);
  }, [workspace.widgets, workspace.layouts, breakpoint, dragOrder]);

  const sizesById = useMemo(() => {
    const layout = workspace.layouts[breakpoint] ?? workspace.layouts.lg;
    const map = new Map<string, { w: number; h: number }>();
    for (const widget of workspace.widgets) {
      const item = layout.find((entry) => entry.i === widget.i);
      const def = specFor(specOf(widget.type), breakpoint).default;
      map.set(widget.i, item ? { w: Math.min(item.w, cols), h: item.h } : def);
    }
    return map;
  }, [workspace.widgets, workspace.layouts, breakpoint, cols]);

  // GPU FLIP animation whenever widget order or preset sizes change.
  const prevRects = useRef<Map<string, DOMRect>>(new Map());
  const flipSignature = orderedWidgets.map((w) => {
    const box = sizesById.get(w.i);
    return `${w.i}:${box?.w ?? 0}x${box?.h ?? 0}`;
  }).join('|');

  const snapshotRects = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const next = new Map<string, DOMRect>();
    container.querySelectorAll<HTMLElement>('[data-bento-item]').forEach((el) => {
      const id = el.dataset.bentoItem;
      if (id && !el.classList.contains('is-dragging')) {
        next.set(id, el.getBoundingClientRect());
      }
    });
    prevRects.current = next;
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const before = prevRects.current;
    const next = new Map<string, DOMRect>();
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-bento-item]'));
    for (const node of nodes) {
      const id = node.dataset.bentoItem!;
      if (!node.classList.contains('is-dragging')) {
        next.set(id, node.getBoundingClientRect());
      }
    }
    if (before.size > 0 && allowsMotion()) {
      for (const node of nodes) {
        const id = node.dataset.bentoItem!;
        if (id === draggingId) continue;
        const oldRect = before.get(id);
        const newRect = next.get(id);
        if (!oldRect || !newRect) continue;
        const dx = oldRect.left - newRect.left;
        const dy = oldRect.top - newRect.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          node.animate(
            [
              { transform: `translate3d(${dx}px, ${dy}px, 0)` },
              { transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
          );
        }
      }
    }
    prevRects.current = next;
  }, [flipSignature, draggingId]);

  const latest = useRef({ workspace, breakpoint, cols, orderedWidgets, sizesById, onChange });
  latest.current = { workspace, breakpoint, cols, orderedWidgets, sizesById, onChange };

  const commitOrderAndSizes = useCallback((nextWidgets: Instance[], nextSizes: Map<string, { w: number; h: number }>, message: string) => {
    const { workspace, breakpoint, cols, onChange } = latest.current;
    snapshotRects();
    const packed = packFromOrder(nextWidgets, nextSizes, cols, breakpoint);
    const layouts: Layouts = { ...workspace.layouts, [breakpoint]: packed };
    if (breakpoint === 'lg') {
      delete layouts.md;
      delete layouts.sm;
    }
    onChange({ widgets: nextWidgets, layouts, message });
    setStatus(message);
  }, [snapshotRects]);

  // Pointer drag state (runs outside React render loop for 60/120 fps).
  const dragRef = useRef<{
    id: string;
    node: HTMLElement;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    width: number;
    height: number;
    active: boolean;
    order: string[];
    lastSwapAt: number;
  } | null>(null);

  useEffect(() => () => { setGridInteracting(false); }, []);

  useEffect(() => {
    if (!editing) {
      setDragOrder(null);
      setDraggingId(null);
      setGridInteracting(false);
    }
  }, [editing]);

  const onCardPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>, id: string) => {
    if (!editing || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button:not(.s-widget-grip), a, input, select, textarea, .s-widget-sizes, .s-widget-settings-button')) {
      return;
    }
    const node = event.currentTarget;
    const rect = node.getBoundingClientRect();
    const order = latest.current.orderedWidgets.map((w) => w.i);

    dragRef.current = {
      id,
      node,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: rect.left,
      originTop: rect.top,
      width: rect.width,
      height: rect.height,
      active: false,
      order,
      lastSwapAt: 0,
    };

    const onMove = (moveEvent: PointerEvent) => {
      const state = dragRef.current;
      if (!state) return;
      const dx = moveEvent.clientX - state.startX;
      const dy = moveEvent.clientY - state.startY;
      if (!state.active) {
        if (Math.hypot(dx, dy) < 5) return;
        state.active = true;
        if (containerRef.current) containerRef.current.dataset.interacting = 'true';
        setGridInteracting(true);
        setDragHeight(state.height);
        setDraggingId(state.id);
        setDragOrder(state.order);
        state.node.style.position = 'fixed';
        state.node.style.left = `${state.originLeft}px`;
        state.node.style.top = `${state.originTop}px`;
        state.node.style.width = `${state.width}px`;
        state.node.style.height = `${state.height}px`;
        state.node.style.margin = '0';
        state.node.style.zIndex = '60';
        state.node.style.pointerEvents = 'none';
      }
      state.node.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.015)`;

      // Throttle midpoint swap checks slightly so rapid sweeps feel silky and never thrash.
      const now = performance.now();
      if (now - state.lastSwapAt < 75) return;
      const container = containerRef.current;
      if (!container) return;

      const siblings = Array.from(container.querySelectorAll<HTMLElement>('[data-bento-item]'));
      for (const sibling of siblings) {
        const sid = sibling.dataset.bentoItem;
        if (!sid || sid === state.id) continue;
        const r = sibling.getBoundingClientRect();
        if (
          moveEvent.clientX >= r.left &&
          moveEvent.clientX <= r.right &&
          moveEvent.clientY >= r.top &&
          moveEvent.clientY <= r.bottom
        ) {
          const fromIdx = state.order.indexOf(state.id);
          const toIdx = state.order.indexOf(sid);
          if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
            snapshotRects();
            const next = [...state.order];
            next.splice(fromIdx, 1);
            next.splice(toIdx, 0, state.id);
            state.order = next;
            state.lastSwapAt = now;
            setDragOrder(next);
          }
          break;
        }
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const state = dragRef.current;
      dragRef.current = null;
      if (!state || !state.active) return;

      state.node.style.position = '';
      state.node.style.left = '';
      state.node.style.top = '';
      state.node.style.width = '';
      state.node.style.height = '';
      state.node.style.margin = '';
      state.node.style.zIndex = '';
      state.node.style.pointerEvents = '';
      state.node.style.transform = '';

      delete containerRef.current?.dataset.interacting;
      setGridInteracting(false);
      setDraggingId(null);

      const { orderedWidgets, sizesById } = latest.current;
      const beforeIds = orderedWidgets.map((w) => w.i);
      const changed = state.order.some((idVal, idx) => beforeIds[idx] !== idVal);
      setDragOrder(null);

      if (changed) {
        const byId = new Map(orderedWidgets.map((w) => [w.i, w]));
        const nextWidgets = state.order.map((idVal) => byId.get(idVal)).filter((w): w is Instance => !!w);
        const movedWidget = byId.get(state.id);
        const title = getWidget(movedWidget?.type ?? '')?.title ?? 'Widget';
        const newIndex = state.order.indexOf(state.id) + 1;
        commitOrderAndSizes(nextWidgets, sizesById, `${title} moved to position ${newIndex}.`);
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [editing, snapshotRects, commitOrderAndSizes]);

  const commands = useMemo<GridCommands>(() => {
    const title = (i: string) => getWidget(latest.current.workspace.widgets.find((w) => w.i === i)?.type ?? '')?.title ?? 'Widget';
    const keepFocus = (i: string) => requestAnimationFrame(() => {
      const grip = document.querySelector<HTMLElement>(`[data-instance="${CSS.escape(i)}"] .s-widget-grip`);
      grip?.scrollIntoView({ block: 'nearest' });
    });
    return {
      move(i, direction) {
        const { orderedWidgets, sizesById } = latest.current;
        const from = orderedWidgets.findIndex((w) => w.i === i);
        if (from < 0) return;
        const to = direction === 'first' ? 0
          : direction === 'last' ? orderedWidgets.length - 1
          : direction === 'left' || direction === 'up' ? Math.max(0, from - 1)
          : Math.min(orderedWidgets.length - 1, from + 1);
        if (to === from) {
          setStatus(`${title(i)} cannot move further.`);
          return;
        }
        const next = [...orderedWidgets];
        next.splice(to, 0, ...next.splice(from, 1));
        commitOrderAndSizes(next, sizesById, `${title(i)} moved to position ${to + 1}.`);
        keepFocus(i);
      },
      resize(i, dw) {
        const { orderedWidgets, sizesById, breakpoint } = latest.current;
        const widget = orderedWidgets.find((w) => w.i === i);
        if (!widget) return;
        const list = validPresetsFor(widget.type, breakpoint);
        const cur = sizesById.get(i);
        const curIdx = Math.max(0, list.findIndex((p) => p.w === cur?.w && p.h === cur?.h));
        const nextIdx = Math.max(0, Math.min(list.length - 1, curIdx + (dw > 0 ? 1 : -1)));
        if (nextIdx === curIdx) {
          setStatus(`${title(i)} is at its size limit.`);
          return;
        }
        const chosen = list[nextIdx];
        const nextSizes = new Map(sizesById);
        nextSizes.set(i, { w: chosen.w, h: chosen.h });
        commitOrderAndSizes(orderedWidgets, nextSizes, `${title(i)} set to size ${chosen.size}.`);
      },
      preset(i, size) {
        const { orderedWidgets, sizesById, breakpoint } = latest.current;
        const widget = orderedWidgets.find((w) => w.i === i);
        if (!widget) return;
        const list = validPresetsFor(widget.type, breakpoint);
        const chosen = list.find((p) => p.size === size) ?? list[list.length - 1];
        if (!chosen) return;
        const cur = sizesById.get(i);
        if (cur && cur.w === chosen.w && cur.h === chosen.h) return;
        const nextSizes = new Map(sizesById);
        nextSizes.set(i, { w: chosen.w, h: chosen.h });
        commitOrderAndSizes(orderedWidgets, nextSizes, `${title(i)} set to size ${chosen.size}.`);
      },
      remove(i) {
        const { workspace, orderedWidgets, sizesById, breakpoint, cols, onChange } = latest.current;
        const name = title(i);
        const idx = orderedWidgets.findIndex((w) => w.i === i);
        const neighbour = orderedWidgets[idx + 1]?.i ?? orderedWidgets[idx - 1]?.i;
        const nextWidgets = orderedWidgets.filter((w) => w.i !== i);
        snapshotRects();
        const packed = packFromOrder(nextWidgets, sizesById, cols, breakpoint);
        const layouts: Layouts = { lg: breakpoint === 'lg' ? packed : workspace.layouts.lg.filter((item) => item.i !== i) };
        if (breakpoint !== 'lg') layouts[breakpoint] = packed;
        onChange({ widgets: nextWidgets, layouts, message: `${name} removed.` });
        setStatus(`${name} removed. Undo with Control Z.`);
        requestAnimationFrame(() => ((neighbour ? document.querySelector<HTMLElement>(`[data-instance="${CSS.escape(neighbour)}"] .s-widget-grip`) : null)
          ?? document.querySelector<HTMLElement>('[data-grid-add]'))?.focus({ preventScroll: false }));
      },
      focusSibling(i, step) {
        const order = latest.current.orderedWidgets.map((w) => w.i);
        const target = order[order.indexOf(i) + step];
        if (target) document.querySelector<HTMLElement>(`[data-instance="${CSS.escape(target)}"] .s-widget-grip`)?.focus();
      },
      setSetting(i, key, value) {
        const { workspace, onChange } = latest.current;
        const widgets = workspace.widgets.map((widget) => widget.i === i
          ? { ...widget, settings: changedSettings(widget.type, { ...settingsFor(widget.type, widget.settings), [key]: value }) } : widget);
        const widgetType = workspace.widgets.find((w) => w.i === i)?.type ?? '';
        const field = getWidget(widgetType)?.settings.find((entry) => entry.key === key);
        onChange({ widgets, layouts: workspace.layouts, message: `${title(i)}: ${field?.label ?? key} set to ${field?.options.find((option) => option.value === value)?.label ?? value}.` });
      },
      resetSettings(i) {
        const { workspace, onChange } = latest.current;
        onChange({
          widgets: workspace.widgets.map((widget) => widget.i === i ? { ...widget, settings: {} } : widget),
          layouts: workspace.layouts,
          message: `${title(i)} settings reset.`,
        });
      },
    };
  }, [commitOrderAndSizes, snapshotRects]);

  const presetsMap = useMemo(() => Object.fromEntries(workspace.widgets.map(({ type }) => {
    const module = getWidget(type);
    return [type, Object.fromEntries(sizes.map((size) => [
      size,
      specFor({ min: presetBox(specOf(type), module?.presets, size), default: presetBox(specOf(type), module?.presets, size), max: presetBox(specOf(type), module?.presets, size) }, breakpoint).default,
    ])) as Record<Size, { w: number; h: number }>];
  })), [workspace.widgets, breakpoint]);

  return (
    <GridCommandsContext.Provider value={commands}>
      <div
        ref={containerRef}
        className="s-grid s-bento-grid"
        data-editing={editing || undefined}
        data-breakpoint={breakpoint}
        style={{ '--bento-cols': cols } as CSSProperties}
      >
        {orderedWidgets.map((widget) => {
          const module = getWidget(widget.type)!;
          const box = sizesById.get(widget.i) ?? specFor(specOf(widget.type), breakpoint).default;
          const span = Math.min(cols, Math.max(1, box.w));
          const minHeight = Math.max(180, box.h * 46 + (box.h - 1) * 12);
          const isDragging = draggingId === widget.i;
          return (
            <div key={widget.i} style={{ display: 'contents' }}>
              {isDragging && (
                <div
                  className="s-bento-placeholder"
                  aria-hidden="true"
                  style={{
                    gridColumn: `span ${span}`,
                    minHeight: dragHeight || minHeight,
                  }}
                />
              )}
              <div
                className={`s-widget s-paper s-bento-item ${isDragging ? 'is-dragging' : ''}`}
                data-bento-item={widget.i}
                data-widget={widget.type}
                data-instance={widget.i}
                aria-label={module.title}
                role="article"
                style={{
                  gridColumn: `span ${span}`,
                  minHeight,
                }}
                onPointerDown={(event) => onCardPointerDown(event, widget.i)}
              >
                <WidgetCard
                  i={widget.i}
                  type={widget.type}
                  settings={widget.settings}
                  editing={editing}
                  w={box.w}
                  h={box.h}
                  presets={presetsMap[widget.type]}
                />
              </div>
            </div>
          );
        })}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      <span id="s-grid-keyboard-help" className="sr-only">
        On a move grip: arrow keys reorder the widget, Home and End move it first or last, 1 to 4 choose preset sizes,
        Alt with up or down arrow focuses the previous or next widget, Delete removes it.
      </span>
    </GridCommandsContext.Provider>
  );
}
