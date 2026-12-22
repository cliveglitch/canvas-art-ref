import { bounds, slide, type NodeData, type Rect } from '../canvas/data';
import { keeps, seeded, viewportShape } from './search';

const epsilon = 1e-6;
/** How much a collage's shape counts next to its area: at 1 only the size shown in the viewport matters, at 0 only the area. */
const shapeWeight = .25, rowsShapeWeight = .5;
/** How many comparisons a search may make, whatever the number of images and other cards: a fraction of a second. */
const searchSteps = 2.5e7;
/** What placing an image costs besides comparisons, in the same unit. */
const placementSteps = 25;

/** An empty area, by its edges. The empty areas of a layout overlap, each being as large as it can. */
interface Space { left: number; top: number; right: number; bottom: number }
interface Size { width: number; height: number }
interface Attempt { order: number[]; width: number; empty: Space[]; rects: Rect[]; score: number }

const holds = (outer: Space, inner: Space): boolean => outer.left <= inner.left + epsilon && outer.top <= inner.top + epsilon && outer.right >= inner.right - epsilon && outer.bottom >= inner.bottom - epsilon;

/** Lower is better: the collage's area, and how far its shape is from the viewport's, on a log scale. */
const rate = ({ width, height }: Size, target: number, weight = shapeWeight): number => Math.log(width * height) + weight * Math.abs(Math.log(width / height / target));

/** Places images one by one into the empty areas of a region around other cards. The spacing after each image is part of its size. */
export class Packer {
  /** Comparisons made so far. */
  steps = 0;
  /** The empty areas around other cards that could hold an image. */
  readonly open: Space[];
  private readonly smallest: Size;

  constructor(private readonly images: Size[], private readonly region: Space, obstacles: Rect[], gap: number) {
    this.smallest = {
      width: images.reduce((width, image) => Math.min(width, image.width), Infinity),
      height: images.reduce((height, image) => Math.min(height, image.height), Infinity),
    };
    this.open = obstacles
      .map(({ x, y, width, height }) => ({ left: x, top: y, right: x + width + gap, bottom: y + height + gap }))
      .filter(taken => taken.right > region.left && taken.left < region.right && taken.bottom > region.top && taken.top < region.bottom)
      .sort((a, b) => a.top - b.top || a.left - b.left)
      .reduce((spaces, taken) => this.fill(spaces, taken), [region]);
  }

  /** The empty areas within `width` of the region's left edge. */
  within(width: number): Space[] {
    const edge = this.region.left + width;
    return this.distinct([], this.open.map(space => space.right > edge ? { ...space, right: edge } : space));
  }

  /** Put each image where its bottom ends up highest, which also fills holes left earlier. Returns nothing when the region is too small. */
  place(order: number[], empty: Space[]): Rect[] | undefined {
    const rects = new Array<Rect>(this.images.length);
    let spaces = empty;
    for (const index of order) {
      const { width, height } = this.images[index]!;
      let best: Space | undefined, lowest = Infinity;
      for (const space of spaces) {
        if (space.right - space.left < width - epsilon || space.bottom - space.top < height - epsilon) continue;
        const bottom = space.top + height;
        if (bottom < lowest - epsilon || (bottom <= lowest + epsilon && space.left < best!.left)) { best = space; lowest = bottom; }
      }
      if (!best) return;
      this.steps += spaces.length + placementSteps;
      rects[index] = { x: best.left, y: best.top, width, height };
      spaces = this.fill(spaces, { left: best.left, top: best.top, right: best.left + width, bottom: best.top + height });
    }
    return rects;
  }

  /** The empty areas left once `taken` is filled. */
  private fill(spaces: Space[], taken: Space): Space[] {
    // Only an untouched area that borders `taken` can hold what is cut off around it.
    const untouched: Space[] = [], bordering: Space[] = [], cut: Space[] = [];
    for (const space of spaces) {
      const { left, top, right, bottom } = space;
      if (left >= taken.right - epsilon || right <= taken.left + epsilon || top >= taken.bottom - epsilon || bottom <= taken.top + epsilon) {
        untouched.push(space);
        if (left <= taken.right + epsilon && right >= taken.left - epsilon && top <= taken.bottom + epsilon && bottom >= taken.top - epsilon) bordering.push(space);
        continue;
      }
      if (taken.left > left + epsilon) cut.push({ left, top, right: taken.left, bottom });
      if (taken.right < right - epsilon) cut.push({ left: taken.right, top, right, bottom });
      if (taken.top > top + epsilon) cut.push({ left, top, right, bottom: taken.top });
      if (taken.bottom < bottom - epsilon) cut.push({ left, top: taken.bottom, right, bottom });
    }
    this.steps += spaces.length;
    return [...untouched, ...this.distinct(bordering, cut)];
  }

  /** The added areas that could hold an image and are not inside another one. Of two equal areas, the first is kept. */
  private distinct(kept: Space[], added: Space[]): Space[] {
    const useful = added.filter(space => space.right - space.left >= this.smallest.width - epsilon && space.bottom - space.top >= this.smallest.height - epsilon);
    this.steps += useful.length * (kept.length + useful.length);
    return useful.filter((space, index) => !kept.some(other => holds(other, space))
      && !useful.some((other, second) => second !== index && holds(other, space) && (second < index || !holds(space, other))));
  }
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
  // Rows always fit, so they are the answer when nothing better does. A collage twice their height is never worth reaching for,
  // which leaves out other cards further away.
  const rows = orderedPack([...sorted].sort((a, b) => b.height - a.height), gap, obstacles, aspect), rowBox = bounds([...rows.values()]);
  const candidates = [...widths(sizes, target, 14, .035)], limit = 1.1 * Math.max(...candidates);
  const packer = new Packer(sizes, {
    left: origin.x, top: origin.y, right: origin.x + limit, bottom: origin.y + 2 * (rowBox.y + rowBox.height - origin.y + gap),
  }, obstacles, gap);
  const attempt = (order: number[], width: number, empty: Space[]): Attempt | undefined => {
    const rects = packer.place(order, empty);
    if (!rects) return;
    const box = bounds(rects);
    return { order, width, empty, rects, score: rate({ ...box, width: box.width - gap, height: box.height - gap }, target) };
  };

  const indexes = sizes.map((_, index) => index);
  const orders = [
    (a: Rect, b: Rect) => b.height - a.height || b.width - a.width,
    (a: Rect, b: Rect) => b.width - a.width || b.height - a.height,
    (a: Rect, b: Rect) => b.width * b.height - a.width * a.height,
    (a: Rect, b: Rect) => Math.max(b.width, b.height) - Math.max(a.width, a.height),
  ].map(compare => [...indexes].sort((a, b) => compare(sizes[a]!, sizes[b]!) || a - b));
  const attempts: Attempt[] = [];
  // Widths nearest the viewport's shape come first, since a very large selection only has time for a few.
  for (const width of candidates) {
    if (packer.steps > searchSteps / 2) break;
    const empty = packer.within(width);
    for (const order of orders) {
      const made = attempt(order, width, empty);
      if (made) attempts.push(made);
    }
  }
  attempts.sort((a, b) => a.score - b.score);

  let best = attempts[0];
  if (!best) return rows;
  const random = seeded(), pick = (): number => Math.floor(random() * count);
  const minimum = widest(sizes), rounds = 6;
  // A few images have few arrangements, so they need far fewer tries than the steps allow.
  const tries = count < 2 ? 0 : 100 * count * count, share = Math.max(0, searchSteps - packer.steps) / rounds;
  for (let round = 0; round < rounds; round++) {
    let current = attempts[Math.min(round * 2, attempts.length - 1)]!;
    const from = packer.steps;
    for (let index = 0; index < tries && packer.steps - from < share; index++) {
      const progress = Math.max(index / tries, (packer.steps - from) / share);
      const order = [...current.order], move = random();
      const width = move < .15 ? Math.min(limit, Math.max(minimum, current.width * Math.exp((random() - .5) * .1))) : current.width;
      if (move > .08) {
        const a = pick(), b = pick();
        if (a === b && width === current.width) continue;
        if (random() < .5) [order[a], order[b]] = [order[b]!, order[a]!];
        else order.splice(b, 0, order.splice(a, 1)[0]!);
      }
      const next = attempt(order, width, width === current.width ? current.empty : packer.within(width));
      if (!next || !keeps(next.score, current.score, .0005 * (1 - progress) ** 2, random)) continue;
      current = next;
      if (next.score < best.score - 1e-9) best = next;
    }
  }
  if (rate(rowBox, target) < best.score) return rows;
  const { rects } = best;
  return new Map(sorted.map((image, index) => [image.id, { x: rects[index]!.x, y: rects[index]!.y, width: image.width, height: image.height }]));
}

/** Lay images out in rows in the given order, with the row length that packs tightest for the viewport's shape. */
export function orderedPack(images: NodeData[], gap: number, obstacles: Rect[] = [], aspect = 1): Map<string, Rect> {
  const origin = bounds(images), target = viewportShape(aspect);
  const below = obstacles.filter(rect => rect.y + rect.height + gap > origin.y).sort((a, b) => a.y - b.y);
  const rows = (width: number): Rect[] => {
    let x = origin.x, y = origin.y, bottom = origin.y;
    return images.map(image => {
      if (x > origin.x && x + image.width + gap > origin.x + width + epsilon) { x = origin.x; y = bottom + gap; }
      const rect = slide({ x, y, width: image.width, height: image.height }, below, gap, 'y');
      x = rect.x + rect.width + gap; y = rect.y; bottom = Math.max(bottom, rect.y + rect.height);
      return rect;
    });
  };
  let best: Rect[] = [], lowest = Infinity;
  for (const width of widths(images.map(image => ({ ...image, width: image.width + gap, height: image.height + gap })), target, 40, .025)) {
    const rects = rows(width), score = rate(bounds(rects), target, rowsShapeWeight);
    if (score < lowest - 1e-9) { best = rects; lowest = score; }
  }
  return new Map(images.map((image, index) => [image.id, best[index]!]));
}

const widest = (sizes: Size[]): number => sizes.reduce((width, size) => Math.max(width, size.width), 0);

/** Collage widths to try, `reach` either way from the one that would give the target shape without any waste, nearest first. */
function widths(sizes: Size[], target: number, reach: number, spread: number): Set<number> {
  const minimum = widest(sizes), ideal = Math.sqrt(sizes.reduce((sum, size) => sum + size.width * size.height, 0) * target);
  const result = new Set<number>([Math.max(minimum, ideal)]);
  for (let step = 1; step <= reach; step++) for (const side of [-1, 1]) result.add(Math.max(minimum, ideal * Math.exp(side * step * spread)));
  return result;
}
