import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';
import { memoryCanvas } from './fakes.mjs';

const { CopyImage, obsidian: { TFile, notices } } = api;
const image = (id, x = 0, y = 0) => ({ id, x, y, width: 100, height: 100, type: 'file', file: id + '.png' });
const group = (id, x, y, width, height) => ({ id, type: 'group', label: id, x, y, width, height });

/** Copy image over the in-memory canvas, recording the files written to the clipboard. `missing` files are not in the vault. */
function fixture({ missing = [], fail } = {}) {
  const canvas = memoryCanvas();
  const app = { vault: { getAbstractFileByPath: path => missing.includes(path) ? null : new TFile(path) } };
  const written = [];
  const copy = new CopyImage(app, canvas, async file => { if (fail) throw new Error(fail); written.push(file.path); });
  return { canvas, copy, written };
}
/** The menu items Copy image adds, as titles, with a way to click one. */
function menuOf(copy, board, clicked) {
  const items = [];
  const menu = { addItem(build) { const item = { setTitle(title) { this.title = title; return this; }, setIcon() { return this; }, onClick(callback) { this.click = callback; return this; } }; build(item); items.push(item); return menu; } };
  copy.menu(menu, board, clicked);
  return items;
}

test('Copy image targets exactly one selected image, including the only image in a selected group', () => {
  const { canvas, copy } = fixture();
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

test('the menu item and command copy the image file, on read-only canvases too', async () => {
  const { canvas, copy, written } = fixture();
  const command = copy.command();
  assert.equal(command.checkCallback(true), false, 'no active canvas');
  const board = canvas.board([image('a'), image('b', 200)], { selected: ['a', 'b'] });
  assert.equal(command.checkCallback(true), false, 'several images');
  assert.deepEqual(menuOf(copy, board), []);
  board.selection = new Set(['b']);
  board.readonly = true;
  assert.equal(command.checkCallback(true), true);
  const [item] = menuOf(copy, board);
  assert.equal(item.title, 'Copy image');
  item.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(written, ['b.png']);
  assert.equal(notices.at(-1), 'Image copied.');
});

test('a missing file or a failed clipboard write shows a notice', async () => {
  const { copy, written } = fixture({ missing: ['a.png'] });
  await copy.copy(image('a'));
  assert.equal(notices.at(-1), 'The image is missing: a.png');
  assert.deepEqual(written, []);
  await fixture({ fail: 'This device cannot copy images.' }).copy.copy(image('b'));
  assert.equal(notices.at(-1), 'This device cannot copy images.');
});
