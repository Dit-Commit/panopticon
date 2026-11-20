export type Point = { x: number; y: number };

/** A captured pointer has one owner, one pending frame, and one finish path. */
export function captureGesture(
  owner: HTMLElement,
  pointerId: number,
  paint: (point: Point) => void,
  finish: (release?: Point) => void,
) {
  let frame = 0;
  let point: Point;
  let disposed = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    owner.removeEventListener('pointermove', move);
    owner.removeEventListener('pointerup', end);
    owner.removeEventListener('pointercancel', end);
    owner.removeEventListener('lostpointercapture', end);
    window.removeEventListener('keydown', escape, { capture: true });
    if (owner.hasPointerCapture(pointerId)) owner.releasePointerCapture(pointerId);
  }

  function move(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    point = { x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint(point);
    });
  }

  function end(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    dispose();
    finish(event.type === 'pointerup' ? { x: event.clientX, y: event.clientY } : undefined);
  }

  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dispose();
    finish();
  }

  owner.setPointerCapture(pointerId);
  owner.addEventListener('pointermove', move, { passive: true });
  owner.addEventListener('pointerup', end);
  owner.addEventListener('pointercancel', end);
  owner.addEventListener('lostpointercapture', end);
  window.addEventListener('keydown', escape, { capture: true });
  return dispose;
}
