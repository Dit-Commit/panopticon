import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../icons';
import { play } from '../motion';
import { Tooltip } from '../Tooltip';
import { WidgetSettingsButton } from './chrome';

export function ChartHeader({ title, description, table, toggle, inbox, controls }: {
  title: string; description: ReactNode; table: boolean; toggle?: () => void; inbox: string; controls?: ReactNode;
}) {
  const action = table ? 'View chart' : 'View as table';
  return <header className="s-chart-head">
    <div className="s-chart-heading"><h2>{title}</h2><p>{description}</p></div>
    <div className="s-chart-actions">
      {controls}
      <Tooltip content={action}>
        <button className="s-icon-button" type="button" aria-pressed={table} aria-label={action} onClick={toggle} disabled={!toggle}>
          <Icon name={table ? 'insights' : 'table'} />
        </button>
      </Tooltip>
      <WidgetSettingsButton />
      <details className="s-chart-more" onKeyDown={(event) => {
        if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
      }} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
        <Tooltip content="More chart actions">
          <summary className="s-icon-button" aria-label="More chart actions"><Icon name="more" /></summary>
        </Tooltip>
        <Link to={inbox}>View in Inbox <Icon name="arrow" /></Link>
      </details>
    </div>
  </header>;
}

export function BarStack({ axis, share, length, className, children, enter }: {
  axis: 'X' | 'Y'; share: number; length: string; className: string; children: ReactNode; enter: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | undefined>(undefined);
  const previous = useRef(enter ? 0 : share);
  // The layout and labels take the final value immediately. Animate the visual ratio.
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = share;
    if (!share || from === share) return;
    animation.current?.cancel();
    animation.current = play(ref.current, [
      { transform: `scale${axis}(${Math.max(.04, Math.min(3, from / share))})` },
      { transform: `scale${axis}(1)` },
    ]);
  }, [axis, share]);
  return <span ref={ref} className={className} style={axis === 'X' ? { width: length } : { height: length }}>{children}</span>;
}
