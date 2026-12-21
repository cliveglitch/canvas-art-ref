import { Platform, TFile, type App } from 'obsidian';
import { cardArt, type CardArt, type CardArtOptions } from './card-art';
import type { NodeData } from './data';
import type { Composite } from '../layout/composite';

/** Everything copying needs from the browser: the clipboard, and drawing PNGs. */
export interface ImageOutput {
  /** Whether this device can put images on the clipboard at all. */
  canWrite(): boolean;
  /** Put a PNG on the system clipboard. Called as soon as the copy starts, so the PNG may still be drawing. */
  write(png: Promise<Blob>): Promise<void>;
  /** An image file as PNG. */
  png(file: TFile): Promise<Blob>;
  /** Lay out cards and groups as the canvas styles them; `source` is the canvas path that text cards' links resolve from. */
  cards(nodes: NodeData[], source: string, options: CardArtOptions): Promise<CardArt>;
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
  // The clipboard of the window the copy started in, which is the focused one, popouts included.
  const clipboard = (): { win: Window & { ClipboardItem: typeof ClipboardItem }; write?: Clipboard['write'] } => {
    const win = activeWindow as Window & { ClipboardItem: typeof ClipboardItem };
    return { win, write: typeof win.ClipboardItem === 'function' && typeof win.navigator.clipboard?.write === 'function' ? win.navigator.clipboard.write.bind(win.navigator.clipboard) : undefined };
  };
  return {
    canWrite: () => !!clipboard().write,
    async write(png) {
      // Handled where it is awaited below; this keeps an early refusal from leaving the drawing's failure unhandled.
      png.catch(() => {});
      const { win, write } = clipboard();
      if (!write) throw new Error('This device cannot copy images.');
      try {
        // Safari only allows a write that starts during the click, so it gets the PNG as a promise. Elsewhere the PNG is
        // finished first: a write left waiting on a slow drawing can hold the system clipboard.
        await write([new win.ClipboardItem({ 'image/png': Platform.isSafari ? png : await png })]);
      } catch (error) {
        // The browser only writes from the focused window.
        // Errors from a popout window are not this window's Error, so check the name alone.
        if ((error as { name?: unknown } | null)?.name === 'NotAllowedError') throw new Error('Keep Obsidian in front until copying finishes, then try again.');
        throw error;
      }
    },
    // Other apps reliably accept only PNG from the clipboard, so other formats are redrawn as PNG.
    async png(image) {
      const blob = await read(image);
      if (blob.type === 'image/png') return blob;
      const source = await decode(blob, image.path);
      try {
        const canvas = drawing(activeWindow, source.width, source.height);
        try {
          canvas.context.drawImage(source.image, 0, 0);
          return await canvas.export();
        } finally { canvas.release(); }
      } finally { source.release(); }
    },
    cards: (nodes, source, options) => cardArt(app, activeDocument, nodes, source, options),
    async draw(composite, cards) {
      const { scale, origin } = composite;
      // In the window the cards were laid out in, so the canvas finds the same loaded fonts, even if focus moved since.
      const canvas = drawing(cards?.window ?? activeWindow, composite.width, composite.height);
      let next: Promise<Blob> | undefined;
      try {
        const { context } = canvas;
        context.setTransform(scale, 0, 0, scale, -origin.x * scale, -origin.y * scale);
        // One image is decoded at a time, while the next one's file is read.
        const images = composite.layers.filter(layer => layer.kind === 'image');
        const bytes = (index: number): Promise<Blob> | undefined => {
          const layer = images[index];
          const pending = layer && read(file(layer.file));
          pending?.catch(() => {});
          return pending;
        };
        let index = 0;
        next = bytes(0);
        for (const layer of composite.layers) {
          if (layer.kind === 'card') { cards?.paint(context, layer.id); continue; }
          if (layer.framed) cards?.paint(context, layer.id);
          const blob = await next!;
          next = bytes(++index);
          // Shrunk at decode when drawn smaller than its natural size, so only a drawn-size bitmap is kept while drawing; never enlarged there.
          const drawn = { width: Math.max(1, Math.round(layer.width * scale)), height: Math.max(1, Math.round(layer.height * scale)) };
          const shrink = drawn.width < layer.natural.width && drawn.height < layer.natural.height ? drawn : undefined;
          const source = await decode(blob, layer.file, shrink);
          try { context.drawImage(source.image, layer.x, layer.y, layer.width, layer.height); }
          finally { source.release(); }
        }
        return await canvas.export();
      } finally {
        canvas.release();
        // A failed copy still waits for the file it was reading ahead, so the next copy does not overlap it.
        await next?.catch(() => {});
      }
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
function drawing(win: Window, width: number, height: number): { context: CanvasRenderingContext2D; export(): Promise<Blob>; release(): void } {
  // Obsidian gives every window its own createEl; the typings only declare the main window's.
  const make = (win as Window & { createEl?: typeof createEl }).createEl ?? createEl;
  const canvas = make('canvas');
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
