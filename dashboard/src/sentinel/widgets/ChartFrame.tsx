import type { ReactNode } from 'react';
import { formatDateTime } from '../../lib/format';
import { Link } from 'react-router-dom';
import { Icon } from '../icons';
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

export function BarStack({ axis, share, className, children }: {
  axis: 'X' | 'Y'; share: number; className: string; children: ReactNode;
}) {
  const length = `${share * 100}%`;
  return <span className={`s-chart-stack ${className}`}
    style={axis === 'X' ? { width: length } : { height: length }}>{children}</span>;
}

export function ChartFreshness({ updatedAt, retry }: { updatedAt: number; retry: () => unknown }) {
  return <p className="s-chart-freshness" role="status">
    Refresh failed · Last updated {formatDateTime(new Date(updatedAt).toISOString())} Athens
    {' '}<button type="button" className="s-text-button" onClick={retry}>Retry</button>
  </p>;
}


export function ChartSkeleton({ label = 'Loading chart', form = 'columns' }: {
  label?: string; form?: 'bars' | 'columns' | 'heat' | 'line';
}) {
  const count = form === 'heat' ? 7 : form === 'bars' ? 4 : 8;
  return <div className="s-chart-skeleton" data-form={form} role="status" aria-label={label}>
    {form === 'line' ? <svg aria-hidden="true" viewBox="0 0 300 100" preserveAspectRatio="none">
      <path d="M0 84L40 68 75 78 112 48 150 58 187 30 225 62 263 46 300 20V100H0Z" />
    </svg> : Array.from({ length: count }, (_, index) => <span key={index} aria-hidden="true" />)}
  </div>;
}
