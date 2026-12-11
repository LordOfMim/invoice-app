'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { recoveryTitle } = load('src/app/backup/recoveryTitle.ts');

// Labels exactly as `electron/storage-worker.cjs` and `electron/sqlite-worker.cjs` list them.
const sha = 'a'.repeat(64);
const cases = [
  [{ id: 'migration:20261205T154640Z-f49c7aa8', kind: 'upgrade', label: 'invoice-app-data.json (vor der Umstellung auf die Datenbank)' }, 'Vor der Umstellung auf die Datenbank', 'Before the switch to the database'],
  [{ id: 'root:invoice-app-data.before-1.4.1.json', kind: 'upgrade', label: 'invoice-app-data.before-1.4.1.json' }, 'Vor dem Update auf 1.4.1', 'Before the update to 1.4.1'],
  [{ id: 'archive:before-1.5.0.sqlite', kind: 'upgrade', label: 'before-1.5.0.sqlite' }, 'Vor dem Update auf 1.5.0', 'Before the update to 1.5.0'],
  [{ id: 'archive:before-1.5.0.0123456789abcdef.sqlite', kind: 'upgrade', label: 'before-1.5.0.0123456789abcdef.sqlite' }, 'Vor dem Update auf 1.5.0', 'Before the update to 1.5.0'],
  [{ id: 'archive:auto-2026-12-05.sqlite', kind: 'automatic', label: 'auto-2026-12-05.sqlite' }, 'Tageskopie vom 05.12.2026', 'Daily copy of 2026-12-05'],
  [{ id: 'archive:auto-2026-12-05.0123456789abcdef.sqlite', kind: 'automatic', label: 'auto-2026-12-05.0123456789abcdef.sqlite' }, 'Tageskopie vom 05.12.2026', 'Daily copy of 2026-12-05'],
  [{ id: 'archive:auto-2026-11-28.json', kind: 'automatic', label: 'auto-2026-11-28.json' }, 'Tageskopie vom 28.11.2026', 'Daily copy of 2026-11-28'],
  [{ id: 'root:invoice-app-data.last-good.json', kind: 'last-good', label: 'invoice-app-data.last-good.json' }, 'Letzter bestätigter Speicherstand', 'Last confirmed save'],
  [{ id: `db:${sha}`, kind: 'recovery', label: `recovery-${sha}` }, 'Vor einer Wiederherstellung gesichert', 'Saved before a restore'],
  [{ id: `archive:recovery-${sha}.json`, kind: 'recovery', label: `recovery-${sha}.json` }, 'Vor einer Wiederherstellung gesichert', 'Saved before a restore'],
];

test('every recovery snapshot both engines list gets a readable name in both languages', () => {
  for (const [entry, german, english] of cases) {
    assert.equal(recoveryTitle(entry, true), german, entry.id);
    assert.equal(recoveryTitle(entry, false), english, entry.id);
  }
});

test('an unknown or unexpected label falls back to something sensible, never to an empty name', () => {
  assert.equal(recoveryTitle({ id: 'root:x', kind: 'upgrade', label: 'x' }, true), 'Vor einem Update');
  assert.equal(recoveryTitle({ id: 'archive:x', kind: 'automatic', label: 'x' }, true), 'Tageskopie');
  assert.equal(recoveryTitle({ id: 'other:x', kind: 'future-kind', label: 'some-file.json' }, true), 'some-file.json');
});
