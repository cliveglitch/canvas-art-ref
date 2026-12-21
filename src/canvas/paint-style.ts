// Reading computed CSS values for the card painter. Nothing here touches the DOM, so node tests cover it.

/** A CSS length in pixels, or 0. */
export const px = (value: string): number => Number.parseFloat(value) || 0;

// A zero alpha as the fourth comma-separated value, or after a slash: rgba(r, g, b, 0), rgb(r g b / 0), oklch(… / 0%).
const zeroAlpha = /^rgba\((?:[^,]*,){3}\s*0(?:\.0+)?\)$|\/\s*0(?:\.0+)?%?\)$/;
/** Whether a resolved CSS color paints anything. Solid colors whose last channel is 0, such as black, are visible. */
export const visibleColor = (color: string): boolean => !!color && color !== 'transparent' && !zeroAlpha.test(color.trim());

/** The brightness Canvas uses, from 0 to 255, of a resolved visible `rgb()` color; undefined otherwise. */
export function brightness(color: string): number | undefined {
  if (!visibleColor(color)) return undefined;
  const channels = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(color);
  if (!channels) return undefined;
  const [r, g, b] = channels.slice(1).map(Number) as [number, number, number];
  return (r * 299 + g * 587 + b * 114) / 1000;
}

/** Corner radii in pixels, top left first and clockwise, resolving percentages against the box. */
export function radii(corners: [string, string, string, string], box: { width: number; height: number }): number[] {
  return corners.map(value => value.endsWith('%') ? px(value) / 100 * Math.min(box.width, box.height) : px(value));
}

// Intl.Segmenter is newer than this project's TypeScript library target, so only the part used here is typed.
type Segmenter = { segment(text: string): Iterable<{ index: number }> };
const Segmenter = (Intl as unknown as { Segmenter?: new (locale: undefined, options: { granularity: 'grapheme' }) => Segmenter }).Segmenter;
const segmenter = Segmenter ? new Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

/** Where each character a reader sees starts in `word`, so emoji and accents are never split. */
export function graphemeStarts(word: string): number[] {
  if (segmenter) return [...segmenter.segment(word)].map(part => part.index);
  const starts: number[] = [];
  let offset = 0;
  for (const char of word) { starts.push(offset); offset += char.length; }
  return starts;
}
