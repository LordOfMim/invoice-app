'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { fitLayout, parseZoom, readStoredZoom, storeZoom, typeArea, TEXT_SAFETY, ZOOM_STORAGE_KEY } = load('src/components/pdf-preview/fit.ts');

/** A4 in CSS pixels and a type area of 20 mm margins left and right, as in the classic template. */
const A4 = (210 * 96) / 25.4;
const MM = 96 / 25.4;
const BOX = { left: 20 * MM, right: A4 - 20 * MM };

test('„Einpassen“ fits the type area and crops only blank margin, never text', () => {
  const available = 564;
  const layout = fitLayout('fit', available, A4, BOX);
  const area = typeArea(BOX, A4);
  // The type area (plus safety) fills the available width exactly.
  assert.ok(Math.abs((area.right - area.left) * layout.scale - available) < 0.01);
  assert.ok(layout.scale > available / A4, 'larger than fitting the whole sheet');
  // The visible slice is the page minus the crops: exactly the available width.
  assert.ok(Math.abs(A4 * layout.scale - layout.cropLeft - layout.cropRight - available) <= 2);
  // Crops stay inside the margins, so the text plus its safety distance stays visible.
  assert.ok(layout.cropLeft <= area.left * layout.scale);
  assert.ok(layout.cropRight <= (A4 - area.right) * layout.scale);
  assert.ok(area.left <= BOX.left - TEXT_SAFETY + 0.01 && area.right >= BOX.right + TEXT_SAFETY - 0.01);
});

test('„Einpassen“ never enlarges beyond the printed size and does not crop when the sheet fits', () => {
  const wide = fitLayout('fit', 900, A4, BOX);
  assert.equal(wide.scale, 1);
  assert.deepEqual([wide.cropLeft, wide.cropRight], [0, 0]);
  // Between type area and sheet width: printed size, margins cropped evenly.
  const middle = fitLayout('fit', 760, A4, BOX);
  assert.equal(middle.scale, 1);
  assert.ok(Math.abs(middle.cropLeft - middle.cropRight) <= 1);
  assert.ok(Math.abs(middle.cropLeft + middle.cropRight - (A4 - 760)) <= 2);
});

test('without a usable type area the whole sheet is fitted, as before', () => {
  for (const box of [null, undefined, { left: NaN, right: 10 }, { left: 300, right: 400 }]) {
    const layout = fitLayout('fit', 500, A4, box);
    assert.ok(Math.abs(layout.scale - 500 / A4) < 1e-9);
    assert.deepEqual([layout.cropLeft, layout.cropRight], [0, 0]);
  }
  // Text running over the sheet edge (an overlong address) is clamped to the sheet.
  assert.deepEqual(typeArea({ left: -40, right: A4 + 40 }, A4), { left: 0, right: A4 });
});

test('a chosen zoom step is used as is and never crops', () => {
  assert.deepEqual(fitLayout(1.25, 500, A4, BOX), { scale: 1.25, cropLeft: 0, cropRight: 0 });
  assert.deepEqual(fitLayout(0.5, 500, A4, null), { scale: 0.5, cropLeft: 0, cropRight: 0 });
});

test('stored zoom: only „fit“ and the steps are accepted', () => {
  assert.equal(parseZoom(null), 'fit');
  assert.equal(parseZoom('fit'), 'fit');
  assert.equal(parseZoom('1.25'), 1.25);
  assert.equal(parseZoom('0.8'), 'fit');
  assert.equal(parseZoom('abc'), 'fit');
  assert.equal(parseZoom('Infinity'), 'fit');
});

test('zoom per device: remembered in localStorage, and blocked or missing storage falls back to „fit“', () => {
  const original = globalThis.window;
  try {
    const store = new Map();
    globalThis.window = { localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) } };
    assert.equal(readStoredZoom(), 'fit');
    storeZoom(1.5);
    assert.equal(store.get(ZOOM_STORAGE_KEY), '1.5');
    assert.equal(readStoredZoom(), 1.5);
    storeZoom('fit');
    assert.equal(readStoredZoom(), 'fit');

    globalThis.window = { localStorage: { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); } } };
    assert.equal(readStoredZoom(), 'fit');
    assert.doesNotThrow(() => storeZoom(2));

    globalThis.window = {};
    assert.equal(readStoredZoom(), 'fit');
    assert.doesNotThrow(() => storeZoom(1));
    delete globalThis.window;
    assert.equal(readStoredZoom(), 'fit');
    assert.doesNotThrow(() => storeZoom(1));
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});
