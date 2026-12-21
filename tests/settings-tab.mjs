import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';
import { pluginData } from './fakes.mjs';

const { CanvasArtRefSettingsTab, obsidian: { TFolder } } = api;

/** The settings tab over loaded plugin data and a vault of folders. */
async function fixture(stored = { images: 'Art', notes: '', gap: 30 }) {
  const { data, storage } = await pluginData(stored);
  const entries = new Map(['', 'Art'].map(path => [path, new TFolder(path)]));
  const app = {
    vault: {
      getRoot: () => entries.get(''),
      getAbstractFileByPath: path => entries.get(path),
      createFolder: async path => { entries.set(path, new TFolder(path)); },
    },
  };
  const tab = new CanvasArtRefSettingsTab({ app }, data);
  const controls = new Map(tab.getSettingDefinitions().filter(item => item.control).map(item => [item.control.key, item.control]));
  return { tab, data, storage, entries, controls };
}

test('the declarative settings read the plugin defaults and validate inline', async () => {
  const { tab, controls } = await fixture();
  assert.deepEqual([...controls.keys()], ['images', 'notes', 'gap', 'copyCards', 'copyNames', 'copyMargin', 'copyLimit']);
  assert.deepEqual([tab.getControlValue('copyNames'), tab.getControlValue('copyMargin')], [true, 16]);
  assert.equal(controls.get('copyMargin').validate(-1), 'Enter a margin from 0 to 200.');
  assert.equal(tab.getControlValue('copyCards'), true);
  assert.equal(tab.getControlValue('copyLimit'), 4096);
  assert.equal(controls.get('copyLimit').validate(100), 'Enter a whole number of pixels from 256 to 16384.');
  assert.deepEqual(['images', 'notes', 'gap'].map(key => tab.getControlValue(key)), ['Art', '', 30]);
  assert.equal(controls.get('images').validate('Art/Images'), undefined);
  assert.equal(controls.get('images').validate('/'), undefined);
  assert.equal(controls.get('notes').validate('../outside'), 'Choose a visible folder inside this vault.');
  assert.equal(controls.get('gap').validate(250), 'Enter spacing from 0 to 200.');
});

test('each change saves on its own, creating a new folder and keeping the other settings', async () => {
  const { tab, data, storage, entries } = await fixture();
  await tab.setControlValue('notes', 'Art/Notes');
  assert.ok(entries.get('Art/Notes') instanceof TFolder);
  assert.deepEqual(data.defaults, { images: 'Art', notes: 'Art/Notes' });
  await tab.setControlValue('gap', 48);
  assert.equal(data.gap, 48);
  assert.deepEqual(data.defaults, { images: 'Art', notes: 'Art/Notes' });
  assert.deepEqual([storage.value.images, storage.value.notes, storage.value.gap], ['Art', 'Art/Notes', 48]);
});

test('a rejected change leaves the settings as they were', async () => {
  const { tab, data } = await fixture();
  await assert.rejects(tab.setControlValue('gap', -1));
  await assert.rejects(tab.setControlValue('images', '.hidden'));
  assert.equal(data.gap, 30);
  assert.deepEqual(data.defaults, { images: 'Art', notes: '' });
});

test('the copy settings save on their own and reject sizes out of range', async () => {
  const { tab, data, storage } = await fixture();
  await tab.setControlValue('copyCards', false);
  await tab.setControlValue('copyLimit', 8192);
  assert.deepEqual([data.copyCards, data.copyLimit, storage.value.copyCards, storage.value.copyLimit], [false, 8192, false, 8192]);
  await assert.rejects(tab.setControlValue('copyLimit', 100));
  assert.equal(data.copyLimit, 8192);
});

test('the legacy Save defaults button writes every setting at once, or none when one is invalid', async () => {
  const { data, storage } = await fixture();
  const saves = storage.saves;
  await data.setDefaults({ images: 'Art', notes: '' }, 40, 8192);
  assert.equal(storage.saves, saves + 1);
  assert.deepEqual([storage.value.gap, storage.value.copyLimit], [40, 8192]);
  assert.throws(() => data.setDefaults({ images: 'Art', notes: '' }, 50, 100), /whole number of pixels/);
  assert.deepEqual([data.gap, data.copyLimit], [40, 8192]);
});

test('image names and the margin save on their own, and the legacy button saves the margin with the rest', async () => {
  const { tab, data, storage } = await fixture();
  await tab.setControlValue('copyNames', false);
  await tab.setControlValue('copyMargin', 40);
  assert.deepEqual([storage.value.copyNames, storage.value.copyMargin], [false, 40]);
  await assert.rejects(tab.setControlValue('copyMargin', 500));
  await data.setDefaults({ images: 'Art', notes: '' }, 30, 4096, 0);
  assert.equal(storage.value.copyMargin, 0);
});
