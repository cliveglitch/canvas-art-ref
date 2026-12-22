import { bounds, type NodeData, type Rect } from '../canvas/data';
import { keeps, overlaps, seeded, slide, viewportShape } from './search';

/** Images joined in pairs, side by side or stacked, until one block remains. Sizing it leaves nothing but the spacing between images. */
type Tree = number | { stacked: boolean; first: Tree; second: Tree };

/** Roughly how many steps the search may take, whatever the number of images: under a second. */
const searchWork = 1.6e7;
/** Larger selections are divided into parts of at most this many images, each arranged on its own. */
const partSize = 60;

/**
 * Arrange and resize images into one solid block without holes, near the viewport's shape. Images keep their proportions and,
 * as nearly as a solid block allows, their sizes relative to each other; together they cover the same area as before.
 */
export function mosaic(images: NodeData[], gap: number, obstacles: Rect[] = [], aspect = 1): Map<string, Rect> {
  // Repeating the action must not let sizes drift, so a solid block stays as it is.
  if (solid(images, gap, obstacles)) return new Map(images.map(({ id, x, y, width, height }) => [id, { x, y, width, height }]));
  const sorted = [...images].sort((a, b) => b.width * b.height - a.width * a.height || a.id.localeCompare(b.id));
  const random = seeded(), tries = Math.round(searchWork / images.length);
  const build = (items: number[], shape: number): Tree => items.length <= partSize
    ? arrangePart(items, sorted, gap, shape, tries, random)
    : divide(items, sorted, shape, build);
  const rects = size(build(sorted.map((_, index) => index), viewportShape(aspect)), sorted, gap);
  const origin = bounds(images), block = { ...bounds(rects), x: origin.x, y: origin.y };
  const [right, down] = [slide(block, obstacles, gap, 'x'), slide(block, obstacles, gap, 'y')];
  const at = right.x - origin.x < down.y - origin.y ? right : down;
  return new Map(sorted.map((image, index) => [image.id, { ...rects[index]!, x: at.x + rects[index]!.x, y: at.y + rects[index]!.y }]));
}

/** Whether images already form a block with only the spacing between them, give or take Canvas's pixel rounding. */
function solid(images: NodeData[], gap: number, obstacles: Rect[]): boolean {
  const box = bounds(images), tolerance = gap - 2;
  const covered = images.reduce((sum, image) => sum + (image.width + gap) * (image.height + gap), 0);
  return Math.abs(covered / ((box.width + gap) * (box.height + gap)) - 1) < .01
    && !images.some((image, index) => obstacles.some(other => overlaps(image, other, tolerance)) || images.some((other, second) => second > index && overlaps(image, other, tolerance)));
}

/** Split a region of the given shape across its longer side into two of about equal image area. */
function divide(items: number[], images: NodeData[], shape: number, build: (items: number[], shape: number) => Tree): Tree {
  const area = (index: number): number => images[index]!.width * images[index]!.height;
  const total = items.reduce((sum, item) => sum + area(item), 0);
  let split = 1, covered = area(items[0]!);
  while (split < items.length - 1 && covered + area(items[split]!) / 2 < total / 2) covered += area(items[split++]!);
  const share = covered / total, stacked = shape < 1;
  return {
    stacked,
    first: build(items.slice(0, split), stacked ? shape / share : shape * share),
    second: build(items.slice(split), stacked ? shape / (1 - share) : shape * (1 - share)),
  };
}

/** Search for the pairing that changes relative sizes least while keeping the block near `shape`. */
function arrangePart(items: number[], images: NodeData[], gap: number, shape: number, tries: number, random: () => number): Tree {
  const count = items.length;
  if (count === 1) return items[0]!;
  // Nodes below `count` are images, the rest are pairs. Flat arrays keep each try fast.
  const nodes = 2 * count - 1;
  const first = new Int32Array(nodes).fill(-1), second = new Int32Array(nodes).fill(-1), parent = new Int32Array(nodes).fill(-1), stacked = new Uint8Array(nodes);
  // At height h, a node is slope * h + offset wide; the offsets come from the spacing inside it.
  const slope = new Float64Array(nodes), offset = new Float64Array(nodes), heights = new Float64Array(nodes);
  const visits = new Int32Array(nodes), pending = new Int32Array(nodes);
  const wanted = items.map(item => Math.log(images[item]!.width * images[item]!.height));
  items.forEach((item, index) => { slope[index] = images[item]!.width / images[item]!.height; });
  const area = items.reduce((sum, item) => sum + (images[item]!.width + gap) * (images[item]!.height + gap), 0);

  let root = -1, next = count;
  const load = (tree: Tree, above: number): number => {
    const node = typeof tree === 'number' ? tree : next++;
    parent[node] = above;
    if (typeof tree !== 'number') { stacked[node] = tree.stacked ? 1 : 0; first[node] = load(tree.first, node); second[node] = load(tree.second, node); }
    return node;
  };
  const local = items.map(item => images[item]!);
  const start = (part: number[], partShape: number): Tree => part.length === 1 ? part[0]! : divide(part, local, partShape, start);
  root = load(start(items.map((_, index) => index), shape), -1);

  /** The variance of the change in each image's area, on a log scale, plus how far the block is from `shape`. */
  const score = (): number => {
    let visited = 0, waiting = 1;
    pending[0] = root;
    while (waiting) {
      const node = pending[--waiting]!;
      visits[visited++] = node;
      if (node >= count) { pending[waiting++] = first[node]!; pending[waiting++] = second[node]!; }
    }
    for (let index = visited - 1; index >= 0; index--) {
      const node = visits[index]!;
      if (node < count) continue;
      const a = first[node]!, b = second[node]!;
      if (stacked[node]) {
        slope[node] = 1 / (1 / slope[a]! + 1 / slope[b]!);
        offset[node] = slope[node] * (offset[a]! / slope[a]! + offset[b]! / slope[b]! - gap);
      } else { slope[node] = slope[a]! + slope[b]!; offset[node] = offset[a]! + offset[b]! + gap; }
    }
    const height = Math.sqrt(area / slope[root]!), width = slope[root]! * height + offset[root]!;
    if (width <= 0) return Infinity;
    heights[root] = height;
    let sum = 0, squares = 0;
    for (let index = 0; index < visited; index++) {
      const node = visits[index]!;
      if (heights[node]! <= 0) return Infinity;
      if (node < count) {
        const change = Math.log(heights[node]! * heights[node]! * slope[node]!) - wanted[node]!;
        sum += change; squares += change * change;
        continue;
      }
      const a = first[node]!, b = second[node]!;
      if (stacked[node]) {
        const across = slope[node]! * heights[node]! + offset[node]!;
        heights[a] = (across - offset[a]!) / slope[a]!; heights[b] = (across - offset[b]!) / slope[b]!;
      } else heights[a] = heights[b] = heights[node]!;
    }
    return squares / count - (sum / count) ** 2 + .3 * Math.log(width / height / shape) ** 2;
  };

  const replace = (above: number, old: number, node: number): void => {
    if (above < 0) root = node; else if (first[above] === old) first[above] = node; else second[above] = node;
    parent[node] = above;
  };
  const swap = (a: number, b: number): void => {
    const [aboveA, aboveB] = [parent[a]!, parent[b]!];
    if (aboveA === aboveB) return;
    replace(aboveA, a, b); replace(aboveB, b, a);
  };
  const inside = (outer: number, node: number): boolean => {
    for (; node >= 0; node = parent[node]!) if (node === outer) return true;
    return false;
  };
  const pick = (limit: number): number => Math.floor(random() * limit);

  /** Make one random change and return how to undo it, or nothing when it would change nothing. */
  const change = (): (() => void) | undefined => {
    const move = random();
    if (move < .2) {
      const node = count + pick(count - 1);
      stacked[node] = 1 - stacked[node]!;
      return () => { stacked[node] = 1 - stacked[node]!; };
    }
    if (move < .6) {
      const limit = move < .5 ? count : nodes, a = pick(limit), b = pick(limit);
      if (inside(a, b) || inside(b, a)) return;
      swap(a, b);
      return () => swap(a, b);
    }
    // Take a node out of its pair, and pair it with another one.
    const node = pick(random() < .8 ? count : nodes), pair = parent[node]!, other = pick(nodes);
    if (pair < 0 || other === pair || inside(node, other)) return;
    const leading = first[pair] === node, sibling = leading ? second[pair]! : first[pair]!, direction = stacked[pair]!;
    if (other === sibling) return;
    replace(parent[pair]!, pair, sibling);
    replace(parent[other]!, other, pair);
    const before = random() < .5;
    first[pair] = before ? node : other; second[pair] = before ? other : node;
    parent[other] = pair; stacked[pair] = random() < .5 ? 1 : 0;
    return () => {
      replace(parent[pair]!, pair, other);
      replace(parent[sibling]!, sibling, pair);
      first[pair] = leading ? node : sibling; second[pair] = leading ? sibling : node;
      parent[sibling] = pair; stacked[pair] = direction;
    };
  };

  const save = (node: number): Tree => node < count ? items[node]! : { stacked: !!stacked[node], first: save(first[node]!), second: save(second[node]!) };
  let current = score(), lowest = current, best = save(root);
  for (let index = 0; index < tries; index++) {
    const undo = change();
    if (!undo) continue;
    const value = score();
    if (!keeps(value, current, .01 * (1 - index / tries) ** 2, random)) { undo(); continue; }
    current = value;
    if (value < lowest - 1e-6) { lowest = value; best = save(root); }
  }
  return best;
}

/** Every image's bounds in the block, from its top left corner, at the scale where images cover as much area as before. */
function size(tree: Tree, images: NodeData[], gap: number): Rect[] {
  interface Block { slope: number; offset: number; place(x: number, y: number, height: number): void }
  const rects = new Array<Rect>(images.length);
  const measure = (part: Tree): Block => {
    if (typeof part === 'number') {
      const slope = images[part]!.width / images[part]!.height;
      return { slope, offset: 0, place: (x, y, height) => { rects[part] = { x, y, width: slope * height, height }; } };
    }
    const a = measure(part.first), b = measure(part.second);
    if (!part.stacked) return {
      slope: a.slope + b.slope, offset: a.offset + b.offset + gap,
      place: (x, y, height) => { a.place(x, y, height); b.place(x + a.slope * height + a.offset + gap, y, height); },
    };
    const slope = 1 / (1 / a.slope + 1 / b.slope), offset = slope * (a.offset / a.slope + b.offset / b.slope - gap);
    return {
      slope, offset,
      place: (x, y, height) => {
        const width = slope * height + offset, upper = (width - a.offset) / a.slope;
        a.place(x, y, upper); b.place(x, y + upper + gap, (width - b.offset) / b.slope);
      },
    };
  };
  const block = measure(tree), wanted = images.reduce((sum, image) => sum + image.width * image.height, 0);
  let height = Math.sqrt(wanted / block.slope), grown = false;
  for (let round = 0; round < 60; round++) {
    block.place(0, 0, height);
    // Wide spacing around tiny images can leave no room for some of them, so the block grows until all fit.
    if (rects.some(rect => rect.height <= 0)) { height *= 1.5; grown = true; continue; }
    if (grown) break;
    const scale = Math.sqrt(wanted / rects.reduce((sum, rect) => sum + rect.width * rect.height, 0));
    if (Math.abs(scale - 1) < 1e-9) break;
    height *= scale;
  }
  return rects;
}
