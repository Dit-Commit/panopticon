import { useEffect, useRef, useState } from 'react';
import { btn } from './Controls';

/** Copies `text`; says so for a moment. Falls back to selecting the text where the clipboard API is off (plain http). */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  return (
    <button type="button" className={btn} onClick={copy} aria-label={`Copy ${what}`}>
      {state === 'copied' ? 'Copied ✓' : state === 'failed' ? 'Select and copy' : 'Copy'}
      <span className="sr-only" aria-live="polite">{state === 'copied' ? `${what} copied` : ''}</span>
    </button>
  );
}

/** A value to type or paste, in a box that selects it whole on click, with a Copy button. */
export function Value({ text, what }: { text: string; what: string }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <code
        className="min-w-0 rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-xs [overflow-wrap:anywhere] text-ink select-all"
        aria-label={what}
      >
        {text}
      </code>
      <CopyButton text={text} what={what} />
    </span>
  );
}
