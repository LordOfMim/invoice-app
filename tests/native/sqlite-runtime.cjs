'use strict';
// Runs under an app's own Electron/Node (ELECTRON_RUN_AS_NODE=1), without a GUI or real data:
//   <executable> tests/native/sqlite-runtime.cjs <appDir>
// Checks that the bundled node:sqlite supports everything the encrypted SQLite storage relies on (STRICT tables,
// WAL, exclusive locking, ATTACH, integrity_check, AES-256-GCM/HKDF), and that the app's own store modules
// create, verify, change and copy a database with it (copies are filled through ATTACH, without recovery points).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const appDir = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-runtime-'));

function versionAtLeast(actual, minimum) {
  const a = actual.split('.').map(Number), b = minimum.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  return true;
}

try {
  const { DatabaseSync } = require('node:sqlite');
  assert.ok(process.versions.sqlite, 'node:sqlite missing');
  assert.ok(versionAtLeast(process.versions.sqlite, '3.37.0'), `SQLite ${process.versions.sqlite} has no STRICT tables`);
  for (const name of ['aes-256-gcm']) assert.ok(crypto.getCiphers().includes(name), name);
  assert.equal(typeof crypto.hkdfSync, 'function');

  // Engine features.
  const file = path.join(root, 'features.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA locking_mode = EXCLUSIVE');
  assert.equal(db.prepare('PRAGMA journal_mode = WAL').get().journal_mode, 'wal');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT');
  db.exec('PRAGMA user_version = 7');
  db.prepare('INSERT INTO t VALUES (?, ?)').run('a', Buffer.from([1, 2, 3]));
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const copy = path.join(root, 'copy.sqlite');
  db.prepare('VACUUM INTO ?').run(copy);
  const attached = path.join(root, 'attached.sqlite');
  db.prepare('ATTACH DATABASE ? AS other').run(attached);
  db.exec('CREATE TABLE other.t (id TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT');
  db.exec('INSERT INTO other.t SELECT * FROM main.t');
  db.exec('DETACH DATABASE other');
  const compile = db.prepare('PRAGMA compile_options').all().map(row => row.compile_options);
  assert.equal(compile.some(option => /OMIT_WAL|OMIT_VACUUM/.test(option)), false);
  db.close();
  const reader = new DatabaseSync(copy, { readOnly: true });
  assert.equal(reader.prepare('PRAGMA user_version').get().user_version, 7);
  assert.deepEqual([...reader.prepare('SELECT body FROM t').get().body], [1, 2, 3]);
  reader.close();
  const attachedReader = new DatabaseSync(attached, { readOnly: true });
  assert.deepEqual([...attachedReader.prepare('SELECT body FROM t').get().body], [1, 2, 3]);
  attachedReader.close();

  // The app's own modules.
  const C = require(path.join(appDir, 'electron/sqlite-crypto.cjs'));
  const { SqliteStore, readSnapshotFile } = require(path.join(appDir, 'electron/sqlite-store.cjs'));
  const keys = C.deriveKeys(crypto.randomBytes(C.KEY_BYTES));
  const sample = { schemaVersion: 1, settings: { companyName: 'Synthetische Laufzeitprobe' }, invoices: [{ id: 'inv-1', invoiceNumber: 'RT-1', lineItems: [{ description: 'Probe', quantity: 2, unitPrice: 19.99 }] }], customers: [{ id: 'c1', name: 'Laufzeitkunde' }] };
  const database = path.join(root, 'helferlein-data.sqlite');
  SqliteStore.create(database, keys, { meta: { origin: 'new' }, content: { data: sample } }).close();
  const store = SqliteStore.open(database, keys);
  assert.deepEqual(JSON.parse(store.dataString()), sample);
  const changed = { ...sample, settings: { ...sample.settings, defaultFooterText: 'geändert' } };
  store.commit({ data: changed });
  store.commit({ recoveries: [{ key: 'before-replacement:runtime', raw: JSON.stringify(sample), createdAt: '2026-01-01T00:00:00.000Z' }] });
  const snapshot = path.join(root, 'snapshot.sqlite');
  assert.equal(store.snapshotTo(snapshot), true);
  store.close();
  assert.deepEqual(JSON.parse(readSnapshotFile(snapshot, keys)), changed);
  const copied = SqliteStore.open(snapshot, keys, { readOnly: true });
  assert.deepEqual(copied.recoveryEntries(), [], 'copies hold no recovery points');
  copied.close();
  const bytes = fs.readFileSync(database);
  for (const marker of ['Synthetische Laufzeitprobe', 'Laufzeitkunde']) assert.equal(bytes.includes(Buffer.from(marker)), false, marker);
  console.log(`PASS SQLite runtime (SQLite ${process.versions.sqlite}, Node ${process.versions.node}): STRICT, WAL, exclusive lock, ATTACH, encrypted store round trip and copy.`);
} catch (error) {
  console.error(error.stack || String(error));
  process.exitCode = 1;
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
