import { flushSync } from 'react-dom';

export const motionPreference = '(prefers-reduced-motion: reduce)';
const running = new Set<Animation>();
const reducedMedia = matchMedia(motionPreference);
let motionTokens: CSSStyleDeclaration | undefined;
let view: ViewTransition | undefined;

export function allowsMotion() {
  return document.documentElement.dataset.motion !== 'reduce' && !reducedMedia.matches;
}

export function stopMotion() {
  view?.skipTransition();
  for (const animation of running) animation.cancel();
}

export function play(element: Element | null | undefined, frames: Keyframe[], pace: 'quick' | 'standard' | 'slow' | 'layout' = 'standard', curve = 'out') {
  if (!element || !allowsMotion() || !element.animate) return;
  const tokens = motionTokens ??= getComputedStyle(document.documentElement);
  const duration = Number.parseFloat(tokens.getPropertyValue(`--motion-${pace}`));
  const easing = tokens.getPropertyValue(`--motion-${curve}`).trim();
  const animation = element.animate(frames, { duration, easing });
  running.add(animation);
  void animation.finished.then(() => running.delete(animation), () => running.delete(animation));
  return animation;
}

export function transitionView(kind: 'route' | 'design', update: () => void) {
  // R4f (Marios: header animations "glitchy" on page changes): routes no longer use a View Transition.
  // The title morph ran at the same time as the page fade (.s-route), so headers were pulled two ways.
  // A page change is now one quiet opacity fade (motion.css); the dock pill slides on its own.
  if (kind === 'route' || !allowsMotion() || !document.startViewTransition) {
    update();
    return;
  }
  // Leaving a route or changing a setting again must stay responsive during a previous capture.
  view?.skipTransition();
  const root = document.documentElement;
  root.dataset.motionView = kind;
  let waiting = true;
  const transition = document.startViewTransition(() => {
    waiting = false;
    flushSync(update);
  });
  const deadline = window.setTimeout(() => {
    if (waiting) transition.skipTransition();
  }, 48);
  view = transition;
  // The browser rejects ready when a capture is skipped or superseded. The update still runs.
  void transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    window.clearTimeout(deadline);
    if (view !== transition) return;
    view = undefined;
    delete root.dataset.motionView;
  }).catch(() => {});
}

const inView = (rect: DOMRect) => rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;

const layoutAnimations = new WeakMap<HTMLElement, Animation[]>();

export function captureLayout(nodes: Iterable<HTMLElement>, surfaceSelector?: string) {
  if (!allowsMotion()) return null;
  const before = new Map<HTMLElement, { rect: DOMRect; surface: HTMLElement | null }>();
  for (const node of nodes) {
    const surface = surfaceSelector ? node.querySelector<HTMLElement>(surfaceSelector) : null;
    const rect = (surface ?? node).getBoundingClientRect();
    if (inView(rect)) before.set(node, { rect, surface });
  }
  return before;
}

export function cancelLayout(nodes: Iterable<HTMLElement>) {
  for (const node of nodes) {
    layoutAnimations.get(node)?.forEach((animation) => animation.cancel());
    layoutAnimations.delete(node);
  }
}

export function settleLayout(before: ReturnType<typeof captureLayout>) {
  if (!before || !allowsMotion()) return;
  const nodes = [...before.keys()].filter((node) => node.isConnected);
  cancelLayout(nodes);
  const after = nodes.map((node) => (before.get(node)!.surface ?? node).getBoundingClientRect());
  nodes.forEach((node, index) => {
    const { rect: previous, surface } = before.get(node)!;
    const rect = after[index];
    if (!inView(rect) || !rect.width) return;
    const x = previous.x - rect.x;
    const y = previous.y - rect.y;
    const animations: Animation[] = [];
    if (Math.abs(x) > 1 || Math.abs(y) > 1) {
      const animation = play(node, [{ transform: `translate3d(${x}px, ${y}px, 0)` }, { transform: 'none' }], 'layout');
      if (animation) animations.push(animation);
    }
    if (surface && (previous.width !== rect.width || previous.height !== rect.height)) {
      // The surface settles in size while the content uses its final layout.
      const animation = play(surface, [
        { transform: `scale(${previous.width / rect.width}, ${previous.height / rect.height})` },
        { transform: 'none' },
      ], 'layout');
      if (animation) animations.push(animation);
    }
    if (!animations.length) return;
    layoutAnimations.set(node, animations);
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (layoutAnimations.get(node) === animations) layoutAnimations.delete(node);
    });
  });
}

type SizeReader = () => (() => void) | undefined;
const sizeReaders = new Set<SizeReader>();
const pendingReaders = new Set<SizeReader>();
let measurementPauses = 0;
let measurementFrame = 0;

function scheduleMeasurements() {
  if (measurementPauses || measurementFrame || !pendingReaders.size) return;
  measurementFrame = requestAnimationFrame(() => {
    measurementFrame = 0;
    const commits = [...pendingReaders].map((read) => read());
    pendingReaders.clear();
    commits.forEach((commit) => commit?.());
  });
}

/** Hold observed dimensions through the gesture and sample settled sizes in one frame. */
export function pauseLayoutMeasurements() {
  measurementPauses++;
  cancelAnimationFrame(measurementFrame);
  measurementFrame = 0;
  return () => {
    if (--measurementPauses) return;
    sizeReaders.forEach((read) => pendingReaders.add(read));
    scheduleMeasurements();
  };
}

export function observeLayoutSize(element: HTMLElement, commit: (width: number, height: number) => void) {
  let lastWidth = -1;
  let lastHeight = -1;
  const read = () => {
    const { clientWidth: width, clientHeight: height } = element;
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    return () => commit(width, height);
  };
  const request = () => {
    pendingReaders.add(read);
    scheduleMeasurements();
  };
  sizeReaders.add(read);
  if (measurementPauses) request();
  else read()?.();
  const observer = new ResizeObserver(request);
  observer.observe(element);
  return () => {
    observer.disconnect();
    sizeReaders.delete(read);
    pendingReaders.delete(read);
    if (pendingReaders.size) return;
    cancelAnimationFrame(measurementFrame);
    measurementFrame = 0;
  };
}

export function animateExit(node: HTMLElement | null | undefined, style: 'row' | 'toast') {
  if (!node || !allowsMotion()) return;
  const { x, y, width, height } = node.getBoundingClientRect();
  if (y < 0 || y >= innerHeight || !height) return;
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.classList.add('s-motion-exit');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.removeAttribute('data-row-key');
  ghost.removeAttribute('data-alert-id');
  Object.assign(ghost.style, { top: `${y}px`, left: `${x}px`, width: `${width}px`, height: `${height}px` });
  document.body.append(ghost);
  const animation = play(ghost, [
    { opacity: .86, transform: 'none' },
    { opacity: 0, transform: style === 'row' ? 'scaleY(.15)' : 'translateY(8px)' },
  ], 'quick');
  if (animation) void animation.finished.then(() => ghost.remove(), () => ghost.remove());
  else ghost.remove();
}

export function pulseOutcome(chip: Element | null | undefined) {
  play(chip, [{ transform: 'scale(1)' }, { transform: 'scale(1.06)', offset: .4 }, { transform: 'scale(1)' }], 'slow', 'settle');
}
