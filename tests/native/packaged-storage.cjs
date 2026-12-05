'use strict';
// Runs under the unpacked app's own Electron/Node, without a GUI or real data.
// Both storage engines of the packaged app: the legacy electron-store file, and the encrypted SQLite database that
// migrates the same historical ciphertext (packaged node:sqlite, worker and Conf decoding).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const appDir = process.argv[2];
const { StorageClient } = require(path.join(appDir, 'electron/storage-client.cjs'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-packaged-store-'));
const fixture = path.join(__dirname, '../runtime/fixtures/legacy-ae06259');
const encryptionKey = fs.readFileSync(path.join(fixture, 'old-main.js'), 'utf8').match(/encryptionKey:\s*'([^']+)'/)[1];
const sqliteKey = crypto.randomBytes(32);
const COLLECTIONS = ['invoices', 'customers', 'products', 'tags', 'creditNotes', 'recurringInvoices', 'templateVariants'];
let client;

function options(engine, directory) {
  const base = { directory, name: 'invoice-app-data', encryptionKey };
  if (engine !== 'sqlite') return base;
  const dataKey = new Uint8Array(new ArrayBuffer(32));
  dataKey.set(sqliteKey);
  return { ...base, engine: 'sqlite', dataKey, keySource: 'test-file', appVersion: '0.0.0-packaged-smoke', platform: process.platform };
}
async function connect(engine, directory) {
  client = new StorageClient(options(engine, directory));
  await client.ready;
  return client;
}
async function scenario(engine) {
  const directory = path.join(root, engine);
  fs.mkdirSync(directory);
  fs.copyFileSync(path.join(fixture, 'invoice-app-data.json'), path.join(directory, 'invoice-app-data.json'));
  await connect(engine, directory);
  const before = JSON.parse(await client.get('invoice-app:v1'));
  const batch = { session: 'packaged-smoke', sequence: 1, operations: [{ type: 'patch', patches: [{ op: 'set', path: ['settings', 'defaultFooterText'], value: 'DEMO packaged durable commit' }] }] };
  assert.equal(await client.commit([batch]), true);
  assert.equal(await client.commit([batch]), true);
  const recoveries = await client.listRecoveries();
  if (engine === 'sqlite') assert.ok(recoveries.some(entry => entry.id.startsWith('migration:')), 'packaged migration copy listed');
  else assert.ok(recoveries.length >= 2);
  await client.close();
  await connect(engine, directory);
  const after = JSON.parse(await client.get('invoice-app:v1'));
  assert.equal(after.settings.defaultFooterText, 'DEMO packaged durable commit');
  for (const collection of COLLECTIONS) assert.deepEqual(after[collection], before[collection]);
  if (engine === 'sqlite') {
    assert.equal(client.info.engine, 'sqlite');
    assert.equal(client.info.encryption, 'aes-256-gcm');
    const database = path.join(directory, 'helferlein-data.sqlite');
    if (process.platform !== 'win32') assert.equal(fs.statSync(database).mode & 0o777, 0o600);
    // No readable customer data in the database or its write-ahead log.
    const markers = (before.customers ?? []).map(customer => customer?.name).filter(name => typeof name === 'string' && name.length >= 5);
    for (const file of [database, `${database}-wal`].filter(name => fs.existsSync(name))) {
      const bytes = fs.readFileSync(file);
      for (const marker of markers) assert.equal(bytes.includes(Buffer.from(marker)), false, `plain text in ${path.basename(file)}`);
    }
  }
  await client.close();
  client = null;
  return before;
}
(async () => {
  const legacy = await scenario('legacy-json');
  console.log('PASS packaged storage: real Worker + Conf + historical ciphertext; durable edit/replay/reopen and all collections/attachments unchanged.');
  assert.ok(process.versions.sqlite, 'packaged Node without node:sqlite');
  const migrated = await scenario('sqlite');
  assert.deepEqual(migrated, legacy);
  console.log(`PASS packaged SQLite storage (SQLite ${process.versions.sqlite}): migration of the historical ciphertext, durable edit/replay/reopen, encrypted database, all collections unchanged.`);
})().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
  if (client) await client.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
});
