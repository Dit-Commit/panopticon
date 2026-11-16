/** Small form controls shared by every page's filter row. */
import type { ReactNode } from 'react';

export const btn =
  'inline-flex items-center justify-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50';
export const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 rounded-md border border-transparent bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#121211]';
export const input = 'rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink placeholder:text-ink-3';

export function Select({
  id,
  label,
  value,
  onChange,
  options,
  allLabel = 'All',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  /** Text of the empty option; pass null to leave it out. */
  allLabel?: string | null;
}) {
  return (
    <label htmlFor={`f-${id}`} className="flex flex-col gap-1 text-xs text-ink-3">
      {label}
      <select id={`f-${id}`} value={value} onChange={(e) => onChange(e.target.value)} className={input}>
        {allLabel !== null && <option value="">{allLabel}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TextField({
  id,
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  className = '',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'search' | 'date';
  placeholder?: string;
  className?: string;
}) {
  return (
    <label htmlFor={`f-${id}`} className={`flex flex-col gap-1 text-xs text-ink-3 ${className}`}>
      {label}
      <input
        id={`f-${id}`}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={input}
      />
    </label>
  );
}

/** A removable "Employee: Maria ✕" chip for filters that have no control of their own. */
export function FilterChip({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-accent-soft py-0.5 pr-1 pl-2.5 text-xs text-ink">
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove filter"
        className="rounded-full px-1.5 py-0.5 text-ink-2 hover:bg-surface"
      >
        ✕
      </button>
    </span>
  );
}
