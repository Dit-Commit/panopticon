import { useEffect, useRef, useState } from 'react';
import { startLife } from '../lib/lifeRunner';

/**
 * Full-screen Game of Life behind the sign-in card (VISUAL.md, moment 1). Decorative: hidden
 * from assistive tech. Polls the public GET /api/health (no auth) and, while the server answers,
 * sends a glider now and then and shows a small "Server online" dot.
 */
export function LifeBackground() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [online, setOnline] = useState(false);
  const gliderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const accent = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#7aa2f2';
    const life = startLife(canvas, accent);
    gliderRef.current = life.glider;
    return () => {
      gliderRef.current = null;
      life.stop();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const ctl = new AbortController();
    const poll = async () => {
      try {
        const r = await fetch('/api/health', { signal: ctl.signal, cache: 'no-store' });
        if (!alive) return;
        setOnline(r.ok);
        if (r.ok && !document.hidden) gliderRef.current?.();
      } catch {
        if (alive) setOnline(false);
      }
    };
    void poll();
    const id = setInterval(poll, 10_000);
    return () => {
      alive = false;
      ctl.abort();
      clearInterval(id);
    };
  }, []);

  return (
    <>
      <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" />
      {online && (
        <p className="absolute bottom-3 left-4 flex items-center gap-1.5 text-xs text-ink-3">
          <span aria-hidden className="size-1.5 rounded-full bg-ok" />
          Server online
        </p>
      )}
    </>
  );
}
