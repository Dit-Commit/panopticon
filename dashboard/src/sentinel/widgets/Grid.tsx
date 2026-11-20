import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Instance, Workspace } from '../workspaces/store';
import { cancelLayout, captureLayout, pauseLayoutMeasurements, settleLayout } from '../motion';
import {
  boardLayout, breakpoints, cardRowGap, cardRowHeight, columnPitch, columns, commitLayout, distinctPresets, footprint, gap, moveInOrder, pack,
  presetBox, sameLayout, tidy, resizePreview, snapFootprint, specFor, stepPreset, type Breakpoint, type Item, type Layouts, type ResizeAxis,
} from './layout';
import { captureGesture, type Point } from './gesture';
import { changedSettings, getWidget, settingsFor, specOf } from './registry';
import { sizes, type Box, type Size, type SizeSpec } from './types';
import { GridCommandsContext, WidgetCard, type GridCommands } from './WidgetCard';
import './grid.css';

export type GridChange = { widgets?: Instance[]; layouts: Layouts; message: string };

type BoardItem = Item & { widget: Instance };
type Hit = { id: string; left: number; top: number; right: number; bottom: number };
type Gesture = {
  owner: HTMLDivElement;
  slot: HTMLElement;
  card: HTMLElement;
  id: string;
  start: Point;
  point: Point;
  origin: DOMRect;
  board: BoardItem[];
  boardWidth: number;
  dispose: () => void;
  resume: () => void;
} & (
  { kind: 'drag'; lifted: boolean; previewed: boolean; order: string[]; hits: Hit[]; dirtyHits: boolean; lastHit?: Hit; grip: HTMLButtonElement | null }
  | { kind: 'resize'; axis: ResizeAxis; box: Box; spec: SizeSpec; pitch: number; outline: HTMLDivElement }
);

const cards = (grid: HTMLElement) => grid.querySelectorAll<HTMLElement>('[data-bento-item]');
const snapshot = (nodes: Iterable<HTMLElement>) => captureLayout(nodes, ':scope > .s-bento-surface');
const inside = (hit: Hit, x: number, y: number) => x >= hit.left && x <= hit.right && y >= hit.top && y <= hit.bottom;
const pointerDelta = (gesture: Gesture) => ({ dx: gesture.point.x - gesture.start.x, dy: gesture.point.y - gesture.start.y });

function hitTargets(grid: HTMLElement, liftedId: string): Hit[] {
  const { scrollX, scrollY } = window;
  return Array.from(grid.querySelectorAll<HTMLElement>('[data-bento-slot]')).flatMap((slot) => {
    const id = slot.dataset.bentoSlot!;
    if (id === liftedId) return [];
    const rect = slot.getBoundingClientRect();
    return [{ id, left: rect.left + scrollX, top: rect.top + scrollY, right: rect.right + scrollX, bottom: rect.bottom + scrollY }];
  });
}

function presetFootprints(type: string, breakpoint: Breakpoint): Record<Size, Box> {
  const spec = specOf(type);
  const module = getWidget(type);
  return Object.fromEntries(sizes.map((size) => [size, footprint(presetBox(spec, module?.presets, size), spec, breakpoint, true)])) as Record<Size, Box>;
}

export type TidyState = { canTidy: boolean; tidy: () => void };

export function Grid({ workspace, editing, onChange, onTidyState }: {
  workspace: Workspace;
  editing: boolean;
  onChange: (change: GridChange) => void;
  onTidyState?: (state: TidyState) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const previousRects = useRef<ReturnType<typeof snapshot>>(null);
  const pendingFocus = useRef<(() => void) | null>(null);
  const [width, setWidth] = useState(1270);
  const [status, setStatus] = useState('');
  const [previewOrder, setPreviewOrder] = useState<{ board: BoardItem[]; order: string[] } | null>(null);

  useLayoutEffect(() => {
    const grid = containerRef.current!;
    const measure = () => {
      const next = grid.clientWidth;
      if (next > 0) setWidth(next);
      const gesture = gestureRef.current;
      if (gesture?.kind === 'drag') gesture.dirtyHits = true;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  const breakpoint: Breakpoint = width >= breakpoints.lg ? 'lg' : width >= breakpoints.md ? 'md' : 'sm';
  const cols = columns[breakpoint];
  const board = useMemo<BoardItem[]>(() => {
    const byId = new Map(workspace.widgets.filter((widget) => getWidget(widget.type)).map((widget) => [widget.i, widget]));
    const items: BoardItem[] = [];
    for (const item of boardLayout(workspace.layouts, breakpoint)) {
      const widget = byId.get(item.i);
      if (!widget) continue;
      items.push({ ...item, ...footprint(item, specOf(widget.type), breakpoint, !workspace.layouts[breakpoint]), widget });
      byId.delete(item.i);
    }
    for (const widget of byId.values()) {
      items.push({ i: widget.i, x: 0, y: 0, ...specFor(specOf(widget.type), breakpoint).default, widget });
    }
    return pack(items, cols);
  }, [workspace.id, workspace.widgets, workspace.layouts, breakpoint, cols]);
  const boardById = useMemo(() => new Map(board.map((item) => [item.i, item])), [board]);
  const dragOrder = previewOrder?.board === board ? previewOrder.order : null;
  const visibleBoard = useMemo(
    () => dragOrder ? pack(dragOrder.map((id) => boardById.get(id)).filter((item) => item !== undefined), cols) : board,
    [dragOrder, boardById, board, cols],
  );
  const presets = useMemo(() => new Map(workspace.widgets.map(({ type }) => [type, presetFootprints(type, breakpoint)])), [workspace.widgets, breakpoint]);
  const latest = useRef({ workspace, breakpoint, board, boardById, presets, onChange });
  latest.current = { workspace, breakpoint, board, boardById, presets, onChange };

  const gripFor = useCallback((id: string) => containerRef.current?.querySelector<HTMLButtonElement>(`[data-instance="${CSS.escape(id)}"] .s-widget-grip`), []);

  const persist = useCallback((layouts: Layouts, message: string) => {
    latest.current.onChange({ layouts, message });
    setStatus(message);
  }, []);

  const paint = useCallback((gesture: Gesture, preview: boolean) => {
    const { dx, dy } = pointerDelta(gesture);
    if (gesture.kind === 'resize') {
      const delta = resizePreview(gesture.box, gesture.spec, gesture.pitch, gesture.axis, dx, dy);
      gesture.outline.style.width = `${gesture.origin.width + delta.dx}px`;
      gesture.outline.style.height = `${gesture.origin.height + delta.dy}px`;
      return;
    }
    if (!gesture.lifted && Math.hypot(dx, dy) < 5) return;

    if (gesture.dirtyHits) {
      gesture.hits = hitTargets(gesture.owner, gesture.id);
      gesture.dirtyHits = false;
    }
    const x = gesture.point.x + window.scrollX;
    const y = gesture.point.y + window.scrollY;
    if (gesture.lastHit && !inside(gesture.lastHit, x, y)) gesture.lastHit = undefined;
    const hit = gesture.lastHit ? undefined : gesture.hits.find((target) => inside(target, x, y));
    if (hit) {
      gesture.lastHit = hit;
      gesture.order = moveInOrder(gesture.order, gesture.id, gesture.order.indexOf(hit.id));
      if (preview) {
        gesture.previewed = true;
        previousRects.current = snapshot([...cards(gesture.owner)].filter((node) => node !== gesture.card));
        setPreviewOrder({ board: gesture.board, order: gesture.order });
      }
    }
    if (!gesture.lifted) {
      gesture.lifted = true;
      gesture.slot.dataset.dragging = '';
      gesture.slot.style.setProperty('--drag-height', `${gesture.origin.height}px`);
      Object.assign(gesture.card.style, {
        left: `${gesture.origin.left}px`, top: `${gesture.origin.top}px`,
        width: `${gesture.origin.width}px`, height: `${gesture.origin.height}px`,
      });
    }
    gesture.card.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  }, []);

  const endGesture = useCallback((release?: Point, unmount = false) => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gestureRef.current = null;
    gesture.dispose();
    const { board, breakpoint, workspace } = latest.current;
    let result: { layouts: Layouts; message: string } | undefined;
    if (release && gesture.board === board) {
      const item = board.find(({ i }) => i === gesture.id)!;
      const name = getWidget(item.widget.type)!.title;
      if (gesture.kind === 'resize') {
        gesture.point = release;
        const { dx, dy } = pointerDelta(gesture);
        const delta = resizePreview(gesture.box, gesture.spec, gesture.pitch, gesture.axis, dx, dy);
        const box = snapFootprint(gesture.box, gesture.spec, gesture.pitch, delta);
        result = { layouts: commitLayout(workspace.layouts, breakpoint, board, board.map(({ i }) => i), { id: item.i, box }),
          message: `${name} resized to ${box.w} by ${box.h}.` };
      } else {
        if (release.x !== gesture.point.x || release.y !== gesture.point.y) {
          gesture.point = release;
          paint(gesture, false);
        }
        result = { layouts: commitLayout(workspace.layouts, breakpoint, gesture.board, gesture.order),
          message: `${name} moved to position ${gesture.order.indexOf(item.i) + 1}.` };
      }
    }
    const change = result && result.layouts !== workspace.layouts ? result : undefined;
    if (change) previousRects.current = snapshot(cards(gesture.owner));
    else previousRects.current = null;

    if (gesture.kind === 'drag' && gesture.lifted) {
      delete gesture.slot.dataset.dragging;
      gesture.slot.style.removeProperty('--drag-height');
      Object.assign(gesture.card.style, { left: '', top: '', width: '', height: '', transform: '' });
      if (gesture.grip && !unmount) {
        const focus = () => gesture.grip?.focus({ preventScroll: true });
        if (change || gesture.previewed) pendingFocus.current = focus;
        else focus();
      }
    }
    if (gesture.kind === 'resize') {
      gesture.outline.hidden = true;
      gesture.outline.removeAttribute('style');
    }
    delete gesture.owner.dataset.interacting;
    gesture.resume();
    if (unmount) return;
    setPreviewOrder(null);
    if (change) persist(change.layouts, change.message);
  }, [paint, persist]);

  useLayoutEffect(() => {
    const grid = containerRef.current!;
    return () => {
      endGesture(undefined, true);
      cancelLayout(cards(grid));
    };
  }, [workspace.id, endGesture]);

  useLayoutEffect(() => {
    const gesture = gestureRef.current;
    if (gesture && (!editing || gesture.board !== board || gesture.boardWidth !== width)) endGesture();
  }, [board, editing, width, endGesture]);

  useLayoutEffect(() => {
    const gesture = gestureRef.current;
    if (gesture?.kind === 'drag') {
      gesture.hits = hitTargets(gesture.owner, gesture.id);
      gesture.dirtyHits = false;
    }
    settleLayout(previousRects.current);
    previousRects.current = null;
    pendingFocus.current?.();
    pendingFocus.current = null;
  }, [board, dragOrder]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!editing || event.button !== 0 || gestureRef.current || event.defaultPrevented) return;
    const target = event.target as Element;
    const card = target.closest<HTMLElement>('[data-bento-item]');
    const slot = card?.parentElement;
    const grid = event.currentTarget;
    if (!card || !slot || slot.parentElement !== grid) return;
    const handle = target.closest<HTMLElement>('[data-resize-axis]');
    if (!handle) {
      if (event.pointerType === 'touch' && !target.closest('.s-widget-bar')) return;
      if (target.closest('button:not(.s-widget-grip), a, input, select, textarea, label, summary, [role="button"], [contenteditable], [data-mark], .s-widget-sizes, .s-hero-plot-wrap')) return;
    }
    const id = card.dataset.bentoItem!;
    const item = boardById.get(id);
    if (!item) return;
    cancelLayout(cards(grid));
    const origin = card.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    // The grid stays mounted while the preview moves its keyed children.
    const dispose = captureGesture(grid, event.pointerId, (point) => {
      const gesture = gestureRef.current!;
      gesture.point = point;
      paint(gesture, true);
    }, endGesture);
    const base = { owner: grid, slot, card, id, start, point: start, origin, board, boardWidth: width,
      dispose, resume: pauseLayoutMeasurements() };
    if (handle) {
      event.preventDefault();
      const outline = outlineRef.current!;
      Object.assign(outline.style, { left: `${origin.left}px`, top: `${origin.top}px`, width: `${origin.width}px`, height: `${origin.height}px` });
      outline.hidden = false;
      gestureRef.current = { ...base, kind: 'resize', axis: handle.dataset.resizeAxis as ResizeAxis, box: item,
        spec: specFor(specOf(item.widget.type), breakpoint), pitch: columnPitch(grid.clientWidth || width, cols), outline };
    } else {
      gestureRef.current = { ...base, kind: 'drag', lifted: false, previewed: false, order: board.map(({ i }) => i),
        hits: hitTargets(grid, id), dirtyHits: false, grip: target.closest<HTMLButtonElement>('.s-widget-grip') };
    }
    grid.dataset.interacting = handle ? 'resize' : 'drag';
  }

  const commands = useMemo<GridCommands>(() => {
    const title = (i: string) => getWidget(latest.current.boardById.get(i)?.widget.type ?? '')?.title ?? 'Widget';
    const prepareSettle = () => { previousRects.current = snapshot(cards(containerRef.current!)); };
    const updateLayout = (order: string[], message: string, resize?: { id: string; box: Box }) => {
      const { workspace, board, breakpoint } = latest.current;
      const layouts = commitLayout(workspace.layouts, breakpoint, board, order, resize);
      if (layouts === workspace.layouts) return;
      prepareSettle();
      persist(layouts, message);
    };
    const choosePreset = (id: string, size: Size, box: Box) => {
      const order = latest.current.board.map(({ i }) => i);
      updateLayout(order, `${title(id)} set to size ${size}.`, { id, box });
    };
    return {
      move(i, direction) {
        if (gestureRef.current) return;
        const order = latest.current.board.map(({ i }) => i);
        const from = order.indexOf(i);
        if (from < 0) return;
        const to = direction === 'first' ? 0
          : direction === 'last' ? order.length - 1
          : direction === 'left' || direction === 'up' ? Math.max(0, from - 1)
          : Math.min(order.length - 1, from + 1);
        if (to === from) {
          setStatus(`${title(i)} cannot move further.`);
          return;
        }
        pendingFocus.current = () => {
          const grip = gripFor(i);
          grip?.focus({ preventScroll: true });
          grip?.closest('.s-bento-slot')?.scrollIntoView({ block: 'nearest' });
        };
        updateLayout(moveInOrder(order, i, to), `${title(i)} moved to position ${to + 1}.`);
      },
      resize(i, step) {
        if (gestureRef.current) return;
        const { boardById, presets } = latest.current;
        const item = boardById.get(i);
        if (!item) return;
        const chosen = stepPreset(distinctPresets(presets.get(item.widget.type)!), item, step);
        if (chosen) choosePreset(i, chosen.size, chosen);
        else setStatus(`${title(i)} is at its size limit.`);
      },
      preset(i, size) {
        if (gestureRef.current) return;
        const { boardById, presets } = latest.current;
        const item = boardById.get(i);
        if (item) choosePreset(i, size, presets.get(item.widget.type)![size]);
      },
      remove(i) {
        if (gestureRef.current) return;
        const { workspace, board, onChange } = latest.current;
        const name = title(i);
        const idx = board.findIndex((item) => item.i === i);
        const neighbour = board[idx + 1]?.i ?? board[idx - 1]?.i;
        const layouts = { ...workspace.layouts };
        for (const breakpoint of Object.keys(layouts) as Breakpoint[]) {
          const items = layouts[breakpoint];
          if (items) layouts[breakpoint] = items.filter((item) => item.i !== i);
        }
        prepareSettle();
        onChange({ widgets: workspace.widgets.filter((widget) => widget.i !== i), layouts, message: `${name} removed.` });
        setStatus(`${name} removed. Undo with Control Z.`);
        const panel = containerRef.current?.closest<HTMLElement>('.s-home-panel');
        const panelId = panel?.id;
        requestAnimationFrame(() => {
          const add = panel?.isConnected && panel.id === panelId ? panel.querySelector<HTMLElement>('[data-grid-add]') : null;
          ((neighbour ? gripFor(neighbour) : null) ?? add)?.focus();
        });
      },
      focusSibling(i, step) {
        const order = latest.current.board.map((item) => item.i);
        const target = order[order.indexOf(i) + step];
        if (target) gripFor(target)?.focus();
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
  }, [gripFor, persist]);

  const tidied = useMemo(
    () => tidy(board.map(({ i, x, y, w, h }) => ({ i, x, y, w, h })), cols, (id) => specFor(specOf(boardById.get(id)!.widget.type), breakpoint).max),
    [board, boardById, cols, breakpoint],
  );
  const canTidy = !sameLayout(tidied, board);
  const runTidy = useCallback(() => {
    if (gestureRef.current) return;
    const { workspace, breakpoint } = latest.current;
    previousRects.current = snapshot(cards(containerRef.current!));
    persist({ ...workspace.layouts, [breakpoint]: tidied }, 'Layout tidied: gaps filled and rows evened.');
  }, [persist, tidied]);
  useEffect(() => { onTidyState?.({ canTidy, tidy: runTidy }); }, [canTidy, runTidy, onTidyState]);

  return (
    <GridCommandsContext.Provider value={commands}>
      <div ref={containerRef} className="s-grid s-bento-grid" data-editing={editing || undefined} data-breakpoint={breakpoint}
        style={{ '--bento-cols': cols, '--bento-gap': `${gap}px`, '--bento-row': `${cardRowHeight}px`, '--bento-row-gap': `${cardRowGap}px` } as CSSProperties}
        onPointerDown={pointerDown}>
        {visibleBoard.map(({ i, widget, x, y, w, h }) => (
          <div key={i} data-bento-slot={i} className="s-bento-slot" style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` } as CSSProperties}>
            <div className="s-widget s-bento-item" data-bento-item={i} data-widget={widget.type} data-instance={i}
              aria-label={getWidget(widget.type)!.title} role="article">
              <div className="s-paper s-bento-surface" aria-hidden="true" />
              <WidgetCard i={i} type={widget.type} settings={widget.settings} editing={editing} w={w} h={h} presets={presets.get(widget.type)!} />
              {editing && (['right', 'bottom', 'corner'] as const).map((axis) =>
                <div key={axis} className="s-bento-resize" data-resize-axis={axis} aria-hidden="true" />)}
            </div>
          </div>
        ))}
        <div ref={outlineRef} className="s-bento-outline" aria-hidden="true" hidden />
      </div>
      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      <span id="s-grid-keyboard-help" className="sr-only">
        On a move grip, use arrows to reorder, Home or End to move first or last, 1 to 4 for sizes, Alt and Up or Down to focus a neighbour, and Delete to remove.
        On a resize button, use Up or Left for a smaller preset, Down or Right for a larger one, and Home or End for the smallest or largest preset.
      </span>
    </GridCommandsContext.Provider>
  );
}
