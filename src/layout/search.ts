import type { Rect } from '../canvas/data';

/** Repeatable random numbers from 0 up to 1, so the same images always get the same layout. */
export function seeded(): () => number {
  let seed = 1;
  return () => (seed = seed * 48271 % 2147483647) / 2147483647;
}

/** Whether a search keeps a layout: always when it is no worse, and less and less often otherwise as `heat` falls. */
export const keeps = (score: number, current: number, heat: number, random: () => number): boolean => score <= current || random() < Math.exp((current - score) / heat);

/** The viewport's shape as a usable width divided by height. */
export const viewportShape = (aspect = 1): number => Number.isFinite(aspect) && aspect > 0 ? Math.max(.2, Math.min(5, aspect)) : 1;

export const overlaps = (a: Rect, b: Rect, gap: number): boolean =>
  a.x < b.x + b.width + gap && a.x + a.width + gap > b.x && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;

/** Move a rectangle right or down, past each obstacle in turn, until it overlaps none. */
export function slide(rect: Rect, obstacles: Rect[], gap: number, axis: 'x' | 'y'): Rect {
  const result = { ...rect };
  for (;;) {
    const hit = obstacles.find(other => overlaps(result, other, gap));
    if (!hit) return result;
    result[axis] = axis === 'x' ? hit.x + hit.width + gap : hit.y + hit.height + gap;
  }
}
