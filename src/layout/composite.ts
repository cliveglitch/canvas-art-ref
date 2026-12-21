import { bounds, contains, isImage, selectedImages, type NodeData, type Rect } from '../canvas/data';
import type { Size } from './plan';

/** One layer of a composite, in canvas coordinates: an image fitted in its card, or a card or group drawn as on the canvas. */
export type CompositeLayer =
  | { kind: 'image'; id: string; file: string; x: number; y: number; width: number; height: number; natural: Size; /** Whether its card's frame and name are drawn under it. */ framed: boolean }
  | { kind: 'card'; id: string };
/** A picture of selected cards as they appear on the canvas. Draw layers in order, mapping canvas coordinates by `scale` from `origin`. */
export interface Composite { width: number; height: number; scale: number; origin: { x: number; y: number }; layers: CompositeLayer[] }

/** How drawn cards are laid out, in canvas coordinates: where each reaches, labels included, and the box inside each image card's frame. */
export interface CompositeLayout { extents?: ReadonlyMap<string, Rect>; media?: ReadonlyMap<string, Rect> }

/** What Copy as one image draws: the selected images, and with cards drawn, the selected cards and groups and everything inside the groups. */
export interface CompositeContents {
  images: NodeData[]; cards: NodeData[]; groups: NodeData[];
  /** Ids of the chosen cards in file order, which is drawing order. */
  order: string[];
}

/** Drawn frames, names and text need at least twice canvas size to stay crisp, as on a high-density screen. */
const cardScale = 2;
/**
 * The most pixels a composite may have. 128 megapixels is half a gigabyte; a square at the largest size setting would need a full gigabyte.
 * iOS 17 refuses drawings above 16.7 megapixels, 4096 × 4096, so mobile keeps to that.
 */
export const pixelBudget = { desktop: 1 << 27, mobile: 1 << 24 } as const;

export function compositeContents(nodes: NodeData[], selected: ReadonlySet<string>, drawCards: boolean): CompositeContents {
  const selectedGroups = nodes.filter(node => node.type === 'group' && selected.has(node.id));
  const inside = (node: NodeData): boolean => selected.has(node.id) || selectedGroups.some(group => group !== node && contains(group, node));
  if (!drawCards) {
    const images = selectedImages(nodes, selected);
    const chosen = new Set([...images, ...selectedGroups].map(node => node.id));
    return { images, cards: [], groups: selectedGroups, order: nodes.filter(node => chosen.has(node.id)).map(node => node.id) };
  }
  // Filtering keeps file order.
  const chosen = nodes.filter(inside);
  return { images: chosen.filter(isImage), cards: chosen.filter(node => node.type !== 'group' && !isImage(node)), groups: chosen.filter(node => node.type === 'group'), order: chosen.map(node => node.id) };
}

/**
 * The chosen cards in one picture, as they appear on the canvas: groups behind everything else, then cards in drawing order,
 * each image fitted and centered in its card, or in the box inside its frame when cards are drawn. The frame takes in every drawn
 * card and group, using `layout.extents` where they reach beyond their bounds, as labels do. The resolution matches the sharpest image,
 * capped so the longest side is at most `limit` and the picture has at most `maxPixels`. `margin` adds transparent space
 * around the frame, in canvas pixels. Throws when nothing is chosen.
 */
export function planComposite(contents: CompositeContents, sizes: ReadonlyMap<string, Size>, limit: number, layout: CompositeLayout = {}, maxPixels: number = pixelBudget.desktop, margin = 0): Composite {
  const { images, cards, groups, order } = contents;
  const extents = layout.extents ?? new Map<string, Rect>(), media = layout.media ?? new Map<string, Rect>();
  // Groups only frame the picture unless they are drawn.
  const drawnGroups = groups.filter(group => extents.has(group.id));
  if (!images.length && !cards.length && !drawnGroups.length) throw new Error('Select images, cards or a group.');
  // Everything with extents is drawn with its frame or name.
  let sharpest = extents.size ? cardScale : 0;
  const imageLayers = new Map(images.map(node => {
    const natural = sizes.get(node.file!);
    if (!natural?.width || !natural.height) throw new Error('Could not read image dimensions: ' + node.file);
    const box = media.get(node.id) ?? node;
    const fit = Math.min(box.width / natural.width, box.height / natural.height);
    if (fit > 0) sharpest = Math.max(sharpest, 1 / fit);
    const width = natural.width * fit, height = natural.height * fit;
    return [node.id, { kind: 'image' as const, id: node.id, file: node.file!, natural, framed: extents.has(node.id), x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }];
  }));
  const content = bounds([...images, ...cards, ...groups].map(node => extents.get(node.id) ?? node));
  const frame = { x: content.x - margin, y: content.y - margin, width: content.width + 2 * margin, height: content.height + 2 * margin };
  // Checked before the margin, which would otherwise give an empty selection a size of its own.
  if (!(content.width > 0 && content.height > 0 && frame.width > 0 && frame.height > 0)) throw new Error('The selection has no size.');
  let scale = Math.min(sharpest || 1, limit / Math.max(frame.width, frame.height), Math.sqrt(maxPixels / (frame.width * frame.height)));
  const size = (by: number): [number, number] => [Math.max(1, Math.round(frame.width * by)), Math.max(1, Math.round(frame.height * by))];
  // Rounding up to whole pixels can tip a picture at the budget over it.
  while (size(scale)[0] * size(scale)[1] > maxPixels) scale *= 0.999;
  const [width, height] = size(scale);
  // Canvas draws groups behind other cards, and later cards on top.
  const drawn = new Set([...drawnGroups, ...images, ...cards].map(node => node.id));
  const isGroup = new Set(drawnGroups.map(node => node.id));
  const layerIds = [...order.filter(id => isGroup.has(id)), ...order.filter(id => drawn.has(id) && !isGroup.has(id))];
  return {
    width, height, scale, origin: { x: frame.x, y: frame.y },
    layers: layerIds.map(id => imageLayers.get(id) ?? { kind: 'card', id }),
  };
}
