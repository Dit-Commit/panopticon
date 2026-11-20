import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { normalize } from '../search/filters';
import { Modal } from '../workspace';
import { maxWidgets } from '../workspaces/store';
import { pixelBox } from './layout';
import { widgets } from './registry';
import { categories, type Category } from './types';
import { WidgetPreview } from './WidgetCard';

const thumbWidth = 280;
const thumbHeight = 140;

/** Renders a widget at its default footprint on a 1270 px board, scaled and centered into a thumbnail. Only once it scrolls into view. */
function Thumbnail({ type, w, h }: { type: string; w: number; h: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { setVisible(true); observer.disconnect(); } }, { rootMargin: '120px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { width, height } = pixelBox({ w, h }, 1270, 12);
  const scale = Math.min(thumbWidth / width, thumbHeight / height);
  return <div ref={holder} className="s-gallery-thumb" aria-hidden="true" inert>
    {visible && <div className="s-gallery-thumb-slot" style={{ width: Math.round(width * scale), height: Math.round(height * scale) }}>
      <div className="s-gallery-thumb-board s-widget s-paper" data-widget={type} style={{ width, height, transform: `scale(${scale})` }}>
        <WidgetPreview type={type} width={width} height={height} />
      </div>
    </div>}
  </div>;
}

export function Gallery({ present, count, onAdd, onClose }: { present: Set<string>; count: number; onAdd: (type: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'All'>('All');
  const search = useDeferredValue(normalize(query));
  const full = count >= maxWidgets;
  const shown = widgets.filter((widget) => !widget.hidden && (category === 'All' || widget.category === category)
    && (!search || normalize(`${widget.title} ${widget.category} ${widget.description}`).includes(search)));
  return <Modal title="Widget gallery" onClose={onClose} className="s-widget-gallery">
    <div className="s-dialog-head"><h2>Widget gallery</h2>
      <button className="s-icon-button" aria-label="Close widget gallery" onClick={onClose}><Icon name="close" /></button></div>
    <div className="s-gallery-filters">
      <label className="s-gallery-search"><Icon name="search" /><span className="sr-only">Search widgets</span>
        <input type="search" placeholder="Search by name or category" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus /></label>
      <div className="s-chip-row" role="group" aria-label="Category">
        {(['All', ...categories] as const).map((name) => <button key={name} type="button" className="s-chip" aria-pressed={category === name}
          onClick={() => setCategory(name)}>{name}</button>)}
      </div>
    </div>
    {full && <p className="s-widget-state" role="status">This board has {maxWidgets} widgets. Remove one to make room.</p>}
    {shown.length === 0 ? <p className="s-gallery-empty" role="status">No widget matches “{query}”.</p> : <ul className="s-gallery-grid" aria-label="Widgets">
      {shown.map((widget) => {
        const onBoard = !widget.multiple && present.has(widget.type);
        return <li key={widget.type} className="s-gallery-card">
          <Thumbnail type={widget.type} w={widget.sizes.default.w} h={widget.sizes.default.h} />
          <div className="s-gallery-copy">
            <strong>{widget.title}</strong>
            <small className="s-gallery-category">{widget.category}{widget.settings.length > 0 && ` · ${widget.settings.map((field) => field.label.toLowerCase()).join(', ')}`}</small>
            <p>{widget.description}</p>
          </div>
          <button type="button" className="s-button" disabled={onBoard || full} onClick={() => onAdd(widget.type)} aria-label={`Add ${widget.title}`}>
            {onBoard ? <><Icon name="check" />On this board</> : <><Icon name="add" />Add</>}
          </button>
        </li>;
      })}
    </ul>}
  </Modal>;
}
