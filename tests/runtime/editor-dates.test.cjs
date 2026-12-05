'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { withDocumentDate, editDocumentDate } = load('src/app/invoices/[id]/documentDate.ts');

const base = { invoiceDate: '2026-12-01', dueDate: '2026-12-15' };

/** Feeds the values a date field reports one after another, as the editor does, and returns every state shown. */
function type(start, values) {
  let current = start;
  let edit = null;
  return values.map((value) => {
    const next = editDocumentDate(current, edit, value);
    current = next.dates;
    edit = next.edit;
    return current;
  });
}

test('a new document date keeps the payment term, across a month end', () => {
  assert.deepEqual(withDocumentDate(base, '2026-12-20'), { invoiceDate: '2026-12-20', dueDate: '2027-01-03' });
  assert.deepEqual(withDocumentDate(base, '2026-11-25'), { invoiceDate: '2026-11-25', dueDate: '2026-12-09' });
});

test('a date typed key by key ends with the same term, not a year behind', () => {
  // The values Chromium reported in the editor while "12", "20", "2027" were typed into 12/03/2026 (month, day, year).
  const shown = type({ invoiceDate: '2026-12-03', dueDate: '2026-12-17' },
    ['2026-01-03', '2026-12-03', '2026-12-02', '2026-12-20', '0002-12-20', '0020-12-20', '0202-12-20', '2027-12-20']);
  assert.deepEqual(shown.at(-1), { invoiceDate: '2027-12-20', dueDate: '2028-01-03' });
  assert.deepEqual(shown[3], { invoiceDate: '2026-12-20', dueDate: '2027-01-03' });
  // The year steps 0002 to 0202 are no calendar dates: the due date waits at its start value meanwhile. Measured from
  // the previous step instead of the start, the last step would have kept 2027-01-03.
  assert.deepEqual(shown.slice(4, 7).map((dates) => dates.dueDate), ['2026-12-17', '2026-12-17', '2026-12-17']);
});

test('a due date changed by hand in between starts a new edit with its own term', () => {
  const first = editDocumentDate(base, null, '2026-12-05');
  assert.deepEqual(first.dates, { invoiceDate: '2026-12-05', dueDate: '2026-12-19' });
  const byHand = { ...first.dates, dueDate: '2027-01-04' }; // now 30 days
  const second = editDocumentDate(byHand, first.edit, '2026-12-10');
  assert.deepEqual(second.dates, { invoiceDate: '2026-12-10', dueDate: '2027-01-09' });
});

test('a cleared date leaves the due date as it was; typing it again restores the term', () => {
  const shown = type(base, ['', '2026-12-08']);
  assert.deepEqual(shown[0], { invoiceDate: '', dueDate: '2026-12-15' });
  assert.deepEqual(shown[1], { invoiceDate: '2026-12-08', dueDate: '2026-12-22' });
});

test('a missing or earlier due date is not touched', () => {
  assert.equal(withDocumentDate({ invoiceDate: '2026-12-01', dueDate: '' }, '2026-12-20').dueDate, '');
  assert.equal(withDocumentDate({ invoiceDate: '2026-12-01', dueDate: '2026-11-20' }, '2026-12-20').dueDate, '2026-11-20');
});
