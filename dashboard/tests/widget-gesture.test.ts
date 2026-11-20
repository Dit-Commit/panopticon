import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureGesture } from '../src/sentinel/widgets/gesture';

class Owner extends EventTarget {
  captured?: number;
  setPointerCapture(id: number) { this.captured = id; }
  hasPointerCapture(id: number) { return this.captured === id; }
  releasePointerCapture() { this.captured = undefined; }
}

const pointer = (type: string, x = 0, y = 0, pointerId = 3) =>
  Object.assign(new Event(type), { pointerId, clientX: x, clientY: y });

let owner: Owner;
let keyboard: EventTarget;
let frames: Map<number, FrameRequestCallback>;
const paint = vi.fn();
const finish = vi.fn();
let dispose: () => void;

beforeEach(() => {
  owner = new Owner();
  keyboard = new EventTarget();
  frames = new Map();
  let next = 0;
  vi.stubGlobal('window', keyboard);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
  paint.mockClear();
  finish.mockClear();
  dispose = captureGesture(owner as unknown as HTMLElement, 3, paint, finish);
});

afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
});

describe('a captured widget gesture', () => {
  it('captures a single pointer on the grid', () => {
    expect(owner.captured).toBe(3);
  });

  it('paints only the newest pointer sample in one frame', () => {
    for (let i = 0; i < 60; i++) owner.dispatchEvent(pointer('pointermove', i, i * 2));
    expect(frames.size).toBe(1);
    for (const frame of frames.values()) frame(0);
    expect(paint).toHaveBeenCalledExactlyOnceWith({ x: 59, y: 118 });
  });

  it('ignores moves and releases from other pointers', () => {
    owner.dispatchEvent(pointer('pointermove', 120, 120, 4));
    owner.dispatchEvent(pointer('pointerup', 120, 120, 4));
    expect(frames.size).toBe(0);
    expect(finish).not.toHaveBeenCalled();
    expect(owner.captured).toBe(3);
  });

  it('finishes once at the release coordinates even with a pending frame', () => {
    owner.dispatchEvent(pointer('pointermove', 5, 15));
    owner.dispatchEvent(pointer('pointerup', 25, 35));
    owner.dispatchEvent(pointer('lostpointercapture'));
    expect(finish).toHaveBeenCalledExactlyOnceWith({ x: 25, y: 35 });
    expect(frames.size).toBe(0);
    expect(owner.captured).toBeUndefined();
  });

  it('cancels on pointercancel without passing commit coordinates', () => {
    owner.dispatchEvent(pointer('pointercancel', 25, 35));
    expect(finish).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(owner.captured).toBeUndefined();
  });

  it('cancels when the grid loses pointer capture', () => {
    owner.releasePointerCapture();
    owner.dispatchEvent(pointer('lostpointercapture'));
    expect(finish).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('cancels and consumes Escape while it owns the pointer', () => {
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
    keyboard.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(finish).toHaveBeenCalledExactlyOnceWith();
    expect(owner.captured).toBeUndefined();
  });

  it('disposes on external cleanup without a release or a stale frame', () => {
    owner.dispatchEvent(pointer('pointermove', 5, 15));
    dispose();
    owner.dispatchEvent(pointer('pointerup', 25, 35));
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
    keyboard.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(finish).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(owner.captured).toBeUndefined();
  });
});
