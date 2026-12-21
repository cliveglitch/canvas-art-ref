import { Notice, TFile, type App, type Command, type Menu } from 'obsidian';
import type { Board, CanvasAdapter } from './adapter';
import { clickedSelection, selectedImages, type NodeData } from './data';
import type { ImageSizes } from './image-sizes';
import { planComposite, type Composite } from '../layout/composite';
import type { PluginData } from '../plugin-data';

/** The system clipboard, as far as copying images goes. Every image goes on it as PNG. */
export interface ImageClipboard {
  file(file: TFile): Promise<void>;
  /** Draw a composite from its image files and copy it. */
  composite(composite: Composite): Promise<void>;
}

/** What Copy as one image acts on: the selected images, and the selected groups that frame them. */
interface CompositeTarget { nodes: NodeData[]; ids: ReadonlySet<string>; images: NodeData[] }

/**
 * Copy image puts the one selected image on the system clipboard; Copy as one image puts the selected images there
 * as one picture, as they appear on the canvas. Both are for pasting into other apps.
 * Canvas keeps Ctrl+C for copying cards; the commands can be given their own hotkeys.
 */
export class CopyImage {
  private enabled = true;
  constructor(private app: App, private canvas: CanvasAdapter, private data: PluginData, private sizes: ImageSizes, private clipboard: ImageClipboard = liveClipboard(app)) {}
  stop(): void { this.enabled = false; }

  /** The only selected image, or undefined when there is none or several. A right-clicked card outside the selection replaces it. */
  target(board: Board, clicked?: string): NodeData | undefined {
    const images = selectedImages(board.data().nodes, clickedSelection(board.selectedIds(), clicked));
    return images.length === 1 ? images[0] : undefined;
  }

  /** Several selected images, or a selected group with images in it; otherwise undefined. */
  compositeTarget(board: Board, clicked?: string): CompositeTarget | undefined {
    const nodes = board.data().nodes, ids = clickedSelection(board.selectedIds(), clicked);
    const images = selectedImages(nodes, ids);
    const group = nodes.some(node => node.type === 'group' && ids.has(node.id));
    return images.length > 1 || (images.length && group) ? { nodes, ids, images } : undefined;
  }

  /** Add Copy image and Copy as one image to a canvas context menu when they apply. */
  menu(menu: Menu, board: Board, clicked?: string): void {
    const node = this.target(board, clicked);
    if (node) menu.addItem(item => item.setTitle('Copy image').setIcon('copy').onClick(() => void this.copy(node)));
    const composite = this.compositeTarget(board, clicked);
    if (composite) menu.addItem(item => item.setTitle('Copy as one image').setIcon('images').onClick(() => void this.copyComposite(composite)));
  }

  /** Both are available on any active canvas, read-only ones included, when their selection applies. */
  commands(): Command[] {
    const command = <T>(id: string, name: string, target: (board: Board) => T | undefined, run: (value: T) => Promise<void>): Command => ({
      id, name,
      checkCallback: checking => {
        const board = this.canvas.active();
        const value = board && target(board);
        if (value && !checking) void run(value);
        return !!value;
      },
    });
    return [
      command('copy-image', 'Copy selected image', board => this.target(board), node => this.copy(node)),
      command('copy-images-as-one', 'Copy selected images as one image', board => this.compositeTarget(board), target => this.copyComposite(target)),
    ];
  }

  /** Copy an image card's file. Failures show a notice. */
  async copy(node: NodeData): Promise<void> {
    if (!this.enabled) return;
    try {
      const file = this.app.vault.getAbstractFileByPath(node.file ?? '');
      if (!(file instanceof TFile)) throw new Error('The image is missing: ' + node.file);
      await this.clipboard.file(file);
      if (this.enabled) new Notice('Image copied.');
    } catch (error) { report(error); }
  }

  /** Copy images captured earlier, such as when a menu opened, as one picture. Failures show a notice. */
  async copyComposite(target: CompositeTarget): Promise<void> {
    if (!this.enabled) return;
    // Decoding large images can take seconds, so show that it is working.
    const progress = new Notice(`Copying ${target.images.length} images…`, 0);
    try {
      const sizes = await this.sizes.measure(target.images.map(node => node.file!));
      if (!this.enabled) return;
      const composite = planComposite(target.nodes, target.ids, sizes, this.data.copyLimit);
      await this.clipboard.composite(composite);
      if (this.enabled) new Notice(`Copied as one ${composite.width} × ${composite.height} image.`);
    } catch (error) { report(error); }
    finally { progress.hide(); }
  }
}

function report(error: unknown): void {
  new Notice(error instanceof Error ? error.message : 'Could not copy the image.');
}

/** The live clipboard, through the browser Clipboard API. */
function liveClipboard(app: App): ImageClipboard {
  // The item gets a pending blob so the write starts while the click still counts as a user action, as Safari requires.
  const write = async (png: () => Promise<Blob>): Promise<void> => {
    if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') throw new Error('This device cannot copy images.');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
  };
  const read = (path: string): Promise<{ blob: Blob; file: TFile }> => {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return Promise.reject(new Error('The image is missing: ' + path));
    return app.vault.readBinary(file).then(bytes => ({ file, blob: new Blob([bytes], { type: mimeType(file.extension) }) }));
  };
  return {
    // Other apps reliably accept only PNG from the clipboard, so other formats are redrawn as PNG.
    file: file => write(async () => {
      const { blob } = await read(file.path);
      if (blob.type === 'image/png') return blob;
      const image = await load(blob, file.path);
      try {
        const canvas = drawing(image.element.naturalWidth, image.element.naturalHeight);
        canvas.context.drawImage(image.element, 0, 0);
        return await canvas.export();
      } finally { image.release(); }
    }),
    composite: composite => write(async () => {
      const canvas = drawing(composite.width, composite.height);
      // One image at a time, so only one is decoded at once.
      for (const draw of composite.draws) {
        const image = await load((await read(draw.file)).blob, draw.file);
        try { canvas.context.drawImage(image.element, draw.x, draw.y, draw.width, draw.height); }
        finally { image.release(); }
      }
      return canvas.export();
    }),
  };
}

function mimeType(extension: string): string {
  const lower = extension.toLowerCase();
  return lower === 'svg' ? 'image/svg+xml' : lower === 'jpg' ? 'image/jpeg' : 'image/' + lower;
}

/** An image element showing a blob, and a way to free it. Animated images show their first frame. */
async function load(blob: Blob, path: string): Promise<{ element: HTMLImageElement; release(): void }> {
  // A blob URL keeps the drawing same-origin, so the canvas can be exported.
  const url = URL.createObjectURL(blob);
  const element = new Image();
  const release = (): void => { element.src = ''; URL.revokeObjectURL(url); };
  try {
    await new Promise<void>((resolve, reject) => {
      element.onload = () => resolve();
      element.onerror = () => reject(new Error('Could not load image: ' + path));
      element.src = url;
    });
    if (!element.naturalWidth || !element.naturalHeight) throw new Error('Could not read image dimensions: ' + path);
    return { element, release };
  } catch (error) { release(); throw error; }
}

/** A transparent drawing surface that exports as PNG. */
function drawing(width: number, height: number): { context: CanvasRenderingContext2D; export(): Promise<Blob> } {
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create a ' + width + ' × ' + height + ' image.');
  context.imageSmoothingQuality = 'high';
  return {
    context,
    export: () => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not create a ' + width + ' × ' + height + ' image.')), 'image/png')),
  };
}
