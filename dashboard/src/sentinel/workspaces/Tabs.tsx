import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../icons';
import { Tooltip } from '../Tooltip';
import { Modal, useWorkspace } from '../workspace';
import { exportWorkspace, fromTemplate, maxWorkspaceBytes, maxWorkspaceName, maxWorkspaces, readWorkspace, templateIds, templates, useWorkspaceNotice, workspaceStore, type TemplateId, type WorkspaceState } from './store';

function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: `sentinel-workspace-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'export'}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NewWorkspace({ close, open }: { close: () => void; open: (id: string) => void }) {
  const [template, setTemplate] = useState<TemplateId | 'blank'>('analysis');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const placeholder = template === 'blank' ? 'New workspace' : templates[template].name;
  function create() {
    const chosen = template === 'blank' ? null : template;
    const id = workspaceStore.add({ name: name.trim() || placeholder, template: chosen, ...fromTemplate(chosen) });
    if (id) { close(); open(id); }
  }
  async function importFile(input: HTMLInputElement) {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) return;
    if (chosen.size > maxWorkspaceBytes) { setError('That file is too large to be a workspace.'); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(await chosen.text()); } catch { setError('That file is not valid JSON.'); return; }
    const result = readWorkspace(parsed, { exported: true });
    if (!result.ok) { setError(result.error); return; }
    const id = workspaceStore.add({ ...result.value, id: undefined });
    if (id) { close(); open(id); }
  }
  return <Modal title="New workspace" onClose={close} className="s-new-workspace">
    <form onSubmit={(event) => { event.preventDefault(); create(); }}>
      <div className="s-dialog-head"><h2>New workspace</h2>
        <button type="button" className="s-icon-button" aria-label="Close new workspace" onClick={close}><Icon name="close" /></button></div>
      <div className="s-new-body">
        <label className="s-field"><span>Name</span>
          <input className="s-input" value={name} maxLength={maxWorkspaceName} placeholder={placeholder} onChange={(event) => setName(event.target.value)} autoFocus /></label>
        <fieldset className="s-template-choice"><legend>Start from</legend>
          {(['blank', ...templateIds] as const).map((id) => <label key={id} className="s-template-option">
            <input type="radio" name="template" value={id} checked={template === id} onChange={() => setTemplate(id)} />
            <span><strong>{id === 'blank' ? 'Blank' : `${templates[id].name} template`}</strong>
              <small>{id === 'blank' ? 'An empty board. Add widgets from the gallery.' : templates[id].description}</small></span>
          </label>)}
        </fieldset>
        {error && <p className="s-form-error" role="alert"><Icon name="warning" />{error}</p>}
      </div>
      <div className="s-new-foot">
        <button type="button" className="s-button" onClick={() => file.current?.click()}><Icon name="upload" />Import a file…</button>
        <input ref={file} type="file" accept="application/json,.json" hidden aria-label="Import a workspace file" onChange={(event) => void importFile(event.currentTarget)} />
        <button type="submit" className="s-button s-primary">Create workspace</button>
      </div>
    </form>
  </Modal>;
}

function TabMenu({ id, index, count, state, open, close, rename }: {
  id: string; index: number; count: number; state: WorkspaceState; open: (id: string) => void; close: (focusTab: boolean) => void; rename: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const { notify } = useWorkspace();
  const workspace = state.workspaces.find((entry) => entry.id === id)!;
  const full = state.workspaces.length >= maxWorkspaces;
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => { if (!menu.current?.parentElement?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [close]);
  const run = (action: () => void, focusTab = true) => () => { close(focusTab); action(); };
  const items = [
    { icon: 'edit', label: 'Rename', keys: 'F2', run: run(rename, false) },
    { icon: 'copy', label: 'Duplicate', disabled: full, run: run(() => {
      const copy = workspaceStore.duplicate(id);
      if (copy) {
        open(copy);
        notify(`${workspace.name} duplicated.`);
      }
    }, false) },
    { icon: 'arrow', label: 'Move left', disabled: index === 0, flip: true, keys: 'Alt+Shift+←', run: run(() => workspaceStore.move(id, index - 1)) },
    { icon: 'arrow', label: 'Move right', disabled: index === count - 1, keys: 'Alt+Shift+→', run: run(() => workspaceStore.move(id, index + 1)) },
    { icon: 'undo', label: workspace.template ? `Reset to ${templates[workspace.template].name} template` : 'Clear all widgets', run: run(() => {
      workspaceStore.resetToTemplate(id);
      notify(`${workspace.name} reset.`, () => workspaceStore.step(id, 'undo'));
    }) },
    { icon: 'download', label: 'Export as JSON', run: run(() => download(workspace.name, exportWorkspace(workspace))) },
    { icon: 'trash', label: 'Delete', danger: true, disabled: count === 1, keys: 'Delete', run: run(() => {
      const restore = workspaceStore.remove(id);
      if (restore) {
        const nextId = workspaceStore.get().active;
        open(nextId);
        notify(`${workspace.name} deleted.`, () => { if (restore()) open(id); });
      }
    }, false) },
  ] as const;
  return <div ref={menu} className="s-paper s-tab-menu" role="menu" aria-label={`${workspace.name} workspace actions`} onKeyDown={(event) => {
    const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    if (event.key === 'Tab') close(false);
  }}>
    {items.map((item) => <button key={item.label} type="button" role="menuitem" disabled={'disabled' in item && item.disabled}
      data-danger={'danger' in item || undefined} onClick={item.run}>
      <Icon name={item.icon} style={'flip' in item ? { transform: 'scaleX(-1)' } : undefined} />{item.label}
      {'keys' in item && <kbd>{item.keys}</kbd>}
    </button>)}
  </div>;
}

/** Workspace tabs + active-workspace actions menu: roving focus, drag or Alt+Shift+arrows to reorder, F2 to rename, Delete with undo. */
export function WorkspaceTabs({ state, active, open, actions }: {
  state: WorkspaceState; active: string; open: (id: string) => void; actions?: ReactNode;
}) {
  const { notify } = useWorkspace();
  const [renaming, setRenaming] = useState<string | null>(null);
  const notice = useWorkspaceNotice();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const renameCancelled = useRef(false);
  const full = state.workspaces.length >= maxWorkspaces;
  const activeIndex = Math.max(0, state.workspaces.findIndex((entry) => entry.id === active));
  const activeWorkspace = state.workspaces[activeIndex] ?? state.workspaces[0];
  const focusTab = (id: string) => requestAnimationFrame(() => document.getElementById(`ws-tab-${id}`)?.focus());

  useEffect(() => { setMenuOpen(false); }, [active]);

  function keys(event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) {
    const count = state.workspaces.length;
    if (event.altKey && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      workspaceStore.move(id, index + (event.key === 'ArrowLeft' ? -1 : 1));
      focusTab(id);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + count) % count;
      open(state.workspaces[next].id);
      focusTab(state.workspaces[next].id);
    }
    if (event.key === 'F2') { event.preventDefault(); renameCancelled.current = false; setRenaming(id); }
    if (event.key === 'Delete' && count > 1) {
      event.preventDefault();
      const name = state.workspaces[index].name;
      const restore = workspaceStore.remove(id);
      if (restore) {
        const nextId = workspaceStore.get().active;
        open(nextId);
        notify(`${name} deleted.`, () => { if (restore()) { open(id); focusTab(id); } });
        focusTab(nextId);
      }
    }
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    if (dragging !== null && dropAt !== null) {
      const from = state.workspaces.findIndex((workspace) => workspace.id === dragging);
      workspaceStore.move(dragging, dropAt > from ? dropAt - 1 : dropAt);
    }
    setDragging(null);
    setDropAt(null);
  }

  return <>
    <div className="s-home-bar">
    <div className="s-ws-tabs">
      <div ref={list} role="tablist" aria-label="Workspaces" className="s-ws-tablist" onDragOver={(event) => {
        if (!dragging) return;
        event.preventDefault();
        const tabs = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-ws-tab]') ?? []);
        const at = tabs.findIndex((tab) => { const rect = tab.getBoundingClientRect(); return event.clientX < rect.left + rect.width / 2; });
        setDropAt(at < 0 ? tabs.length : at);
      }} onDrop={drop} onDragLeave={(event) => { if (!list.current?.contains(event.relatedTarget as Node)) setDropAt(null); }}>
        {state.workspaces.map((workspace, index) => {
          const selected = workspace.id === active;
          return <div key={workspace.id} role="presentation" className="s-ws-tab" data-ws-tab data-selected={selected || undefined} data-dragging={dragging === workspace.id || undefined}
            data-drop-before={dropAt === index || undefined} data-drop-after={dropAt === state.workspaces.length && index === state.workspaces.length - 1 || undefined}
            draggable={renaming !== workspace.id} onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', workspace.name);
              setDragging(workspace.id);
            }} onDragEnd={() => { setDragging(null); setDropAt(null); }}>
            {renaming === workspace.id ? <input className="s-ws-rename" defaultValue={workspace.name} maxLength={maxWorkspaceName} aria-label={`Rename ${workspace.name}`} autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => {
                if (!renameCancelled.current) workspaceStore.rename(workspace.id, event.currentTarget.value);
                renameCancelled.current = false;
                setRenaming(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); focusTab(workspace.id); }
                if (event.key === 'Escape') { event.preventDefault(); renameCancelled.current = true; event.currentTarget.blur(); focusTab(workspace.id); }
              }} />
              : <button type="button" role="tab" id={`ws-tab-${workspace.id}`} aria-selected={selected} aria-controls={selected ? `ws-panel-${workspace.id}` : undefined}
                tabIndex={selected ? 0 : -1} aria-keyshortcuts="ArrowLeft ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight F2 Delete"
                onClick={() => open(workspace.id)} onDoubleClick={() => { renameCancelled.current = false; setRenaming(workspace.id); }} onKeyDown={(event) => keys(event, workspace.id, index)}>
                {workspace.name}
              </button>}
          </div>;
        })}
      </div>
      <Tooltip content={full ? `Up to ${maxWorkspaces} workspaces. Delete one to add another.` : 'Create or import a workspace'}>
        <button type="button" className="s-ws-new" aria-label="New workspace"
          onClick={() => setCreating(true)} disabled={full} aria-describedby={full ? 'ws-cap' : undefined}>
          <Icon name="add" />New
        </button>
      </Tooltip>
      {full && <span id="ws-cap" className="sr-only">Up to {maxWorkspaces} workspaces. Delete one to add another.</span>}
    </div>
    <div className="s-home-actions">
      {activeWorkspace && <span className="s-ws-menu-wrap">
        <Tooltip content="Workspace actions">
          <button ref={menuButton} type="button" className="s-button s-ws-menu-trigger" aria-label={`${activeWorkspace.name} workspace actions`}
            aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <Icon name="more" />
          </button>
        </Tooltip>
        {menuOpen && <TabMenu id={activeWorkspace.id} index={activeIndex} count={state.workspaces.length} state={state}
          open={(nextId) => { open(nextId); focusTab(nextId); }}
          rename={() => { renameCancelled.current = false; setRenaming(activeWorkspace.id); }}
          close={(focus) => { setMenuOpen(false); if (focus) menuButton.current?.focus(); }} />}
      </span>}
      {actions}
    </div>
    {creating && <NewWorkspace close={() => setCreating(false)} open={(id) => { open(id); focusTab(id); }} />}
    </div>
    {notice && <p className="s-widget-state" role="status">{notice}</p>}
  </>;
}
