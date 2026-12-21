import { bounds, selectedImages, type NodeData, type Rect } from '../canvas/data';
import type { Size } from './plan';

/** One image drawn into a composite, in output pixels. */
export interface CompositeDraw extends Rect { file: string }
/** A picture of selected images as they appear on the canvas, drawn in order. */
export interface Composite { width: number; height: number; draws: CompositeDraw[] }

/**
 * The selected images in one picture, as they appear on the canvas: in drawing order, each fitted and centered in its card,
 * framed by the selected images and groups. The resolution matches the sharpest image, capped so the longest side is at most `limit`.
 * Other cards are left out. Throws when no image is selected.
 */
export function planComposite(nodes: NodeData[], selected: ReadonlySet<string>, sizes: ReadonlyMap<string, Size>, limit: number): Composite {
  const chosen = new Set(selectedImages(nodes, selected).map(node => node.id));
  // Canvas draws later cards on top, so file order is drawing order.
  const images = nodes.filter(node => chosen.has(node.id));
  if (!images.length) throw new Error('Select images or a group containing images.');
  const groups = nodes.filter(node => node.type === 'group' && selected.has(node.id));
  const frame = bounds([...images, ...groups]);
  const fitted = images.map(node => {
    const natural = sizes.get(node.file!);
    if (!natural) throw new Error('Could not read image dimensions: ' + node.file);
    const fit = Math.min(node.width / natural.width, node.height / natural.height);
    const width = natural.width * fit, height = natural.height * fit;
    return { file: node.file!, x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2, width, height, density: 1 / fit };
  });
  const longest = Math.max(frame.width, frame.height);
  const scale = Math.min(fitted.reduce((sharpest, image) => Math.max(sharpest, image.density), 0), limit / longest);
  return {
    width: Math.max(1, Math.round(frame.width * scale)),
    height: Math.max(1, Math.round(frame.height * scale)),
    draws: fitted.map(({ file, x, y, width, height }) => ({ file, x: (x - frame.x) * scale, y: (y - frame.y) * scale, width: width * scale, height: height * scale })),
  };
}
