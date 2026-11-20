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

export function play(element: Element | null | undefined, frames: Keyframe[], pace: 'quick' | 'standard' | 'slow' = 'standard', curve = 'out') {
  if (!element || !allowsMotion() || !element.animate) return;
  const tokens = motionTokens ??= getComputedStyle(document.documentElement);
  const duration = Number.parseFloat(tokens.getPropertyValue(`--motion-${pace}`));
  const easing = tokens.getPropertyValue(`--motion-${curve}`).trim();
  const animation = element.animate(frames, { duration, easing });
  running.add(animation);
  void animation.finished.then(() => running.delete(animation), () => running.delete(animation));
  return animation;
}

// Sample a damped spring once. WAAPI interpolates the result on the compositor.
const springOffsets = Array.from({ length: 13 }, (_, index) => {
  if (index === 12) return 0;
  const time = index / 12;
  return Math.exp(-7 * time) * (Math.cos(10 * time) + .7 * Math.sin(10 * time));
});

export function spring(node: Element, x: number, y: number, base = '') {
  return play(node, springOffsets.map((offset) => ({
    transform: `${base} translate3d(${x * offset}px,${y * offset}px,0)`,
  })), 'quick', 'even');
}

export function transitionView(kind: 'route' | 'design', update: () => void) {
  if (!allowsMotion() || !document.startViewTransition) {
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

const layoutAnimations = new WeakMap<HTMLElement, Animation>();

export function captureLayout(nodes: Iterable<HTMLElement>) {
  if (!allowsMotion()) return null;
  const before = new Map<HTMLElement, DOMRect>();
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (inView(rect)) before.set(node, rect);
  }
  return before;
}

export function settleLayout(before: ReturnType<typeof captureLayout>) {
  if (!before || !allowsMotion()) return;
  const nodes = [...before.keys()].filter((node) => node.isConnected);
  for (const node of nodes) layoutAnimations.get(node)?.cancel();
  const after = nodes.map((node) => node.getBoundingClientRect());
  nodes.forEach((node, index) => {
    const previous = before.get(node)!;
    const rect = after[index];
    if (!inView(rect)) return;
    const x = previous.x - rect.x;
    const y = previous.y - rect.y;
    if (Math.abs(x) > 1 || Math.abs(y) > 1) {
      const animation = spring(node, x, y);
      if (animation) layoutAnimations.set(node, animation);
    }
    if (previous.width !== rect.width || previous.height !== rect.height) {
      play(node.querySelector('.s-widget-content'), [{ opacity: .75, transform: 'scale(.99)' }, { opacity: 1, transform: 'none' }],
        'quick', 'settle');
    }
  });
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
