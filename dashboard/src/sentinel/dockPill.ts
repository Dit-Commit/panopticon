/** Position of the sliding active pill: the active link's box relative to the nav's box. Null when there is no active link. */
export function pillGeometry(link: { left: number; width: number } | null | undefined, nav: { left: number }) {
  if (!link || link.width <= 0) return null;
  return { x: Math.round((link.left - nav.left) * 10) / 10, w: Math.round(link.width * 10) / 10 };
}
