'use strict';
// The SQLite storage worker end to end (real worker thread, real Conf, real node:sqlite): migration of the legacy
// electron-store file, resume after a crash at every step (child process killed with SIGKILL), visible refusals,
// recovery points and generations, and protocol parity with the legacy worker. Synthetic data only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { StorageClient } = require('../../electron/storage-client.cjs');
const { createDurableStoreClass } = require('../../electron/durable-store.cjs');
const C = require('../../electron/sqlite-crypto.cjs');
const { SqliteStore } = require('../../electron/sqlite-store.cjs');

const ENCRYPTION_KEY = 'invoice-app-secure-key-2024';
const DATA_KEY = 'invoice-app:v1';
const NAME = 'invoice-app-data';
const legacyOptions = directory => ({ directory, name: NAME, encryptionKey: ENCRYPTION_KEY });
function dataKey(byte = 5) { const key = new Uint8Array(new ArrayBuffer(32)); key.fill(byte); return key; }
const sqliteOptions = (directory, extra = {}) => ({ ...legacyOptions(directory), engine: 'sqlite', dataKey: dataKey(), keySource: 'test-file', appVersion: '1.5.0', platform: process.platform, ...extra });

// ── Child mode: one storage session in a separate process (crash tests) ─────────────────────────────────────────
if (process.env.HELFERLEIN_SQLITE_CHILD) {
  const job = JSON.parse(process.env.HELFERLEIN_SQLITE_CHILD);
  (async () => {
    const client = new StorageClient(sqliteOptions(job.directory, { appVersion: job.appVersion ?? '1.5.0' }));
    await client.ready;
    for (const batches of job.commits ?? []) await client.commit(batches);
    console.log(`DONE ${JSON.stringify(client.info)}`);
    if (job.killAfter) process.kill(process.pid, 'SIGKILL');
    await client.close();
  })().catch(error => { console.log(`FAIL ${error.code} ${error.message}`); process.exit(3); });
  return;
}

const { test } = require('node:test');
const assert = require('node:assert/strict');

let StoreClass;
async function legacyStoreClass() {
  if (!StoreClass) StoreClass = createDurableStoreClass((await import('conf')).default);
  return StoreClass;
}
async function writeLegacy(directory, config) {
  const Store = await legacyStoreClass();
  new Store({ cwd: directory, configName: NAME, encryptionKey: ENCRYPTION_KEY, configFileMode: 0o600 })._write(config);
}
async function readLegacy(file) {
  const Store = await legacyStoreClass();
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-probe-'));
  try { return JSON.parse(new Store({ cwd: probe, configName: NAME, encryptionKey: ENCRYPTION_KEY })._decryptData(fs.readFileSync(file))); }
  finally { fs.rmSync(probe, { recursive: true, force: true }); }
}
function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
async function open(t, options) {
  const client = new StorageClient(options);
  t.after(() => client.close().catch(() => {}));
  await client.ready;
  return client;
}
async function openFails(options) {
  const client = new StorageClient(options);
  try { await client.ready; } catch (error) { return error; }
  await client.close();
  throw new Error('expected the start to fail');
}
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fileRef = id => ({ id, type: 'application/pdf', size: 4321 });
function sampleData(suffix = '') {
  return {
    schemaVersion: 1,
    settings: { companyName: `Synthetische Werkstatt${suffix}`, logo: fileRef('c'.repeat(64)) },
    invoices: [{ id: 'inv-1', invoiceNumber: `RE-SYN-1${suffix}`, lineItems: [{ id: 'l1', description: 'Arbeit', quantity: 2.5, unitPrice: 48.4, taxRate: 19 }], payments: [{ id: 'p1', amount: 144.0, date: '2026-02-01' }], attachments: [{ id: 'a1', name: 'Angebot.pdf', file: fileRef('d'.repeat(64)) }] }],
    customers: [{ id: 'c1', name: 'Kundin Synthetisch' }],
    products: [], tags: [], creditNotes: [], recurringInvoices: [], templateVariants: [],
    zukunftsfeld: { version: 9 },
  };
}
const patch = (session, sequence, patches) => ({ session, sequence, operations: [{ type: 'patch', patches }] });
function listing(directory, sub = '') { try { return fs.readdirSync(path.join(directory, sub)).sort(); } catch { return []; } }

test('a current legacy file is migrated completely, kept byte-identical, and replaced by the tombstone', async t => {
  const directory = temp(t);
  const data = sampleData();
  // Prepare legacy data with the legacy worker itself, then add hot recoveries in Conf's historical dot layout.
  const legacy = new StorageClient(legacyOptions(directory));
  await legacy.ready;
  await legacy.set(DATA_KEY, JSON.stringify(data));
  await legacy.set('invoice-app:v1:recovery:before-import:archiviert', JSON.stringify(sampleData(' alt')));
  await legacy.set('windowBounds', { width: 1280, height: 860, x: 10, y: 20 });
  await legacy.set('fachunternehmer-defaults', '{"name":"synthetisch"}');
  await legacy.set('autoBackupFolder', '/tmp/synthetisch-sicherungen');
  await legacy.commit([patch('sitzung-a', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Kundin Synthetisch 2' }])]);
  await legacy.close();
  const config = await readLegacy(path.join(directory, `${NAME}.json`));
  config['invoice-app:v1:recovery:before-schema-adoption:2026-01-01T10:00:00'] = { '123Z': JSON.stringify(sampleData(' heiß')) };
  config.unbekannterSchluessel = { bleibt: true };
  await writeLegacy(directory, config);
  const legacyBytes = fs.readFileSync(path.join(directory, `${NAME}.json`));
  const expected = { ...data, customers: [{ id: 'c1', name: 'Kundin Synthetisch 2' }] };

  const client = await open(t, sqliteOptions(directory));
  assert.equal(client.info.engine, 'sqlite');
  assert.equal(client.info.keySource, 'test-file');
  assert.equal(client.info.legacyState, 'migrated');
  assert.equal(await client.get(DATA_KEY), JSON.stringify(expected));
  assert.deepEqual(await client.get('windowBounds'), { width: 1280, height: 860, x: 10, y: 20 });
  assert.equal(await client.get('fachunternehmer-defaults'), '{"name":"synthetisch"}');
  assert.equal(await client.get('autoBackupFolder'), '/tmp/synthetisch-sicherungen');
  assert.equal(await client.get('invoice-app:v1:recovery:before-import:archiviert'), JSON.stringify(sampleData(' alt')));
  assert.equal(await client.get('invoice-app:v1:recovery:before-schema-adoption:2026-01-01T10:00:00.123Z'), JSON.stringify(sampleData(' heiß')));
  // An already applied batch is not applied again after the migration.
  assert.equal(await client.commit([patch('sitzung-a', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'FALSCH' }])]), true);
  assert.equal(JSON.parse(await client.get(DATA_KEY)).customers[0].name, 'Kundin Synthetisch 2');

  // Byte-identical copy with manifest; the legacy file is now the tombstone; the earlier last-good copy remains.
  const [copyFolder] = listing(directory, 'migration');
  assert.match(copyFolder, /^\d{8}T\d{6}Z-[0-9a-f]{8}$/);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'migration', copyFolder, 'manifest.json'), 'utf8'));
  assert.equal(manifest.sha256, sha(legacyBytes));
  assert.deepEqual(fs.readFileSync(path.join(directory, 'migration', copyFolder, `${NAME}.json`)), legacyBytes);
  assert.equal(fs.statSync(path.join(directory, 'migration', copyFolder, `${NAME}.json`)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(directory, 'migration')).mode & 0o777, 0o700);
  const tombstone = await readLegacy(path.join(directory, `${NAME}.json`));
  assert.deepEqual(Object.keys(tombstone), [DATA_KEY]);
  const marker = JSON.parse(tombstone[DATA_KEY]);
  assert.equal(marker.schemaVersion, 2);
  assert.equal(marker.helferleinStorage.engine, 'sqlite');
  assert.equal(marker.helferleinStorage.file, 'helferlein-data.sqlite');
  assert.equal(fs.statSync(path.join(directory, 'helferlein-data.sqlite')).mode & 0o777, 0o600);
  assert.equal(listing(directory).some(name => name.includes('.migrating-')), false);

  // Every recovery kind is listed and readable; the tombstone itself is never offered as data.
  await client.set(DATA_KEY, JSON.stringify({ ...expected, tags: [{ id: 't', name: 'nach Umstellung' }] }));
  const recoveries = await client.listRecoveries();
  const kinds = new Set(recoveries.map(entry => entry.id.split(':')[0]));
  for (const prefix of ['db', 'migration', 'archive', 'root']) assert.ok(kinds.has(prefix), `${prefix} listed`);
  for (const entry of recoveries) {
    const raw = await client.getRecovery(entry.id);
    assert.equal(typeof raw, 'string', entry.id);
    assert.notEqual(JSON.parse(raw).schemaVersion, 2, `${entry.id} must not be the tombstone`);
  }
  const before = recoveries.find(entry => entry.id.startsWith('db:') && entry.kind === 'recovery' && entry.createdAt > client.info.migratedAt);
  assert.equal(await client.getRecovery(before.id), JSON.stringify(expected), 'a restore keeps the replaced state as a recovery point');

  // No plain text of the business data in the database files.
  for (const name of listing(directory).filter(name => name.startsWith('helferlein-data.sqlite'))) {
    const bytes = fs.readFileSync(path.join(directory, name));
    for (const secret of ['Synthetische Werkstatt', 'Kundin Synthetisch', 'RE-SYN-1', 'synthetisch-sicherungen', 'zukunftsfeld']) assert.equal(bytes.includes(Buffer.from(secret)), false, `${secret} in ${name}`);
  }

  // The legacy worker (1.4.x) reads the tombstone and refuses every write.
  await client.close();
  const old = await open(t, legacyOptions(directory));
  const tombstoneBytes = fs.readFileSync(path.join(directory, `${NAME}.json`));
  assert.equal(JSON.parse(await old.get(DATA_KEY)).schemaVersion, 2);
  await assert.rejects(old.set('windowBounds', { width: 1, height: 1 }), /Ungültiger oder neuerer Datenbestand/);
  await assert.rejects(old.commit([patch('alt', 1, [{ op: 'set', path: ['settings', 'companyName'], value: 'x' }])]));
  assert.equal(await old.flush(), true);
  await old.close();
  assert.deepEqual(fs.readFileSync(path.join(directory, `${NAME}.json`)), tombstoneBytes);
});

test('the historical 1.0.0 ciphertext fixture migrates exactly, including unknown top-level fields', async t => {
  const directory = temp(t);
  const fixture = path.join(__dirname, 'fixtures/legacy-ae06259');
  fs.copyFileSync(path.join(fixture, 'invoice-app-data.json'), path.join(directory, `${NAME}.json`));
  const payload = JSON.parse(fs.readFileSync(path.join(fixture, 'payload.json'), 'utf8'));
  const client = await open(t, sqliteOptions(directory));
  assert.deepEqual(JSON.parse(await client.get(DATA_KEY)), payload);
  await client.close();
  const reopened = await open(t, sqliteOptions(directory));
  assert.equal(reopened.info.legacyState, 'tombstone');
  assert.deepEqual(JSON.parse(await reopened.get(DATA_KEY)), payload);
});

test('a crash at any migration step resumes safely: one copy, no temporary files, the same data', async t => {
  const steps = ['legacy-read', 'legacy-copied', 'database-built', 'database-verified', 'database-published', 'before-tombstone', 'tombstone-written'];
  for (const step of steps) {
    const directory = temp(t);
    await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()), windowBounds: { width: 1000, height: 700 } });
    const legacyBytes = fs.readFileSync(path.join(directory, `${NAME}.json`));
    const crashed = spawnSync(process.execPath, [__filename], { env: { ...process.env, HELFERLEIN_SQLITE_CHILD: JSON.stringify({ directory }), HELFERLEIN_SQLITE_TEST_CRASH_AT: step }, encoding: 'utf8', timeout: 60000 });
    assert.equal(crashed.signal, 'SIGKILL', `${step}: ${crashed.stdout}${crashed.stderr}`);
    const published = fs.existsSync(path.join(directory, 'helferlein-data.sqlite'));
    assert.equal(published, steps.indexOf(step) >= steps.indexOf('database-published'), `${step}: database published only after verification`);
    if (steps.indexOf(step) < steps.indexOf('tombstone-written')) assert.deepEqual(fs.readFileSync(path.join(directory, `${NAME}.json`)), legacyBytes, `${step}: legacy file untouched until step 5`);
    const resumed = spawnSync(process.execPath, [__filename], { env: { ...process.env, HELFERLEIN_SQLITE_CHILD: JSON.stringify({ directory }), HELFERLEIN_SQLITE_TEST_CRASH_AT: '' }, encoding: 'utf8', timeout: 60000 });
    assert.match(resumed.stdout, /^DONE /, `${step}: ${resumed.stdout}${resumed.stderr}`);
    const client = await open(t, sqliteOptions(directory));
    assert.equal(await client.get(DATA_KEY), JSON.stringify(sampleData()), step);
    assert.deepEqual(await client.get('windowBounds'), { width: 1000, height: 700 }, step);
    await client.close();
    assert.equal(listing(directory, 'migration').filter(name => !name.startsWith('.')).length, 1, `${step}: exactly one legacy copy`);
    assert.equal(listing(directory).some(name => name.includes('.migrating-')), false, `${step}: temporary database removed`);
    const tombstone = await readLegacy(path.join(directory, `${NAME}.json`));
    assert.equal(JSON.parse(tombstone[DATA_KEY]).schemaVersion, 2, `${step}: tombstone written`);
  }
});

test('a crash inside a commit keeps the last committed state; an acknowledged commit survives a crash', async t => {
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  const batch = [patch('absturz', 1, [{ op: 'splice', path: ['invoices'], start: 1, deleteCount: 0, items: [{ id: 'inv-2', invoiceNumber: 'RE-SYN-2', lineItems: [] }] }])];
  // The migrated database already carries this app version, so the batch is the first commit of the session.
  const crashed = spawnSync(process.execPath, [__filename], { env: { ...process.env, HELFERLEIN_SQLITE_CHILD: JSON.stringify({ directory, commits: [batch] }), HELFERLEIN_SQLITE_TEST_CRASH_AT: 'commit:1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(crashed.signal, 'SIGKILL', crashed.stdout + crashed.stderr);
  let client = await open(t, sqliteOptions(directory));
  assert.equal(JSON.parse(await client.get(DATA_KEY)).invoices.length, 1, 'the interrupted transaction left nothing behind');
  await client.close();
  // The preload resends the same batch; it applies once. Then the process dies without closing (WAL not merged).
  const killed = spawnSync(process.execPath, [__filename], { env: { ...process.env, HELFERLEIN_SQLITE_CHILD: JSON.stringify({ directory, commits: [batch, batch], killAfter: true }), HELFERLEIN_SQLITE_TEST_CRASH_AT: '' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(killed.signal, 'SIGKILL', killed.stdout + killed.stderr);
  assert.match(killed.stdout, /^DONE /);
  client = await open(t, sqliteOptions(directory));
  assert.deepEqual(JSON.parse(await client.get(DATA_KEY)).invoices.map(invoice => invoice.id), ['inv-1', 'inv-2']);
});

test('refusals are visible and change nothing', async t => {
  // Invalid or future legacy data: not migrated, legacy file and folder untouched (the legacy engine takes over).
  for (const config of [{ [DATA_KEY]: JSON.stringify({ ...sampleData(), schemaVersion: 3 }) }, { [DATA_KEY]: '{kaputt' }, { helferleinPersistence: { protocol: 9 } }]) {
    const directory = temp(t);
    await writeLegacy(directory, config);
    const before = listing(directory);
    const bytes = fs.readFileSync(path.join(directory, `${NAME}.json`));
    const error = await openFails(sqliteOptions(directory));
    assert.equal(error.code, 'HELFERLEIN_LEGACY_NOT_MIGRATABLE', error.message);
    assert.deepEqual(listing(directory), before);
    assert.deepEqual(fs.readFileSync(path.join(directory, `${NAME}.json`)), bytes);
  }
  {
    const directory = temp(t);
    fs.writeFileSync(path.join(directory, `${NAME}.json`), crypto.randomBytes(300));
    const error = await openFails(sqliteOptions(directory));
    assert.equal(error.code, 'HELFERLEIN_LEGACY_NOT_MIGRATABLE');
    assert.deepEqual(listing(directory), [`${NAME}.json`]);
  }
  // Migrated profile: database removed → stop; legacy changed by an older version → stop; newer schema → stop.
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  (await open(t, sqliteOptions(directory))).close();
  const database = path.join(directory, 'helferlein-data.sqlite');
  const moved = path.join(directory, 'weg.sqlite');
  fs.renameSync(database, moved);
  let error = await openFails(sqliteOptions(directory));
  assert.equal(error.code, 'HELFERLEIN_SQLITE_DATABASE_MISSING');
  assert.ok(error.paths?.database && error.hint);
  assert.equal(fs.existsSync(database), false, 'no empty database is created over a missing one');
  fs.renameSync(moved, database);
  const databaseBytes = fs.readFileSync(database);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData(' von 1.4')) });
  const changedLegacy = fs.readFileSync(path.join(directory, `${NAME}.json`));
  error = await openFails(sqliteOptions(directory));
  assert.equal(error.code, 'HELFERLEIN_SQLITE_LEGACY_CHANGED');
  assert.deepEqual(fs.readFileSync(path.join(directory, `${NAME}.json`)), changedLegacy);
  assert.deepEqual(fs.readFileSync(database), databaseBytes);
  // Documented way out: move the changed file aside; the next start writes a new tombstone and keeps the database.
  fs.renameSync(path.join(directory, `${NAME}.json`), path.join(directory, 'beiseite.json'));
  const client = await open(t, sqliteOptions(directory));
  assert.equal(client.info.legacyState, 'tombstone-recreated');
  assert.equal(await client.get(DATA_KEY), JSON.stringify(sampleData()));
  // A second worker on the same database is refused while the first one holds it.
  error = await openFails(sqliteOptions(directory));
  assert.equal(error.code, 'HELFERLEIN_SQLITE_LOCKED', error.message);
  await client.close();
  // Wrong key.
  error = await openFails(sqliteOptions(directory, { dataKey: dataKey(6) }));
  assert.equal(error.code, 'HELFERLEIN_SQLITE_KEY_MISMATCH');
});

test('daily database copies rotate (only their own), version upgrades keep a copy, attachments stay', async t => {
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  let client = await open(t, sqliteOptions(directory));
  await client.set('windowBounds', { width: 900, height: 700 });
  await client.close();
  const recovery = path.join(directory, 'recovery');
  const [today] = listing(directory, 'recovery').filter(name => /^auto-.*\.sqlite$/.test(name));
  assert.ok(today, 'a daily copy exists after the first write of the day');
  // Older generations: nine copies of today's file under past dates, plus legacy daily files and an attachment.
  for (let day = 1; day <= 9; day++) fs.copyFileSync(path.join(recovery, today), path.join(recovery, `auto-2020-01-0${day}.sqlite`));
  fs.writeFileSync(path.join(recovery, 'auto-2019-12-31.json'), 'alte Generation');
  fs.mkdirSync(path.join(directory, 'attachments'), { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'attachments', 'e'.repeat(64)), 'anhang');
  fs.rmSync(path.join(recovery, today));
  // Work files of a copy cut off by an earlier quit or crash go; everything else in recovery/ stays.
  const stale = ['.auto-2020-01-10.sqlite.0b5d1f3e-8a9c-4d2e-9f00-1234567890ab.tmp', '.auto-2020-01-10.sqlite.0b5d1f3e-8a9c-4d2e-9f00-1234567890ab.tmp-journal', '.before-1.5.0.sqlite.aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.tmp'];
  const kept = ['.notizen.tmp', 'auto-2020-01-11.sqlite.tmp', '.auto-2020-01-12.sqlite.kein-uuid.tmp', 'eigene-datei.sqlite'];
  for (const name of [...stale, ...kept]) fs.writeFileSync(path.join(recovery, name), 'rest');
  client = await open(t, sqliteOptions(directory, { appVersion: '1.5.1' }));
  for (const name of stale) assert.equal(fs.existsSync(path.join(recovery, name)), false, name);
  for (const name of kept) assert.equal(fs.existsSync(path.join(recovery, name)), true, name);
  await client.set('windowBounds', { width: 901, height: 700 });
  const generations = listing(directory, 'recovery').filter(name => /^auto-.*\.sqlite$/.test(name));
  assert.equal(generations.length, 7);
  assert.ok(generations.includes(today));
  assert.ok(!generations.includes('auto-2020-01-01.sqlite') && !generations.includes('auto-2020-01-03.sqlite'));
  assert.ok(listing(directory, 'recovery').includes('auto-2019-12-31.json'));
  assert.ok(listing(directory, 'recovery').includes('before-1.5.1.sqlite'));
  assert.ok(fs.existsSync(path.join(directory, 'attachments', 'e'.repeat(64))));
  const upgrade = (await client.listRecoveries()).find(entry => entry.id === 'archive:before-1.5.1.sqlite');
  assert.equal(upgrade.kind, 'upgrade');
  assert.equal(await client.getRecovery(upgrade.id), JSON.stringify(sampleData()));
});

test('an unchanged setting is not written again (the same window bounds at every quit); a changed one is', async t => {
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  const database = path.join(directory, 'helferlein-data.sqlite');
  const bounds = { x: 10, y: 20, width: 900, height: 700 };
  let client = await open(t, sqliteOptions(directory));
  await client.set('windowBounds', bounds);
  await client.set('autoBackupFolder', '/tmp/synthetisch-sicherungen');
  await client.close();
  const before = sha(fs.readFileSync(database));
  client = await open(t, sqliteOptions(directory));
  assert.equal(await client.set('windowBounds', { ...bounds }), true);
  assert.equal(await client.set('autoBackupFolder', '/tmp/synthetisch-sicherungen'), true);
  await client.close();
  assert.equal(sha(fs.readFileSync(database)), before, 'no transaction for identical values');
  client = await open(t, sqliteOptions(directory));
  await client.set('windowBounds', { ...bounds, width: 901 });
  assert.deepEqual(await client.get('windowBounds'), { ...bounds, width: 901 });
  await client.close();
  assert.notEqual(sha(fs.readFileSync(database)), before);
  client = await open(t, sqliteOptions(directory));
  assert.deepEqual(await client.get('windowBounds'), { ...bounds, width: 901 });
  // The declaration defaults stay one opaque text: bodyText, other versions' keys and unknown keys come back as written.
  const defaults = '{"version":3,"bodyText":"Synthetischer Erklärungstext\\nZeile 2","v2":{"bodyText":"alt"},"zukunft":{"x":[1,2.50]}}';
  await client.set('fachunternehmer-defaults', defaults);
  await client.close();
  client = await open(t, sqliteOptions(directory));
  assert.equal(await client.get('fachunternehmer-defaults'), defaults);
});

test('the data key moves into the worker: its own buffer is detached, a view into shared memory is copied and wiped', async t => {
  const directory = temp(t);
  const own = dataKey(5);
  let client = await open(t, sqliteOptions(directory, { dataKey: own }));
  assert.equal(own.byteLength, 0, 'transferred, no copy left in the caller');
  await client.close();
  const pool = Buffer.alloc(64, 7);
  pool.fill(5, 0, 32);
  const slice = pool.subarray(0, 32);
  client = await open(t, sqliteOptions(directory, { dataKey: slice }));
  assert.equal(client.info.engine, 'sqlite');
  assert.equal(pool.length, 64, 'the shared buffer stays attached');
  assert.deepEqual([...new Set(slice)], [0], 'the caller copy is wiped');
  assert.deepEqual([...new Set(pool.subarray(32))], [7], 'unrelated bytes are untouched');
});

test('documented recovery (docs/storage-sqlite.md): a copy from recovery/ replaces a damaged database', async t => {
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  let client = await open(t, sqliteOptions(directory));
  await client.commit([patch('s', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Stand A' }])]);
  await client.commit([patch('s', 2, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Stand B' }])]);
  await client.close();
  const database = path.join(directory, 'helferlein-data.sqlite');
  const [today] = listing(directory, 'recovery').filter(name => /^auto-.*\.sqlite$/.test(name));
  // Damage: the second half of the file is gone. The start refuses and changes nothing.
  const size = fs.statSync(database).size;
  fs.truncateSync(database, Math.floor(size / 2));
  const damaged = fs.readFileSync(database);
  const error = await openFails(sqliteOptions(directory));
  assert.match(error.code, /^HELFERLEIN_SQLITE_(INTEGRITY|INVALID_DATA|UNKNOWN|OPEN_FAILED)$/, error.message);
  assert.deepEqual(fs.readFileSync(database), damaged);
  // The documented steps: move the damaged file aside (not delete), copy the newest copy from recovery/ in its place.
  const aside = path.join(directory, 'beiseite');
  fs.mkdirSync(aside);
  for (const suffix of ['', '-wal']) if (fs.existsSync(`${database}${suffix}`)) fs.renameSync(`${database}${suffix}`, path.join(aside, `helferlein-data.sqlite${suffix}`));
  fs.copyFileSync(path.join(directory, 'recovery', today), database);
  client = await open(t, sqliteOptions(directory));
  assert.equal(client.info.legacyState, 'tombstone');
  // The daily copy holds the state before the first write of the day.
  assert.equal(await client.get(DATA_KEY), JSON.stringify(sampleData()));
  await client.commit([patch('s2', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Stand C' }])]);
  await client.close();
  client = await open(t, sqliteOptions(directory));
  assert.equal(JSON.parse(await client.get(DATA_KEY)).customers[0].name, 'Stand C');
});

test('documented recovery (docs/storage-sqlite.md): without the old key, the original copy is taken over with a new key', async t => {
  const directory = temp(t);
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  let client = await open(t, sqliteOptions(directory));
  const legacyBackup = client.info.legacyBackup;
  // The same day, with the old key: a write (today's copy) and a recovery point.
  await client.set('windowBounds', { width: 900, height: 700 });
  await client.set('invoice-app:v1:recovery:manuell', 'roh');
  await client.close();
  const oldFiles = listing(directory, 'recovery').filter(name => name.endsWith('.sqlite'));
  const oldCopy = oldFiles.find(name => /^auto-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name));
  assert.ok(oldCopy, 'today\'s copy with the old key');
  const oldBytes = new Map(oldFiles.map(name => [name, fs.readFileSync(path.join(directory, 'recovery', name))]));
  // The key is lost: the database no longer opens with another key.
  assert.equal((await openFails(sqliteOptions(directory, { dataKey: dataKey(6) }))).code, 'HELFERLEIN_SQLITE_KEY_MISMATCH');
  // Database and tombstone aside, the original copy back as the legacy file, start with a new key.
  const aside = path.join(directory, 'beiseite');
  fs.mkdirSync(aside);
  for (const name of ['helferlein-data.sqlite', 'helferlein-data.sqlite-wal', `${NAME}.json`]) {
    if (fs.existsSync(path.join(directory, name))) fs.renameSync(path.join(directory, name), path.join(aside, name));
  }
  fs.copyFileSync(legacyBackup, path.join(directory, `${NAME}.json`));
  const logs = [];
  client = await open(t, sqliteOptions(directory, { dataKey: dataKey(6), onLog: text => logs.push(text) }));
  assert.equal(client.info.legacyState, 'migrated');
  assert.equal(await client.get(DATA_KEY), JSON.stringify(sampleData()));
  assert.equal(listing(directory, 'migration').length, 1, 'the existing original copy is reused');
  // Working on the same day: the old key's copy of today must not block saving (review W1).
  assert.equal(await client.commit([patch('neu', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Nach Schlüsselwechsel' }])]), true);
  assert.equal(await client.set('windowBounds', { width: 901, height: 700 }), true);
  assert.equal(await client.set('invoice-app:v1:recovery:manuell', 'roh'), true);
  assert.equal(await client.get('invoice-app:v1:recovery:manuell'), 'roh');
  const recoveries = await client.listRecoveries();
  for (const name of oldFiles) assert.equal(recoveries.some(entry => entry.id === `archive:${name}`), false, `${name} (old key) is not offered`);
  for (const entry of recoveries) assert.equal(typeof await client.getRecovery(entry.id), 'string', entry.id);
  const newCopy = listing(directory, 'recovery').find(name => name.startsWith(oldCopy.replace(/\.sqlite$/, '.')) && name !== oldCopy);
  assert.ok(newCopy, 'today\'s copy with the new key has its own name');
  assert.equal(await client.getRecovery(`archive:${newCopy}`), JSON.stringify(sampleData()));
  assert.ok(logs.some(text => text.includes(oldCopy) && text.includes('HELFERLEIN_SQLITE_KEY_MISMATCH')), logs.join('\n'));
  for (const text of logs) assert.doesNotMatch(text, /Synthetische|Kundin|RE-SYN/, 'the log names files and codes, never content');
  await client.close();
  // Files of the old key are never changed or deleted.
  for (const [name, bytes] of oldBytes) assert.deepEqual(fs.readFileSync(path.join(directory, 'recovery', name)), bytes, name);
  client = await open(t, sqliteOptions(directory, { dataKey: dataKey(6) }));
  assert.equal(JSON.parse(await client.get(DATA_KEY)).customers[0].name, 'Nach Schlüsselwechsel');
});

test('array holes from a renderer bug are refused; the session goes on and the next start opens normally', async t => {
  const directory = temp(t);
  const data = { ...sampleData(), customers: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }], zukunftsfeld: { liste: [1, 2] } };
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(data) });
  let client = await open(t, sqliteOptions(directory));
  const before = await client.get(DATA_KEY);
  const sparse = [undefined, { id: 'c2', name: 'B' }];
  delete sparse[0];
  for (const operation of [
    { op: 'remove', path: ['customers', 0] },
    { op: 'set', path: ['customers'], value: sparse },
    { op: 'remove', path: ['invoices', 0, 'lineItems', 0] },
    { op: 'remove', path: ['zukunftsfeld', 'liste', 0] },
  ]) {
    await assert.rejects(client.commit([patch('s', 1, [operation])]), /^Error: Ungültige Änderungen wurden nicht gespeichert/, JSON.stringify(operation));
    assert.equal(await client.get(DATA_KEY), before);
  }
  // The same sequence with a correct change is applied.
  assert.equal(await client.commit([patch('s', 1, [{ op: 'splice', path: ['customers'], start: 0, deleteCount: 1, items: [] }])]), true);
  await client.close();
  client = await open(t, sqliteOptions(directory));
  assert.deepEqual(JSON.parse(await client.get(DATA_KEY)).customers, [{ id: 'c2', name: 'B' }]);
});

test('invalid stored data: the SQLite worker starts and answers like the legacy worker (writes blocked, full restore allowed)', async t => {
  const invalid = JSON.stringify({ ...sampleData(), settings: { ...sampleData().settings, language: 'fr' } });
  const runs = {};
  for (const engine of ['legacy', 'sqlite']) {
    const directory = temp(t);
    if (engine === 'legacy') await writeLegacy(directory, { [DATA_KEY]: invalid });
    else {
      await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
      await (await open(t, sqliteOptions(directory))).close();
      // A newer version (or a bug of an older one) left data this version does not accept.
      const store = SqliteStore.open(path.join(directory, 'helferlein-data.sqlite'), C.deriveKeys(dataKey(5)));
      store.commit({ data: JSON.parse(invalid) });
      store.close();
    }
    // Fresh options per start: the data key is transferred to (and wiped by) each worker.
    const options = () => (engine === 'legacy' ? legacyOptions(directory) : sqliteOptions(directory));
    const log = [];
    const step = async (label, action) => {
      try { log.push([label, 'ok', await action()]); }
      catch (error) { log.push([label, 'error', error.message]); }
    };
    let client = await open(t, options());
    await step('get', () => client.get(DATA_KEY));
    await step('patch', () => client.commit([patch('s', 1, [{ op: 'set', path: ['settings', 'companyName'], value: 'x' }])]));
    await step('window', () => client.set('windowBounds', { width: 900, height: 700 }));
    await step('aux', () => client.set('fachunternehmer-defaults', '{"a":1}'));
    await step('recovery', () => client.set('invoice-app:v1:recovery:manuell', 'roh'));
    await step('get recovery', () => client.get('invoice-app:v1:recovery:manuell'));
    await step('restore', () => client.set(DATA_KEY, JSON.stringify(sampleData(' wiederhergestellt'))));
    await step('get after restore', () => client.get(DATA_KEY));
    await step('replaced state kept', () => client.get(`invoice-app:v1:recovery:before-replacement:${sha(invalid)}`));
    await step('patch after restore', () => client.commit([patch('s', 1, [{ op: 'set', path: ['settings', 'companyName'], value: 'y' }])]));
    await step('window after restore', () => client.set('windowBounds', { width: 900, height: 700 }));
    await client.close();
    client = await open(t, options());
    await step('get after reopen', () => client.get(DATA_KEY));
    await client.close();
    runs[engine] = log;
  }
  assert.deepEqual(runs.sqlite, runs.legacy);
});

test('copies hold no recovery points; each point is kept once as its own file and survives restoring a copy', async t => {
  const directory = temp(t);
  const big = suffix => JSON.stringify({
    ...sampleData(suffix),
    invoices: Array.from({ length: 200 }, (_, index) => ({ id: `inv-${index}`, invoiceNumber: `RE-${index}${suffix}`, lineItems: [{ id: 'l', description: 'Synthetische Position '.repeat(10), quantity: 1, unitPrice: 1, taxRate: 19 }] })),
  });
  await writeLegacy(directory, { [DATA_KEY]: JSON.stringify(sampleData()) });
  let client = await open(t, sqliteOptions(directory));
  const points = Array.from({ length: 5 }, (_, index) => [`invoice-app:v1:recovery:before-import:2026-0${index + 1}-01T00:00:00.000Z`, big(` ${index}`)]);
  for (const [key, raw] of points) assert.equal(await client.set(key, raw), true);
  await client.close();
  // A new version: the upgrade copy is made after all points exist.
  client = await open(t, sqliteOptions(directory, { appVersion: '1.5.1' }));
  await client.set('windowBounds', { width: 900, height: 700 });
  await client.close();
  const recovery = path.join(directory, 'recovery');
  const database = path.join(directory, 'helferlein-data.sqlite');
  const copies = listing(directory, 'recovery').filter(name => /^(auto|before)-.*\.sqlite$/.test(name));
  assert.ok(copies.includes('before-1.5.1.sqlite'), copies.join());
  for (const name of copies) {
    const db = new DatabaseSync(path.join(recovery, name), { readOnly: true });
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM recoveries').get().n, 0, `${name} holds no recovery points`); } finally { db.close(); }
    assert.ok(fs.statSync(path.join(recovery, name)).size * 4 < fs.statSync(database).size, `${name} is much smaller than the database`);
  }
  // Every point exactly once as its own encrypted file (besides its row in the database).
  const pointFiles = listing(directory, 'recovery').filter(name => name.startsWith('point-'));
  assert.equal(pointFiles.length, points.length, pointFiles.join());
  for (const [key] of points) assert.equal(pointFiles.filter(name => name.startsWith(`point-${sha(key)}.`)).length, 1, key);
  for (const name of pointFiles) assert.equal(fs.readFileSync(path.join(recovery, name)).includes(Buffer.from('Synthetische Position')), false, `${name} is encrypted`);
  // Documented procedure „Datenbank beschädigt“: the upgrade copy replaces the database. No point is lost.
  const aside = path.join(directory, 'beiseite');
  fs.mkdirSync(aside);
  for (const suffix of ['', '-wal']) if (fs.existsSync(`${database}${suffix}`)) fs.renameSync(`${database}${suffix}`, path.join(aside, `helferlein-data.sqlite${suffix}`));
  fs.copyFileSync(path.join(recovery, 'before-1.5.1.sqlite'), database);
  client = await open(t, sqliteOptions(directory, { appVersion: '1.5.1' }));
  assert.equal(await client.get(DATA_KEY), JSON.stringify(sampleData()));
  for (const [key, raw] of points) assert.equal(await client.get(key), raw, key);
  const listed = await client.listRecoveries();
  for (const [key, raw] of points) {
    const entries = listed.filter(entry => entry.label === `recovery-${sha(key)}`);
    assert.equal(entries.length, 1, `${key} listed once`);
    assert.equal(await client.getRecovery(entries[0].id), raw, key);
  }
  // Adding a point again keeps the one file; another content under the same key is refused.
  assert.equal(await client.set(points[0][0], points[0][1]), true);
  await assert.rejects(client.set(points[0][0], 'anders'), /nicht überschrieben/);
  assert.equal(listing(directory, 'recovery').filter(name => name.startsWith('point-')).length, points.length);
  assert.equal((await client.listRecoveries()).filter(entry => entry.label === `recovery-${sha(points[0][0])}`).length, 1);
  await client.close();
  // A point file put in place of the database by mistake is refused unchanged, never opened as an empty database.
  fs.renameSync(database, path.join(aside, 'wiederhergestellt.sqlite'));
  if (fs.existsSync(`${database}-wal`)) fs.renameSync(`${database}-wal`, path.join(aside, 'wiederhergestellt.sqlite-wal'));
  fs.copyFileSync(path.join(recovery, pointFiles[0]), database);
  const pointBytes = fs.readFileSync(database);
  const error = await openFails(sqliteOptions(directory, { appVersion: '1.5.1' }));
  assert.equal(error.code, 'HELFERLEIN_SQLITE_UNKNOWN', error.message);
  assert.deepEqual(fs.readFileSync(database), pointBytes);
});

test('the SQLite worker answers exactly like the legacy worker', async t => {
  const runs = {};
  for (const engine of ['legacy', 'sqlite']) {
    const directory = temp(t);
    const client = await open(t, engine === 'legacy' ? legacyOptions(directory) : sqliteOptions(directory));
    const log = [];
    const step = async (label, action) => {
      try { log.push([label, 'ok', await action()]); }
      catch (error) { log.push([label, 'error', error.message]); }
    };
    await step('get empty', () => client.get(DATA_KEY));
    await step('patch without data', () => client.commit([patch('s', 1, [{ op: 'set', path: ['settings', 'x'], value: 1 }])]));
    await step('set invalid', () => client.set(DATA_KEY, JSON.stringify({ schemaVersion: 2 })));
    await step('set data', () => client.set(DATA_KEY, JSON.stringify(sampleData())));
    await step('get', () => client.get(DATA_KEY));
    await step('commit', () => client.commit([
      patch('s', 2, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Neu' }, { op: 'remove', path: ['zukunftsfeld'] }]),
      patch('s', 3, [{ op: 'splice', path: ['invoices'], start: 0, deleteCount: 1, items: [{ id: 'inv-9', lineItems: [] }, { id: 'inv-10', lineItems: [] }] }]),
    ]));
    await step('replay', () => client.commit([patch('s', 3, [{ op: 'splice', path: ['invoices'], start: 0, deleteCount: 1, items: [] }])]));
    await step('get after commit', () => client.get(DATA_KEY));
    await step('invalid batch rejected whole', () => client.commit([patch('t', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Zwischen' }]), patch('t', 2, [{ op: 'set', path: ['schemaVersion'], value: 5 }])]));
    await step('get after rejection', () => client.get(DATA_KEY));
    await step('retry after rejection', () => client.commit([patch('t', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'Zwischen' }])]));
    await step('replace', () => client.commit([{ session: 'u', sequence: 1, operations: [{ type: 'replace', value: JSON.stringify(sampleData(' ersetzt')) }] }]));
    await step('get after replace', () => client.get(DATA_KEY));
    await step('unknown operation', () => client.commit([{ session: 'u', sequence: 2, operations: [{ type: 'drop' }] }]));
    await step('bad sequence', () => client.commit([{ session: 'u', sequence: 0, operations: [] }]));
    await step('aux invalid', () => client.set('fachunternehmer-defaults', { a: 1 }));
    await step('aux', () => client.set('fachunternehmer-defaults', '{"a":1}'));
    await step('get aux', () => client.get('fachunternehmer-defaults'));
    await step('folder invalid', () => client.set('autoBackupFolder', 5));
    await step('forbidden key', () => client.set('irgendwas', 1));
    await step('recovery', () => client.set('invoice-app:v1:recovery:manuell', 'roh'));
    await step('recovery same', () => client.set('invoice-app:v1:recovery:manuell', 'roh'));
    await step('recovery different', () => client.set('invoice-app:v1:recovery:manuell', 'anders'));
    await step('get recovery', () => client.get('invoice-app:v1:recovery:manuell'));
    await step('get missing recovery', () => client.get('invoice-app:v1:recovery:fehlt'));
    await step('delete', () => client.delete('invoice-app:v1:recovery:manuell'));
    await step('unknown recovery id', () => client.getRecovery('root:fehlt.json'));
    await step('flush', () => client.flush());
    await client.close();
    const reopened = await open(t, engine === 'legacy' ? legacyOptions(directory) : sqliteOptions(directory));
    await step('get after reopen', () => reopened.get(DATA_KEY));
    await step('replay after reopen', () => reopened.commit([patch('t', 1, [{ op: 'set', path: ['customers', 0, 'name'], value: 'FALSCH' }])]));
    await step('get after replay', () => reopened.get(DATA_KEY));
    runs[engine] = log;
  }
  assert.deepEqual(runs.sqlite, runs.legacy);
});
