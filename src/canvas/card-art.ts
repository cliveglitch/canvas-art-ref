import { Component, MarkdownRenderer, TFile, resolveSubpath, type App } from 'obsidian';
import { bounds, isImagePath, type NodeData, type Rect } from './data';
import { brightness, graphemeStarts, px, radii, visibleColor } from './paint-style';

/** Cards and groups laid out off-screen in the canvas's own styles, ready to paint into a composite. */
export interface CardArt {
  /** Where each card and group appears, in canvas coordinates, including labels that sit outside it. */
  readonly extents: ReadonlyMap<string, Rect>;
  /** The box inside each image card's frame that its image fills, in canvas coordinates. */
  readonly media: ReadonlyMap<string, Rect>;
  /** The window the cards are laid out in, whose loaded fonts the drawing must use. */
  readonly window: Window;
  /** Paint a card or group in canvas coordinates. */
  paint(context: CanvasRenderingContext2D, id: string): void;
  dispose(): void;
}

/** How cards are drawn. */
export interface CardArtOptions {
  /** Whether image cards keep their file names above them. */
  imageNames: boolean;
}

/** A built card: its element, the labels outside it, and for image cards the box its image fills. */
interface Built { element: HTMLElement; labels: HTMLElement[]; media?: HTMLElement }

// Parts of rendered cards that are controls rather than content, or that cannot be drawn into an exportable picture.
const skipped = '.canvas-node-content-blocker, .markdown-preview-pusher, .copy-code-button, .collapse-indicator, .list-collapse-indicator, .heading-collapse-indicator, .edit-block-button, .markdown-embed-link, img, video, audio, iframe, webview, svg, canvas, button';

/**
 * Builds hidden copies of cards and groups with Canvas's own classes, so the theme styles them as on the canvas,
 * then paints them from the browser's layout and computed styles. Markdown is rendered by Obsidian; embedded media is left out.
 * Text cards and notes are drawn with their text, headings, emphasis, lists, quotes and code; link and other file cards with their name;
 * image cards with their frame and name, leaving the image to the caller. `source` is the canvas path text cards' links resolve from.
 */
export async function cardArt(app: App, doc: Document, nodes: NodeData[], source: string, options: CardArtOptions): Promise<CardArt> {
  const win = doc.defaultView ?? window;
  const origin = bounds(nodes);
  const component = new Component();
  component.load();
  // A canvas-wrapper outside the canvas view: theme styles apply, but not the live canvas's zoom.
  const stage = doc.body.createDiv({ cls: 'canvas-wrapper canvas-art-ref-stage' });
  // Transparent rather than hidden: the painter skips hidden elements, and opacity is not inherited.
  stage.setCssStyles({ position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', zIndex: '-1', contain: 'none', overflow: 'visible' });
  stage.setCssProps({ '--zoom-multiplier': '1' });
  const board = stage.createDiv({ cls: 'canvas' });
  board.setCssStyles({ position: 'absolute', left: '0', top: '0', transform: 'none' });
  const built = new Map<string, Built>();
  const extents = new Map<string, Rect>(), media = new Map<string, Rect>();
  let at: DOMRect;
  let tickMask = '';
  try {
    // Each card's element is created before its first wait, so cards keep their order while notes load together.
    // Every build settles before cleanup, so none is left rendering into a removed stage.
    const cards = await Promise.allSettled(nodes.map(node => build(app, board, node, origin, source, component, options)));
    for (const [index, card] of cards.entries()) {
      if (card.status === 'rejected') throw card.reason;
      built.set(nodes[index]!.id, card.value);
    }
    shadeGroupLabels(win, [...built.values()]);
    tickMask = completedTickMask(win, board);
    // Laying the stage out first starts loading the fonts it uses, so the wait covers them.
    board.getBoundingClientRect();
    await doc.fonts?.ready;
    // The stage does not move, so one reading of its position serves every measurement and paint.
    const stageAt = at = board.getBoundingClientRect();
    const toCanvas = (rect: DOMRect): Rect => ({ x: rect.left - stageAt.left + origin.x, y: rect.top - stageAt.top + origin.y, width: rect.width, height: rect.height });
    for (const node of nodes) {
      const { element, labels, media: box } = built.get(node.id)!;
      if (box?.getClientRects().length) media.set(node.id, toCanvas(box.getBoundingClientRect()));
      // A card a theme hides entirely has no boxes; it still takes up its place on the canvas.
      const parts = [element, ...labels].filter(part => part.getClientRects().length).map(part => toCanvas(part.getBoundingClientRect()));
      extents.set(node.id, parts.length ? bounds(parts) : node);
    }
  } catch (error) { component.unload(); stage.remove(); throw error; }
  return {
    extents, media, window: win,
    paint(context, id) {
      const card = built.get(id);
      if (!card) return;
      context.save();
      context.translate(origin.x - at.left, origin.y - at.top);
      try { new Painter(win, context, tickMask).element(card.element, 1); } finally { context.restore(); }
    },
    dispose() { component.unload(); stage.remove(); },
  };
}

/** A card or group with the same structure and classes Canvas gives it. */
async function build(app: App, board: HTMLElement, node: NodeData, origin: Rect, source: string, component: Component, options: CardArtOptions): Promise<Built> {
  const element = board.createDiv({ cls: node.type === 'group' ? 'canvas-node canvas-node-group' : 'canvas-node' });
  element.setCssStyles({ position: 'absolute', left: node.x - origin.x + 'px', top: node.y - origin.y + 'px', width: node.width + 'px', height: node.height + 'px', transform: 'none' });
  const color = typeof node.color === 'string' && node.color ? node.color : undefined;
  if (color) {
    const preset = /^[1-6]$/.test(color);
    element.addClasses(['is-themed', preset ? 'mod-canvas-color-' + color : 'mod-canvas-color-custom']);
    if (!preset) element.setCssProps({ '--canvas-color': color });
  }
  const content = element.createDiv('canvas-node-container').createDiv('canvas-node-content');
  const labels: HTMLElement[] = [];
  const label = (cls: string, text: string): void => { labels.push(element.createDiv({ cls, text })); };
  if (node.type === 'group') {
    if (node.label) label('canvas-group-label', node.label);
    return { element, labels };
  }
  const markdown = async (text: string, path: string, title?: string): Promise<void> => {
    content.addClass('markdown-embed');
    const view = content.createDiv('markdown-embed-content').createDiv('markdown-preview-view markdown-rendered');
    const sizer = view.createDiv('markdown-preview-sizer markdown-preview-section');
    if (title && element.doc.body.hasClass('show-inline-title')) sizer.createDiv('mod-header').createDiv({ cls: 'inline-title', text: title });
    await MarkdownRenderer.render(app, text, sizer.createDiv(), path, component);
    // Canvas's reading view marks bullets with their own element, which themes style; plain rendering leaves list markers.
    for (const list of sizer.querySelectorAll('ul')) {
      list.addClass('has-list-bullet');
      for (const item of list.children) if (item.tagName === 'LI' && !item.querySelector(':scope > .list-bullet')) item.prepend(item.createSpan('list-bullet'));
    }
  };
  const named = (name: string): void => {
    const center = content.createDiv({ text: name });
    center.setCssStyles({ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '16px', color: 'var(--text-muted)', textAlign: 'center', overflowWrap: 'anywhere' });
  };
  if (node.type === 'text') await markdown(typeof node.text === 'string' ? node.text : '', source);
  else if (node.type === 'file' && typeof node.file === 'string') {
    const file = app.vault.getAbstractFileByPath(node.file);
    const note = file instanceof TFile && file.extension === 'md';
    const image = isImagePath(node.file);
    // Canvas names notes without their extension, and other files with it. Image names can be left out of copies.
    if (!image || options.imageNames) label('canvas-node-label', file instanceof TFile ? note ? file.basename : file.name : node.file);
    // The composite draws the image itself into the content box.
    if (image) { content.addClasses(['media-embed', 'image-embed']); return { element, labels, media: content }; }
    if (note) await markdown(section(app, file, await app.vault.cachedRead(file), node.subpath), file.path, file.basename);
    else named(file instanceof TFile ? file.name : node.file);
  } else if (node.type === 'link' && typeof node.url === 'string') {
    label('canvas-node-label', node.url);
    named(node.url);
  }
  return { element, labels };
}

/** A pseudo-element's mask image, or '' when it has none. */
const maskOf = (style: CSSStyleDeclaration): string => {
  const mask = [style.maskImage, style.getPropertyValue('-webkit-mask-image')].find(value => value && value !== 'none');
  return mask ?? '';
};

/**
 * The mask the theme draws a completed task's tick with, read from a hidden completed task built like the ones in cards.
 * Checked tasks whose mark uses the same mask get a tick; Obsidian gives every checked task this mask unless a theme restyles it.
 */
function completedTickMask(win: Window, board: HTMLElement): string {
  // Inside a text card built like the others, so theme rules scoped to Canvas cards apply to it too.
  const sample = board.createDiv('canvas-node');
  try {
    const view = sample.createDiv('canvas-node-container').createDiv('canvas-node-content markdown-embed')
      .createDiv('markdown-embed-content').createDiv('markdown-preview-view markdown-rendered');
    const item = view.createDiv('markdown-preview-sizer markdown-preview-section').createDiv().createEl('ul', { cls: 'contains-task-list has-list-bullet' }).createEl('li', { cls: 'task-list-item is-checked', attr: { 'data-task': 'x' } });
    const box = item.createEl('input', { cls: 'task-list-item-checkbox', type: 'checkbox' });
    box.checked = true;
    return maskOf(win.getComputedStyle(box, '::after'));
  } finally { sample.remove(); }
}

/** Canvas's own rule for colored group labels: dark text when the label's color has a brightness of 150 or more. Read after building, so styles resolve once. */
function shadeGroupLabels(win: Window, cards: Built[]): void {
  const labels = cards.filter(card => card.element.hasClass('is-themed') && card.element.hasClass('canvas-node-group')).flatMap(card => card.labels);
  const shades = labels.map(label => brightness(win.getComputedStyle(label).backgroundColor));
  labels.forEach((label, index) => {
    const shade = shades[index];
    if (shade !== undefined) label.addClass(shade >= 150 ? 'mod-foreground-dark' : 'mod-foreground-light');
  });
}

/** The part of a note a file card shows: the heading, block or footnote its subpath names, or the whole note without its properties. */
function section(app: App, file: TFile, text: string, subpath: unknown): string {
  const cache = app.metadataCache.getFileCache(file);
  if (cache && typeof subpath === 'string' && subpath) {
    const found = resolveSubpath(cache, subpath);
    if (found) return text.slice(found.start.offset, found.end?.offset);
  }
  const properties = cache?.frontmatterPosition;
  return properties ? text.slice(properties.end.offset).replace(/^\r?\n/, '') : text;
}

const intersects = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** A rounded rectangle path, also where canvas lacks roundRect, as on iOS 15. Radii run clockwise from the top left. */
function roundRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radii: number[]): void {
  if (typeof context.roundRect === 'function') { context.roundRect(x, y, width, height, radii); return; }
  const limit = Math.min(width, height) / 2;
  const [tl = 0, tr = 0, br = 0, bl = 0] = radii.map(radius => Math.min(Math.max(0, radius), limit));
  context.moveTo(x + tl, y);
  context.arcTo(x + width, y, x + width, y + height, tr);
  context.arcTo(x + width, y + height, x, y + height, br);
  context.arcTo(x, y + height, x, y, bl);
  context.arcTo(x, y, x + width, y, tl);
  context.closePath();
}
const overlap = (a: DOMRect, b: DOMRect): DOMRect => {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  return new DOMRect(left, top, Math.max(0, Math.min(a.right, b.right) - left), Math.max(0, Math.min(a.bottom, b.bottom) - top));
};
const corners = (style: CSSStyleDeclaration, box: DOMRect): number[] => radii([style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius], box);

/** Text decorations in effect: CSS draws an ancestor's underline or strike-through across all the text inside it. */
interface Decorations { underline?: string; through?: string }

/** Paints elements of a laid-out card in client coordinates, from their boxes and computed styles. */
class Painter {
  private range: Range;
  /** `tickMask` is the mask the theme draws a completed task's tick with, or '' when it uses none. */
  constructor(private win: Window, private context: CanvasRenderingContext2D, private tickMask: string) { this.range = win.document.createRange(); }

  /**
   * An element's boxes, `::before`, children and text, then `::after`, skipping what falls outside `clip`.
   * `decorations` are the underlines and strike-throughs of its ancestors, with the color each was set in.
   */
  element(element: Element, opacity: number, clip?: DOMRect, decorations: Decorations = {}): void {
    if (element.matches(skipped)) return;
    const style = this.win.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const alpha = opacity * (Number.parseFloat(style.opacity) || 0);
    if (alpha <= 0) return;
    const outer = element.getBoundingClientRect();
    const visible = !clip || intersects(outer, clip);
    // In-flow content lies within its element, so an element outside the visible area has nothing to show.
    // So does a container that clips its content to itself.
    // An element with no size of its own, such as a display: contents wrapper, can still hold visible content.
    const sized = outer.width > 0 && outer.height > 0;
    if (!visible && (style.overflow !== 'visible' || (style.position === 'static' && sized))) return;
    const lines = style.textDecorationLine, color = style.textDecorationColor || style.color;
    const own: Decorations = {
      underline: lines.includes('underline') ? color : decorations.underline,
      through: lines.includes('line-through') ? color : decorations.through,
    };
    const { context } = this;
    if (visible) {
      context.save();
      context.globalAlpha = alpha;
      for (const box of style.display === 'inline' ? [...element.getClientRects()] : [outer]) this.box(box, style);
      if (element.tagName === 'LI' && element.parentElement?.tagName === 'OL') this.marker(element, style, outer);
      context.restore();
    }
    let inner = clip;
    const clipping = style.overflow !== 'visible';
    if (clipping) {
      context.save();
      context.beginPath();
      roundRect(context, outer.left, outer.top, outer.width, outer.height, corners(style, outer));
      context.clip();
      inner = clip ? overlap(clip, outer) : outer;
    }
    this.pseudo(element, '::before', alpha, inner);
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) this.text(child as Text, style, alpha, inner, own);
      else if (child.nodeType === Node.ELEMENT_NODE) this.element(child as Element, alpha, inner, own);
    }
    this.pseudo(element, '::after', alpha, inner);
    if (clipping) context.restore();
  }

  private box(box: DOMRect, style: CSSStyleDeclaration): void {
    if (!box.width || !box.height) return;
    const { context } = this;
    let round: number[] | undefined;
    const rounded = (): number[] => round ??= corners(style, box);
    if (visibleColor(style.backgroundColor)) {
      context.fillStyle = style.backgroundColor;
      context.beginPath(); roundRect(context, box.left, box.top, box.width, box.height, rounded()); context.fill();
    }
    const side = (width: string, kind: string, color: string): { width: number; color: string } => ({ width: kind === 'none' || kind === 'hidden' ? 0 : px(width), color });
    const top = side(style.borderTopWidth, style.borderTopStyle, style.borderTopColor);
    const right = side(style.borderRightWidth, style.borderRightStyle, style.borderRightColor);
    const bottom = side(style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor);
    const left = side(style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor);
    const sides = [top, right, bottom, left];
    if (sides.some(edge => edge.width)) {
      if (sides.every(edge => edge.width === top.width && edge.color === top.color)) {
        if (visibleColor(top.color)) this.stroke(box, top.width, top.color, rounded());
      } else {
        // Mixed borders, as on quotes and rules, are drawn as straight edges.
        const edges: [typeof top, number, number, number, number][] = [
          [top, box.left, box.top, box.width, top.width], [bottom, box.left, box.bottom - bottom.width, box.width, bottom.width],
          [left, box.left, box.top, left.width, box.height], [right, box.right - right.width, box.top, right.width, box.height],
        ];
        for (const [edge, x, y, width, height] of edges) if (edge.width && visibleColor(edge.color)) { context.fillStyle = edge.color; context.fillRect(x, y, width, height); }
      }
    }
    // Inset rings, which themes use for colored borders.
    if (style.boxShadow !== 'none') {
      for (const [, color, spread] of style.boxShadow.matchAll(/((?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)|#[0-9a-f]+)\s+0px\s+0px\s+0px\s+([\d.]+)px\s+inset/gi)) {
        if (visibleColor(color!)) this.stroke(box, px(spread!), color!, rounded());
      }
    }
  }

  /** A border of `width` inside the box. A zero width draws nothing: canvas would keep its previous line width. */
  private stroke(box: DOMRect, width: number, color: string, round: number[]): void {
    if (!(width > 0) || box.width <= width || box.height <= width) return;
    const { context } = this;
    context.strokeStyle = color;
    context.lineWidth = width;
    context.beginPath();
    roundRect(context, box.left + width / 2, box.top + width / 2, box.width - width, box.height - width, round.map(radius => Math.max(0, radius - width / 2)));
    context.stroke();
  }

  /**
   * A positioned pseudo-element with a plain fill, such as a list bullet. Masked shapes cannot be read back, so they are
   * left out, except on a checked checkbox whose mask is the theme's tick for a completed task: that is drawn as a plain
   * tick in the mask's color. A theme that gives other tasks their own shape, such as a cancelled task's dash, keeps
   * that shape out rather than passing it off as done.
   */
  private pseudo(element: Element, which: '::before' | '::after', opacity: number, clip?: DOMRect): void {
    const style = this.win.getComputedStyle(element, which);
    if (style.content === 'none' || style.display === 'none' || style.visibility === 'hidden' || style.position !== 'absolute' || !visibleColor(style.backgroundColor)) return;
    const mask = maskOf(style);
    const tick = !!mask && mask === this.tickMask && element.tagName === 'INPUT' && (element as HTMLInputElement).checked;
    if (mask && !tick) return;
    const width = px(style.width), height = px(style.height), alpha = opacity * (Number.parseFloat(style.opacity) || 0);
    if (!width || !height || alpha <= 0) return;
    // An absolute pseudo-element is placed in its nearest positioned ancestor, starting with its own element.
    let holder: Element | null = element;
    while (holder && this.win.getComputedStyle(holder).position === 'static') holder = holder.parentElement;
    const at = (holder ?? element).getBoundingClientRect();
    const box = new DOMRect(at.left + px(style.left) + px(style.marginLeft), at.top + px(style.top) + px(style.marginTop), width, height);
    if (clip && !intersects(box, clip)) return;
    const { context } = this;
    context.save();
    context.globalAlpha = alpha;
    if (tick) {
      context.strokeStyle = style.backgroundColor;
      context.lineWidth = Math.max(1.5, width * 0.14);
      context.lineCap = context.lineJoin = 'round';
      context.beginPath();
      context.moveTo(box.left + width * 0.22, box.top + height * 0.52);
      context.lineTo(box.left + width * 0.42, box.top + height * 0.72);
      context.lineTo(box.left + width * 0.78, box.top + height * 0.3);
      context.stroke();
    } else this.box(box, style);
    context.restore();
  }

  /** The number of an ordered list item, which the browser draws as a marker that cannot be measured. */
  private marker(item: Element, style: CSSStyleDeclaration, box: DOMRect): void {
    if (style.listStyleType !== 'decimal') return;
    let index = 0;
    for (let sibling = item.previousElementSibling; sibling; sibling = sibling.previousElementSibling) if (sibling.tagName === 'LI') index++;
    const { context } = this;
    const marker = this.win.getComputedStyle(item, '::marker');
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.fillStyle = visibleColor(marker.color) ? marker.color : style.color;
    context.textAlign = 'right';
    const metrics = context.measureText('0');
    const line = px(style.lineHeight) || px(style.fontSize) * 1.5;
    // An ordered list's start defaults to 1, and may be 0.
    context.fillText((item.parentElement as HTMLOListElement).start + index + '.', box.left - px(style.fontSize) * 0.3, box.top + (line + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2);
    context.textAlign = 'left';
  }

  /** Words placed where the browser laid them out; a word split across lines is drawn a character at a time. */
  private text(text: Text, style: CSSStyleDeclaration, alpha: number, clip: DOMRect | undefined, decorations: Decorations): void {
    const value = text.data;
    if (!value.trim() || !visibleColor(style.color)) return;
    const { context, range } = this;
    if (clip) {
      range.selectNodeContents(text);
      if (!intersects(range.getBoundingClientRect(), clip)) return;
    }
    context.save();
    context.globalAlpha = alpha;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.textBaseline = 'alphabetic';
    if ('letterSpacing' in context && style.letterSpacing !== 'normal') context.letterSpacing = style.letterSpacing;
    // Font metrics are the same for every word of the node.
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = context.measureText('Hg');
    const transform = (part: string): string => style.textTransform === 'uppercase' ? part.toUpperCase() : style.textTransform === 'lowercase' ? part.toLowerCase() : part;
    const thickness = Math.max(1, px(style.fontSize) / 16);
    let below = false;
    const draw = (start: number, end: number): void => {
      range.setStart(text, start); range.setEnd(text, end);
      const rects = range.getClientRects();
      if (!rects.length) return;
      const rect = rects[0]!;
      // Later text comes later in the flow, so once a run starts below the visible area the rest does too.
      if (clip && rect.top >= clip.bottom) { below = true; return; }
      if (rects.length > 1) {
        const starts = graphemeStarts(value.slice(start, end));
        if (starts.length > 1) {
          for (let i = 0; i < starts.length && !below; i++) draw(start + starts[i]!, start + (starts[i + 1] ?? end - start));
          return;
        }
      }
      if (clip && !intersects(rect, clip)) return;
      const baseline = rect.top + (rect.height + ascent - descent) / 2;
      context.fillStyle = style.color;
      context.fillText(transform(value.slice(start, end)), rect.left, baseline);
      if (decorations.underline) { context.fillStyle = decorations.underline; context.fillRect(rect.left, baseline + Math.max(1, descent / 3), rect.width, thickness); }
      if (decorations.through) { context.fillStyle = decorations.through; context.fillRect(rect.left, baseline - ascent / 3, rect.width, thickness); }
    };
    for (const match of value.matchAll(/\S+/g)) {
      draw(match.index, match.index + match[0].length);
      if (below) break;
    }
    context.restore();
  }
}

