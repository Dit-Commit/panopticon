import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { media, root } = vi.hoisted(() => {
  const media = { matches: false };
  const root = { dataset: {} as DOMStringMap };
  vi.stubGlobal('matchMedia', () => media);
  return { media, root };
});

import { cancelLayout, captureLayout, observeLayoutSize, pauseLayoutMeasurements, settleLayout, stopMotion } from '../src/sentinel/motion';

let frames: Map<number, FrameRequestCallback>;
let observers: Set<() => void>;
const fireObserver = () => observers.forEach((observe) => observe());
function nextFrame() {
  const pending = [...frames.values()];
  frames.clear();
  pending.forEach((callback) => callback(0));
}

beforeEach(() => {
  media.matches = false;
  delete root.dataset.motion;
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('innerHeight', 720);
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => name === '--motion-layout' ? '200ms' : 'cubic-bezier(.2,.65,.3,1)' }));
  let next = 0;
  frames = new Map();
  observers = new Set();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private request: () => void) {}
    observe() { observers.add(this.request); }
    disconnect() { observers.delete(this.request); }
  });
});

afterEach(() => {
  stopMotion();
  vi.unstubAllGlobals();
});

function measured(width: number, height: number) {
  const element = { clientWidth: width, clientHeight: height };
  const commit = vi.fn();
  const disconnect = observeLayoutSize(element as HTMLElement, commit);
  return { element, commit, disconnect };
}

describe('shared card and plot measurement', () => {
  it('pauses both observers and discards an already queued measurement', () => {
    const card = measured(480, 210);
    const plot = measured(430, 160);
    card.element.clientWidth = 500;
    fireObserver();
    const resume = pauseLayoutMeasurements();
    plot.element.clientWidth = 450;
    fireObserver();
    nextFrame();
    expect(card.commit).toHaveBeenCalledExactlyOnceWith(480, 210);
    expect(plot.commit).toHaveBeenCalledExactlyOnceWith(430, 160);
    resume();
    card.disconnect();
    plot.disconnect();
  });

  it('coalesces all observed sizes into one final update after release', () => {
    const card = measured(480, 210);
    const plot = measured(430, 160);
    const resume = pauseLayoutMeasurements();
    for (let width = 500; width <= 650; width += 50) {
      card.element.clientWidth = width;
      plot.element.clientWidth = width - 50;
      fireObserver();
    }
    resume();
    expect(frames.size).toBe(1);
    nextFrame();
    fireObserver();
    nextFrame();
    expect(card.commit.mock.calls).toEqual([[480, 210], [650, 210]]);
    expect(plot.commit.mock.calls).toEqual([[430, 160], [600, 160]]);
    card.disconnect();
    plot.disconnect();
  });

  it('drops a measurement queued for an unmounted card', () => {
    const card = measured(480, 210);
    const resume = pauseLayoutMeasurements();
    card.element.clientWidth = 650;
    fireObserver();
    card.disconnect();
    resume();
    nextFrame();
    expect(card.commit).toHaveBeenCalledExactlyOnceWith(480, 210);
  });

  it('reads all observed dimensions before committing any changes', () => {
    const card = measured(480, 210);
    const plot = measured(430, 160);
    card.commit.mockImplementation(() => { plot.element.clientWidth = 510; });
    card.element.clientWidth = 550;
    plot.element.clientWidth = 500;
    fireObserver();
    nextFrame();
    expect(plot.commit).toHaveBeenLastCalledWith(500, 160);
    card.disconnect();
    plot.disconnect();
  });
});

function animated(x: number, w = 100) {
  const rect = { x, y: 20, top: 20, bottom: 120, width: w, height: 100 };
  const done = Promise.withResolvers<void>();
  const cancel = vi.fn(() => done.reject(new Error('cancelled')));
  const animate = vi.fn(() => ({ finished: done.promise, cancel }));
  const element = { getBoundingClientRect: () => ({ ...rect }), animate, isConnected: true, querySelector: vi.fn() };
  return { rect, cancel, animate, element, node: element as unknown as HTMLElement };
}

describe('shared widget FLIP', () => {
  it('moves siblings and scales the resized surface with the same timing', () => {
    const card = animated(0);
    const sibling = animated(112);
    const surface = animated(0);
    card.element.querySelector.mockReturnValue(surface.node);
    const before = captureLayout([card.node, sibling.node], '.surface');
    surface.rect.width = 200;
    sibling.rect.x = 212;
    settleLayout(before);
    const timing = { duration: 200, easing: 'cubic-bezier(.2,.65,.3,1)' };
    expect(sibling.animate).toHaveBeenCalledExactlyOnceWith([{ transform: 'translate3d(-100px, 0px, 0)' }, { transform: 'none' }], timing);
    expect(surface.animate).toHaveBeenCalledExactlyOnceWith([{ transform: 'scale(0.5, 1)' }, { transform: 'none' }], timing);
    expect(card.animate).not.toHaveBeenCalled();
  });

  it('cancels a running layout animation when a new gesture starts', () => {
    const card = animated(0);
    const before = captureLayout([card.node]);
    card.rect.x = 110;
    settleLayout(before);
    cancelLayout([card.node]);
    expect(card.cancel).toHaveBeenCalledOnce();
  });

  it('registers running layout animations for app-wide reduced motion', () => {
    const card = animated(0);
    const before = captureLayout([card.node]);
    card.rect.x = 110;
    settleLayout(before);
    stopMotion();
    expect(card.cancel).toHaveBeenCalledOnce();
  });

  it('skips a new layout animation with the app preference', () => {
    const card = animated(0);
    const before = captureLayout([card.node]);
    card.rect.x = 110;
    root.dataset.motion = 'reduce';
    settleLayout(before);
    expect(card.animate).not.toHaveBeenCalled();
  });

  it('skips a new layout animation with the system preference', () => {
    const card = animated(0);
    media.matches = true;
    expect(captureLayout([card.node])).toBeNull();
  });
});
