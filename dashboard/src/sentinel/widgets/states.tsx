import { type ReactNode } from 'react';
import { timeAgo, useNow } from '../../lib/format';
import './states.css';

export type WidgetSource = {
  data: unknown;
  dataUpdatedAt: number;
  isPending: boolean;
  isError: boolean;
  isFetching?: boolean;
  /** Set while less history has loaded than this widget shows: real numbers plus a quiet note. */
  partial?: string | null;
  error?: unknown;
  refetch: () => unknown;
};

export function WidgetLoading() {
  return <div className="s-widget-state-skeleton" role="status" aria-label="Loading widget data">
    <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
  </div>;
}

export function WidgetUnavailable({ children = 'Couldn’t load this', detail, retry, busy }: {
  children?: ReactNode; detail?: string; retry?: () => unknown; busy?: boolean;
}) {
  return <div className="s-widget-state" role="status">
    <span>{children}</span>
    {retry && <button type="button" className="s-button" onClick={retry} disabled={busy}>Retry</button>}
    {detail && <small className="s-widget-state-detail">{detail}</small>}
  </div>;
}

function Stale({ updatedAt }: { updatedAt: number }) {
  const now = useNow();
  return <p className="s-widget-state" role="status">
    Refresh failed · updated {timeAgo(new Date(updatedAt).toISOString(), now)}
  </p>;
}

export function WidgetState({ sources, empty, error, children }: {
  sources: WidgetSource[]; empty?: string | boolean; error?: string; children?: ReactNode;
}) {
  const failures = sources.filter((source) => source.isError);
  const unavailable = failures.find((source) => source.data === undefined);
  if (unavailable) return <WidgetUnavailable
    detail={unavailable.error instanceof Error ? unavailable.error.message : undefined}
    busy={failures.some((source) => source.isFetching)}
    retry={() => failures.forEach((source) => void source.refetch())}>
    Couldn’t load this{error && <> · {error}</>}
  </WidgetUnavailable>;
  if (sources.some((source) => source.isPending && source.data === undefined)) return <WidgetLoading />;
  const partial = sources.find((source) => source.partial)?.partial;
  return <>
    {partial && <p className="s-widget-state s-widget-state-partial" role="status">{partial}</p>}
    {failures.length > 0 && <Stale updatedAt={Math.min(...failures.map((source) => source.dataUpdatedAt))} />}
    {empty ? <p className="s-widget-state s-widget-state-empty" role="status">
      {typeof empty === 'string' ? empty : 'No data in this range'}
    </p> : children}
  </>;
}
