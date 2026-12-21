import { Component, MarkdownRenderer, TFile, resolveSubpath, type App } from 'obsidian';
import { bounds, isImagePath, type NodeData, type Rect } from './data';

/** Cards and groups laid out off-screen in the canvas's own styles, ready to paint into a composite. */
export interface CardArt {
  /** Where each card and group appears, in canvas coordinates, including labels that sit outside it. */
  readonly extents: ReadonlyMap<string, Rect>;
  /** The box inside each image card's frame that its image fills, in canvas coordinates. */
  readonly media: ReadonlyMap<string, Rect>;
  /** Paint a card or group in canvas coordinates. */
  paint(context: CanvasRenderingContext2D, id: string): void;
  dispose(): void;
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
export async function cardArt(app: App, doc: Document, nodes: NodeData[], source: string): Promise<CardArt> {
  const win = doc.defaultView ?? window;
  const component = new Component();
  component.load();
  // A canvas-wrapper outside the canvas view: theme styles apply, but not the live canvas's zoom.
  const stage = doc.body.createDiv({ cls: 'canvas-wrapper canvas-art-ref-stage' });
  // Transparent rather than hidden: the painter skips hidden elements, and opacity is not inherited.
  stage.setCssStyles({ position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', zIndex: '-1', contain: 'none', overflow: 'visible' });
  stage.setCssProps({ '--zoom-multiplier': '1' });
  const board = stage.createDiv({ cls: 'canvas' });
  board.setCssStyles({ position: 'absolute', left: '0', top: '0', transform: 'none' });
  const origin = bounds(nodes);
  const built = new Map<string, Built>();
  try {
    // Each card's element is created before its first wait, so cards keep their order while notes load together.
    const cards = await Promise.all(nodes.map(node => build(app, board, node, origin, source, component)));
    nodes.forEach((node, index) => built.set(node.id, cards[index]!));
    shadeGroupLabels(win, [...built.values()]);
    await doc.fonts?.ready;
  } catch (error) { component.unload(); stage.remove(); throw error; }
  // The stage does not move, so one reading of its position serves every measurement and paint.
  const at = board.getBoundingClientRect();
  const toCanvas = (rect: DOMRect): Rect => ({ x: rect.left - at.left + origin.x, y: rect.top - at.top + origin.y, width: rect.width, height: rect.height });
  const extents = new Map<string, Rect>(), media = new Map<string, Rect>();
  for (const [id, { element, labels, media: box }] of built) {
    if (box) media.set(id, toCanvas(box.getBoundingClientRect()));
    extents.set(id, bounds([element, ...labels].filter(part => part.getClientRects().length).map(part => toCanvas(part.getBoundingClientRect()))));
  }
  return {
    extents, media,
    paint(context, id) {
      const card = built.get(id);
      if (!card) return;
      context.save();
      context.translate(origin.x - at.left, origin.y - at.top);
      try { new Painter(win, context).element(card.element, 1); } finally { context.restore(); }
    },
    dispose() { component.unload(); stage.remove(); },
  };
}

/** A card or group with the same structure and classes Canvas gives it. */
async function build(app: App, board: HTMLElement, node: NodeData, origin: Rect, source: string, component: Component): Promise<Built> {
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
    // Canvas names notes without their extension, and other files with it.
    label('canvas-node-label', file instanceof TFile ? note ? file.basename : file.name : node.file);
    // The composite draws the image itself into the content box.
    if (isImagePath(node.file)) { content.addClasses(['media-embed', 'image-embed']); return { element, labels, media: content }; }
    if (note) await markdown(section(app, file, await app.vault.cachedRead(file), node.subpath), file.path, file.basename);
    else named(file instanceof TFile ? file.name : node.file);
  } else if (node.type === 'link' && typeof node.url === 'string') {
    label('canvas-node-label', node.url);
    named(node.url);
  }
  return { element, labels };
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

/** The brightness Canvas uses, from 0 to 255, of a resolved `rgb()` color. */
function brightness(color: string): number | undefined {
  const channels = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(color);
  if (!channels) return undefined;
  const [r, g, b] = channels.slice(1).map(Number) as [number, number, number];
  return (r * 299 + g * 587 + b * 114) / 1000;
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

const px = (value: string): number => Number.parseFloat(value) || 0;
const visibleColor = (color: string): boolean => !!color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)' && !/,\s*0\)$/.test(color) && !/\/\s*0\)$/.test(color);
const intersects = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const overlap = (a: DOMRect, b: DOMRect): DOMRect => {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  return new DOMRect(left, top, Math.max(0, Math.min(a.right, b.right) - left), Math.max(0, Math.min(a.bottom, b.bottom) - top));
};
// Intl.Segmenter is newer than this project's TypeScript library target, so only the part used here is typed.
type Segmenter = { segment(text: string): Iterable<{ index: number }> };
const Segmenter = (Intl as unknown as { Segmenter?: new (locale: undefined, options: { granularity: 'grapheme' }) => Segmenter }).Segmenter;
const segmenter = Segmenter ? new Segmenter(undefined, { granularity: 'grapheme' }) : undefined;
/** Where each character a reader sees starts in `word`, so emoji and accents are never split. */
function graphemeStarts(word: string): number[] {
  if (segmenter) return [...segmenter.segment(word)].map(part => part.index);
  const starts: number[] = [];
  let offset = 0;
  for (const char of word) { starts.push(offset); offset += char.length; }
  return starts;
}

/** Paints elements of a laid-out card in client coordinates, from their boxes and computed styles. */
class Painter {
  private range: Range;
  constructor(private win: Window, private context: CanvasRenderingContext2D) { this.range = win.document.createRange(); }

  /** An element's boxes, `::before`, children and text, then `::after`, skipping what falls outside `clip`. */
  element(element: Element, opacity: number, clip?: DOMRect): void {
    if (element.matches(skipped)) return;
    const style = this.win.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const alpha = opacity * (Number.parseFloat(style.opacity) || 0);
    if (alpha <= 0) return;
    const outer = element.getBoundingClientRect();
    // In-flow content lies within its element, so an element outside the visible area has nothing to show.
    if (clip && style.position === 'static' && !intersects(outer, clip)) return;
    const boxes = style.display === 'inline' ? [...element.getClientRects()] : [outer];
    const { context } = this;
    context.save();
    context.globalAlpha = alpha;
    for (const box of boxes) this.box(box, style);
    this.pseudo(element, '::before');
    if (element.tagName === 'LI' && element.parentElement?.tagName === 'OL') this.marker(element, style, outer);
    context.restore();
    let inner = clip;
    context.save();
    if (style.overflow !== 'visible') {
      context.beginPath();
      context.roundRect(outer.left, outer.top, outer.width, outer.height, radii(style, outer));
      context.clip();
      inner = clip ? overlap(clip, outer) : outer;
    }
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) this.text(child as Text, style, alpha, inner);
      else if (child.nodeType === Node.ELEMENT_NODE) this.element(child as Element, alpha, inner);
    }
    context.restore();
    context.save();
    context.globalAlpha = alpha;
    this.pseudo(element, '::after');
    context.restore();
  }

  private box(box: DOMRect, style: CSSStyleDeclaration): void {
    if (!box.width || !box.height) return;
    const { context } = this;
    let corners: number[] | undefined;
    const round = (): number[] => corners ??= radii(style, box);
    if (visibleColor(style.backgroundColor)) {
      context.fillStyle = style.backgroundColor;
      context.beginPath(); context.roundRect(box.left, box.top, box.width, box.height, round()); context.fill();
    }
    const side = (width: string, kind: string, color: string): { width: number; color: string } => ({ width: kind === 'none' || kind === 'hidden' ? 0 : px(width), color });
    const top = side(style.borderTopWidth, style.borderTopStyle, style.borderTopColor);
    const right = side(style.borderRightWidth, style.borderRightStyle, style.borderRightColor);
    const bottom = side(style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor);
    const left = side(style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor);
    const sides = [top, right, bottom, left];
    if (sides.some(edge => edge.width)) {
      if (sides.every(edge => edge.width === top.width && edge.color === top.color)) {
        if (visibleColor(top.color)) this.stroke(box, top.width, top.color, round());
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
        if (visibleColor(color!)) this.stroke(box, px(spread!), color!, round());
      }
    }
  }

  /** A border of `width` inside the box. */
  private stroke(box: DOMRect, width: number, color: string, corners: number[]): void {
    const { context } = this;
    context.strokeStyle = color;
    context.lineWidth = width;
    context.beginPath();
    context.roundRect(box.left + width / 2, box.top + width / 2, box.width - width, box.height - width, corners.map(radius => Math.max(0, radius - width / 2)));
    context.stroke();
  }

  /** A positioned pseudo-element with a plain fill, such as a list bullet. Masked shapes, such as checkbox ticks, are left out. */
  private pseudo(element: Element, which: '::before' | '::after'): void {
    const style = this.win.getComputedStyle(element, which);
    if (style.content === 'none' || style.display === 'none' || style.position !== 'absolute' || !visibleColor(style.backgroundColor)) return;
    const masked = (value: string): boolean => !!value && value !== 'none';
    if (masked(style.maskImage) || masked(style.getPropertyValue('-webkit-mask-image'))) return;
    const width = px(style.width), height = px(style.height);
    if (!width || !height) return;
    // An absolute pseudo-element is placed in its nearest positioned ancestor, starting with its own element.
    let holder: Element | null = element;
    while (holder && this.win.getComputedStyle(holder).position === 'static') holder = holder.parentElement;
    const at = (holder ?? element).getBoundingClientRect();
    this.box(new DOMRect(at.left + px(style.left) + px(style.marginLeft), at.top + px(style.top) + px(style.marginTop), width, height), style);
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
    context.fillText(((item.parentElement as HTMLOListElement).start || 1) + index + '.', box.left - px(style.fontSize) * 0.3, box.top + (line + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2);
    context.textAlign = 'left';
  }

  /** Words placed where the browser laid them out; a word split across lines is drawn a character at a time. */
  private text(text: Text, style: CSSStyleDeclaration, alpha: number, clip?: DOMRect): void {
    const value = text.data;
    if (!value.trim() || !visibleColor(style.color)) return;
    const { context, range } = this;
    context.save();
    context.globalAlpha = alpha;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.fillStyle = style.color;
    context.textBaseline = 'alphabetic';
    if ('letterSpacing' in context && style.letterSpacing !== 'normal') context.letterSpacing = style.letterSpacing;
    // Font metrics are the same for every word of the node.
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = context.measureText('Hg');
    const transform = (part: string): string => style.textTransform === 'uppercase' ? part.toUpperCase() : style.textTransform === 'lowercase' ? part.toLowerCase() : part;
    const underline = style.textDecorationLine.includes('underline'), through = style.textDecorationLine.includes('line-through');
    const thickness = Math.max(1, px(style.fontSize) / 16);
    let below = false;
    const draw = (start: number, end: number): void => {
      range.setStart(text, start); range.setEnd(text, end);
      const rects = range.getClientRects();
      if (!rects.length) return;
      if (rects.length > 1) {
        const starts = graphemeStarts(value.slice(start, end));
        if (starts.length > 1) { starts.forEach((offset, i) => draw(start + offset, start + (starts[i + 1] ?? end - start))); return; }
      }
      const rect = rects[0]!;
      if (clip && rect.top >= clip.bottom) { below = true; return; }
      if (clip && !intersects(rect, clip)) return;
      const part = transform(value.slice(start, end));
      const baseline = rect.top + (rect.height + ascent - descent) / 2;
      context.fillText(part, rect.left, baseline);
      if (underline) context.fillRect(rect.left, baseline + Math.max(1, descent / 3), rect.width, thickness);
      if (through) context.fillRect(rect.left, baseline - ascent / 3, rect.width, thickness);
    };
    for (const match of value.matchAll(/\S+/g)) {
      draw(match.index, match.index + match[0].length);
      // Later words come later in the flow, so once one is below the visible area the rest are too.
      if (below) break;
    }
    context.restore();
  }
}

function radii(style: CSSStyleDeclaration, box: DOMRect): number[] {
  const corner = (value: string): number => value.endsWith('%') ? px(value) / 100 * Math.min(box.width, box.height) : px(value);
  return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(corner);
}
