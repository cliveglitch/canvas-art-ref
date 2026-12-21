import { Notice, TFile, type App, type Command, type Menu } from 'obsidian';
import type { Board, CanvasAdapter } from './adapter';
import { cardArt, type CardArt } from './card-art';
import { clickedSelection, selectedImages, type NodeData } from './data';
import type { ImageSizes } from './image-sizes';
import { compositeContents, planComposite, type Composite, type CompositeContents } from '../layout/composite';
import type { PluginData } from '../plugin-data';

/** Everything copying needs from the browser: the clipboard, and drawing PNGs. */
export interface ImageOutput {
  /** Put a PNG on the system clipboard. */
  write(png: Blob): Promise<void>;
  /** An image file as PNG. */
  png(file: TFile): Promise<Blob>;
  /** Lay out cards and groups as the canvas styles them. */
  cards(nodes: NodeData[]): Promise<CardArt>;
  /** Draw a composite. */
  draw(composite: Composite, cards?: CardArt): Promise<Blob>;
}

/** What Copy as one image acts on, captured when a menu opens or a command runs. */
interface CompositeTarget { contents: CompositeContents; drawCards: boolean }

/**
 * Copy image puts the one selected image on the system clipboard; Copy as one image puts the selection there
 * as one picture, as it appears on the canvas. Both are for pasting into other apps.
 * Canvas keeps Ctrl+C for copying cards; the command can be given its own hotkey.
 */
export class CopyImage {
  private enabled = true;
  constructor(private app: App, private canvas: CanvasAdapter, private data: PluginData, private sizes: ImageSizes, private output: ImageOutput = liveOutput(app)) {}
  stop(): void { this.enabled = false; }

  /** The only selected image, or undefined when there is none or several. A right-clicked card outside the selection replaces it. */
  target(board: Board, clicked?: string): NodeData | undefined {
    const images = selectedImages(board.data().nodes, clickedSelection(board.selectedIds(), clicked));
    return images.length === 1 ? images[0] : undefined;
  }

  /**
   * Anything more than a single image: several images, a group, or, with cards on, cards alongside or instead of images.
   * Undefined when nothing can be drawn, or when the selection is just one image, which Copy image handles.
   */
  compositeTarget(board: Board, clicked?: string): CompositeTarget | undefined {
    const drawCards = this.data.copyCards;
    const contents = compositeContents(board.data().nodes, clickedSelection(board.selectedIds(), clicked), drawCards);
    const { images, cards, groups } = contents;
    const singleImage = images.length === 1 && !cards.length && !groups.length;
    return (images.length || cards.length) && !singleImage ? { contents, drawCards } : undefined;
  }

  /** Add Copy image and Copy as one image to a canvas context menu when they apply. */
  menu(menu: Menu, board: Board, clicked?: string): void {
    const node = this.target(board, clicked);
    if (node) menu.addItem(item => item.setTitle('Copy image').setIcon('copy').onClick(() => void this.copy(node)));
    const composite = this.compositeTarget(board, clicked);
    if (composite) menu.addItem(item => item.setTitle('Copy as one image').setIcon('images').onClick(() => void this.copyComposite(composite)));
  }

  /**
   * One command, so one hotkey copies whatever is selected: a single image as itself, and anything more as one image.
   * Available on any active canvas, read-only ones included.
   */
  command(): Command {
    return {
      id: 'copy-images', name: 'Copy selected images',
      checkCallback: checking => {
        const board = this.canvas.active();
        const composite = board && this.compositeTarget(board);
        const node = board && !composite ? this.target(board) : undefined;
        if (!checking) {
          if (composite) void this.copyComposite(composite);
          else if (node) void this.copy(node);
        }
        return !!(composite || node);
      },
    };
  }

  /** Copy an image card's file. Failures show a notice. */
  async copy(node: NodeData): Promise<void> {
    if (!this.enabled) return;
    try {
      const file = this.app.vault.getAbstractFileByPath(node.file ?? '');
      if (!(file instanceof TFile)) throw new Error('The image is missing: ' + node.file);
      await this.write(this.output.png(file));
      if (this.enabled) new Notice('Image copied.');
    } catch (error) { report(error); }
  }

  /** Copy cards captured earlier, such as when a menu opened, as one picture. Failures show a notice. */
  async copyComposite(target: CompositeTarget): Promise<void> {
    if (!this.enabled) return;
    const { contents, drawCards } = target;
    const count = contents.images.length + contents.cards.length;
    // Decoding large images can take seconds, so show that it is working.
    const progress = new Notice(`Copying ${count} ${count === 1 ? 'card' : 'cards'}…`, 0);
    let composite: Composite | undefined;
    try {
      await this.write((async () => {
        const sizes = await this.sizes.measure(contents.images.map(node => node.file!));
        const art = drawCards ? await this.output.cards([...contents.groups, ...contents.images, ...contents.cards]) : undefined;
        try {
          composite = planComposite(contents, sizes, this.data.copyLimit, art);
          return await this.output.draw(composite, art);
        } finally { art?.dispose(); }
      })());
      if (this.enabled && composite) new Notice(`Copied as one ${composite.width} × ${composite.height} image.`);
    } catch (error) { report(error); }
    finally { progress.hide(); }
  }

  /** Finish the PNG before handing it over: a clipboard write left waiting on a slow drawing can block other apps' clipboard. */
  private async write(png: Promise<Blob>): Promise<void> {
    await this.output.write(await png);
  }
}

function report(error: unknown): void {
  new Notice(error instanceof Error ? error.message : 'Could not copy the image.');
}

/** The live output, through the browser Clipboard API and an off-screen canvas. */
function liveOutput(app: App): ImageOutput {
  const read = async (path: string): Promise<Blob> => {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error('The image is missing: ' + path);
    return new Blob([await app.vault.readBinary(file)], { type: mimeType(file.extension) });
  };
  return {
    async write(png) {
      if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') throw new Error('This device cannot copy images.');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    },
    // Other apps reliably accept only PNG from the clipboard, so other formats are redrawn as PNG.
    async png(file) {
      const blob = await read(file.path);
      if (blob.type === 'image/png') return blob;
      const image = await load(blob, file.path);
      try {
        const canvas = drawing(image.element.naturalWidth, image.element.naturalHeight);
        canvas.context.drawImage(image.element, 0, 0);
        return await canvas.export();
      } finally { image.release(); }
    },
    cards: nodes => cardArt(app, activeDocument, nodes),
    async draw(composite, cards) {
      const canvas = drawing(composite.width, composite.height);
      const { context } = canvas;
      context.setTransform(composite.scale, 0, 0, composite.scale, -composite.origin.x * composite.scale, -composite.origin.y * composite.scale);
      // One image at a time, so only one is decoded at once.
      for (const layer of composite.layers) {
        if (layer.kind === 'card') { cards?.paint(context, layer.id); continue; }
        if (layer.framed) cards?.paint(context, layer.id);
        const image = await load(await read(layer.file), layer.file);
        try { context.drawImage(image.element, layer.x, layer.y, layer.width, layer.height); }
        finally { image.release(); }
      }
      return canvas.export();
    },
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
