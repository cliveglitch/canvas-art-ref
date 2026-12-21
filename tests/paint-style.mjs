import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from './bundle.mjs';

const { visibleColor, brightness, radii, graphemeStarts } = api;

test('a color is invisible only when transparent, not when its last channel is 0', () => {
  for (const color of ['rgb(0, 0, 0)', 'rgb(236, 117, 0)', 'rgb(255, 255, 0)', 'rgba(10, 20, 30, 0.05)', 'oklch(0.5 0.1 160 / 0.07)', 'black']) assert.equal(visibleColor(color), true, color);
  for (const color of ['', 'transparent', 'rgba(0, 0, 0, 0)', 'rgba(255, 0, 0, 0.0)', 'oklch(0.5 0.1 160 / 0)', 'color(srgb 1 0 0 / 0%)']) assert.equal(visibleColor(color), false, color);
});

test('brightness follows Canvas\'s rule, and has no value for transparent or unparsed colors', () => {
  assert.equal(brightness('rgb(255, 255, 255)'), 255);
  assert.equal(brightness('rgb(0, 0, 0)'), 0);
  assert.equal(Math.round(brightness('rgb(238, 146, 140)')), 173);
  assert.equal(brightness('rgba(0, 0, 0, 0)'), undefined);
  assert.equal(brightness('oklch(0.5 0.1 160)'), undefined);
});

test('corner radii resolve percentages against the shorter side', () => {
  assert.deepEqual(radii(['8px', '50%', '0px', '10%'], { width: 200, height: 100 }), [8, 50, 0, 10]);
});

test('wrapped words split at characters a reader sees, keeping emoji and accents whole', () => {
  assert.deepEqual(graphemeStarts('ab'), [0, 1]);
  assert.deepEqual(graphemeStarts('a🎨b'), [0, 1, 3]);
  assert.deepEqual(graphemeStarts('e\u0301x'), [0, 2]);
});
