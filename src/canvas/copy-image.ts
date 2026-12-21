import { Notice, TFile, type App, type Command, type Menu } from 'obsidian';
import type { Board, CanvasAdapter } from './adapter';
import { clickedSelection, type NodeData } from './data';
import type { ImageSizes } from './image-sizes';
import { liveOutput, type ImageOutput } from './image-output';
import { compositeContents, planComposite, type Composite, type CompositeContents } from '../layout/composite';
import type { PluginData } from '../plugin-data';

/** What Copy as one image acts on, captured when a menu opens or a command runs. */
interface CompositeTarget { contents: CompositeContents; drawCards: boolean; source: string }

/**
 * What a selection can be copied as. `single` is the one selected image, for Copy image; `composite` is anything more
 * than a lone image, for Copy as one image. A group holding one image offers both.
 */
interface Choice { single?: NodeData; composite?: CompositeTarget }

/**
 * Copy image puts the one selected image on the system clipboard; Copy as one image puts the selection there
 * as one picture, as it appears on the canvas. Both are for pasting into other apps.
 * Canvas keeps Ctrl+C for copying cards; the command can be given its own hotkey.
 */
export class CopyImage {
  private enabled = true;
  private busy = false;
  constructor(private app: App, private canvas: CanvasAdapter, private data: PluginData, private sizes: ImageSizes, private output: ImageOutput = liveOutput(app)) {}
  stop(): void { this.enabled = false; }

  /** Both copies a selection offers, from one read of the canvas. A right-clicked card outside the selection replaces it. */
  choose(board: Board, clicked?: string): Choice {
    const ids = clickedSelection(board.selectedIds(), clicked);
    if (!ids.size) return {};
    const drawCards = this.data.copyCards;
    const contents = compositeContents(board.data().nodes, ids, drawCards);
    const { images, cards, groups } = contents;
    const lone = images.length === 1 && !cards.length && !groups.length;
    return {
      single: images.length === 1 ? images[0] : undefined,
      composite: (images.length || cards.length) && !lone ? { contents, drawCards, source: board.path } : undefined,
    };
  }

  /** Add Copy image and Copy as one image to a canvas context menu when they apply. */
  menu(menu: Menu, board: Board, clicked?: string): void {
    const { single, composite } = this.choose(board, clicked);
    if (single) menu.addItem(item => item.setTitle('Copy image').setIcon('copy').onClick(() => void this.copy(single)));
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
        const { single, composite } = board ? this.choose(board) : {};
        if (!checking) {
          if (composite) void this.copyComposite(composite);
          else if (single) void this.copy(single);
        }
        return !!(composite || single);
      },
    };
  }

  /** Copy an image card's file. Failures show a notice. */
  copy(node: NodeData): Promise<void> {
    return this.run(async () => {
      const file = this.app.vault.getAbstractFileByPath(node.file ?? '');
      if (!(file instanceof TFile)) throw new Error('The image is missing: ' + node.file);
      await this.output.write(this.output.png(file));
      return 'Image copied.';
    });
  }

  /** Copy cards captured earlier, such as when a menu opened, as one picture. Failures show a notice. */
  copyComposite(target: CompositeTarget): Promise<void> {
    return this.run(async () => {
      const count = target.contents.images.length + target.contents.cards.length;
      // Decoding large images can take seconds, so show that it is working.
      const progress = new Notice(`Copying ${count} ${count === 1 ? 'card' : 'cards'}…`, 0);
      const rendered = this.render(target);
      try {
        // The clipboard gets the PNG while it is still drawing, as Safari requires; a rejected write still waits for the drawing to clean up.
        const written = this.output.write(rendered.then(result => result.png));
        await Promise.allSettled([written, rendered]);
        await written;
        const { composite } = await rendered;
        return `Copied as one ${composite.width} × ${composite.height} image.`;
      } finally { progress.hide(); }
    });
  }

  /** Measure the images and lay out the cards together, then plan and draw the picture. */
  private async render({ contents, drawCards, source }: CompositeTarget): Promise<{ png: Blob; composite: Composite }> {
    const measuring = this.sizes.measure(contents.images.map(node => node.file!));
    const laying = drawCards ? this.output.cards([...contents.groups, ...contents.images, ...contents.cards], source) : Promise.resolve(undefined);
    const [sizes, art] = await Promise.allSettled([measuring, laying]);
    const cards = art.status === 'fulfilled' ? art.value : undefined;
    try {
      if (sizes.status === 'rejected') throw sizes.reason;
      if (art.status === 'rejected') throw art.reason;
      if (!this.enabled) throw new Error('Canvas Art Ref was turned off.');
      const composite = planComposite(contents, sizes.value, this.data.copyLimit, cards);
      return { png: await this.output.draw(composite, cards), composite };
    } finally { cards?.dispose(); }
  }

  /** One copy at a time, since each can hold a large drawing; nothing is shown once the plugin is turned off. */
  private async run(copy: () => Promise<string>): Promise<void> {
    if (!this.enabled) return;
    if (this.busy) { new Notice('Already copying. Try again when it finishes.'); return; }
    this.busy = true;
    try {
      const done = await copy();
      if (this.enabled) new Notice(done);
    } catch (error) {
      if (this.enabled) new Notice(error instanceof Error ? error.message : 'Could not copy the image.');
    } finally { this.busy = false; }
  }
}
