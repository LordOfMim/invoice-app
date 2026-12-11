'use strict';
// What the installed versions do after the switch to SQLite (downgrade or a second, older installation on the same
// profile). The legacy file then holds the tombstone. Both baselines are taken read-only from git (git archive into
// a temporary folder): v1.4.0 (8de2ae8) and main/1.4.1 (88818ed). Their own storage worker, main-process start
// and renderer reconcile must refuse to load or write it, and must not start with empty data. Synthetic data only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync, execFileSync } = require('node:child_process');

const repository = path.resolve(__dirname, '../..');
const DATA_KEY = 'invoice-app:v1';
const NAME = 'invoice-app-data';
const ENCRYPTION_KEY = 'invoice-app-secure-key-2024';

// ── Child mode: the baseline renderer's reconcile, run from the extracted baseline tree ──────────────────────────
if (process.env.HELFERLEIN_SQLITE_BASELINE_RENDERER) {
  const job = JSON.parse(process.env.HELFERLEIN_SQLITE_BASELINE_RENDERER);
  process.chdir(job.root);
  const ts = require('typescript');
  const { createLoader } = require(path.join(repository, 'tests/runtime/helpers/load-typescript.cjs'));
  const load = createLoader();
  const writes = [], alerts = [], patches = [];
  const native = new Map([[DATA_KEY, job.raw]]);
  const api = { isElectron: true, store: {
    getCached: key => native.get(key),
    get: async key => native.get(key),
    set: async (key, value) => { writes.push([key, value]); return true; },
    setSync: (key, value) => { writes.push([key, value]); return true; },
    applyPatches: list => { patches.push(list); return true; },
  } };
  const module = { exports: {} };
  const source = fs.readFileSync('src/lib/storage/useStore.ts', 'utf8') + '\nexport { loadFromElectronStore };';
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    module, exports: module.exports,
    window: { electronAPI: api, alert: value => alerts.push(String(value)) },
    localStorage: { getItem: () => null, setItem: () => {} },
    require: name => {
      if (name === 'react') return {};
      if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`);
      if (name.endsWith('.cjs')) return require(path.resolve(job.root, 'src/lib/storage', name));
      throw new Error(`unexpected import ${name}`);
    },
  });
  module.exports.loadFromElectronStore().then(() => console.log(JSON.stringify({ writes, alerts, patches: patches.length })), error => { console.log(JSON.stringify({ error: String(error) })); process.exit(2); });
  return;
}

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StorageClient } = require('../../electron/storage-client.cjs');

const BASELINES = { 'v1.4.0': '8de2ae8e54d19aa220667b26c6b061710695f37d', 'main 1.4.1': '88818edebb89ac2d43c5362dab4ecbc9ba6b08b4' };

function extract(t, sha) {
  try { execFileSync('git', ['-C', repository, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }); }
  catch { return null; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-baseline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = execFileSync('git', ['-C', repository, 'archive', '--format=tar', sha, 'electron', 'src', 'package.json'], { maxBuffer: 512 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', root], { input: archive });
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  return root;
}
function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-profile-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
async function open(t, Client, options) {
  const client = new Client(options);
  t.after(() => client.close().catch(() => {}));
  await client.ready;
  return client;
}
function dataKey() { const key = new Uint8Array(new ArrayBuffer(32)); key.fill(8); return key; }
const sqliteOptions = directory => ({ directory, name: NAME, encryptionKey: ENCRYPTION_KEY, engine: 'sqlite', dataKey: dataKey(), keySource: 'test-file', appVersion: '1.5.0', platform: process.platform });
const sample = { schemaVersion: 1, settings: { companyName: 'Synthetischer Betrieb' }, invoices: [{ id: 'inv-1', invoiceNumber: 'RE-B-1', lineItems: [] }], customers: [{ id: 'c1', name: 'Testkunde' }] };

/** The baseline main process start (initStore with backup before upgrade), with Conf standing in for electron-store. */
async function baselineMainStart(root, directory, version) {
  const Conf = (await import('conf')).default;
  class TestStore extends Conf {
    constructor(options) { const { name, ...rest } = options; super({ ...rest, cwd: directory, configName: name }); }
  }
  const context = {
    require: name => name === 'electron' ? {
      app: { isPackaged: true, on() {}, requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }), getPath: () => directory, getVersion: () => version },
      ipcMain: { handle() {}, on() {} }, safeStorage: undefined,
    } : require(name),
    process, URL, console, __dirname: path.join(root, 'electron'), TestStore,
  };
  const source = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8');
  assert.ok(source.includes("const Store = (await import('electron-store')).default;"));
  vm.runInNewContext(`${source.replace("const Store = (await import('electron-store')).default;", 'const Store = globalThis.TestStore;')}\nglobalThis.runtime = { initStore };`, context);
  await context.runtime.initStore();
}

for (const [label, sha] of Object.entries(BASELINES)) {
  test(`${label}: data written by it migrates, and afterwards it refuses the tombstone instead of starting empty`, async t => {
    const root = extract(t, sha);
    if (!root) { t.skip(`baseline ${sha} not available in this checkout`); return; }
    const directory = temp(t);
    const { StorageClient: BaselineClient } = require(path.join(root, 'electron/storage-client.cjs'));
    // 1. The baseline writes its data as usual.
    let old = await open(t, BaselineClient, { directory, name: NAME, encryptionKey: ENCRYPTION_KEY });
    await old.set(DATA_KEY, JSON.stringify(sample));
    await old.set('windowBounds', { width: 1111, height: 777 });
    await old.commit([{ session: 'alt', sequence: 1, operations: [{ type: 'patch', patches: [{ op: 'set', path: ['customers', 0, 'name'], value: 'Testkunde 2' }] }] }]);
    await old.close();
    // 2. The new version migrates it.
    const current = await open(t, StorageClient, sqliteOptions(directory));
    const migrated = await current.get(DATA_KEY);
    assert.equal(JSON.parse(migrated).customers[0].name, 'Testkunde 2');
    assert.deepEqual(await current.get('windowBounds'), { width: 1111, height: 777 });
    await current.close();
    const legacyFile = path.join(directory, `${NAME}.json`);
    const tombstone = fs.readFileSync(legacyFile);
    // 3. The baseline main process starts on the tombstone: its upgrade copy is made, nothing is replaced.
    await baselineMainStart(root, directory, '1.4.0-downgrade');
    assert.deepEqual(fs.readFileSync(legacyFile), tombstone);
    // 4. The baseline worker loads the tombstone and refuses every write (settings, window size, edits).
    old = await open(t, BaselineClient, { directory, name: NAME, encryptionKey: ENCRYPTION_KEY });
    const raw = await old.get(DATA_KEY);
    assert.equal(JSON.parse(raw).schemaVersion, 2);
    await assert.rejects(old.set('windowBounds', { width: 1, height: 1 }));
    await assert.rejects(old.set('fachunternehmer-defaults', '{}'));
    await assert.rejects(old.commit([{ session: 'alt-2', sequence: 1, operations: [{ type: 'patch', patches: [{ op: 'set', path: ['settings', 'companyName'], value: 'leer' }] }] }]));
    assert.equal(await old.flush(), true);
    await old.close();
    assert.deepEqual(fs.readFileSync(legacyFile), tombstone);
    // 5. The baseline renderer reconcile blocks storage with a message and writes nothing.
    const renderer = spawnSync(process.execPath, [__filename], { env: { ...process.env, HELFERLEIN_SQLITE_BASELINE_RENDERER: JSON.stringify({ root, raw }) }, encoding: 'utf8', timeout: 120000 });
    const result = JSON.parse(renderer.stdout.trim().split('\n').at(-1) || '{}');
    assert.equal(result.error, undefined, renderer.stdout + renderer.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.patches, 0);
    assert.equal(result.alerts.length, 1);
    assert.match(result.alerts[0], /nicht sicher geladen/);
    // 6. The new version still opens the database; the baseline's copy of the tombstone is not offered as data.
    const again = await open(t, StorageClient, sqliteOptions(directory));
    assert.equal(again.info.legacyState, 'tombstone');
    assert.equal(await again.get(DATA_KEY), migrated);
    const ids = (await again.listRecoveries()).map(entry => entry.id);
    assert.equal(ids.includes(`root:${NAME}.before-1.4.0-downgrade.json`), false);
    for (const id of ids) assert.notEqual(JSON.parse(await again.getRecovery(id)).schemaVersion, 2, id);
  });
}
