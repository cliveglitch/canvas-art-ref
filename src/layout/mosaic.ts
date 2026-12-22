import { bounds, overlaps, slide, type NodeData, type Rect } from '../canvas/data';
import { keeps, seeded, viewportShape } from './search';

/** Images joined in pairs, side by side or stacked, until one block remains. Sizing it leaves nothing but the spacing between images. */
type Tree = number | { stacked: boolean; first: Tree; second: Tree };

/** Roughly how many images a search may size, over all its tries: about half a second. */
const searchWork = 8e6;
/** Larger selections are divided into parts of at most this many images, each arranged on its own. */
const partSize = 60;
/** How much the block's shape counts next to keeping images' relative sizes. */
const shapeWeight = .04;

/**
 * Arrange and resize images into one solid block without holes, near the viewport's shape. Images keep their proportions and,
 * as nearly as a solid block allows, their sizes relative to each other; together they cover the same area as before.
 */
export function mosaic(images: NodeData[], gap: number, obstacles: Rect[] = [], aspect = 1): Map<string, Rect> {
  // Repeating the action must not let sizes drift, so a solid block stays as it is.
  if (solid(images, gap, obstacles)) return new Map(images.map(({ id, x, y, width, height }) => [id, { x, y, width, height }]));
  const sorted = [...images].sort((a, b) => b.width * b.height - a.width * a.height || a.id.localeCompare(b.id));
  const box = bounds(images);
  const across = [...obstacles].sort((a, b) => a.x - b.x), down = [...obstacles].sort((a, b) => a.y - b.y);
  let best: { moved: number; x: number; y: number; rects: Rect[] } | undefined;
  // When other cards are in the way, the selection's current shape is likelier to fit where it is.
  for (const shape of [viewportShape(aspect), viewportShape(box.width / box.height)]) {
    const rects = arrange(sorted, gap, shape), block = { ...bounds(rects), x: box.x, y: box.y };
    for (const at of [slide(block, across, gap, 'x'), slide(block, down, gap, 'y')]) {
      const moved = at.x - box.x + at.y - box.y;
      if (!best || moved < best.moved) best = { moved, x: at.x, y: at.y, rects };
    }
    if (!best!.moved) break;
  }
  const { x, y, rects } = best!;
  return new Map(sorted.map((image, index) => [image.id, { ...rects[index]!, x: x + rects[index]!.x, y: y + rects[index]!.y }]));
}

/** Whether images already form a block with only the spacing between them, give or take Canvas's rounding to whole pixels. */
function solid(images: NodeData[], gap: number, obstacles: Rect[]): boolean {
  const box = bounds(images);
  let covered = 0, edges = 0;
  for (const { width, height } of images) { covered += (width + gap) * (height + gap); edges += width + height + 2 * gap; }
  // Rounding moves each edge by up to half a pixel, so the error grows with their length rather than with the area.
  if (Math.abs((box.width + gap) * (box.height + gap) - covered) >= edges / 2) return false;
  return !images.some((image, index) => obstacles.some(other => overlaps(image, other, Math.max(0, gap - 2)))
    || images.some((other, second) => second > index && overlaps(image, other, gap - 2)));
}

/** Every image's bounds in a solid block near `shape`, from its top left corner. */
function arrange(images: NodeData[], gap: number, shape: number): Rect[] {
  const random = seeded(), tries = Math.round(searchWork / images.length);
  const build = (items: number[], shape: number): Tree => {
    if (items.length > partSize) return divide(items, images, shape, build);
    const block = new Block(items.map(index => images[index]!), gap, shape);
    // A few images have few arrangements, so they need far fewer tries.
    return block.search(Math.min(tries, 1e4 * items.length ** 2), random, items);
  };
  return new Block(images, gap, shape, build(images.map((_, index) => index), shape)).rects();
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

/** The fields of each node in `Block.links`. */
const parent = 0, first = 1, second = 2, stacked = 3, fields = 4;

/**
 * A tree of paired images that can be sized, and searched for a better pairing. Nodes below `count` are images, the rest are pairs.
 * Flat arrays keep each try fast.
 */
class Block {
  private readonly count: number;
  private readonly nodes: number;
  /** `fields` numbers for each node, then the root. */
  private readonly links: Int32Array;
  /** The slot and earlier value of each link written since the last kept change. */
  private readonly journal: number[] = [];
  /** A node of height h is slope * h + offset wide; the offsets come from the spacing inside it. */
  private readonly slope: Float64Array;
  private readonly offset: Float64Array;
  /** In a block of height h, a node is share * h + shift high. */
  private readonly share: Float64Array;
  private readonly shift: Float64Array;
  /** Nodes with every pair before its members. */
  private readonly visits: Int32Array;
  private readonly wanted: Float64Array;
  private readonly area: number;

  constructor(private readonly images: NodeData[], private readonly gap: number, private readonly shape: number, tree?: Tree) {
    this.count = images.length;
    this.nodes = 2 * this.count - 1;
    this.links = new Int32Array(this.nodes * fields + 1);
    [this.slope, this.offset, this.share, this.shift] = [0, 0, 0, 0].map(() => new Float64Array(this.nodes)) as [Float64Array, Float64Array, Float64Array, Float64Array];
    this.visits = new Int32Array(this.nodes);
    this.wanted = Float64Array.from(images, image => Math.log(image.height));
    this.area = images.reduce((sum, image) => sum + image.width * image.height, 0);
    images.forEach((image, index) => { this.slope[index] = image.width / image.height; });
    let next = this.count;
    const load = (part: Tree, above: number): number => {
      const node = typeof part === 'number' ? part : next++;
      this.links[node * fields + parent] = above;
      if (typeof part !== 'number') {
        this.links[node * fields + stacked] = part.stacked ? 1 : 0;
        this.links[node * fields + first] = load(part.first, node);
        this.links[node * fields + second] = load(part.second, node);
      }
      return node;
    };
    const halve = (items: number[], shape: number): Tree => items.length === 1 ? items[0]! : divide(items, images, shape, halve);
    this.links[this.nodes * fields] = load(tree ?? halve(images.map((_, index) => index), shape), -1);
  }

  /** Every image's bounds from the block's top left corner. */
  rects(): Rect[] {
    let height = this.measure();
    // Wide spacing around tiny images can leave no room for some of them at the wanted area, so the block grows until all fit.
    for (let index = 0; index < this.count; index++) height = Math.max(height, (1 - this.shift[index]!) / this.share[index]!);
    const { links, slope, offset, share, shift, gap } = this;
    const rects = new Array<Rect>(this.count);
    const place = (node: number, x: number, y: number): void => {
      const own = share[node]! * height + shift[node]!;
      if (node < this.count) { rects[node] = { x, y, width: slope[node]! * own, height: own }; return; }
      const a = links[node * fields + first]!, b = links[node * fields + second]!, leading = share[a]! * height + shift[a]!;
      place(a, x, y);
      if (links[node * fields + stacked]) place(b, x, y + leading + gap);
      else place(b, x + slope[a]! * leading + offset[a]! + gap, y);
    };
    place(this.root, 0, 0);
    return rects;
  }

  /** Look for the pairing that changes relative sizes least while staying near the shape. `names` are the numbers to give images in the result. */
  search(tries: number, random: () => number, names: number[]): Tree {
    const save = (node: number): Tree => node < this.count ? names[node]! : {
      stacked: !!this.links[node * fields + stacked],
      first: save(this.links[node * fields + first]!), second: save(this.links[node * fields + second]!),
    };
    let best = save(this.root);
    if (this.count === 1) return best;
    let current = this.score(), lowest = current;
    for (let index = 0; index < tries; index++) {
      this.journal.length = 0;
      this.change(random);
      if (!this.journal.length) continue;
      const score = this.score();
      if (!keeps(score, current, .075 / this.count * (1 - index / tries) ** 2, random)) { this.undo(); continue; }
      current = score;
      if (score < lowest - 1e-6) { lowest = score; best = save(this.root); }
    }
    return best;
  }

  private get root(): number { return this.links[this.nodes * fields]!; }

  /** Work out every node's slope, offset, share and shift, and return the block's height at which images cover the wanted area. */
  private measure(): number {
    const { count, links, visits, slope, offset, share, shift, gap } = this;
    visits[0] = this.root;
    for (let index = 0, known = 1; index < known; index++) {
      const node = visits[index]!;
      if (node < count) continue;
      visits[known++] = links[node * fields + first]!;
      visits[known++] = links[node * fields + second]!;
    }
    for (let index = this.nodes - 1; index >= 0; index--) {
      const node = visits[index]!;
      if (node < count) continue;
      const a = links[node * fields + first]!, b = links[node * fields + second]!;
      const slopeA = slope[a]!, slopeB = slope[b]!, sum = slopeA + slopeB;
      if (links[node * fields + stacked]) {
        slope[node] = slopeA * slopeB / sum;
        offset[node] = (offset[a]! * slopeB + offset[b]! * slopeA - gap * slopeA * slopeB) / sum;
      } else {
        slope[node] = sum;
        offset[node] = offset[a]! + offset[b]! + gap;
      }
    }
    share[this.root] = 1; shift[this.root] = 0;
    // The images' total area at block height h is square * h² + 2 * half * h + rest.
    let square = 0, half = 0, rest = 0;
    for (let index = 0; index < this.nodes; index++) {
      const node = visits[index]!, ownShare = share[node]!, ownShift = shift[node]!, ownSlope = slope[node]!;
      if (node < count) {
        square += ownSlope * ownShare * ownShare; half += ownSlope * ownShare * ownShift; rest += ownSlope * ownShift * ownShift;
        continue;
      }
      const a = links[node * fields + first]!, b = links[node * fields + second]!;
      if (links[node * fields + stacked]) {
        const across = ownSlope * ownShare, shifted = ownSlope * ownShift + offset[node]!;
        share[a] = across / slope[a]!; shift[a] = (shifted - offset[a]!) / slope[a]!;
        share[b] = across / slope[b]!; shift[b] = (shifted - offset[b]!) / slope[b]!;
      } else {
        share[a] = share[b] = ownShare;
        shift[a] = shift[b] = ownShift;
      }
    }
    return (Math.sqrt(Math.max(0, half * half - square * (rest - this.area))) - half) / square;
  }

  /** Lower is better: how much images' sizes change, and how far the block is from its shape, both squared on a log scale. */
  private score(): number {
    const height = this.measure();
    let squares = 0;
    for (let index = 0; index < this.count; index++) {
      // An image without room counts as a tiny one, which steers the search away without stopping it.
      const change = Math.log(Math.max(1e-3, this.share[index]! * height + this.shift[index]!)) - this.wanted[index]!;
      squares += change * change;
    }
    const width = Math.max(1e-3, this.slope[this.root]! * height + this.offset[this.root]!);
    return squares / this.count + shapeWeight * Math.log(width / Math.max(1e-3, height) / this.shape) ** 2;
  }

  /** Make one random change to the pairing, or none when the chosen nodes don't allow it. */
  private change(random: () => number): void {
    const { count, nodes, links } = this;
    const pick = (limit: number): number => Math.floor(random() * limit);
    const move = random();
    if (move < .2) {
      const slot = (count + pick(count - 1)) * fields + stacked;
      this.write(slot, 1 - links[slot]!);
    } else if (move < .6) {
      // Swap two images, or now and then two whole blocks.
      const limit = move < .5 ? count : nodes, a = pick(limit), b = pick(limit);
      const aboveA = links[a * fields + parent]!, aboveB = links[b * fields + parent]!;
      if (aboveA === aboveB || this.inside(a, b) || this.inside(b, a)) return;
      this.replace(aboveA, a, b);
      this.replace(aboveB, b, a);
    } else {
      // Take a node out of its pair, and pair it with another one.
      const node = pick(random() < .8 ? count : nodes), pair = links[node * fields + parent]!, other = pick(nodes);
      if (pair < 0 || other === pair || this.inside(node, other)) return;
      const leading = links[pair * fields + first] === node, sibling = links[pair * fields + (leading ? second : first)]!;
      if (other === sibling) return;
      this.replace(links[pair * fields + parent]!, pair, sibling);
      this.replace(links[other * fields + parent]!, other, pair);
      const before = random() < .5;
      this.write(pair * fields + first, before ? node : other);
      this.write(pair * fields + second, before ? other : node);
      this.write(pair * fields + stacked, random() < .5 ? 1 : 0);
      this.write(other * fields + parent, pair);
    }
  }

  /** Put `node` where `old` was, under `above`, or at the root when `above` is -1. */
  private replace(above: number, old: number, node: number): void {
    const slot = above < 0 ? this.nodes * fields : above * fields + (this.links[above * fields + first] === old ? first : second);
    this.write(slot, node);
    this.write(node * fields + parent, above);
  }

  private inside(outer: number, node: number): boolean {
    for (; node >= 0; node = this.links[node * fields + parent]!) if (node === outer) return true;
    return false;
  }

  private write(slot: number, value: number): void {
    this.journal.push(slot, this.links[slot]!);
    this.links[slot] = value;
  }

  private undo(): void {
    while (this.journal.length) {
      const value = this.journal.pop()!;
      this.links[this.journal.pop()!] = value;
    }
  }
}
