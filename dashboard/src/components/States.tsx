import { useState, type ReactNode } from 'react';
import { Icon } from '../sentinel/icons';

export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) {
  return <div aria-hidden className={`s-skeleton-ink rounded bg-surface-2 ${className}`} />;
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-10 text-center">
      <span className="s-tile-icon mb-2"><Icon name="inbox" /></span>
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <p className="max-w-sm text-xs text-ink-3">{children}</p>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => unknown }) {
  const [retrying, setRetrying] = useState(false);
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
      <span className="s-tile-icon"><Icon name="warning" /></span>
      <p className="text-sm font-medium text-ink">Couldn’t load this</p>
      <p className="max-w-sm text-xs text-ink-3">{msg}</p>
      {onRetry && (
        <button
          type="button"
          disabled={retrying}
          aria-busy={retrying}
          onClick={async () => {
            setRetrying(true);
            try { await onRetry(); } finally { setRetrying(false); }
          }}
          className="s-button mt-2"
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  );
}
