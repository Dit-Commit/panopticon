import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatDayLong } from '../../lib/format';
import { Icon } from '../icons';
import { allowsMotion } from '../motion';
import { Tooltip } from '../Tooltip';
import { useWorkspace } from '../workspace';
import { Gallery } from '../widgets/Gallery';
import { Grid, type GridChange, type TidyState } from '../widgets/Grid';
import { columns, compact, place, specFor, type Breakpoint, type Layouts } from '../widgets/layout';
import { getWidget } from '../widgets/registry';
import { maxWidgets, newId, useWorkspaceState, workspaceStore, type Workspace } from './store';
import { WorkspaceTabs } from './Tabs';
import './home.css';

/** Adds a widget at the first gap that fits its default footprint, on every breakpoint that has its own layout. */
function addWidget(workspace: Workspace, type: string): { workspace: Workspace; i: string } {
  const module = getWidget(type)!;
  const taken = new Set(workspace.widgets.map((widget) => widget.i));
  let i = type;
  while (taken.has(i)) i = newId(type);
  const layouts = { ...workspace.layouts } as Layouts;
  for (const breakpoint of Object.keys(layouts) as Breakpoint[]) {
    const items = layouts[breakpoint];
    if (!items) continue;
    const cols = columns[breakpoint];
    const box = specFor(module.sizes, breakpoint).default;
    layouts[breakpoint] = compact([...items, { i, ...box, ...place(items, box, cols) }], cols);
  }
  return { workspace: { ...workspace, widgets: [...workspace.widgets, { i, type, settings: {} }], layouts }, i };
}

export default function Home() {
  const state = useWorkspaceState();
  const [params, setParams] = useSearchParams();
  const { notify } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [gallery, setGallery] = useState(false);
  const [status, setStatus] = useState('');
  const [tidyState, setTidyState] = useState<TidyState | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const focusEdit = useRef(false);
  const addFocusFrame = useRef(0);
  const requested = params.get('ws');
  const lastRequested = useRef<string | null>(null);
  const missing = useRef<string | null>(null);

  // A ?ws= link opens that workspace and becomes the remembered one. Only act when the URL param changes.
  useLayoutEffect(() => {
    if (!requested || requested === lastRequested.current) return;
    lastRequested.current = requested;
    if (state.workspaces.some((workspace) => workspace.id === requested)) workspaceStore.setActive(requested);
    else if (missing.current !== requested) {
      missing.current = requested;
      notify(`There is no “${requested}” workspace in this browser. Showing ${state.workspaces.find((workspace) => workspace.id === state.active)?.name}.`);
    }
  }, [requested, state.workspaces, state.active, notify]);
  const workspace = state.workspaces.find((entry) => entry.id === state.active) ?? state.workspaces[0];
  const history = workspaceStore.canStep(workspace.id);

  const open = useCallback((id: string) => {
    lastRequested.current = id;
    workspaceStore.setActive(id);
    setParams((previous) => { const next = new URLSearchParams(previous); next.set('ws', id); return next; }, { replace: true });
  }, [setParams]);

  const change = useCallback(({ widgets, layouts }: GridChange) => {
    workspaceStore.update(workspace.id, (current) => ({ ...current, ...(widgets && { widgets }), layouts }));
  }, [workspace.id]);

  function step(direction: 'undo' | 'redo') {
    if (workspaceStore.step(workspace.id, direction)) setStatus(direction === 'undo' ? 'Layout change undone.' : 'Layout change redone.');
  }
  function reset() {
    workspaceStore.resetToTemplate(workspace.id);
    const message = workspace.template ? `${workspace.name} reset to its template.` : `${workspace.name} cleared.`;
    setStatus(message);
    notify(message, () => workspaceStore.step(workspace.id, 'undo'));
  }
  function add(type: string) {
    let added = '';
    const saved = workspaceStore.update(workspace.id, (current) => {
      if (current.widgets.length >= maxWidgets) return current;
      const result = addWidget(current, type);
      added = result.i;
      return result.workspace;
    });
    if (!saved) return;
    setGallery(false);
    setEditing(true);
    setStatus(`${getWidget(type)?.title} added.`);
    cancelAnimationFrame(addFocusFrame.current);
    addFocusFrame.current = requestAnimationFrame(() => {
      addFocusFrame.current = requestAnimationFrame(() => {
        const grip = document.querySelector<HTMLElement>(`[data-instance="${added}"] .s-widget-grip`);
        grip?.scrollIntoView({ block: 'center', behavior: allowsMotion() ? 'smooth' : 'instant' });
        grip?.focus({ preventScroll: true });
      });
    });
  }

  useLayoutEffect(() => () => cancelAnimationFrame(addFocusFrame.current), [workspace.id]);
  useEffect(() => {
    if (focusEdit.current) editButton.current?.focus({ preventScroll: true });
    focusEdit.current = false;
  }, [editing]);
  useEffect(() => { setEditing(false); }, [workspace.id]);

  function shortcuts(event: KeyboardEvent<HTMLDivElement>) {
    if (!editing) return;
    if (event.key === 'F6') {
      event.preventDefault();
      const inGrid = (event.target as HTMLElement).closest('.s-grid');
      if (inGrid) toolbar.current?.querySelector<HTMLElement>('button')?.focus();
      else document.querySelector<HTMLElement>('.s-grid .s-widget-grip')?.focus();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || (event.target as HTMLElement).matches('input, textarea')) return;
    event.preventDefault();
    step(event.shiftKey ? 'redo' : 'undo');
  }

  const editToggle = <button ref={editButton} type="button" className={`s-button ${editing ? 's-primary' : ''}`} aria-pressed={editing}
    onClick={(event) => { focusEdit.current = event.detail === 0; setEditing(!editing); }}>
    <Icon name={editing ? 'check' : 'grid'} />{editing ? 'Done editing' : 'Edit layout'}
  </button>;

  return <div className="s-home" onKeyDown={shortcuts}>
    <header className="s-home-head">
      <div data-tour="home-heading" className="s-home-title"><h1>Home</h1><p>{formatDayLong(new Date().toISOString())} · Athens</p></div>
      <Link to={workspace.id === 'insights' ? '/help#insights' : '/help'} data-tour="how-button" className="s-button"><Icon name="info" />How it works</Link>
      <a href={`${location.protocol}//${location.hostname}:3200/`} target="_blank" rel="noopener noreferrer" data-tour="home-try" className="s-button s-try-live">Try the live demo ↗</a>
    </header>
    <WorkspaceTabs state={state} active={workspace.id} open={open} actions={!editing && editToggle} />
    <section role="tabpanel" id={`ws-panel-${workspace.id}`} aria-labelledby={`ws-tab-${workspace.id}`} className="s-home-panel">
      {editing && <div className="s-grid-toolbar" ref={toolbar}>
        <div role="group" aria-label="Layout editing" className="s-grid-toolbar-actions">
          <button type="button" className="s-button" data-grid-add onClick={() => setGallery(true)}><Icon name="add" />Add widget</button>
          <Tooltip content={tidyState?.canTidy === false ? 'Already tidy' : 'Fill gaps and even out rows'}>
            <button type="button" className="s-button" aria-disabled={tidyState?.canTidy === false ? 'true' : undefined}
              onClick={() => { if (tidyState?.canTidy) { tidyState.tidy(); setStatus('Layout tidied: gaps filled and rows evened.'); } }}>
              <Icon name="stack" />Tidy
            </button>
          </Tooltip>
          <span className="s-toolbar-split" aria-hidden="true" />
          <button type="button" className="s-button" onClick={() => step('undo')} disabled={!history.undo} aria-keyshortcuts="Control+Z Meta+Z"><Icon name="undo" />Undo</button>
          <button type="button" className="s-button s-redo" onClick={() => step('redo')} disabled={!history.redo} aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"><Icon name="undo" />Redo</button>
          <span className="s-toolbar-split" aria-hidden="true" />
          <button type="button" className="s-button" onClick={reset}>{workspace.template ? 'Reset to template' : 'Clear workspace'}</button>
        </div>
        <p className="s-grid-hint">Drag any card to reorder · use S/M/L/XL presets to resize · <kbd>F6</kbd> switches between toolbar and widgets</p>
        {editToggle}
      </div>}
      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      {workspace.widgets.length === 0 ? <div className="s-board-empty s-paper">
        <span className="s-tile-icon"><Icon name="grid" /></span>
        <h2>{workspace.name} is empty</h2>
        <p>Add widgets from the gallery: charts, the review queue, coverage and more.</p>
        <button type="button" className="s-button s-primary" data-grid-add onClick={() => setGallery(true)}><Icon name="add" />Open widget gallery</button>
      </div> : <Grid key={workspace.id} workspace={workspace} editing={editing} onChange={change} onTidyState={setTidyState} />}
    </section>
    {gallery && <Gallery present={new Set(workspace.widgets.map((widget) => widget.type))} count={workspace.widgets.length} onAdd={add} onClose={() => setGallery(false)} />}
  </div>;
}
