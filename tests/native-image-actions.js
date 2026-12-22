/* global app, nativeTest -- Obsidian CLI supplies app; tests/native-harness.js supplies nativeTest. */
// All 19 image actions, first/average normalization, native undo/redo, addition order and menus.
nativeTest('image actions', async t => {
  const { check, wait } = t;
  const actions = () => t.plugin().actions;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const near = (a, b) => Math.abs(a - b) < .00001;
  for (const folder of ['A', 'B']) await t.folder(folder);
  const specs = [
    ['a', 'B/zebra10', 400, 200, 300, 300, 180, 90],
    ['b', 'A/apple2', 100, 200, 50, 500, 100, 200],
    ['c', 'B/apple1', 300, 300, 600, 80, 140, 140],
  ];
  const nodes = [{ id: 'group', type: 'group', label: 'Image action checks', x: 0, y: 0, width: 1100, height: 900 }];
  for (const [id, name, width, height, x, y, displayWidth, displayHeight] of specs) {
    const file = await t.create(name + '.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#6f9b9a"/></svg>`);
    nodes.push({ id, type: 'file', file: file.path, x, y, width: displayWidth, height: displayHeight });
  }
  nodes.push({ id: 'context', type: 'text', text: 'Keep this contextual note.', x: 800, y: 500, width: 180, height: 250, color: '3' });
  nodes.push({ id: 'outside', type: 'file', file: nodes[1].file, x: 1500, y: 50, width: 200, height: 100 });
  const path = t.path('Checks.canvas');
  const canvas = await t.open(await t.create('Checks.canvas', JSON.stringify({ nodes, edges: [{ id: 'edge', fromNode: 'a', toNode: 'context', label: 'Retain this connection' }] })));
  const baseline = structuredClone(canvas.getData());
  const selectedIds = ['c', 'a', 'b'];
  const select = ids => canvas.updateSelection(() => { canvas.selection.clear(); for (const id of ids) canvas.selection.add(canvas.nodes.get(id)); });
  const geometry = data => data.nodes.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })).sort((a, b) => a.id.localeCompare(b.id));
  // Padding of 20 at the sides and bottom and 40 at the top, give or take Canvas's pixel rounding.
  const fitsContents = () => {
    const group = canvas.nodes.get('group').getData();
    const children = ['a', 'b', 'c', 'context'].map(id => canvas.nodes.get(id).getData());
    const gap = edge => Math.min(...children.map(edge));
    const near = (value, target) => Math.abs(value - target) <= 1;
    return near(gap(node => node.x - group.x), 20) && near(gap(node => node.y - group.y), 40)
      && near(gap(node => group.x + group.width - node.x - node.width), 20) && near(gap(node => group.y + group.height - node.y - node.height), 20);
  };
  const restore = async (ids = selectedIds) => { canvas.setData(structuredClone(baseline)); await wait(60); canvas.requestPushHistory.run(); select(ids); };
  const definitions = [
    ['pack', 'pack-images'], ['compact', 'compact-images'], ['name', 'arrange-images-by-name'], ['path', 'arrange-images-by-path'],
    ['order', 'arrange-images-by-order'], ['addition', 'arrange-images-by-addition'], ['random', 'arrange-images-randomly'],
    ['left', 'align-images-left'], ['right', 'align-images-right'], ['top', 'align-images-top'], ['bottom', 'align-images-bottom'],
    ['stack', 'stack-images'], ['horizontal', 'distribute-images-horizontal'], ['vertical', 'distribute-images-vertical'],
    ['height', 'match-image-height'], ['width', 'match-image-width'], ['size', 'match-image-size'], ['area', 'match-image-area'], ['scale', 'normalize-image-scale'],
  ];
  // The test canvas is the active one.
  const run = action => actions().run(t.plugin().canvas.active(), actions().entries.find(entry => entry.id === Object.fromEntries(definitions)[action]));
  await actions().setSource('average');
  for (const [action, command] of definitions) {
    await restore();
    const before = structuredClone(canvas.getData()), current = canvas.history.current;
    check(app.commands.commands['canvas-art-ref:' + command]?.checkCallback(true), action + ': native command available');
    await run(action);
    const after = structuredClone(canvas.getData());
    check(canvas.history.current === current + 1, action + ': exactly one undo step');
    check(same(after.edges, before.edges), action + ': connection retained');
    for (const id of ['context', 'outside']) check(same(after.nodes.find(node => node.id === id), before.nodes.find(node => node.id === id)), action + ': ' + id + ' retained');
    for (const [id, , width, height] of specs) {
      const rect = canvas.nodes.get(id).getData();
      check(Math.abs(rect.width - rect.height * width / height) <= .51 * (1 + width / height), action + ': proportions retained for ' + id);
    }
    if (action === 'stack') check(same(after.nodes.map(node => node.id), before.nodes.map(node => node.id)), 'Stack retains native layer order');
    check(fitsContents(), action + ': group fits its contents, as PureRef groups do');
    canvas.undo(); check(same(geometry(canvas.getData()), geometry(before)), action + ': one undo restores layout');
    canvas.redo(); check(same(geometry(canvas.getData()), geometry(after)), action + ': one redo restores layout');
  }
  await actions().setSource('first');
  for (const mode of ['height', 'width', 'size', 'area', 'scale']) {
    await restore(['context', 'b', 'c', 'a']);
    const reference = structuredClone(canvas.nodes.get('b').getData());
    await run(mode);
    check(same(canvas.nodes.get('b').getData(), reference), mode + ': first selected image stays the reference');
    const measures = specs.map(([id, , sourceWidth]) => {
      const rect = canvas.nodes.get(id).getData();
      return mode === 'size' ? Math.max(rect.width, rect.height) : mode === 'area' ? rect.width * rect.height : mode === 'scale' ? rect.width / sourceWidth : rect[mode];
    });
    check(measures.every((value, index) => Math.abs(value - measures[0]) <= (mode === 'area'
      ? canvas.nodes.get(specs[index][0]).getData().width + canvas.nodes.get(specs[index][0]).getData().height + 1
      : mode === 'scale' ? .6 * (1 / specs[index][2] + 1 / specs[0][2]) : 1.01)), mode + ': from-first target applied to all images');
  }
  await restore(['group']);
  await run('height');
  check(near(canvas.nodes.get('a').getData().height, 140), 'Group normalization uses the first image in reading order');
  check(same(canvas.nodes.get('context').getData(), baseline.nodes.find(node => node.id === 'context')), 'Selected group keeps its contextual note unchanged');
  await restore();
  await run('name');
  const visualOrder = () => ['a', 'b', 'c'].sort((a, b) => canvas.nodes.get(a).getData().y - canvas.nodes.get(b).getData().y || canvas.nodes.get(a).getData().x - canvas.nodes.get(b).getData().x);
  check(same(visualOrder(), ['c', 'b', 'a']), 'Name arrangement uses natural filename order');
  await run('name'); check(same(visualOrder(), ['a', 'b', 'c']), 'Repeating a sort reverses its order');
  const recorded = t.additionOrder(path);
  check(same(recorded.filter(id => selectedIds.includes(id)), ['a', 'b', 'c']), 'Addition order tracks native node insertion');
  await t.plugin().pluginData.flush();
  await app.plugins.disablePlugin('canvas-art-ref');
  const nativeAdd = canvas.addNode;
  await app.plugins.enablePlugin('canvas-art-ref');
  check(same(t.additionOrder(path), recorded), 'Addition order survives plugin reload');
  check(t.sizeSource() === 'first', 'Normalization source survives plugin reload');
  await restore();
  canvas.nodes.get('a').updateZIndex();
  await run('addition');
  check(same(visualOrder(), ['a', 'b', 'c']), 'Addition arrangement ignores changed native layer order');
  await app.plugins.disablePlugin('canvas-art-ref');
  check(canvas.addNode === nativeAdd, 'Unloading restores native node creation');
  await app.plugins.enablePlugin('canvas-art-ref');
  await restore(['group']);
  canvas.nodes.get('group').attach(); canvas.nodes.get('group').render();
  let menu;
  const reference = app.workspace.on('canvas:node-menu', (value, node) => { if (node.id === 'group') menu = value; });
  try { canvas.nodes.get('group').nodeEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 250 })); }
  finally { app.workspace.offref(reference); }
  try {
    const title = item => item.titleEl?.innerText || item.title;
    const rootTitles = menu.items.map(title);
    for (const [label, expected] of [['Arrange images', 6], ['Align images', 7], ['Normalize images', 8]]) {
      const item = menu.items.find(item => title(item) === label);
      check(rootTitles.filter(value => value === label).length === 1, label + ': appears once');
      check(item.submenu.items.filter(item => title(item)).length === expected, label + ': contains all expected controls');
    }
    check(rootTitles.filter(value => value === 'Compact images').length === 1, 'Compact images: appears once');
    check(!rootTitles.includes('Copy image'), 'Copy image is not offered for several images');
    check(rootTitles.includes('Zoom to selection') && rootTitles.includes('Edit label') && rootTitles.includes('Remove'), 'All native group menu entries retained');
    await wait(30);
  } finally { menu?.hide(); }
  canvas.setReadonly(true);
  check(definitions.every(([, id]) => !app.commands.commands['canvas-art-ref:' + id].checkCallback(true)), 'Read-only mode disables all 19 image commands');
  canvas.setReadonly(false); select([]);
  check(definitions.every(([, id]) => !app.commands.commands['canvas-art-ref:' + id].checkCallback(true)), 'All image commands remain selection-based');
  // Copy image and Copy as one image put PNGs on the clipboard, then the previous clipboard comes back.
  // The backup is read in full before anything is written; if the clipboard cannot be read, the checks stop here.
  const saved = await Promise.all((await navigator.clipboard.read()).filter(item => item.types.length).map(async item =>
    new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
  /** Run a copy command and decode the PNG it puts on the clipboard. */
  const copied = async command => {
    await navigator.clipboard.writeText('canvas-art-ref copy check');
    command.checkCallback(false);
    for (let attempt = 0; attempt < 100; attempt++) {
      await wait(50);
      const [item] = await navigator.clipboard.read();
      if (item?.types.includes('image/png')) return createImageBitmap(await item.getType('image/png'));
    }
    throw new Error('Timed out waiting for a PNG on the clipboard.');
  };
  const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const pixel = (bitmap, x, y) => {
    probe.clearRect(0, 0, 1, 1);
    probe.drawImage(bitmap, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1);
    return [...probe.getImageData(0, 0, 1, 1).data];
  };
  try {
    await restore(['outside']);
    canvas.setReadonly(true);
    // One command copies a single image as itself, and several images or a group as one image.
    const command = app.commands.commands['canvas-art-ref:copy-images'];
    check(command.checkCallback(true), 'Copy selected images is available for one image on a read-only canvas');
    let bitmap = await copied(command);
    check(bitmap.width === 400 && bitmap.height === 200, 'Copy image puts the SVG on the clipboard as a PNG at its natural size');
    select(['group']);
    // The expected sizes below assume cards are drawn at the default size limit, whatever the saved settings; the harness restores them.
    await t.plugin().pluginData.setCopyCards(true);
    await t.plugin().pluginData.setCopyLimit(4096);
    await t.plugin().pluginData.setCopyNames(true);
    await t.plugin().pluginData.setCopyMargin(0);
    // a shows its 400-pixel-wide SVG 180 wide, the sharpest of the three, so the 1100 × 900 group is drawn at 20/9.
    // With cards on, the group's name and the image frames are drawn too. a's image fills the 172 × 82 box inside its frame,
    // which makes it sharper still, and the name reaches 34.5 above the group.
    const framed = 400 / 164, label = 34.5;
    bitmap = await copied(command);
    check(bitmap.width === Math.round(1100 * framed) && bitmap.height === Math.round((900 + label) * framed), 'Copy as one image makes room for the group name above the group');
    const at = (x, y) => pixel(bitmap, x * framed, (y + label) * framed);
    check(pixel(bitmap, 12, 12)[3] === 255, 'The group name is drawn');
    check(at(1, 450)[3] === 255, 'The group frame is drawn');
    check(at(890, 700)[3] === 255, 'The text card is drawn');
    check(same(at(390, 345).slice(0, 3), [111, 155, 154]), 'The image is drawn inside its frame');
    check(at(301, 345)[3] === 255 && !same(at(301, 345).slice(0, 3), [111, 155, 154]), 'The image frame is drawn around it');
    await t.plugin().pluginData.setCopyCards(false);
    bitmap = await copied(command);
    check(bitmap.width === 2444 && bitmap.height === 2000, 'With cards off, Copy as one image frames the group at the sharpest image\'s resolution');
    check(same(pixel(bitmap, 390 * 20 / 9, 345 * 20 / 9), [111, 155, 154, 255]), 'Copy as one image draws each image where its card is');
    check(pixel(bitmap, 10, 10)[3] === 0, 'Copy as one image leaves the space around images transparent');
    await t.plugin().pluginData.setCopyLimit(512);
    select(['a', 'b']);
    bitmap = await copied(command);
    // a and b span 430 × 400 canvas pixels; at a's 20/9 that is over 512, so the size setting caps it.
    check(bitmap.width === 512 && bitmap.height === Math.round(400 * 512 / 430), 'Several images copy as one image within the size setting');
  } finally {
    canvas.setReadonly(false); select([]);
    // A failed restore fails the run, so it is never silent.
    if (saved.length) await navigator.clipboard.write(saved); else await navigator.clipboard.writeText('');
  }
});
