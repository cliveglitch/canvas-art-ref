import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';
import { memoryCanvas, pluginData } from './fakes.mjs';

const { CopyImage, ImageSizes, compositeContents, planComposite, pixelBudget, obsidian: { TFile, notices } } = api;
const image = (id, x = 0, y = 0, width = 100, height = 100) => ({ id, x, y, width, height, type: 'file', file: id + '.png' });
const group = (id, x, y, width, height, label = id) => ({ id, type: 'group', label, x, y, width, height });
const text = (id, x = 0, y = 0, width = 100, height = 100) => ({ id, type: 'text', text: id, x, y, width, height });

/**
 * Copy image over the in-memory canvas, with every image 200 × 200. The output records what reaches the clipboard:
 * a file's path, or a drawn composite. Cards lay out at their bounds, and group labels take 30 pixels above the group.
 */
async function fixture({ missing = [], fail, settings = {}, canWrite = true } = {}) {
  const canvas = memoryCanvas();
  // No margin unless a test asks for one, so sizes below are the drawn content alone.
  const { data } = await pluginData({ copyMargin: 0, ...settings });
  const app = { vault: { getAbstractFileByPath: path => missing.includes(path) ? null : new TFile(path) } };
  const copied = [], laidOut = [], disposed = [], cardOptions = [];
  const output = {
    canWrite: () => canWrite,
    async write(png) { if (fail) throw new Error(fail); copied.push(await png); },
    async png(file) { return file.path; },
    async cards(nodes, source, options) {
      laidOut.push(nodes.map(node => node.id));
      cardOptions.push(options);
      const extents = new Map(nodes.map(node => [node.id, node.type === 'group' ? { x: node.x, y: node.y - 30, width: node.width, height: node.height + 30 } : node]));
      return { extents, window: undefined, paint() {}, dispose: () => disposed.push(true) };
    },
    async draw(composite) { return composite; },
  };
  const copy = new CopyImage(app, canvas, data, new ImageSizes(app, async () => ({ width: 200, height: 200 })), output);
  return { canvas, copy, copied, laidOut, disposed, data, output, cardOptions };
}
/** The menu items Copy image adds, with a way to click each. */
function menuOf(copy, board, clicked) {
  const items = [];
  const menu = { addItem(build) { const item = { setTitle(title) { this.title = title; return this; }, setIcon() { return this; }, onClick(callback) { this.click = callback; return this; } }; build(item); items.push(item); return menu; } };
  copy.menu(menu, board, clicked);
  return items;
}
const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(resolve => setImmediate(resolve)); };

test('Copy image targets exactly one selected image, including the only image in a selected group', async () => {
  const { canvas, copy } = await fixture();
  const board = canvas.board([group('g', 0, 0, 500, 500), image('inside', 10, 50), image('a', 600, 0), image('b', 800, 0), text('note', 0, 600)]);
  assert.equal(copy.choose(board).single, undefined, 'nothing selected');
  board.selection = new Set(['a', 'note']);
  assert.equal(copy.choose(board).single?.id, 'a', 'other cards alongside do not count');
  board.selection = new Set(['a', 'b']);
  assert.equal(copy.choose(board).single, undefined, 'several images');
  assert.equal(copy.choose(board, 'inside').single?.id, 'inside', 'a right-clicked card outside the selection replaces it');
  board.selection = new Set(['g']);
  assert.equal(copy.choose(board).single?.id, 'inside');
});

test('Copy as one image is offered for anything more than one image, and the menu offers each copy only when it applies', async () => {
  const { canvas, copy, data } = await fixture();
  const board = canvas.board([group('g', 0, 0, 500, 500), image('inside', 10, 50), group('empty', 0, 600, 100, 100), image('a', 600, 0), image('b', 800, 0), text('note', 1000, 0)]);
  const titles = ids => { board.selection = new Set(ids); return menuOf(copy, board).map(item => item.title); };
  assert.deepEqual(titles(['a']), ['Copy image']);
  assert.deepEqual(titles(['a', 'b']), ['Copy as one image']);
  assert.deepEqual(titles(['g']), ['Copy image', 'Copy as one image'], 'a group frames even a single image');
  assert.deepEqual(titles(['a', 'note']), ['Copy image', 'Copy as one image'], 'an image with a card');
  assert.deepEqual(titles(['note']), ['Copy as one image'], 'a card alone');
  assert.deepEqual(titles(['empty']), ['Copy as one image'], 'a group alone, for its frame and name');
  await data.setCopyCards(false);
  assert.deepEqual(titles(['empty']), [], 'with cards off, an empty group has nothing to copy');
  assert.deepEqual(titles(['a', 'note']), ['Copy image'], 'with cards off, only images count');
  assert.deepEqual(titles(['note']), []);
});

test('copying draws groups and cards with their labels, and lays them out only while drawing', async () => {
  const { canvas, copy, copied, laidOut, disposed } = await fixture();
  const board = canvas.board([group('g', 0, 0, 400, 300), image('a', 20, 40), text('note', 200, 40), group('inner', 150, 20, 200, 200), image('outside', 600, 0)], { selected: ['g'] });
  board.readonly = true;
  menuOf(copy, board).find(item => item.title === 'Copy as one image').click();
  await settle();
  assert.deepEqual(laidOut, [['g', 'inner', 'a', 'note']], 'image cards are laid out for their frames');
  assert.equal(disposed.length, 1);
  const [composite] = copied;
  // The label reaches 30 above the group; with a card drawn, the picture is at least twice canvas size.
  assert.deepEqual([composite.width, composite.height, composite.origin], [800, 660, { x: 0, y: -30 }]);
  assert.deepEqual(composite.layers.map(layer => layer.kind + ':' + layer.id), ['card:g', 'card:inner', 'image:a', 'card:note'], 'groups behind, then file order');
  assert.equal(notices.at(-1), 'Copied as one 800 × 660 image.');
});

test('with cards off, a composite has only images, framed by selected groups', async () => {
  const { canvas, copy, copied, laidOut } = await fixture({ settings: { copyCards: false } });
  canvas.board([group('g', 0, 0, 400, 300), image('a', 20, 40), text('note', 200, 40), image('b', 200, 160)], { selected: ['g'] });
  copy.command().checkCallback(false);
  await settle();
  assert.deepEqual(laidOut, []);
  assert.deepEqual(copied[0].layers.map(layer => layer.id), ['a', 'b']);
  assert.deepEqual([copied[0].width, copied[0].height], [800, 600]);
});

test('one command, for one hotkey, copies a single image as itself and anything more as one image', async () => {
  const { canvas, copy, copied } = await fixture();
  const command = copy.command();
  assert.equal(command.id, 'copy-images');
  assert.equal(command.checkCallback(true), false, 'no active canvas');
  const board = canvas.board([group('g', -50, -50, 200, 200), image('a'), image('b', 200), text('note', 400, 0)], { selected: [] });
  board.readonly = true;
  assert.equal(command.checkCallback(true), false, 'nothing selected');
  const run = async ids => { board.selection = new Set(ids); assert.equal(command.checkCallback(false), true); await settle(); return copied.at(-1); };
  assert.equal(await run(['b']), 'b.png');
  assert.equal((await run(['a', 'b'])).width, 600);
  assert.deepEqual((await run(['note'])).layers, [{ kind: 'card', id: 'note' }]);
  assert.deepEqual((await run(['g'])).layers.map(layer => layer.id), ['g', 'a'], 'a group with one image is copied with its frame');
});

test('a missing file or a failed clipboard write shows a notice, and laid-out cards are cleaned up', async () => {
  const { copy, copied } = await fixture({ missing: ['a.png'] });
  await copy.copy(image('a'));
  assert.equal(notices.at(-1), 'The image is missing: a.png');
  assert.deepEqual(copied, []);
  const failing = await fixture({ fail: 'This device cannot copy images.' });
  await failing.copy.copy(image('b'));
  assert.equal(notices.at(-1), 'This device cannot copy images.');
  const board = failing.canvas.board([image('a'), text('note', 200)], { selected: ['a', 'note'] });
  await failing.copy.copyComposite(failing.copy.choose(board).composite);
  assert.equal(notices.at(-1), 'This device cannot copy images.');
  assert.equal(failing.disposed.length, 1);
});

test('a composite matches the sharpest image, capped at the size limit', () => {
  const sizes = new Map([['a.png', { width: 400, height: 200 }], ['b.png', { width: 100, height: 100 }]]);
  const nodes = [image('a', 0, 0, 200, 100), image('b', 300, 0, 100, 100)];
  const contents = compositeContents(nodes, new Set(['a', 'b']), true);
  const sharp = planComposite(contents, sizes, 4096);
  assert.deepEqual([sharp.width, sharp.height, sharp.scale], [800, 200, 2], 'a is shown at half its natural size, so the picture is drawn at 2×');
  assert.deepEqual(sharp.layers[1], { kind: 'image', id: 'b', file: 'b.png', natural: { width: 100, height: 100 }, framed: false, x: 300, y: 0, width: 100, height: 100 });
  const capped = planComposite(contents, sizes, 400);
  assert.deepEqual([capped.width, capped.height], [400, 100]);
  const low = planComposite(compositeContents([...nodes, text('note', 0, 200)], new Set(['b', 'note']), true), sizes, 4096, { extents: new Map([['note', text('note', 0, 200)]]) });
  assert.equal(low.scale, 2, 'cards are drawn at least at twice canvas size');
});

test('a composite fits each image in its card, draws in canvas order, and is framed by selected groups', () => {
  const sizes = new Map([['wide.png', { width: 200, height: 100 }], ['top.png', { width: 100, height: 100 }]]);
  // The wide image sits in a square card, so it is centered vertically; top.png is later in the file, so it is drawn last.
  const nodes = [group('g', -100, -100, 400, 400), { ...image('wide', 0, 0, 100, 100), file: 'wide.png' }, { ...image('top', 50, 50, 100, 100), file: 'top.png' }, text('note', 0, 0, 50, 50)];
  const composite = planComposite(compositeContents(nodes, new Set(['top', 'g']), false), sizes, 4096);
  assert.deepEqual([composite.width, composite.height, composite.origin], [800, 800, { x: -100, y: -100 }]);
  assert.deepEqual(composite.layers, [
    { kind: 'image', id: 'wide', file: 'wide.png', natural: { width: 200, height: 100 }, framed: false, x: 0, y: 25, width: 100, height: 50 },
    { kind: 'image', id: 'top', file: 'top.png', natural: { width: 100, height: 100 }, framed: false, x: 50, y: 50, width: 100, height: 100 },
  ]);
  assert.throws(() => planComposite(compositeContents(nodes, new Set(), true), sizes, 4096), /Select images, cards or a group/);
});

test('with cards on, a selected group brings in its nested groups and the cards fully inside it', () => {
  const nodes = [group('outer', 0, 0, 500, 500), group('nested', 10, 10, 100, 100), group('across', 450, 450, 200, 200), text('in', 200, 200), text('half', 480, 0), image('img', 300, 300)];
  const contents = compositeContents(nodes, new Set(['outer']), true);
  assert.deepEqual([contents.groups, contents.cards, contents.images].map(list => list.map(node => node.id)), [['outer', 'nested'], ['in'], ['img']]);
});

test('with cards drawn, an image fills the box inside its frame', () => {
  const sizes = new Map([['a.png', { width: 400, height: 200 }]]);
  const contents = compositeContents([image('a', 0, 0, 208, 108)], new Set(['a']), true);
  const composite = planComposite(contents, sizes, 4096, { extents: new Map([['a', { x: 0, y: -20, width: 208, height: 128 }]]), media: new Map([['a', { x: 4, y: 4, width: 200, height: 100 }]]) });
  assert.deepEqual(composite.layers, [{ kind: 'image', id: 'a', file: 'a.png', natural: { width: 400, height: 200 }, framed: true, x: 4, y: 4, width: 200, height: 100 }]);
  assert.deepEqual([composite.width, composite.height, composite.origin], [416, 256, { x: 0, y: -20 }], 'drawn at the image\'s 2×, with room for its name');
});

test('one copy runs at a time, and nothing is shown after the plugin is turned off', async () => {
  const { canvas, copy, copied, output } = await fixture();
  let finish;
  output.draw = composite => new Promise(resolve => { finish = () => resolve(composite); });
  const board = canvas.board([image('a'), image('b', 200)], { selected: ['a', 'b'] });
  const first = copy.copyComposite(copy.choose(board).composite);
  await settle();
  await copy.copy(image('a'));
  assert.equal(notices.at(-1), 'Already copying. Try again when it finishes.');
  copy.stop();
  const before = notices.length;
  finish(); await first;
  assert.equal(notices.length, before, 'no notice after unload');
  assert.equal(copied.length, 1);
});

test('a composite stays within the pixel budget, and frames and names keep text at least twice canvas size', () => {
  const sizes = new Map([['a.png', { width: 20000, height: 20000 }], ['small.png', { width: 50, height: 50 }]]);
  const huge = planComposite(compositeContents([image('a', 0, 0, 1000, 1000)], new Set(['a']), false), sizes, 16384);
  assert.ok(huge.width * huge.height <= pixelBudget.desktop && huge.width > 11000, 'a square at the largest size is cut to the budget');
  const wide = planComposite(compositeContents([image('a', 0, 0, 1988, 1000)], new Set(['a']), false), sizes, 16384, {}, pixelBudget.mobile);
  assert.ok(wide.width * wide.height <= pixelBudget.mobile, 'whole-pixel rounding stays within a smaller budget');
  const framed = planComposite(compositeContents([image('small', 0, 0, 400, 400)], new Set(['small']), true), sizes, 4096, { extents: new Map([['small', { x: 0, y: -20, width: 400, height: 420 }]]) });
  assert.equal(framed.scale, 2, 'an enlarged image\'s frame and name are still drawn at 2×');
  assert.throws(() => planComposite(compositeContents([group('empty', 0, 0, 100, 100)], new Set(['empty']), true), sizes, 4096), /Select images, cards or a group/, 'a group that is not drawn has nothing to show');
});

test('nothing is offered on a device that cannot copy images', async () => {
  const { canvas, copy } = await fixture({ canWrite: false });
  const board = canvas.board([image('a'), image('b', 200)], { selected: ['a', 'b'] });
  assert.deepEqual(menuOf(copy, board), []);
  assert.equal(copy.command().checkCallback(true), false);
});

test('a refused clipboard write keeps the copy locked until the image is ready', async () => {
  const { copy, output } = await fixture({ fail: 'Keep Obsidian in front until copying finishes, then try again.' });
  let finish;
  output.png = file => new Promise(resolve => { finish = () => resolve(file.path); });
  const first = copy.copy(image('a'));
  await settle();
  await copy.copy(image('b'));
  assert.equal(notices.at(-1), 'Already copying. Try again when it finishes.');
  finish(); await first;
  assert.equal(notices.at(-1), 'Keep Obsidian in front until copying finishes, then try again.');
});

test('the margin adds transparent space around the picture, and image names follow their setting', async () => {
  const { canvas, copy, copied, cardOptions } = await fixture({ settings: { copyMargin: 10, copyNames: false } });
  canvas.board([image('a'), text('note', 200)], { selected: ['a', 'note'] });
  copy.command().checkCallback(false);
  await settle();
  // 300 × 100 of cards plus 10 on each side, drawn at 2×.
  assert.deepEqual([copied[0].width, copied[0].height, copied[0].origin], [640, 240, { x: -10, y: -10 }]);
  assert.deepEqual(cardOptions, [{ imageNames: false }]);
});

test('a selection with no size is refused even with a margin', () => {
  const sizes = new Map([['a.png', { width: 100, height: 100 }], ['b.png', { width: 100, height: 100 }]]);
  const flat = [image('a', 0, 0, 0, 100), image('b', 0, 50, 0, 100)];
  assert.throws(() => planComposite(compositeContents(flat, new Set(['a', 'b']), false), sizes, 4096, {}, pixelBudget.desktop, 16), /The selection has no size/);
});
