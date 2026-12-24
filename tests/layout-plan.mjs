import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';

const image = (id, x = 0, y = 0, width = 100, height = 100) => ({ id, x, y, width, height, type: 'file', file: id + '.png' });
const group = (id, x, y, width, height) => ({ id, type: 'group', label: id, x, y, width, height });
const note = (id, x, y, width = 100, height = 100) => ({ id, type: 'text', text: id, x, y, width, height });
const close = (a, b) => assert.ok(Math.abs(a - b) < .000001, `${a} != ${b}`);
const overlaps = (a, b, gap = 0) => a.x < b.x + b.width + gap && a.x + a.width + gap > b.x && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
/** Plan an operation on `nodes`, selecting their images unless told otherwise. Natural sizes default to each card's own proportions. */
function plan(nodes, operation, { selection = nodes.filter(node => node.type === 'file'), natural = {}, ...options } = {}) {
  const sizes = new Map(nodes.filter(node => node.type === 'file').map(node => [node.file, natural[node.id] ?? { width: node.width, height: node.height }]));
  return api.planLayout({ data: { nodes, edges: [] }, selection, operation, sizes, ...options });
}
/** Ids in reading order of their planned positions. */
const readingOrder = (changes, ids) => [...ids].sort((a, b) => changes.get(a).y - changes.get(b).y || changes.get(a).x - changes.get(b).x);

const nodes = [image('wide', -50, 20, 200, 100), image('tall', 200, -100, 100, 200), image('square', 400, 300, 90, 90)];
const natural = { wide: { width: 1000, height: 500 }, tall: { width: 100, height: 200 }, square: { width: 300, height: 300 } };

test('packing keeps every image and its proportions, with no overlap or collisions with other cards', () => {
  const images = Array.from({ length: 70 }, (_, i) => image('image' + i, i * 70, i % 4 * 60, 30 + i % 7 * 29, 50 + i % 5 * 37));
  const context = note('context', 40, 60, 240, 300);
  const { changes } = plan([...images, context], { kind: 'pack' }, { gap: 12 });
  assert.equal(changes.size, images.length);
  for (const original of images) {
    const rect = changes.get(original.id);
    close(rect.width, original.width); close(rect.height, original.height);
    assert.equal(overlaps(rect, context, 12), false);
    for (const [otherId, other] of changes) if (otherId !== original.id) assert.equal(overlaps(rect, other, 12), false);
  }
  assert.deepEqual(plan([...images, context], { kind: 'pack' }, { gap: 12 }).changes, changes);
});

test('optimal packing responds to a wide or tall viewport', () => {
  const input = Array.from({ length: 24 }, (_, index) => image(String(index), index * 110, 0));
  const wide = api.bounds([...plan(input, { kind: 'pack' }, { gap: 10, aspect: 3 }).changes.values()]);
  const tall = api.bounds([...plan(input, { kind: 'pack' }, { gap: 10, aspect: 1 / 3 }).changes.values()]);
  assert.ok(wide.width / wide.height > tall.width / tall.height);
});

const randomImages = (count, seed = 7) => {
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  return Array.from({ length: count }, (_, index) => image(String(index), index * 50, 0, 120 + random() * 400, 120 + random() * 400));
};
/** The share of the collage's box covered by images, counting the spacing after each as covered. */
const filled = (rects, gap) => {
  const box = api.bounds(rects);
  return rects.reduce((sum, rect) => sum + (rect.width + gap) * (rect.height + gap), 0) / ((box.width + gap) * (box.height + gap));
};

test('optimal packing leaves little empty space, near the shape of the viewport', () => {
  const columns = randomImages(45).map(item => ({ ...item, width: 400 }));
  for (const [input, least] of [[randomImages(17), .92], [randomImages(45), .91], [randomImages(80), .91], [columns, .97]]) {
    for (const aspect of [.6, 1, 1.8]) {
      const rects = [...plan(input, { kind: 'pack' }, { gap: 24, aspect }).changes.values()], box = api.bounds(rects);
      assert.ok(filled(rects, 24) >= least, `${input.length} images fill only ${filled(rects, 24)}`);
      assert.ok(Math.abs(Math.log(box.width / box.height / aspect)) < .3, `${box.width / box.height} for a viewport of ${aspect}`);
    }
  }
});

test('sorted arrangements follow the viewport instead of the current spread', () => {
  const box = api.bounds([...plan(Array.from({ length: 30 }, (_, index) => image(String(index), index * 500)), { kind: 'arrange', mode: 'name' }, { gap: 10, aspect: 1.2 }).changes.values()]);
  assert.deepEqual([box.width, box.height], [650, 540]);
});

test('Compact images forms a solid block, keeping proportions, total area and relative sizes', () => {
  const input = randomImages(30);
  input[0].width = 1400; input[0].height = 1000;
  for (const gap of [0, 24]) {
    const { changes } = plan(input, { kind: 'compact' }, { gap, aspect: 1.6 }), rects = [...changes.values()];
    close(filled(rects, gap), 1);
    for (const [index, rect] of rects.entries()) for (const other of rects.slice(0, index)) assert.equal(overlaps(rect, other, gap - 1e-6), false);
    const total = list => list.reduce((sum, rect) => sum + rect.width * rect.height, 0);
    assert.ok(Math.abs(total(rects) / total(input) - 1) < 1e-6);
    for (const original of input) {
      const rect = changes.get(original.id), scale = rect.width / original.width;
      close(rect.width / rect.height, original.width / original.height);
      assert.ok(scale > .7 && scale < 1.4, `${original.id} was scaled by ${scale}`);
    }
    const box = api.bounds(rects);
    assert.ok(Math.abs(Math.log(box.width / box.height / 1.6)) < .4);
  }
});

test('Compact images leaves a solid block alone, avoids other cards and refits the group', () => {
  const input = [group('g', -100, -100, 9000, 2000), ...randomImages(20)];
  const changes = plan(input, { kind: 'compact' }, { gap: 20 }).changes;
  // Canvas keeps whole pixels.
  const applied = input.map(node => ({ ...node, ...Object.fromEntries(Object.entries(changes.get(node.id)).map(([key, value]) => [key, Math.round(value)])) }));
  for (const [id, rect] of plan(applied, { kind: 'compact' }, { gap: 20 }).changes) {
    const before = applied.find(node => node.id === id);
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(rect[key] - before[key]) <= 3, `${id} ${key} changed`);
  }
  const box = api.bounds([...changes].filter(([id]) => id !== 'g').map(([, rect]) => rect));
  close(changes.get('g').x, Math.floor(box.x - 20)); close(changes.get('g').y, Math.floor(box.y - 40));
  const context = note('context', 200, 200);
  for (const [id, rect] of plan([...input, context], { kind: 'compact' }, { gap: 20 }).changes) if (id !== 'g') assert.equal(overlaps(rect, context, 20 - 1e-6), false);
});

/** The cards as Canvas stores them after a plan, in whole pixels. */
const apply = (cards, changes) => cards.map(card => ({ ...card, ...Object.fromEntries(Object.entries(changes.get(card.id)).map(([key, value]) => [key, Math.round(value)])) }));

test('Compact images keeps sizes and total area even with wide spacing', () => {
  const banner = [image('banner', 0, 0, 500, 100), ...Array.from({ length: 20 }, (_, index) => image('small' + index, index * 50, 200, 40, 40))];
  for (const [input, gap] of [[randomImages(60), 200], [randomImages(150), 200], [Array.from({ length: 60 }, (_, index) => image(String(index), index * 50, 0, 40, 40)), 200], [randomImages(2), 200], [banner, 100], [[image('a'), image('b', 900, 0, 101)], 200]]) {
    const { changes } = plan(input, { kind: 'compact' }, { gap, aspect: .4 }), total = rects => rects.reduce((sum, rect) => sum + rect.width * rect.height, 0);
    assert.ok(Math.abs(total([...changes.values()]) / total(input) - 1) < 1e-6);
    const scales = input.map(({ id, width }) => changes.get(id).width / width), least = Math.min(...scales), most = Math.max(...scales);
    assert.ok(least > .4 && most < 2.5, `${input.length} images scaled from ${least} to ${most}`);
  }
});

test('Compact images keeps the clearly bigger of two images bigger', () => {
  const { changes } = plan([image('big', 0, 0, 120, 230), image('small', 900, 0, 100, 110)], { kind: 'compact' }, { aspect: 1.8 });
  const area = id => changes.get(id).width * changes.get(id).height;
  assert.ok(area('big') > area('small'));
});

test('Compact images closes the hole left by a deleted image', () => {
  const scattered = randomImages(60), applied = apply(scattered, plan(scattered, { kind: 'compact' }, { gap: 24 }).changes);
  const box = api.bounds(applied);
  // An image away from every edge leaves the bounds as they were.
  const inner = applied.find(rect => rect.x > box.x && rect.y > box.y && rect.x + rect.width < box.x + box.width && rect.y + rect.height < box.y + box.height);
  const left = applied.filter(rect => rect !== inner);
  assert.ok(filled(left, 24) < .995);
  close(filled([...plan(left, { kind: 'compact' }, { gap: 24 }).changes.values()], 24), 1);
  // The hole is small next to all the edges in a large grid.
  const grid = Array.from({ length: 144 }, (_, index) => image(String(index), index % 12 * 110, Math.floor(index / 12) * 110)).filter(({ id }) => id !== '65');
  close(filled([...plan(grid, { kind: 'compact' }, { gap: 10 }).changes.values()], 10), 1);
});

test('Compact images keeps a big image big among many small ones', () => {
  const input = [image('hero', 0, 0, 460, 460), ...Array.from({ length: 54 }, (_, index) => image(String(index), index * 110, 500))];
  const { changes } = plan(input, { kind: 'compact' }, { gap: 20, aspect: 1.8 });
  assert.ok(changes.get('hero').width > 400, String(changes.get('hero').width));
});

test('Compact images rearranges after a spacing change, and turns a long row into a block', () => {
  const input = randomImages(20), once = apply(input, plan(input, { kind: 'compact' }, { gap: 24 }).changes);
  close(filled([...plan(once, { kind: 'compact' }, { gap: 20 }).changes.values()], 20), 1);
  const row = Array.from({ length: 20 }, (_, index) => image(String(index), index * 120));
  const box = api.bounds([...plan(row, { kind: 'compact' }, { gap: 20 }).changes.values()]);
  assert.ok(box.width / box.height < 3);
});

test('Compact images trims cards to their images', () => {
  const { changes } = plan([image('card', 0, 0, 400, 400)], { kind: 'compact' }, { gap: 20, natural: { card: { width: 400, height: 100 } } });
  assert.deepEqual(changes.get('card'), { x: 0, y: 0, width: 400, height: 100 });
});

test('repeating Compact images never moves or resizes a solid block', () => {
  for (const count of [3, 4, 5, 8]) for (const gap of [0, 24]) {
    const input = randomImages(count, 11 + count), once = apply(input, plan(input, { kind: 'compact' }, { gap }).changes);
    // Natural sizes stay the images' own while the cards are rounded.
    const natural = Object.fromEntries(input.map(({ id, width, height }) => [id, { width, height }]));
    assert.deepEqual(apply(once, plan(once, { kind: 'compact' }, { gap, natural }).changes), once);
  }
});

test('Optimal prefers a clearly smaller box over the shape of the viewport', () => {
  const box = api.bounds([...plan([image('tall', 0, 0, 100, 200), image('low', 300, 0, 100, 60)], { kind: 'pack' }, { gap: 24 }).changes.values()]);
  assert.deepEqual([box.width, box.height], [100, 284]);
});

test('Compact images stays put when its current shape fits between other cards', () => {
  const column = Array.from({ length: 12 }, (_, index) => image(String(index), index % 2 * 420, Math.floor(index / 2) * 520, 300 + index % 3 * 40, 400));
  const box = api.bounds(column);
  const { changes } = plan([...column, note('right', box.x + box.width + 40, 0, 500, 4000)], { kind: 'compact' }, { gap: 20, aspect: 1.8 });
  const after = api.bounds([...changes.values()]);
  close(after.x, box.x); close(after.y, box.y);
});

test('repeating Compact images keeps a block far from the shape of the viewport when nothing closer fits', () => {
  const column = count => randomImages(count).map((item, index) => ({ ...item, x: 0, y: index * 530 }));
  const beside = [note('note', 560, 0, 500, 20000), note('below', 0, 8000, 500, 500)];
  const poster = [image('poster', 0, 0, 220, 1500), ...Array.from({ length: 10 }, (_, index) => image(String(index), 300 + index * 120, 0))];
  for (const [input, others] of [[column(3), beside], [column(6), beside], [column(12), beside], [poster, []]]) {
    const natural = Object.fromEntries(input.map(({ id, width, height }) => [id, { width, height }]));
    const press = cards => apply(cards, plan([...cards, ...others], { kind: 'compact' }, { gap: 20, aspect: 1.8, natural }).changes);
    const once = press(input);
    assert.deepEqual(press(once), once, input.length + ' images');
  }
});

test('Compact images copes with one image, and with spacing wider than the images', () => {
  assert.deepEqual(plan([image('a', 5, 6)], { kind: 'compact' }, { gap: 20 }).changes.get('a'), { x: 5, y: 6, width: 100, height: 100 });
  const tiny = randomImages(25).map(item => ({ ...item, width: item.width / 20, height: item.height / 20 }));
  for (const rect of plan(tiny, { kind: 'compact' }, { gap: 200 }).changes.values()) assert.ok(rect.width > 0 && rect.height > 0 && Number.isFinite(rect.x + rect.y));
});

test('packing, compacting and sorting a very large selection stay fast and never overlap', () => {
  let seed = 1;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const input = Array.from({ length: 1500 }, (_, index) => image(String(index), index % 40 * 400, Math.floor(index / 40) * 600, 80 + random() * 600, 200 + random() * 500));
  const obstacle = note('obstacle', 2000, 2000, 800, 800);
  for (const operation of [{ kind: 'pack' }, { kind: 'compact' }, { kind: 'arrange', mode: 'order' }]) {
    const started = performance.now();
    const rects = [...plan([...input, obstacle], operation, { gap: 24, aspect: 1.8 }).changes.values()];
    // Generous bound: the previous packing took minutes at this size.
    assert.ok(performance.now() - started < 10000, 'arranging 1500 images took too long');
    assert.equal(rects.length, input.length);
    for (let a = 0; a < rects.length; a++) {
      assert.equal(overlaps(rects[a], obstacle, 24 - 1e-6), false);
      for (let b = a + 1; b < rects.length; b++) if (overlaps(rects[a], rects[b], 24 - 1e-6)) assert.fail(`images ${a} and ${b} overlap`);
    }
  }
});

test('packing among many other cards, and compacting a few images, stay fast', () => {
  const cards = randomImages(5000).map(({ id, width, height }, index) => note('note' + id, index * 7919 % 20000, index * 104729 % 20000, width / 2, height / 2));
  for (const [input, kind] of [[[...randomImages(40), ...cards], 'pack'], [randomImages(2), 'compact']]) {
    const started = performance.now();
    plan(input, { kind });
    assert.ok(performance.now() - started < 4000, kind + ' took too long');
  }
});

test('name, path, selection and addition orders have distinct meanings, with natural filename sorting', () => {
  const input = [image('3'), image('2'), image('1')];
  input[0].file = 'A/zebra10.png'; input[1].file = 'C/apple2.png'; input[2].file = 'B/apple1.png';
  const order = (mode, additions) => readingOrder(plan(input, { kind: 'arrange', mode }, { additions }).changes, ['1', '2', '3']);
  assert.deepEqual(order('name'), ['1', '2', '3']);
  assert.deepEqual(order('path'), ['3', '1', '2']);
  assert.deepEqual(order('order'), ['3', '2', '1']);
  assert.deepEqual(order('addition', ['2', '3', '1']), ['2', '3', '1']);
  const sprites = [image('sprite10', 0, 0), image('sprite2', 150, 0), image('sprite1', 300, 0)];
  assert.deepEqual(readingOrder(plan(sprites, { kind: 'arrange', mode: 'name' }, { gap: 10 }).changes, ['sprite10', 'sprite2', 'sprite1']), ['sprite1', 'sprite2', 'sprite10']);
});

test('repeating a sort reverses it and then restores it, even when the selection order changes', () => {
  const ids = nodes.map(node => node.id);
  for (const mode of ['name', 'path', 'order', 'addition']) {
    const first = plan(nodes, { kind: 'arrange', mode }, { additions: ['tall', 'square', 'wide'] });
    const second = plan(nodes, { kind: 'arrange', mode }, { selection: [...nodes].reverse(), additions: ['tall', 'square', 'wide'], memory: first.memory });
    assert.deepEqual(readingOrder(second.changes, ids), readingOrder(first.changes, ids).reverse());
    const third = plan(nodes, { kind: 'arrange', mode }, { additions: [], memory: second.memory });
    assert.deepEqual(readingOrder(third.changes, ids), readingOrder(first.changes, ids));
  }
});

test('only remembered sorts reverse, and other operations keep the memory', () => {
  const first = plan(nodes, { kind: 'arrange', mode: 'name' });
  assert.deepEqual(plan(nodes, { kind: 'arrange', mode: 'name' }).changes, first.changes, 'a plan that was never applied is not remembered');
  assert.equal(plan(nodes, { kind: 'pack' }, { memory: first.memory }).memory, first.memory);
  assert.equal(plan(nodes, { kind: 'arrange', mode: 'random' }, { memory: first.memory }).memory, undefined);
});

test('random arrangement keeps every image and can produce both orders of a two-image selection', () => {
  const ids = nodes.map(node => node.id);
  for (const random of [() => 0, () => .9999]) assert.deepEqual([...plan(nodes, { kind: 'arrange', mode: 'random' }, { random }).changes.keys()].sort(), [...ids].sort());
  const pair = [image('a', 0, 0), image('b', 0, 200)];
  const order = random => readingOrder(plan(pair, { kind: 'arrange', mode: 'random' }, { random }).changes, ['a', 'b']);
  assert.deepEqual(order(() => .9999), ['a', 'b']);
  assert.deepEqual(order(() => 0), ['b', 'a']);
});

for (const mode of ['left', 'right', 'top', 'bottom']) test(`align ${mode} matches edges while retaining the other axis and image dimensions`, () => {
  const { changes } = plan(nodes, { kind: 'align', mode }, { gap: 24 }), box = api.bounds(nodes);
  for (const original of nodes) {
    const rect = changes.get(original.id);
    assert.equal(rect.width, original.width); assert.equal(rect.height, original.height);
    if (mode === 'left') { close(rect.x, box.x); close(rect.y, original.y); }
    if (mode === 'right') { close(rect.x + rect.width, box.x + box.width); close(rect.y, original.y); }
    if (mode === 'top') { close(rect.y, box.y); close(rect.x, original.x); }
    if (mode === 'bottom') { close(rect.y + rect.height, box.y + box.height); close(rect.x, original.x); }
  }
});

test('stack centers images without changing their sizes', () => {
  const { changes } = plan(nodes, { kind: 'align', mode: 'stack' }), box = api.bounds(nodes);
  for (const original of nodes) {
    const rect = changes.get(original.id);
    close(rect.x + rect.width / 2, box.x + box.width / 2);
    close(rect.y + rect.height / 2, box.y + box.height / 2);
    assert.equal(rect.width, original.width); assert.equal(rect.height, original.height);
  }
});

for (const mode of ['horizontal', 'vertical']) test(`distribution ${mode} forms a centered line with the configured gap`, () => {
  for (const gap of [0, 24]) {
    const result = [...plan(nodes, { kind: 'align', mode }, { gap }).changes.values()].sort((a, b) => mode === 'horizontal' ? a.x - b.x : a.y - b.y);
    for (let index = 1; index < result.length; index++) {
      const a = result[index - 1], b = result[index];
      if (mode === 'horizontal') { close(b.x - (a.x + a.width), gap); close(a.y + a.height / 2, b.y + b.height / 2); }
      else { close(b.y - (a.y + a.height), gap); close(a.x + a.width / 2, b.x + b.width / 2); }
    }
  }
});

for (const source of ['average', 'first']) for (const mode of ['width', 'height', 'size', 'area', 'scale']) test(`normalize ${mode} from ${source} preserves proportions and uses the intended measure`, () => {
  const measure = rect => mode === 'area' ? rect.width * rect.height
    : mode === 'size' ? Math.max(rect.width, rect.height)
    : mode === 'scale' ? rect.width / natural[rect.id].width : rect[mode];
  const initial = nodes.map(measure);
  const target = source === 'first' ? initial[0] : initial.reduce((sum, value) => sum + value, 0) / initial.length;
  const { changes } = plan(nodes, { kind: 'normalize', mode }, { natural, source });
  for (const original of nodes) {
    const rect = { id: original.id, ...changes.get(original.id) };
    close(measure(rect), target); close(rect.width / rect.height, original.width / original.height);
    close(rect.x, original.x); close(rect.y, original.y);
  }
  if (source === 'first') { close(changes.get('wide').width, 200); close(changes.get('wide').height, 100); }
});

test('longest-side, area and natural scale normalizations produce different results', () => {
  const result = mode => [...plan(nodes, { kind: 'normalize', mode }, { natural }).changes.values()];
  assert.notDeepEqual(result('size'), result('area'));
  assert.notDeepEqual(result('size'), result('scale'));
  const scale = plan(nodes, { kind: 'normalize', mode: 'scale' }, { natural }).changes;
  close(scale.get('wide').width, 500); close(scale.get('tall').width, 50);
});

test('image actions trim each card to its natural proportions, and need every natural size', () => {
  const card = image('card', 0, 0, 200, 200);
  assert.deepEqual(plan([card], { kind: 'align', mode: 'left' }, { natural: { card: { width: 400, height: 200 } } }).changes.get('card'), { x: 0, y: 0, width: 200, height: 100 });
  assert.throws(() => api.planLayout({ data: { nodes: [card], edges: [] }, selection: [card], operation: { kind: 'pack' }, sizes: new Map() }), /Could not read image dimensions: card\.png/);
});

test('Scale selection scales the whole arrangement and rejects invalid percentages', () => {
  const input = [image('a', -100, 50, 100, 200), image('b', 100, 100, 50, 80)];
  const { changes } = plan(input, { kind: 'scale', percent: 200 });
  assert.deepEqual(changes.get('a'), { x: -100, y: 50, width: 200, height: 400 });
  assert.deepEqual(changes.get('b'), { x: 300, y: 150, width: 100, height: 160 });
  for (const percent of [0, -100, NaN, Infinity, 1100]) assert.throws(() => plan(input, { kind: 'scale', percent }));
});

test('stale or empty selections are rejected', () => {
  const data = { nodes: structuredClone(nodes), edges: [] };
  const selection = structuredClone(nodes);
  data.nodes[0].x++;
  assert.throws(() => api.planLayout({ data, selection, operation: { kind: 'scale', percent: 50 } }), /selection changed/);
  assert.throws(() => api.planLayout({ data, selection: [], operation: { kind: 'pack' } }), /Select images or a group containing images/);
  assert.throws(() => api.planLayout({ data, selection: [], operation: { kind: 'optimize-groups' } }), /Select at least one group/);
});

test('groups around moved images fit everything they contain, shrinking as well as growing', () => {
  const input = [group('g', 0, 0, 1000, 1000), image('a', 100, 100), note('context', 300, 300), group('elsewhere', 2000, 0, 500, 500), image('b', 2100, 100)];
  const { changes } = plan(input, { kind: 'scale', percent: 200 }, { selection: [input[1]] });
  assert.deepEqual(changes.get('a'), { x: 100, y: 100, width: 200, height: 200 });
  assert.deepEqual(changes.get('g'), { x: 80, y: 60, width: 340, height: 360 });
  assert.equal(changes.has('elsewhere'), false);
  const grown = plan(input, { kind: 'align', mode: 'left' }, { selection: [input[1], input[4]] }).changes;
  assert.deepEqual(grown.get('elsewhere'), { x: 80, y: 60, width: 140, height: 160 }, 'a group follows its image even when the image moves out');
  assert.deepEqual(grown.get('g'), { x: 80, y: 60, width: 340, height: 360 });
});

test('nested groups fit from the inside out, so parents keep their own padding', () => {
  const input = [group('outer', 0, 0, 1000, 1000), group('inner', 100, 100, 400, 400), image('a', 200, 200)];
  const { changes } = plan(input, { kind: 'scale', percent: 200 });
  assert.deepEqual(changes.get('inner'), { x: 180, y: 160, width: 240, height: 260 });
  assert.deepEqual(changes.get('outer'), { x: 160, y: 120, width: 280, height: 320 });
});

test('fitted group edges round outward to whole canvas pixels', () => {
  const input = [group('g', 0, 0, 500, 500), image('a', 100.25, 100.75, 33.3, 33.3)];
  const rect = plan(input, { kind: 'scale', percent: 150 }).changes.get('g');
  for (const value of Object.values(rect)) assert.ok(Number.isInteger(value));
  assert.ok(rect.x <= 100.25 - 20 && rect.y <= 100.75 - 40);
});

const optimize = (nodes, groups) => api.planLayout({ data: { nodes, edges: [] }, selection: groups, operation: { kind: 'optimize-groups' } }).changes;
const scattered = [group('outer', -500, -400, 1600, 1400), image('left', -125.25, 50.5, 90.5, 110.25), image('right', 320.75, -120.5, 180.5, 90),
  note('note', 550, 370, 160, 120), group('inner', 100, 100, 400, 200), image('outside', 1400, 0), image('partial', 1000, 20, 200, 100)];

test('Optimize group fits scattered contents with outward padding, without changing any card', () => {
  assert.deepEqual(optimize(scattered, [scattered[0]]), new Map([['outer', { x: -146, y: -161, width: 876, height: 671 }]]));
  const touching = [group('g', 0, 0, 100, 100), image('a', 0, 0, 100, 100)];
  assert.deepEqual(optimize(touching, [touching[0]]).get('g'), { x: -20, y: -40, width: 140, height: 160 }, 'contents touching the boundary still get padding');
});

test('Optimize group fits selected nested groups from the inside out, in any selection order', () => {
  const input = [group('parent', -500, -500, 2000, 2000), group('child', -100, -100, 900, 900), image('a', 100, 100, 100, 100)];
  const before = structuredClone(input);
  const result = optimize(input, input.slice(0, 2));
  assert.deepEqual(result.get('child'), { x: 80, y: 60, width: 140, height: 160 });
  assert.deepEqual(result.get('parent'), { x: 60, y: 20, width: 180, height: 220 });
  assert.deepEqual(optimize(input, [input[1], input[0]]), result);
  assert.deepEqual(input, before);
});

test('Optimize group counts unselected nested groups and notes as contents, even without images', () => {
  const input = [group('parent', 0, 0, 1000, 1000), group('child', 200, 300, 400, 200)];
  assert.deepEqual(optimize(input, [input[0]]).get('parent'), { x: 180, y: 260, width: 440, height: 260 });
  input[1] = { ...input[1], type: 'text', text: 'Only a note' };
  assert.deepEqual(optimize(input, [input[0]]).get('parent'), { x: 180, y: 260, width: 440, height: 260 });
});

test('Optimize group leaves empty groups alone and treats coextensive groups as peers', () => {
  assert.equal(optimize([group('empty', 0, 0, 300, 300)], [group('empty', 0, 0, 300, 300)]).size, 0);
  const peers = [group('a', 0, 0, 500, 500), group('b', 0, 0, 500, 500)];
  assert.equal(optimize(peers, peers).size, 0);
  const input = [...peers, image('image', 100, 100)];
  const fitted = optimize(input, peers);
  assert.deepEqual(fitted.get('a'), fitted.get('b'));
  const refitted = input.map(node => ({ ...node, ...fitted.get(node.id) }));
  assert.deepEqual(optimize(refitted, refitted.slice(0, 2)), fitted);
});

test('Optimize group rejects stale groups', () => {
  const selection = [structuredClone(scattered[0])];
  const data = { nodes: structuredClone(scattered), edges: [] };
  data.nodes[0].width++;
  assert.throws(() => api.planLayout({ data, selection, operation: { kind: 'optimize-groups' } }), /selection changed/);
});
