import { Notice, TFile, type App, type Command, type Menu } from 'obsidian';
import type { Board, CanvasAdapter } from './adapter';
import { clickedSelection, selectedImages, type NodeData } from './data';

/** Puts an image file on the system clipboard. */
export type WriteImage = (file: TFile) => Promise<void>;

/**
 * Copy image: puts the one selected image on the system clipboard as PNG, for pasting into other apps.
 * Canvas keeps Ctrl+C for copying cards; the command can be given its own hotkey.
 */
export class CopyImage {
  private enabled = true;
  constructor(private app: App, private canvas: CanvasAdapter, private write: WriteImage = file => writePng(app, file)) {}
  stop(): void { this.enabled = false; }

  /** The only selected image, or undefined when there is none or several. A right-clicked card outside the selection replaces it. */
  target(board: Board, clicked?: string): NodeData | undefined {
    const images = selectedImages(board.data().nodes, clickedSelection(board.selectedIds(), clicked));
    return images.length === 1 ? images[0] : undefined;
  }

  /** Add Copy image to a canvas context menu when exactly one image is selected. */
  menu(menu: Menu, board: Board, clicked?: string): void {
    const node = this.target(board, clicked);
    if (node) menu.addItem(item => item.setTitle('Copy image').setIcon('copy').onClick(() => void this.copy(node)));
  }

  /** Available on any active canvas, read-only ones included, with exactly one image selected. */
  command(): Command {
    return {
      id: 'copy-image', name: 'Copy selected image',
      checkCallback: checking => {
        const board = this.canvas.active();
        const node = board && this.target(board);
        if (node && !checking) void this.copy(node);
        return !!node;
      },
    };
  }

  /** Copy an image card's file. Failures show a notice. */
  async copy(node: NodeData): Promise<void> {
    if (!this.enabled) return;
    try {
      const file = this.app.vault.getAbstractFileByPath(node.file ?? '');
      if (!(file instanceof TFile)) throw new Error('The image is missing: ' + node.file);
      await this.write(file);
      if (this.enabled) new Notice('Image copied.');
    } catch (error) { new Notice(error instanceof Error ? error.message : 'Could not copy the image.'); }
  }
}

async function writePng(app: App, file: TFile): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') throw new Error('This device cannot copy images.');
  // Other apps reliably accept only PNG from the clipboard, so other formats are redrawn as PNG.
  // The item gets a pending blob so the write starts while the click still counts as a user action, as Safari requires.
  const png = app.vault.readBinary(file).then(bytes => file.extension.toLowerCase() === 'png'
    ? new Blob([bytes], { type: 'image/png' })
    : redraw(new Blob([bytes], { type: mimeType(file.extension) }), file.path));
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

function mimeType(extension: string): string {
  const lower = extension.toLowerCase();
  return lower === 'svg' ? 'image/svg+xml' : lower === 'jpg' ? 'image/jpeg' : 'image/' + lower;
}

/** A PNG of an image's first frame at its natural size. */
async function redraw(source: Blob, path: string): Promise<Blob> {
  // A blob URL keeps the drawing same-origin, so the canvas can be exported.
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Could not load image: ' + path));
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Could not read image dimensions: ' + path);
    const canvas = createEl('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not convert image: ' + path);
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not convert image: ' + path)), 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}
