import { bounds, type NodeData, type Rect } from '../canvas/data';
import { keeps, seeded, slide, viewportShape } from './search';

const epsilon = 1e-6;
/** How much a collage's shape counts next to its area: at 1 only the size shown in the viewport matters, at 0 only the area. */
const shapeWeight = .5;
/** Roughly how many steps the search may take, whatever the number of images: a few hundred milliseconds. */
const searchWork = 2e7;

/** An empty area, by its edges. The empty areas of a layout overlap, each being as large as it can. */
interface Space { left: number; top: number; right: number; bottom: number }
interface Attempt { order: number[]; width: number; rects: Rect[]; score: number }

const holds = (outer: Space, inner: Space): boolean => outer.left <= inner.left + epsilon && outer.top <= inner.top + epsilon && outer.right >= inner.right - epsilon && outer.bottom >= inner.bottom - epsilon;

/** The empty areas left once `taken` is filled. */
function fill(spaces: Space[], taken: Space): Space[] {
  const result: Space[] = [], cut: Space[] = [];
  for (const space of spaces) {
    if (space.left >= taken.right - epsilon || space.right <= taken.left + epsilon || space.top >= taken.bottom - epsilon || space.bottom <= taken.top + epsilon) { result.push(space); continue; }
    if (taken.left > space.left + epsilon) cut.push({ left: space.left, top: space.top, right: taken.left, bottom: space.bottom });
    if (taken.right < space.right - epsilon) cut.push({ left: taken.right, top: space.top, right: space.right, bottom: space.bottom });
    if (taken.top > space.top + epsilon) cut.push({ left: space.left, top: space.top, right: space.right, bottom: taken.top });
    if (taken.bottom < space.bottom - epsilon) cut.push({ left: space.left, top: taken.bottom, right: space.right, bottom: space.bottom });
  }
  // Drop areas inside another; of two equal areas, keep the first.
  const untouched = result.length;
  next: for (let i = 0; i < cut.length; i++) {
    const space = cut[i]!;
    for (let j = 0; j < untouched; j++) if (holds(result[j]!, space)) continue next;
    for (let j = 0; j < cut.length; j++) if (j !== i && holds(cut[j]!, space) && (j < i || !holds(space, cut[j]!))) continue next;
    result.push(space);
  }
  return result;
}

/** Place images one by one, each where its bottom ends up highest, filling holes left earlier. The spacing is part of each size. */
function place(images: Rect[], order: number[], empty: Space[]): Rect[] {
  const rects = new Array<Rect>(images.length);
  let spaces = empty;
  for (const index of order) {
    const { width, height } = images[index]!;
    let best: Space | undefined, lowest = Infinity;
    for (const space of spaces) {
      if (space.right - space.left < width - epsilon || space.bottom - space.top < height - epsilon) continue;
      const bottom = space.top + height;
      if (bottom < lowest - epsilon || (bottom <= lowest + epsilon && space.left < best!.left)) { best = space; lowest = bottom; }
    }
    if (!best) throw new Error('Could not fit the selected images.');
    rects[index] = { x: best.left, y: best.top, width, height };
    spaces = fill(spaces, { left: best.left, top: best.top, right: best.left + width, bottom: best.top + height });
  }
  return rects;
}

/** Lower is better: the collage's area, and how far its shape is from the viewport's, on a log scale. */
function score(rects: Rect[], gap: number, target: number): number {
  const box = bounds(rects), width = box.width - gap, height = box.height - gap;
  return Math.log(width * height) + shapeWeight * Math.abs(Math.log(width / height / target));
}

/**
 * Pack images at their current sizes into the smallest box, leaning towards the viewport's shape: no rotation or cropping.
 * Tries several orders and widths, then improves the most promising ones by reordering images. Always gives the same result for the same input.
 */
export function pack(images: NodeData[], gap: number, obstacles: Rect[] = [], aspect = 1): Map<string, Rect> {
  const origin = bounds(images), target = viewportShape(aspect), count = images.length;
  // Sorted by id first, so the order images were selected in makes no difference.
  const sorted = [...images].sort((a, b) => a.id.localeCompare(b.id));
  const sizes = sorted.map(image => ({ x: 0, y: 0, width: image.width + gap, height: image.height + gap }));
  const minimum = sizes.reduce((widest, size) => Math.max(widest, size.width), 0);
  const ideal = Math.sqrt(sizes.reduce((sum, size) => sum + size.width * size.height, 0) * target);
  const around = (width: number): Space[] => obstacles.reduce(
    (spaces, rect) => fill(spaces, { left: rect.x, top: rect.y, right: rect.x + rect.width + gap, bottom: rect.y + rect.height + gap }),
    [{ left: origin.x, top: origin.y, right: origin.x + width, bottom: Infinity }]);
  let empty: { width: number; spaces: Space[] } | undefined;
  const attempt = (order: number[], width: number): Attempt => {
    if (empty?.width !== width) empty = { width, spaces: around(width) };
    const rects = place(sizes, order, empty.spaces);
    return { order, width, rects, score: score(rects, gap, target) };
  };

  const indexes = sizes.map((_, index) => index);
  const orders = [
    (a: Rect, b: Rect) => b.height - a.height || b.width - a.width,
    (a: Rect, b: Rect) => b.width - a.width || b.height - a.height,
    (a: Rect, b: Rect) => b.width * b.height - a.width * a.height,
    (a: Rect, b: Rect) => Math.max(b.width, b.height) - Math.max(a.width, a.height),
  ].map(compare => [...indexes].sort((a, b) => compare(sizes[a]!, sizes[b]!) || a - b));
  // A very large selection packs tightly at any width, and each attempt takes longer.
  const reach = count > 400 ? 2 : 14;
  const attempts: Attempt[] = [];
  for (let step = -reach; step <= reach; step++) for (const order of orders) attempts.push(attempt(order, Math.max(minimum, ideal * Math.exp(step * .49 / reach))));
  attempts.sort((a, b) => a.score - b.score);

  let best = attempts[0]!;
  const random = seeded(), pick = (): number => Math.floor(random() * count);
  const rounds = 6, tries = count < 2 ? 0 : Math.floor(searchWork / ((count + around(ideal).length) * (count + 50)) / rounds);
  for (let round = 0; round < rounds; round++) {
    let current = attempts[round * 2]!;
    for (let index = 0; index < tries; index++) {
      const order = [...current.order], move = random();
      const width = move < .15 ? Math.max(minimum, current.width * Math.exp((random() - .5) * .1)) : current.width;
      if (move > .08) {
        const from = pick(), to = pick();
        if (random() < .5) [order[from], order[to]] = [order[to]!, order[from]!];
        else order.splice(to, 0, order.splice(from, 1)[0]!);
      }
      const next = attempt(order, width);
      if (!keeps(next.score, current.score, .0005 * (1 - index / tries) ** 2, random)) continue;
      current = next;
      if (next.score < best.score - 1e-9) best = next;
    }
  }
  return new Map(sorted.map((image, index) => [image.id, { x: best.rects[index]!.x, y: best.rects[index]!.y, width: image.width, height: image.height }]));
}

/** Lay images out in rows in the given order, with the row length that packs tightest for the viewport's shape. */
export function orderedPack(images: NodeData[], gap: number, obstacles: Rect[] = [], aspect = 1): Map<string, Rect> {
  const origin = bounds(images), target = viewportShape(aspect);
  const rows = (width: number): Rect[] => {
    let x = origin.x, y = origin.y, bottom = origin.y;
    return images.map(image => {
      if (x > origin.x && x + image.width > origin.x + width + epsilon) { x = origin.x; y = bottom + gap; }
      const rect = slide({ x, y, width: image.width, height: image.height }, obstacles, gap, 'y');
      x = rect.x + rect.width + gap; y = rect.y; bottom = Math.max(bottom, rect.y + rect.height);
      return rect;
    });
  };
  const minimum = images.reduce((widest, image) => Math.max(widest, image.width), 0);
  const ideal = Math.sqrt(images.reduce((sum, image) => sum + (image.width + gap) * (image.height + gap), 0) * target);
  let best: Rect[] = [], lowest = Infinity;
  for (let step = -40; step <= 40; step++) {
    const rects = rows(Math.max(minimum, ideal * Math.exp(step * .025)));
    const value = score(rects.map(rect => ({ ...rect, width: rect.width + gap, height: rect.height + gap })), gap, target);
    if (value < lowest - 1e-9) { best = rects; lowest = value; }
  }
  return new Map(images.map((image, index) => [image.id, best[index]!]));
}
