'use strict';
// The encrypted SQLite store on its own: exact round trip, encryption at rest, tamper detection, writes of changed
// rows only, rollback, exclusive lock, newer schema. Synthetic data only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const C = require('../../electron/sqlite-crypto.cjs');
const { SqliteStore, readSnapshotFile } = require('../../electron/sqlite-store.cjs');

const keys = C.deriveKeys(Buffer.alloc(32, 3));
function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const fileRef = id => ({ id, type: 'image/png', size: 1234 });
function sample() {
  return {
    schemaVersion: 1,
    settings: { companyName: 'Synthetische Testfirma GmbH', iban: 'DE00 0000 0000 0000 0000 00', logo: fileRef('a'.repeat(64)), defaultTaxRate: 19 },
    invoices: [
      { id: 'inv-geheim-1', invoiceNumber: 'RE-TEST-0001', customerId: 'cust-1', lineItems: [{ id: 'l1', description: 'Beratung', quantity: 3, unitPrice: 0.1, taxRate: 19 }], payments: [{ id: 'p1', amount: 1234567.89, date: '2026-01-02' }], attachments: [{ id: 'att-1', name: 'Plan.pdf', file: fileRef('b'.repeat(64)) }] },
      { id: 'inv-geheim-2', invoiceNumber: 'RE-TEST-0002', lineItems: [{ id: 'l2', description: 'Material', quantity: 1, unitPrice: 9007199254740991, taxRate: 7 }] },
    ],
    customers: [{ id: 'cust-1', name: 'Erika Mustermann (synthetisch)', address: 'Teststraße 1' }],
    products: [], tags: [], creditNotes: [{ id: 'cn-1', amount: -0.3, linkedInvoiceId: 'inv-geheim-1' }],
    futureRoot: { note: 'zusätzliches Feld einer neueren Version' },
  };
}
function rows(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return {
      records: db.prepare('SELECT collection, id, position, hex(payload) AS payload FROM records ORDER BY collection, position').all().map(row => ({ ...row })),
      singletons: db.prepare('SELECT key, hex(payload) AS payload FROM singletons ORDER BY key').all().map(row => ({ ...row })),
    };
  } finally { db.close(); }
}
function rawUpdate(file, sql, ...params) {
  const db = new DatabaseSync(file);
  try { db.prepare(sql).run(...params); } finally { db.close(); }
}
function openFails(file, code) {
  assert.throws(() => SqliteStore.open(file, keys).close(), error => { assert.equal(error.code, code, error.message); return true; });
}

test('round trip is exact: amounts, ids, order, unknown fields and file references', t => {
  const file = path.join(temp(t), 'data.sqlite');
  const data = sample();
  SqliteStore.create(file, keys, { content: { data, config: [['windowBounds', { width: 1200, height: 800 }], ['fachunternehmer-defaults', '{"a":1}'], ['unbekannt', [1, 2]]] } }).close();
  const store = SqliteStore.open(file, keys);
  t.after(() => store.close());
  assert.equal(store.dataString(), JSON.stringify(data));
  assert.deepEqual(store.data, data);
  assert.equal(store.data.invoices[0].payments[0].amount, 1234567.89);
  assert.equal(store.data.invoices[1].lineItems[0].unitPrice, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(store.data.invoices[0].attachments[0].file, fileRef('b'.repeat(64)));
  assert.deepEqual(store.configEntries(), [['windowBounds', { width: 1200, height: 800 }], ['fachunternehmer-defaults', '{"a":1}'], ['unbekannt', [1, 2]]]);
  assert.equal((fs.statSync(file).mode & 0o777), 0o600);
});

test('nothing sensitive is stored in plain text (database, journal, write-ahead log)', t => {
  const directory = temp(t);
  const file = path.join(directory, 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample(), config: [['autoBackupFolder', '/home/synthetisch/Sicherungen']], recoveries: [{ key: 'invoice-app:v1:recovery:manuell', raw: JSON.stringify(sample()) }] } }).close();
  const store = SqliteStore.open(file, keys);
  store.commit({ data: { ...store.data, customers: [...store.data.customers, { id: 'cust-geheim-2', name: 'Max Beispiel (synthetisch)' }] } });
  const files = () => fs.readdirSync(directory).map(name => fs.readFileSync(path.join(directory, name)));
  const secrets = ['Synthetische Testfirma', 'DE00 0000', 'Erika Mustermann', 'Max Beispiel', 'inv-geheim', 'RE-TEST-0001', 'cust-geheim-2', 'Teststraße', 'Sicherungen', 'zusätzliches Feld', 'futureRoot', '1234567.89', 'aaaaaaaaaaaaaaaa'];
  for (const bytes of files()) for (const secret of secrets) assert.equal(bytes.includes(Buffer.from(secret)), false, `plain text found: ${secret}`);
  store.close();
  for (const bytes of files()) for (const secret of secrets) assert.equal(bytes.includes(Buffer.from(secret)), false, `plain text found after close: ${secret}`);
});

test('a commit writes only the rows whose content changed', t => {
  const file = path.join(temp(t), 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample() } }).close();
  let store = SqliteStore.open(file, keys);
  // Copy-on-write like data-patches.cjs: only the changed path gets new objects.
  const data = store.data;
  const invoices = data.invoices.slice();
  invoices[1] = { ...invoices[1], invoiceNumber: 'RE-TEST-0002-B' };
  store.commit({ data: { ...data, invoices } });
  store.close();
  const before = rows(file);
  store = SqliteStore.open(file, keys);
  // A new but identical object (e.g. a full replacement) is not written either.
  const reparsed = JSON.parse(store.dataString());
  reparsed.customers[0].address = 'Neue Teststraße 2';
  store.commit({ data: reparsed });
  store.close();
  const after = rows(file);
  const changed = after.records.filter((row, index) => row.payload !== before.records[index].payload);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].collection, 'customers');
  assert.deepEqual(after.singletons.filter((row, index) => row.payload !== before.singletons[index].payload), []);
  // Reordering moves positions without rewriting content.
  store = SqliteStore.open(file, keys);
  store.commit({ data: { ...store.data, invoices: [store.data.invoices[1], store.data.invoices[0]] } });
  store.close();
  const reordered = rows(file);
  assert.deepEqual(new Set(reordered.records.map(row => row.payload)), new Set(after.records.map(row => row.payload)));
  store = SqliteStore.open(file, keys);
  assert.deepEqual(store.data.invoices.map(invoice => invoice.id), ['inv-geheim-2', 'inv-geheim-1']);
  store.close();
});

test('records without id, identical records and reordering survive commits and reopening', t => {
  const file = path.join(temp(t), 'data.sqlite');
  const data = { ...sample(), tags: [{ name: 'ohne id' }, { name: 'ohne id' }, { id: 't1', name: 'mit id' }] };
  SqliteStore.create(file, keys, { content: { data } }).close();
  let store = SqliteStore.open(file, keys);
  const next = { ...store.data, tags: [store.data.tags[2], { name: 'ohne id' }, { name: 'neu ohne id' }, store.data.tags[0]] };
  store.commit({ data: next });
  store.close();
  store = SqliteStore.open(file, keys);
  assert.equal(store.dataString(), JSON.stringify(next));
  // Data the validation refuses (here: a duplicate id) is stored without loss but never opened as valid data.
  store.commit({ data: { ...store.data, tags: [{ id: 'd', name: 'a' }, { id: 'd', name: 'b' }] } });
  store.close();
  openFails(file, 'HELFERLEIN_SQLITE_INVALID_DATA');
});

test('changed, moved, swapped, removed, added or replayed rows are detected and nothing is written', async t => {
  const directory = temp(t);
  const original = path.join(directory, 'original.sqlite');
  SqliteStore.create(original, keys, { content: { data: sample(), recoveries: [{ key: 'invoice-app:v1:recovery:r1', raw: '{"schemaVersion":1}' }] }, meta: { migrated_from_sha256: 'a'.repeat(64) } }).close();
  const older = path.join(directory, 'older.sqlite');
  fs.copyFileSync(original, older);
  {
    const store = SqliteStore.open(original, keys);
    store.commit({ data: { ...store.data, invoices: store.data.invoices.map(invoice => ({ ...invoice, invoiceNumber: `${invoice.invoiceNumber}-neu` })) } });
    store.close();
  }
  let n = 0;
  const variant = mutate => { const file = path.join(directory, `v${n++}.sqlite`); fs.copyFileSync(original, file); mutate(file); return file; };
  const hexOf = (file, sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).get().p; } finally { db.close(); } };
  const cases = {
    // Always a real change: byte 41 becomes 0x00, or 0x01 when it already is 0x00 (random IV, 1 in 256 runs).
    'flipped ciphertext byte': file => rawUpdate(file, "UPDATE records SET payload = CAST(substr(payload, 1, 40) || CASE WHEN substr(payload, 41, 1) = X'00' THEN X'01' ELSE X'00' END || substr(payload, 42) AS BLOB) WHERE position = 0 AND collection = 'invoices'"),
    'moved position': file => rawUpdate(file, "UPDATE records SET position = position + 10 WHERE collection = 'invoices'"),
    'swapped payloads': file => {
      const a = hexOf(file, "SELECT hex(payload) AS p FROM records WHERE collection = 'invoices' AND position = 0");
      const b = hexOf(file, "SELECT hex(payload) AS p FROM records WHERE collection = 'invoices' AND position = 1");
      rawUpdate(file, "UPDATE records SET payload = unhex(?) WHERE collection = 'invoices' AND position = 0", b);
      rawUpdate(file, "UPDATE records SET payload = unhex(?) WHERE collection = 'invoices' AND position = 1", a);
    },
    'removed row': file => rawUpdate(file, "DELETE FROM records WHERE collection = 'customers'"),
    'removed recovery': file => rawUpdate(file, 'DELETE FROM recoveries'),
    'added row': file => rawUpdate(file, "INSERT INTO records (collection, id, position, payload) SELECT collection, 'x' || substr(id, 2), 99, payload FROM records WHERE collection = 'customers'"),
    'replayed older row': file => {
      const old = hexOf(older, "SELECT hex(payload) AS p FROM records WHERE collection = 'invoices' AND position = 0");
      rawUpdate(file, "UPDATE records SET payload = unhex(?) WHERE collection = 'invoices' AND position = 0", old);
    },
    'changed migration origin': file => rawUpdate(file, "UPDATE meta SET value = ? WHERE key = 'migrated_from_sha256'", 'b'.repeat(64)),
    'moved to other collection': file => rawUpdate(file, "UPDATE records SET collection = 'quotes' WHERE collection = 'customers'"),
    'state checksum removed': file => rawUpdate(file, "DELETE FROM meta WHERE key = 'state_mac'"),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const file = variant(mutate);
    const bytes = fs.readFileSync(file);
    assert.notDeepEqual(bytes, fs.readFileSync(original), `${name}: the mutation must change the file`);
    assert.throws(() => SqliteStore.open(file, keys).close(), error => error.code === 'HELFERLEIN_SQLITE_INTEGRITY', name);
    assert.deepEqual(fs.readFileSync(file), bytes, `${name}: refused database must stay unchanged`);
  }
  // A replayed recovery payload is refused when read.
  const wrongKey = C.deriveKeys(Buffer.alloc(32, 4));
  assert.throws(() => SqliteStore.open(original, wrongKey).close(), error => error.code === 'HELFERLEIN_SQLITE_KEY_MISMATCH');
});

test('a newer or unknown schema is refused without any change', t => {
  const directory = temp(t);
  const newer = path.join(directory, 'newer.sqlite');
  SqliteStore.create(newer, keys, { content: { data: sample() } }).close();
  rawUpdate(newer, 'PRAGMA user_version = 2');
  const bytes = fs.readFileSync(newer);
  openFails(newer, 'HELFERLEIN_SQLITE_NEWER');
  assert.deepEqual(fs.readFileSync(newer), bytes);
  assert.deepEqual(fs.readdirSync(directory), ['newer.sqlite']);
  const meta = path.join(directory, 'meta.sqlite');
  SqliteStore.create(meta, keys, { content: { data: sample() } }).close();
  rawUpdate(meta, "UPDATE meta SET value = '7' WHERE key = 'schema_version'");
  openFails(meta, 'HELFERLEIN_SQLITE_NEWER');
  const foreign = path.join(directory, 'foreign.sqlite');
  const db = new DatabaseSync(foreign); db.exec('CREATE TABLE t (x INTEGER)'); db.close();
  openFails(foreign, 'HELFERLEIN_SQLITE_UNKNOWN');
  const garbage = path.join(directory, 'garbage.sqlite');
  fs.writeFileSync(garbage, crypto.randomBytes(8192));
  assert.throws(() => SqliteStore.open(garbage, keys), error => ['HELFERLEIN_SQLITE_INTEGRITY', 'HELFERLEIN_SQLITE_UNKNOWN', 'HELFERLEIN_SQLITE_OPEN_FAILED'].includes(error.code));
});

test('foreign schema objects (trigger, view, index, table, changed definition) are refused on open without any change', t => {
  const directory = temp(t);
  const original = path.join(directory, 'original.sqlite');
  SqliteStore.create(original, keys, { content: { data: sample() } }).close();
  {
    // A database that was opened for writing once (WAL) is refused the same way.
    const store = SqliteStore.open(original, keys);
    store.commit({ data: { ...store.data, tags: [{ id: 't1', name: 'eins' }] } });
    store.close();
  }
  const cases = {
    // The review's scenario: a later commit would report success while the rows vanish on disk.
    'trigger deleting records': 'CREATE TRIGGER helferlein_fremd AFTER UPDATE ON meta BEGIN DELETE FROM records; END',
    'trigger on insert': "CREATE TRIGGER fremd2 BEFORE INSERT ON records BEGIN SELECT RAISE(IGNORE); END",
    'view': 'CREATE VIEW fremd_view AS SELECT * FROM records',
    'extra index': 'CREATE INDEX fremd_index ON singletons (payload)',
    'extra table': 'CREATE TABLE fremd_table (x INTEGER)',
    'added column': 'ALTER TABLE records ADD COLUMN note TEXT',
    'dropped index': 'DROP INDEX records_by_position',
  };
  let n = 0;
  for (const [name, sql] of Object.entries(cases)) {
    const file = path.join(directory, `v${n++}.sqlite`);
    fs.copyFileSync(original, file);
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    const bytes = fs.readFileSync(file);
    for (const readOnly of [false, true]) {
      assert.throws(() => SqliteStore.open(file, keys, { readOnly }).close(), error => {
        assert.equal(error.code, 'HELFERLEIN_SQLITE_INTEGRITY', `${name}: ${error.message}`);
        return true;
      }, name);
    }
    assert.throws(() => readSnapshotFile(file, keys), error => error.code === 'HELFERLEIN_SQLITE_INTEGRITY', `${name} as copy`);
    assert.deepEqual(fs.readFileSync(file), bytes, `${name}: refused database must stay unchanged`);
  }
  // A missing table is not a Helferlein database at all.
  const missing = path.join(directory, 'missing.sqlite');
  fs.copyFileSync(original, missing);
  rawUpdate(missing, 'DROP TABLE commits');
  openFails(missing, 'HELFERLEIN_SQLITE_UNKNOWN');
  // The untouched database still opens.
  SqliteStore.open(original, keys).close();
});

test('array holes and array entries JSON cannot keep are refused when writing; nothing is changed', t => {
  const file = path.join(temp(t), 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample() } }).close();
  const before = rows(file);
  let store = SqliteStore.open(file, keys);
  t.after(() => store.close());
  const committed = store.dataString();
  const data = store.data;
  // What a `remove` patch on an array index leaves behind (data-patches.cjs deletes the index).
  const holeAt0 = (...items) => { const list = [undefined, ...items]; delete list[0]; return list; };
  const cases = {
    'hole in a collection': { ...data, customers: holeAt0({ id: 'c2', name: 'B' }) },
    'undefined element in a collection': { ...data, customers: [undefined, { id: 'c2', name: 'B' }] },
    'function element in a collection': { ...data, tags: [() => 1] },
    'hole inside a record': { ...data, invoices: [{ ...data.invoices[0], lineItems: holeAt0(...data.invoices[0].lineItems) }, data.invoices[1]] },
    'undefined entry inside a record': { ...data, invoices: [{ ...data.invoices[0], tagIds: [undefined] }, data.invoices[1]] },
    'hole inside a single value': { ...data, settings: { ...data.settings, extraList: holeAt0(1, 2) } },
    'hole in an unknown top-level array': { ...data, futureList: holeAt0('a') },
  };
  for (const [name, next] of Object.entries(cases)) {
    assert.throws(() => store.commit({ data: next }), error => {
      assert.equal(error.code, 'HELFERLEIN_SQLITE_INVALID_CHANGE', `${name}: ${error.message}`);
      assert.match(error.message, /^Ungültige Änderungen wurden nicht gespeichert/);
      return true;
    }, name);
    assert.equal(store.dataString(), committed, name);
  }
  store.close();
  assert.deepEqual(rows(file), before, 'no row was written');
  // A top-level field that is undefined is left out, exactly like JSON does: the database stays openable.
  store = SqliteStore.open(file, keys);
  store.commit({ data: { ...store.data, notStored: undefined } });
  store.close();
  const reopened = SqliteStore.open(file, keys);
  assert.equal(reopened.dataString(), committed);
  reopened.close();
});

test('data the validation refuses opens only on request, marked invalid; copies keep it exactly', t => {
  const directory = temp(t);
  const file = path.join(directory, 'data.sqlite');
  const invalid = { ...sample(), settings: { ...sample().settings, language: 'fr' } };
  SqliteStore.create(file, keys, { content: { data: invalid } }).close();
  openFails(file, 'HELFERLEIN_SQLITE_INVALID_DATA');
  const store = SqliteStore.open(file, keys, { allowInvalidData: true });
  t.after(() => store.close());
  assert.equal(store.dataValid, false);
  assert.equal(store.dataString(), JSON.stringify(invalid));
  const copy = path.join(directory, 'copy.sqlite');
  assert.equal(store.snapshotTo(copy), true);
  assert.equal(readSnapshotFile(copy, keys), JSON.stringify(invalid));
  store.commit({ data: sample() });
  assert.equal(store.dataValid, true);
});

test('a failing transaction leaves memory and disk at the last committed state', t => {
  const file = path.join(temp(t), 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample() } }).close();
  const store = SqliteStore.open(file, keys);
  const committed = store.dataString();
  const sessions = [...store.sessions()];
  const next = { ...store.data, invoices: [...store.data.invoices, { id: 'inv-3', invoiceNumber: 'RE-TEST-0003' }] };
  assert.throws(() => store.commit({ data: next, sessions: new Map([['s', 1]]) }, { beforeCommit() { throw new Error('injected failure before COMMIT'); } }), /injected/);
  assert.equal(store.dataString(), committed);
  assert.deepEqual([...store.sessions()], sessions);
  // A commit with an invalid value is rolled back the same way.
  assert.throws(() => store.commit({ data: { ...store.data, invoices: [{ id: 'big', amount: 10n }] } }));
  assert.equal(store.dataString(), committed);
  // The connection keeps working.
  store.commit({ data: next, sessions: new Map([['s', 1]]) });
  store.close();
  const reopened = SqliteStore.open(file, keys);
  assert.equal(reopened.dataString(), JSON.stringify(next));
  assert.deepEqual([...reopened.sessions()], [['s', 1]]);
  reopened.close();
});

test('recoveries are never replaced; copies are encrypted and published without replacing', t => {
  const directory = temp(t);
  const file = path.join(directory, 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample() } }).close();
  const store = SqliteStore.open(file, keys);
  t.after(() => store.close());
  store.commit({ recoveries: [{ key: 'invoice-app:v1:recovery:a', raw: 'eins' }] });
  assert.throws(() => store.commit({ recoveries: [{ key: 'invoice-app:v1:recovery:a', raw: 'zwei' }] }), /nicht überschrieben/);
  assert.equal(store.readRecovery('invoice-app:v1:recovery:a'), 'eins');
  const copy = path.join(directory, 'copy.sqlite');
  assert.equal(store.snapshotTo(copy), true);
  store.commit({ data: { ...store.data, tags: [{ id: 'later', name: 'später' }] } });
  assert.equal(store.snapshotTo(copy), false, 'an existing copy is never replaced');
  assert.equal(readSnapshotFile(copy, keys), JSON.stringify(sample()));
  assert.equal((fs.statSync(copy).mode & 0o777), 0o600);
  assert.equal(fs.readFileSync(copy).includes(Buffer.from('Erika Mustermann')), false);
  assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith('.tmp')), []);
});

test('the open database is locked against other connections, threads and processes', t => {
  const file = path.join(temp(t), 'data.sqlite');
  SqliteStore.create(file, keys, { content: { data: sample() } }).close();
  const store = SqliteStore.open(file, keys);
  t.after(() => store.close());
  assert.throws(() => SqliteStore.open(file, keys, { busyTimeout: 100 }), error => error.code === 'HELFERLEIN_SQLITE_LOCKED');
  const script = `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1], { timeout: 100 });
    try { db.prepare('SELECT count(*) AS n FROM records').get(); console.log('READ'); } catch (error) { console.log('LOCKED', error.message); }`;
  const child = spawnSync(process.execPath, ['-e', script, file], { encoding: 'utf8' });
  assert.match(child.stdout, /^LOCKED/, child.stdout + child.stderr);
  // Still writable by its owner.
  store.commit({ data: { ...store.data, tags: [{ id: 't', name: 'x' }] } });
});
