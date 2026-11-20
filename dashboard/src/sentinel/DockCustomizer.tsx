import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { dockById, dockStore, maxDockVisible, useDockNotice, useDockState, type DockItemId } from './dockStore';
import { Icon } from './icons';
import { Tooltip } from './Tooltip';
import { Modal, useWorkspace } from './workspace';

export function DockCustomizerList({ compact = false }: { compact?: boolean }) {
  const dock = useDockState();
  const notice = useDockNotice();
  const { notify } = useWorkspace();
  const [dragging, setDragging] = useState<DockItemId | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const hiddenSet = new Set(dock.hidden);
  const visibleCount = dock.order.length - dock.hidden.length;
  const atCap = visibleCount >= maxDockVisible;
  const isDefault = dockStore.isDefault();

  function moveItem(id: DockItemId, to: number, focusSelector?: string) {
    const clamped = Math.max(0, Math.min(dock.order.length - 1, to));
    const from = dock.order.indexOf(id);
    if (from === clamped) return;
    dockStore.move(id, clamped);
    setAnnouncement(`${dockById[id].label} moved to position ${clamped + 1} of ${dock.order.length}.`);
    if (focusSelector) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true }));
    }
  }

  function toggleItem(id: DockItemId, nextVisible: boolean) {
    const ok = dockStore.setVisible(id, nextVisible);
    if (!ok) {
      setAnnouncement(`Up to ${maxDockVisible} items can appear on the dock. Hide one first.`);
      return;
    }
    setAnnouncement(
      nextVisible
        ? `${dockById[id].label} shown on the dock.`
        : `${dockById[id].label} hidden from the dock. Still reachable via Ctrl+K or G ${dockById[id].key.toUpperCase()}.`,
    );
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLLIElement>, id: DockItemId, index: number) {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const target = index + (event.key === 'ArrowUp' ? -1 : 1);
      moveItem(id, target, `[data-dock-item="${id}"] input[type="checkbox"]`);
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    if (dragging && dropAt !== null) {
      const from = dock.order.indexOf(dragging);
      const target = dropAt > from ? dropAt - 1 : dropAt;
      moveItem(dragging, target);
    }
    setDragging(null);
    setDropAt(null);
  }

  function resetDock() {
    const restore = dockStore.reset();
    setAnnouncement('Dock reset to default order and items.');
    notify('Dock reset to defaults.', restore);
  }

  return (
    <div className={`s-dock-customizer ${compact ? 'is-compact' : ''}`}>
      <div className="s-dock-customizer-meta">
        <span>{visibleCount} of {maxDockVisible} visible on dock</span>
        {atCap && <span className="s-dock-cap-note">Hide one to show another</span>}
      </div>
      {notice && <p className="s-widget-state" role="status">{notice}</p>}

      <ul
        className="s-dock-custom-list"
        aria-label="Dock items"
        onDragOver={(event) => {
          if (!dragging) return;
          event.preventDefault();
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-dock-item]'));
          const at = rows.findIndex((row) => {
            const rect = row.getBoundingClientRect();
            return event.clientY < rect.top + rect.height / 2;
          });
          setDropAt(at < 0 ? rows.length : at);
        }}
        onDrop={onDrop}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropAt(null);
        }}
      >
        {dock.order.map((id, index) => {
          const item = dockById[id];
          const visible = !hiddenSet.has(id);
          const toggleDisabled = !!item.pinned || (!visible && atCap);
          const tooltipReason = item.pinned
            ? `${item.label} stays on the dock`
            : !visible && atCap
              ? `Maximum ${maxDockVisible} visible items reached`
              : visible
                ? `Hide ${item.label} from dock`
                : `Show ${item.label} on dock`;

          return (
            <li
              key={id}
              data-dock-item={id}
              data-hidden-item={!visible || undefined}
              data-dragging={dragging === id || undefined}
              data-drop-before={dropAt === index || undefined}
              data-drop-after={dropAt === dock.order.length && index === dock.order.length - 1 || undefined}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', item.label);
                setDragging(id);
              }}
              onDragEnd={() => { setDragging(null); setDropAt(null); }}
              onKeyDown={(event) => onRowKeyDown(event, id, index)}
            >
              <span className="s-dock-drag-grip" aria-hidden="true"><Icon name="drag" /></span>
              <Tooltip content={tooltipReason} placement="left">
                <label className="s-dock-toggle">
                  <input
                    type="checkbox"
                    checked={visible}
                    disabled={toggleDisabled}
                    aria-label={`Show ${item.label} on dock`}
                    onChange={(event) => toggleItem(id, event.target.checked)}
                  />
                  <Icon name={item.icon} />
                  <span className="s-dock-item-name">
                    <strong>{item.label}</strong>
                    <small>{item.pinned ? 'Always shown' : `G ${item.key.toUpperCase()}`}</small>
                  </span>
                </label>
              </Tooltip>
              <span className="s-dock-move-actions">
                <Tooltip content={`Move ${item.label} up (Alt+↑)`}>
                  <button
                    type="button"
                    className="s-icon-button"
                    aria-label={`Move ${item.label} up`}
                    disabled={index === 0}
                    onClick={() => moveItem(id, index - 1, `[data-dock-item="${id}"] button[aria-label="Move ${item.label} up"]`)}
                  >
                    <Icon name="up" />
                  </button>
                </Tooltip>
                <Tooltip content={`Move ${item.label} down (Alt+↓)`}>
                  <button
                    type="button"
                    className="s-icon-button"
                    aria-label={`Move ${item.label} down`}
                    disabled={index === dock.order.length - 1}
                    onClick={() => moveItem(id, index + 1, `[data-dock-item="${id}"] button[aria-label="Move ${item.label} down"]`)}
                  >
                    <Icon name="down" />
                  </button>
                </Tooltip>
              </span>
            </li>
          );
        })}
      </ul>

      <p className="s-dock-custom-hint">
        Drag items or use the arrow buttons (or <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd>) to reorder. Hidden destinations stay reachable via <kbd>Ctrl K</kbd> and <kbd>G</kbd> shortcuts.
      </p>

      <div className="s-dock-custom-foot">
        <button type="button" className="s-button" disabled={isDefault} onClick={resetDock}>
          <Icon name="undo" />Reset dock
        </button>
      </div>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </div>
  );
}

export function DockCustomizerModal({ close }: { close: () => void }) {
  return (
    <Modal title="Customize dock" onClose={close} className="s-dock-modal">
      <div className="s-dialog-head">
        <h2>Customize dock</h2>
        <button type="button" className="s-icon-button" aria-label="Close customize dock" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <div className="s-dock-modal-body">
        <DockCustomizerList />
      </div>
    </Modal>
  );
}
