import { bounds, contains, isImage, selectedImages, type NodeData, type Rect } from '../canvas/data';
import type { Size } from './plan';

/** One layer of a composite, in canvas coordinates: an image fitted in its card, or a card or group drawn as on the canvas. */
export type CompositeLayer =
  | { kind: 'image'; id: string; file: string; x: number; y: number; width: number; height: number; /** Whether its card's frame and name are drawn under it. */ framed: boolean }
  | { kind: 'card'; id: string };
/** A picture of selected cards as they appear on the canvas. Draw layers in order, mapping canvas coordinates by `scale` from `origin`. */
export interface Composite { width: number; height: number; scale: number; origin: { x: number; y: number }; layers: CompositeLayer[] }

/** How drawn cards are laid out, in canvas coordinates: where each reaches, labels included, and the box inside each image card's frame. */
export interface CompositeLayout { extents?: ReadonlyMap<string, Rect>; media?: ReadonlyMap<string, Rect> }

/** What Copy as one image draws: the selected images, and with cards on, the selected cards and groups and everything inside the groups. */
export interface CompositeContents {
  images: NodeData[]; cards: NodeData[]; groups: NodeData[];
  /** Ids of the canvas's cards in file order, which is drawing order. */
  order: string[];
}

/** Cards are text, so with no sharper image they are drawn at twice canvas size, as on a high-density screen. */
const cardScale = 2;

export function compositeContents(nodes: NodeData[], selected: ReadonlySet<string>, cards: boolean): CompositeContents {
  const selectedGroups = nodes.filter(node => node.type === 'group' && selected.has(node.id));
  const order = nodes.map(node => node.id);
  if (!cards) return { images: selectedImages(nodes, selected), cards: [], groups: selectedGroups, order };
  const inside = (node: NodeData): boolean => selected.has(node.id) || selectedGroups.some(group => group !== node && contains(group, node));
  const chosen = nodes.filter(inside);
  return { images: chosen.filter(isImage), cards: chosen.filter(node => node.type !== 'group' && !isImage(node)), groups: chosen.filter(node => node.type === 'group'), order };
}

/**
 * The chosen cards in one picture, as they appear on the canvas: groups behind everything else, then cards in drawing order,
 * each image fitted and centered in its card, or in the box inside its frame when cards are drawn. The frame takes in every drawn
 * card and group, using `layout.extents` where they reach beyond their bounds, as labels do. The resolution matches the sharpest image,
 * capped so the longest side is at most `limit`. Throws when nothing is chosen.
 */
export function planComposite(contents: CompositeContents, sizes: ReadonlyMap<string, Size>, limit: number, layout: CompositeLayout = {}): Composite {
  const extents = layout.extents ?? new Map<string, Rect>(), media = layout.media ?? new Map<string, Rect>();
  const { images, cards, groups, order } = contents;
  if (!images.length && !cards.length && !groups.length) throw new Error('Select images, cards or a group.');
  // Groups only frame the picture unless they are drawn.
  const drawnGroups = groups.filter(group => extents.has(group.id));
  let sharpest = cards.length || drawnGroups.length ? cardScale : 0;
  const imageLayers = new Map(images.map(node => {
    const natural = sizes.get(node.file!);
    if (!natural) throw new Error('Could not read image dimensions: ' + node.file);
    const box = media.get(node.id) ?? node;
    const fit = Math.min(box.width / natural.width, box.height / natural.height);
    sharpest = Math.max(sharpest, 1 / fit);
    const width = natural.width * fit, height = natural.height * fit;
    return [node.id, { kind: 'image' as const, id: node.id, file: node.file!, framed: extents.has(node.id), x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }];
  }));
  const frame = bounds([...images, ...cards, ...groups].map(node => extents.get(node.id) ?? node));
  // Canvas draws groups behind other cards, and later cards on top.
  const position = new Map(order.map((id, index) => [id, index]));
  const byOrder = (a: NodeData, b: NodeData): number => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0);
  const ordered = [...drawnGroups.sort(byOrder), ...[...images, ...cards].sort(byOrder)];
  const scale = Math.min(sharpest, limit / Math.max(frame.width, frame.height));
  return {
    width: Math.max(1, Math.round(frame.width * scale)),
    height: Math.max(1, Math.round(frame.height * scale)),
    scale, origin: { x: frame.x, y: frame.y },
    layers: ordered.map(node => imageLayers.get(node.id) ?? { kind: 'card', id: node.id }),
  };
}
