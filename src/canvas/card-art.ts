import { Component, MarkdownRenderer, TFile, type App } from 'obsidian';
import { isImagePath, type NodeData, type Rect } from './data';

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

// Parts of rendered cards that are controls rather than content, or that cannot be drawn into an exportable picture.
const skipped = '.canvas-node-content-blocker, .markdown-preview-pusher, .copy-code-button, .collapse-indicator, .list-collapse-indicator, .heading-collapse-indicator, .edit-block-button, .markdown-embed-link, img, video, audio, iframe, webview, svg, canvas, button';

/**
 * Builds hidden copies of cards and groups with Canvas's own classes, so the theme styles them as on the canvas,
 * then paints them from the browser's layout and computed styles. Markdown is rendered by Obsidian; embedded media is left out.
 * Text cards and notes are drawn with their text, headings, emphasis, lists, quotes and code; link and other file cards with their name;
 * image cards with their frame and name, leaving the image to the caller.
 */
export async function cardArt(app: App, doc: Document, nodes: NodeData[]): Promise<CardArt> {
  const component = new Component();
  component.load();
  // A canvas-wrapper outside the canvas view: theme styles apply, but not the live canvas's zoom.
  const stage = doc.body.createDiv({ cls: 'canvas-wrapper canvas-art-ref-stage' });
  // Transparent rather than hidden: the painter skips hidden elements, and opacity is not inherited.
  stage.setCssStyles({ position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', zIndex: '-1', contain: 'none', overflow: 'visible' });
  stage.setCssProps({ '--zoom-multiplier': '1' });
  const board = stage.createDiv({ cls: 'canvas' });
  board.setCssStyles({ position: 'absolute', left: '0', top: '0', transform: 'none' });
  const origin = { x: Math.min(...nodes.map(node => node.x), 0), y: Math.min(...nodes.map(node => node.y), 0) };
  const elements = new Map<string, HTMLElement>();
  try {
    for (const node of nodes) elements.set(node.id, await build(app, board, node, origin, component));
    await doc.fonts?.ready;
  } catch (error) { component.unload(); stage.remove(); throw error; }
  const base = (): DOMRect => board.getBoundingClientRect();
  const toCanvas = (rect: DOMRect, at = base()): Rect => ({ x: rect.left - at.left + origin.x, y: rect.top - at.top + origin.y, width: rect.width, height: rect.height });
  const extents = new Map<string, Rect>(), media = new Map<string, Rect>();
  for (const [id, element] of elements) {
    const at = base();
    const box = element.querySelector('.image-embed');
    if (box) media.set(id, toCanvas(box.getBoundingClientRect(), at));
    const rects = [element, ...element.querySelectorAll<HTMLElement>('.canvas-group-label, .canvas-node-label')]
      .filter(part => part.getClientRects().length).map(part => toCanvas(part.getBoundingClientRect(), at));
    const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
    extents.set(id, { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y });
  }
  return {
    extents, media,
    paint(context, id) {
      const element = elements.get(id);
      if (!element) return;
      const at = base();
      context.save();
      context.translate(origin.x - at.left, origin.y - at.top);
      try { paintElement(context, element, 1); } finally { context.restore(); }
    },
    dispose() { component.unload(); stage.remove(); },
  };
}

/** A card or group with the same structure and classes Canvas gives it. */
async function build(app: App, board: HTMLElement, node: NodeData, origin: { x: number; y: number }, component: Component): Promise<HTMLElement> {
  const group = node.type === 'group';
  const element = board.createDiv({ cls: group ? 'canvas-node canvas-node-group' : 'canvas-node' });
  element.setCssStyles({ position: 'absolute', left: node.x - origin.x + 'px', top: node.y - origin.y + 'px', width: node.width + 'px', height: node.height + 'px', transform: 'none' });
  const color = typeof node.color === 'string' && node.color ? node.color : undefined;
  if (color) {
    element.addClasses(['is-themed', /^[1-6]$/.test(color) ? 'mod-canvas-color-' + color : 'mod-canvas-color-custom']);
    if (!/^[1-6]$/.test(color)) element.setCssProps({ '--canvas-color': color });
  }
  const content = element.createDiv('canvas-node-container').createDiv('canvas-node-content');
  if (group) {
    if (node.label) {
      const label = element.createDiv({ cls: 'canvas-group-label', text: node.label });
      const shade = color === undefined ? undefined : brightness(/^[1-6]$/.test(color) ? getComputedStyle(label).getPropertyValue('--canvas-color-' + color) : color, element.doc);
      // Canvas's own rule for label text on a colored label.
      if (shade !== undefined) label.addClass(shade >= 150 ? 'mod-foreground-dark' : 'mod-foreground-light');
    }
    return element;
  }
  const markdown = async (text: string, source: string, title?: string): Promise<void> => {
    content.addClass('markdown-embed');
    const view = content.createDiv('markdown-embed-content').createDiv('markdown-preview-view markdown-rendered');
    const sizer = view.createDiv('markdown-preview-sizer markdown-preview-section');
    if (title && element.doc.body.hasClass('show-inline-title')) sizer.createDiv('mod-header').createDiv({ cls: 'inline-title', text: title });
    await MarkdownRenderer.render(app, text, sizer.createDiv(), source, component);
    // Canvas's reading view marks bullets with their own element, which themes style; plain rendering leaves list markers.
    for (const list of sizer.querySelectorAll('ul')) {
      list.addClass('has-list-bullet');
      for (const item of list.children) if (item.tagName === 'LI' && !item.querySelector(':scope > .list-bullet')) item.prepend(createSpan('list-bullet'));
    }
  };
  const named = (name: string): void => {
    const center = content.createDiv({ text: name });
    center.setCssStyles({ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '16px', color: 'var(--text-muted)', textAlign: 'center', overflowWrap: 'anywhere' });
  };
  if (node.type === 'text') await markdown(typeof node.text === 'string' ? node.text : '', '');
  else if (node.type === 'file' && typeof node.file === 'string') {
    const file = app.vault.getAbstractFileByPath(node.file);
    const note = file instanceof TFile && file.extension === 'md';
    // Canvas names notes without their extension, and other files with it.
    element.createDiv({ cls: 'canvas-node-label', text: file instanceof TFile ? note ? file.basename : file.name : node.file });
    // The composite draws the image itself into the content box.
    if (isImagePath(node.file)) content.addClasses(['media-embed', 'image-embed']);
    else if (note) await markdown(section(app, file, await app.vault.cachedRead(file), node.subpath), file.path, file.basename);
    else named(file instanceof TFile ? file.name : node.file);
  } else if (node.type === 'link' && typeof node.url === 'string') {
    element.createDiv({ cls: 'canvas-node-label', text: node.url });
    named(node.url);
  }
  return element;
}

/** The part of a note a file card shows: the whole note without its properties, or the heading or block its subpath names. */
function section(app: App, file: TFile, text: string, subpath: unknown): string {
  const cache = app.metadataCache.getFileCache(file);
  const lines = text.split('\n');
  const from = (line: number, to = lines.length): string => lines.slice(line, to).join('\n');
  if (typeof subpath === 'string' && subpath.startsWith('#^')) {
    const block = cache?.blocks?.[subpath.slice(2)];
    if (block) return text.slice(block.position.start.offset, block.position.end.offset);
  } else if (typeof subpath === 'string' && subpath.startsWith('#')) {
    const name = subpath.slice(1).split('#').pop()!;
    const headings = cache?.headings ?? [];
    const index = headings.findIndex(heading => heading.heading === name);
    if (index >= 0) {
      const start = headings[index]!;
      const end = headings.slice(index + 1).find(heading => heading.level <= start.level);
      return from(start.position.start.line, end?.position.start.line);
    }
  }
  const properties = cache?.frontmatterPosition;
  return properties ? from(properties.end.line + 1) : text;
}

/** Canvas's brightness measure of a CSS color, from 0 to 255, or undefined when it is not a color. */
function brightness(color: string, doc: Document): number | undefined {
  const context = new (doc.defaultView ?? window).OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (!context || !color.trim()) return undefined;
  context.fillStyle = '#010203';
  context.fillStyle = color.trim();
  if (context.fillStyle === '#010203') return undefined;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return (r * 299 + g * 587 + b * 114) / 1000;
}

const px = (value: string): number => Number.parseFloat(value) || 0;
const visibleColor = (color: string): boolean => !!color && color !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(color) && !/\/\s*0\)$/.test(color);

/** Paint an element's boxes, then its children and text, in client coordinates. */
function paintElement(context: CanvasRenderingContext2D, element: Element, opacity: number): void {
  if (element.matches(skipped)) return;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return;
  const alpha = opacity * (Number.parseFloat(style.opacity) || 0);
  if (alpha <= 0) return;
  const boxes = style.display === 'inline' ? [...element.getClientRects()] : [element.getBoundingClientRect()];
  context.save();
  context.globalAlpha = alpha;
  for (const box of boxes) paintBox(context, box, style);
  pseudo(context, element, '::after');
  pseudo(context, element, '::before');
  if (element.tagName === 'LI' && element.parentElement?.tagName === 'OL' && boxes[0]) marker(context, element, boxes[0]);
  context.restore();
  context.save();
  if (style.overflow !== 'visible' && boxes[0]) {
    context.beginPath();
    context.roundRect(boxes[0].left, boxes[0].top, boxes[0].width, boxes[0].height, radii(style, boxes[0]));
    context.clip();
  }
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) paintText(context, child as Text, style, alpha);
    else if (child.nodeType === Node.ELEMENT_NODE) paintElement(context, child as Element, alpha);
  }
  context.restore();
}

function radii(style: CSSStyleDeclaration, box: DOMRect): number[] {
  const corner = (value: string): number => value.endsWith('%') ? px(value) / 100 * Math.min(box.width, box.height) : px(value);
  return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(corner);
}

function paintBox(context: CanvasRenderingContext2D, box: DOMRect, style: CSSStyleDeclaration): void {
  if (!box.width || !box.height) return;
  const corners = radii(style, box);
  if (visibleColor(style.backgroundColor)) {
    context.fillStyle = style.backgroundColor;
    context.beginPath(); context.roundRect(box.left, box.top, box.width, box.height, corners); context.fill();
  }
  const sides = (['Top', 'Right', 'Bottom', 'Left'] as const).map(side => ({
    width: style.getPropertyValue(`border-${side.toLowerCase()}-style`) === 'none' ? 0 : px(style.getPropertyValue(`border-${side.toLowerCase()}-width`)),
    color: style.getPropertyValue(`border-${side.toLowerCase()}-color`),
  }));
  const [top, right, bottom, left] = sides as [typeof sides[0], typeof sides[0], typeof sides[0], typeof sides[0]];
  if (sides.every(side => side.width === top.width && side.color === top.color)) {
    if (top.width && visibleColor(top.color)) stroke(context, box, top.width, top.color, corners);
  } else {
    // Mixed borders, as on quotes and rules, are drawn as straight edges.
    const edges: [typeof top, number, number, number, number][] = [
      [top, box.left, box.top, box.width, top.width], [bottom, box.left, box.bottom - bottom.width, box.width, bottom.width],
      [left, box.left, box.top, left.width, box.height], [right, box.right - right.width, box.top, right.width, box.height],
    ];
    for (const [side, x, y, width, height] of edges) if (side.width && visibleColor(side.color)) { context.fillStyle = side.color; context.fillRect(x, y, width, height); }
  }
  // Inset rings, which themes use for colored borders.
  for (const [, color, spread] of style.boxShadow.matchAll(/((?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)|#[0-9a-f]+)\s+0px\s+0px\s+0px\s+([\d.]+)px\s+inset/gi)) {
    if (visibleColor(color!)) stroke(context, box, px(spread!), color!, corners);
  }
}

/** A border of `width` inside the box. */
function stroke(context: CanvasRenderingContext2D, box: DOMRect, width: number, color: string, corners: number[]): void {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.beginPath();
  context.roundRect(box.left + width / 2, box.top + width / 2, box.width - width, box.height - width, corners.map(radius => Math.max(0, radius - width / 2)));
  context.stroke();
}

/** Positioned pseudo-elements with a fill, such as list bullets. */
function pseudo(context: CanvasRenderingContext2D, element: Element, which: '::before' | '::after'): void {
  const style = getComputedStyle(element, which);
  if (style.content === 'none' || style.display === 'none' || style.position !== 'absolute' || !visibleColor(style.backgroundColor)) return;
  const width = px(style.width), height = px(style.height);
  if (!width || !height) return;
  // An absolute pseudo-element is placed in its nearest positioned ancestor, starting with its own element.
  let holder: Element | null = element;
  while (holder && getComputedStyle(holder).position === 'static') holder = holder.parentElement;
  const at = (holder ?? element).getBoundingClientRect();
  const box = new DOMRect(at.left + px(style.left) + px(style.marginLeft), at.top + px(style.top) + px(style.marginTop), width, height);
  paintBox(context, box, style);
}

/** The number of an ordered list item, which the browser draws as a marker that cannot be measured. */
function marker(context: CanvasRenderingContext2D, item: Element, box: DOMRect): void {
  const list = item.parentElement as HTMLOListElement;
  const style = getComputedStyle(item);
  if (style.listStyleType !== 'decimal') return;
  const items = [...list.children].filter(child => child.tagName === 'LI');
  const marker = getComputedStyle(item, '::marker');
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = visibleColor(marker.color) ? marker.color : style.color;
  context.textAlign = 'right';
  const metrics = context.measureText('0');
  const line = px(style.lineHeight) || px(style.fontSize) * 1.5;
  context.fillText((list.start || 1) + items.indexOf(item) + '.', box.left - px(style.fontSize) * 0.3, box.top + (line + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2);
  context.textAlign = 'left';
}

function paintText(context: CanvasRenderingContext2D, text: Text, style: CSSStyleDeclaration, alpha: number): void {
  const value = text.data;
  if (!value.trim() || !visibleColor(style.color)) return;
  context.save();
  context.globalAlpha = alpha;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = style.color;
  context.textBaseline = 'alphabetic';
  if ('letterSpacing' in context && style.letterSpacing !== 'normal') context.letterSpacing = style.letterSpacing;
  const transform = (part: string): string => style.textTransform === 'uppercase' ? part.toUpperCase() : style.textTransform === 'lowercase' ? part.toLowerCase() : part;
  const underline = style.textDecorationLine.includes('underline'), through = style.textDecorationLine.includes('line-through');
  const range = text.ownerDocument.createRange();
  // Words keep their place from the browser's own line breaking; a word split across lines is drawn a character at a time.
  const draw = (start: number, end: number): void => {
    range.setStart(text, start); range.setEnd(text, end);
    const rects = range.getClientRects();
    if (!rects.length) return;
    if (rects.length > 1 && end - start > 1) { for (let index = start; index < end; index++) draw(index, index + 1); return; }
    const part = transform(value.slice(start, end));
    if (!part) return;
    const rect = rects[0]!;
    const metrics = context.measureText(part);
    const baseline = rect.top + (rect.height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
    context.fillText(part, rect.left, baseline);
    if (underline || through) {
      const y = underline ? baseline + Math.max(1, metrics.fontBoundingBoxDescent / 3) : baseline - metrics.fontBoundingBoxAscent / 3;
      context.fillRect(rect.left, y, metrics.width, Math.max(1, px(style.fontSize) / 16));
    }
  };
  for (const match of value.matchAll(/\S+/g)) draw(match.index, match.index + match[0].length);
  context.restore();
}
