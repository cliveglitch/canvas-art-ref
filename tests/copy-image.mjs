import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';
import { memoryCanvas, pluginData } from './fakes.mjs';

const { CopyImage, ImageSizes, planComposite, obsidian: { TFile, notices } } = api;
const image = (id, x = 0, y = 0, width = 100, height = 100) => ({ id, x, y, width, height, type: 'file', file: id + '.png' });
const group = (id, x, y, width, height) => ({ id, type: 'group', label: id, x, y, width, height });

/** Copy image over the in-memory canvas, with every image 200 × 200, recording what reaches the clipboard. `missing` files are not in the vault. */
async function fixture({ missing = [], fail, limit } = {}) {
  const canvas = memoryCanvas();
  const { data } = await pluginData(limit ? { copyLimit: limit } : {});
  const app = { vault: { getAbstractFileByPath: path => missing.includes(path) ? null : new TFile(path) } };
  const copied = [];
  const clipboard = {
    async file(file) { if (fail) throw new Error(fail); copied.push(file.path); },
    async composite(composite) { if (fail) throw new Error(fail); copied.push(composite); },
  };
  const copy = new CopyImage(app, canvas, data, new ImageSizes(app, async () => ({ width: 200, height: 200 })), clipboard);
  return { canvas, copy, copied };
}
/** The menu items Copy image adds, with a way to click each. */
function menuOf(copy, board, clicked) {
  const items = [];
  const menu = { addItem(build) { const item = { setTitle(title) { this.title = title; return this; }, setIcon() { return this; }, onClick(callback) { this.click = callback; return this; } }; build(item); items.push(item); return menu; } };
  copy.menu(menu, board, clicked);
  return items;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('Copy image targets exactly one selected image, including the only image in a selected group', async () => {
  const { canvas, copy } = await fixture();
  const board = canvas.board([group('g', 0, 0, 500, 500), image('inside', 10, 50), image('a', 600, 0), image('b', 800, 0), { id: 'note', type: 'text', x: 0, y: 600, width: 100, height: 100 }]);
  assert.equal(copy.target(board), undefined, 'nothing selected');
  board.selection = new Set(['a', 'note']);
  assert.equal(copy.target(board)?.id, 'a', 'other cards alongside do not count');
  board.selection = new Set(['a', 'b']);
  assert.equal(copy.target(board), undefined, 'several images');
  assert.equal(copy.target(board, 'inside')?.id, 'inside', 'a right-clicked card outside the selection replaces it');
  board.selection = new Set(['g']);
  assert.equal(copy.target(board)?.id, 'inside');
});

test('Copy as one image targets several images, or a group with images, and the menu offers each copy only when it applies', async () => {
  const { canvas, copy } = await fixture();
  const board = canvas.board([group('g', 0, 0, 500, 500), image('inside', 10, 50), group('empty', 0, 600, 100, 100), image('a', 600, 0), image('b', 800, 0)]);
  const titles = clicked => menuOf(copy, board, clicked).map(item => item.title);
  board.selection = new Set(['a']);
  assert.deepEqual(titles(), ['Copy image']);
  board.selection = new Set(['a', 'b']);
  assert.deepEqual(titles(), ['Copy as one image']);
  assert.deepEqual(copy.compositeTarget(board).images.map(node => node.id), ['a', 'b']);
  board.selection = new Set(['g']);
  assert.deepEqual(titles(), ['Copy image', 'Copy as one image'], 'a group frames even a single image');
  board.selection = new Set(['empty']);
  assert.deepEqual(titles(), []);
});

test('the menu items copy, on read-only canvases too', async () => {
  const { canvas, copy, copied } = await fixture();
  const board = canvas.board([image('a'), image('b', 200)], { selected: ['b'] });
  board.readonly = true;
  menuOf(copy, board)[0].click();
  await settle();
  assert.deepEqual(copied, ['b.png']);
  assert.equal(notices.at(-1), 'Image copied.');
  board.selection = new Set(['a', 'b']);
  menuOf(copy, board)[0].click();
  await settle(); await settle();
  assert.deepEqual(copied[1], { width: 600, height: 200, draws: [{ file: 'a.png', x: 0, y: 0, width: 200, height: 200 }, { file: 'b.png', x: 400, y: 0, width: 200, height: 200 }] });
  assert.equal(notices.at(-1), 'Copied as one 600 × 200 image.');
});

test('one command, for one hotkey, copies a single image as itself and several images or a group as one image', async () => {
  const { canvas, copy, copied } = await fixture();
  const command = copy.command();
  assert.equal(command.id, 'copy-images');
  assert.equal(command.checkCallback(true), false, 'no active canvas');
  const board = canvas.board([group('g', -50, -50, 200, 200), image('a'), image('b', 200), { id: 'note', type: 'text', x: 400, y: 0, width: 100, height: 100 }], { selected: ['note'] });
  board.readonly = true;
  assert.equal(command.checkCallback(true), false, 'no images selected');
  const run = async ids => { board.selection = new Set(ids); assert.equal(command.checkCallback(false), true); await settle(); await settle(); return copied.at(-1); };
  assert.equal(await run(['b']), 'b.png');
  assert.deepEqual([(await run(['a', 'b'])).width, copied.at(-1).height], [600, 200]);
  assert.deepEqual([(await run(['g'])).width, copied.at(-1).height], [400, 400], 'a group with one image is copied with its frame');
});

test('a missing file or a failed clipboard write shows a notice', async () => {
  const { copy, copied } = await fixture({ missing: ['a.png'] });
  await copy.copy(image('a'));
  assert.equal(notices.at(-1), 'The image is missing: a.png');
  assert.deepEqual(copied, []);
  const failing = await fixture({ fail: 'This device cannot copy images.' });
  await failing.copy.copy(image('b'));
  assert.equal(notices.at(-1), 'This device cannot copy images.');
  const board = failing.canvas.board([image('a'), image('b', 200)], { selected: ['a', 'b'] });
  await failing.copy.copyComposite(failing.copy.compositeTarget(board));
  assert.equal(notices.at(-1), 'This device cannot copy images.');
});

test('a composite matches the sharpest image, capped at the size limit', () => {
  const sizes = new Map([['a.png', { width: 400, height: 200 }], ['b.png', { width: 100, height: 100 }]]);
  const nodes = [image('a', 0, 0, 200, 100), image('b', 300, 0, 100, 100)];
  const sharp = planComposite(nodes, new Set(['a', 'b']), sizes, 4096);
  assert.deepEqual([sharp.width, sharp.height], [800, 200], 'a is shown at half its natural size, so the picture is drawn at 2×');
  assert.deepEqual(sharp.draws[1], { file: 'b.png', x: 600, y: 0, width: 200, height: 200 });
  const capped = planComposite(nodes, new Set(['a', 'b']), sizes, 400);
  assert.deepEqual([capped.width, capped.height], [400, 100]);
});

test('a composite fits each image in its card, draws in canvas order, and is framed by selected groups', () => {
  const sizes = new Map([['wide.png', { width: 200, height: 100 }], ['top.png', { width: 100, height: 100 }]]);
  // The wide image sits in a square card, so it is centered vertically; top.png is later in the file, so it is drawn last.
  const nodes = [group('g', -100, -100, 400, 400), { ...image('wide', 0, 0, 100, 100), file: 'wide.png' }, { ...image('top', 50, 50, 100, 100), file: 'top.png' }, { id: 'note', type: 'text', x: 0, y: 0, width: 50, height: 50 }];
  const composite = planComposite(nodes, new Set(['top', 'g']), sizes, 4096);
  assert.deepEqual([composite.width, composite.height], [800, 800]);
  assert.deepEqual(composite.draws, [
    { file: 'wide.png', x: 200, y: 250, width: 200, height: 100 },
    { file: 'top.png', x: 300, y: 300, width: 200, height: 200 },
  ]);
  assert.throws(() => planComposite(nodes, new Set(['note']), sizes, 4096), /Select images/);
});
