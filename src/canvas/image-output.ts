import { Platform, TFile, type App } from 'obsidian';
import { cardArt, type CardArt } from './card-art';
import type { NodeData } from './data';
import type { Composite } from '../layout/composite';

/** Everything copying needs from the browser: the clipboard, and drawing PNGs. */
export interface ImageOutput {
  /** Put a PNG on the system clipboard. Called as soon as the copy starts, so the PNG may still be drawing. */
  write(png: Promise<Blob>): Promise<void>;
  /** An image file as PNG. */
  png(file: TFile): Promise<Blob>;
  /** Lay out cards and groups as the canvas styles them; `source` is the canvas path that text cards' links resolve from. */
  cards(nodes: NodeData[], source: string): Promise<CardArt>;
  /** Draw a composite. */
  draw(composite: Composite, cards?: CardArt): Promise<Blob>;
}

/** The live output, through the browser Clipboard API and an off-screen canvas. */
export function liveOutput(app: App): ImageOutput {
  const read = async (file: TFile): Promise<Blob> => new Blob([await app.vault.readBinary(file)], { type: mimeType(file.extension) });
  const file = (path: string): TFile => {
    const found = app.vault.getAbstractFileByPath(path);
    if (!(found instanceof TFile)) throw new Error('The image is missing: ' + path);
    return found;
  };
  return {
    async write(png) {
      // Handled where it is awaited below; this keeps an early refusal from leaving the drawing's failure unhandled.
      png.catch(() => {});
      if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') throw new Error('This device cannot copy images.');
      // Safari only allows a write that starts during the click, so it gets the PNG as a promise. Elsewhere the PNG is
      // finished first: a write left waiting on a slow drawing can hold the system clipboard.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': Platform.isSafari ? png : await png })]);
    },
    // Other apps reliably accept only PNG from the clipboard, so other formats are redrawn as PNG.
    async png(image) {
      const blob = await read(image);
      if (blob.type === 'image/png') return blob;
      const source = await decode(blob, image.path);
      try {
        const canvas = drawing(source.width, source.height);
        try {
          canvas.context.drawImage(source.image, 0, 0);
          return await canvas.export();
        } finally { canvas.release(); }
      } finally { source.release(); }
    },
    cards: (nodes, source) => cardArt(app, activeDocument, nodes, source),
    async draw(composite, cards) {
      const { scale, origin } = composite;
      const canvas = drawing(composite.width, composite.height);
      try {
        const { context } = canvas;
        context.setTransform(scale, 0, 0, scale, -origin.x * scale, -origin.y * scale);
        // One image at a time, so only one is decoded at once, and each at the size it is drawn.
        for (const layer of composite.layers) {
          if (layer.kind === 'card') { cards?.paint(context, layer.id); continue; }
          if (layer.framed) cards?.paint(context, layer.id);
          const path = layer.file;
          const source = await decode(await read(file(path)), path, { width: layer.width * scale, height: layer.height * scale });
          try { context.drawImage(source.image, layer.x, layer.y, layer.width, layer.height); }
          finally { source.release(); }
        }
        return await canvas.export();
      } finally { canvas.release(); }
    },
  };
}

function mimeType(extension: string): string {
  const lower = extension.toLowerCase();
  return lower === 'svg' ? 'image/svg+xml' : lower === 'jpg' ? 'image/jpeg' : 'image/' + lower;
}

interface Decoded { image: CanvasImageSource; width: number; height: number; release(): void }

/**
 * A decoded image, and a way to free it. Raster images are decoded off the main thread, shrunk to `size` when given;
 * SVGs load through an image element, so they stay sharp at any size. Animated images give their first frame.
 */
async function decode(blob: Blob, path: string, size?: { width: number; height: number }): Promise<Decoded> {
  if (blob.type !== 'image/svg+xml') {
    const options: ImageBitmapOptions = size ? { resizeWidth: Math.max(1, Math.round(size.width)), resizeHeight: Math.max(1, Math.round(size.height)), resizeQuality: 'high' } : {};
    const bitmap = await createImageBitmap(blob, options).catch(() => { throw new Error('Could not load image: ' + path); });
    return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  // A blob URL keeps the drawing same-origin, so the canvas can be exported.
  const url = URL.createObjectURL(blob);
  const element = new Image();
  const release = (): void => { element.onload = element.onerror = null; element.src = ''; URL.revokeObjectURL(url); };
  try {
    await new Promise<void>((resolve, reject) => {
      element.onload = () => resolve();
      element.onerror = () => reject(new Error('Could not load image: ' + path));
      element.src = url;
    });
    if (!element.naturalWidth || !element.naturalHeight) throw new Error('Could not read image dimensions: ' + path);
    return { image: element, width: element.naturalWidth, height: element.naturalHeight, release };
  } catch (error) { release(); throw error; }
}

/** A transparent drawing surface that exports as PNG, and frees its pixels on release rather than at garbage collection. */
function drawing(width: number, height: number): { context: CanvasRenderingContext2D; export(): Promise<Blob>; release(): void } {
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const failed = (): Error => new Error('Could not create a ' + width + ' × ' + height + ' image.');
  const context = canvas.getContext('2d');
  if (!context) { canvas.width = canvas.height = 0; throw failed(); }
  context.imageSmoothingQuality = 'high';
  return {
    context,
    export: () => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(failed()), 'image/png')),
    release: () => { canvas.width = canvas.height = 0; },
  };
}
