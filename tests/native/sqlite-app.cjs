'use strict';
// Native end-to-end check of the SQLite storage in the real Electron main process (electron/main.js, preload.js,
// storage worker), invisible: every window is offscreen (tests/native/sqlite-probe.cjs), --ozone-platform=headless,
// isolated XDG profiles under the system temp folder, --password-store=basic plus the insecure Linux test key.
// Synthetic data only. The app page is a blank local page on 127.0.0.1, first free port of 3600-3609 or of
// --ports=<from>-<to> (parallel runs; the real preload and IPC run on it); with --renderer=<port> the real UI from an
// already running dev server is checked as well.
//
//   node tests/native/sqlite-app.cjs [--renderer=3591] [--ports=3680-3689] [--keep]
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

if (process.platform !== 'linux') {
  test('native SQLite check', t => t.skip('Linux only (headless Electron with the insecure test key)'));
  return;
}

const repository = path.resolve(__dirname, '../..');
const electronBinary = process.env.ELECTRON_BINARY || require('electron');
const { createDurableStoreClass } = require('../../electron/durable-store.cjs');
const { DatabaseSync } = require('node:sqlite');

const NAME = 'invoice-app-data';
const ENCRYPTION_KEY = 'invoice-app-secure-key-2024';
const DATA_KEY = 'invoice-app:v1';
const TEST_KEY_ENV = 'HELFERLEIN_INSECURE_TEST_KEY_FILE';
const argument = name => process.argv.find(value => value.startsWith(`--${name}`))?.split('=')[1] ?? (process.argv.includes(`--${name}`) ? true : undefined);
const rendererPort = argument('renderer') ? Number(argument('renderer')) : undefined;
const keep = Boolean(argument('keep'));
const [portFrom, portTo] = (() => {
  const range = argument('ports');
  if (range === undefined) return [3600, 3609];
  const match = /^(\d{4,5})-(\d{4,5})$/.exec(String(range));
  const bounds = match ? [Number(match[1]), Number(match[2])] : [];
  if (!match || bounds[0] < 1024 || bounds[1] > 65535 || bounds[0] > bounds[1] || bounds[1] - bounds[0] > 99) throw new Error('--ports=<from>-<to>, e.g. --ports=3680-3689');
  return bounds;
})();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-native-'));
const keyFile = path.join(root, 'test.key');
fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
const otherKeyFile = path.join(root, 'other.key');
fs.writeFileSync(otherKeyFile, crypto.randomBytes(32), { mode: 0o600 });
const keyBytes = fs.readFileSync(keyFile);
const secrets = [keyBytes.toString('hex'), keyBytes.toString('base64'), keyBytes.toString('base64url')];
const children = new Set();

const datasets = {
  current: fs.readFileSync(path.join(repository, 'tests/fixtures/synthetic/dataset.json'), 'utf8'),
  'v1.4.0': fs.readFileSync(path.join(repository, 'tests/fixtures/synthetic/dataset-v1.4.0.json'), 'utf8'),
};
// Distinctive plain text of the synthetic data that must never appear in the database files.
const plainMarkers = ['Krümelmann', 'Muster Haustechnik', 'rechnung@muster-haustechnik', 'Musterstraße 12'];

// ── Blank app page server (ports 3600-3609 or --ports) ───────────────────────────────────────────────────────────────
let pagePort;
const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end('<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Helferlein Test</title></head><body>Leere Testseite</body></html>');
});
async function listen() {
  for (let port = portFrom; port <= portTo; port++) {
    const ok = await new Promise(resolve => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) return port;
  }
  throw new Error(`no free port in ${portFrom}-${portTo}`);
}

after(async () => {
  for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
  await new Promise(resolve => server.close(resolve));
  if (keep) console.log(`# kept ${root}`);
  else fs.rmSync(root, { recursive: true, force: true });
});

// ── Profiles and launches ───────────────────────────────────────────────────────────────────────────────────────
function profile(name) {
  const home = path.join(root, name);
  const value = { name, home, config: path.join(home, 'config'), cache: path.join(home, 'cache'), data: path.join(home, 'data') };
  // Like the packaged app: the folder is named after the package name (productName is only a builder setting).
  value.userData = path.join(value.config, 'invoice-app');
  for (const directory of [value.config, value.cache, value.data]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return value;
}
function entry(version) {
  const directory = path.join(root, `entry-${version}`);
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'package.json'), `${JSON.stringify({ name: 'invoice-app', version, main: 'entry.cjs', build: { productName: 'Helferlein' } }, null, 2)}\n`);
    fs.writeFileSync(path.join(directory, 'entry.cjs'), `'use strict';\nrequire(${JSON.stringify(path.join(__dirname, 'sqlite-probe.cjs'))});\nrequire(${JSON.stringify(path.join(repository, 'electron/main.js'))});\n`);
  }
  return directory;
}
let runCounter = 0;
/** Starts the app once and waits for it to end (key: null starts without the test key). Returns { code, signal, result, output }. */
function launch(target, { steps = [], version = '1.5.0', key = keyFile, env = {}, port = pagePort, timeoutMs = 90000, onStart, entryDir, job: extra = {} } = {}) {
  const id = ++runCounter;
  const resultFile = path.join(root, `run-${id}.json`);
  const job = { result: resultFile, steps, timeoutMs, ...extra };
  const environment = { ...process.env };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_ENABLE_LOGGING', 'HELFERLEIN_DEV_PORT', TEST_KEY_ENV, 'HELFERLEIN_SQLITE_TEST_CRASH_AT', 'DISPLAY', 'WAYLAND_DISPLAY']) delete environment[name];
  Object.assign(environment, {
    HOME: target.home, XDG_CONFIG_HOME: target.config, XDG_CACHE_HOME: target.cache, XDG_DATA_HOME: target.data,
    TZ: 'Europe/Berlin', LANG: 'de_DE.UTF-8', HELFERLEIN_DEV_PORT: String(port), SQLITE_NATIVE_JOB: JSON.stringify(job),
    ...(key ? { [TEST_KEY_ENV]: key } : {}), ...env,
  });
  const args = [entryDir ?? entry(version), '--password-store=basic', '--ozone-platform=headless', '--disable-gpu', '--lang=de-DE', '--force-device-scale-factor=1'];
  const child = spawn(electronBinary, args, { env: environment, cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  children.add(child);
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeoutMs + 30000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      // Renderer, GPU and utility processes of this run end with it; nothing of the run may survive.
      setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        children.delete(child);
        let result = null;
        try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch {}
        resolve({ code, signal, result, output });
      }, 300);
    });
  });
  if (onStart) onStart({ child, resultFile });
  return done;
}
const step = (result, name) => result?.steps?.find(entry => entry.step === name);
function okSteps(run) {
  assert.ok(run.result, `no result; exit ${run.code}/${run.signal}\n${run.output.slice(-3000)}`);
  assert.equal(run.result.timeout, undefined, 'probe timed out');
  assert.equal(run.result.fatal, undefined, run.result.fatal);
  assert.equal(run.result.uncaught, undefined, run.result.uncaught);
  for (const entry of run.result.steps) assert.equal(entry.ok, true, `${entry.step}: ${entry.error}`);
  assert.equal(run.result.errorPage, undefined, 'storage error page shown');
}
async function waitFor(predicate, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('condition not reached');
}

// ── Files ───────────────────────────────────────────────────────────────────────────────────────────────────────
let StoreClass;
async function legacyStore(directory) {
  if (!StoreClass) StoreClass = createDurableStoreClass((await import('conf')).default);
  return new StoreClass({ cwd: directory, configName: NAME, encryptionKey: ENCRYPTION_KEY, configFileMode: 0o600 });
}
async function writeLegacy(target, config) {
  fs.mkdirSync(target.userData, { recursive: true, mode: 0o700 });
  (await legacyStore(target.userData))._write(config);
  return fs.readFileSync(path.join(target.userData, `${NAME}.json`));
}
async function decodeLegacy(file) {
  const probe = fs.mkdtempSync(path.join(root, 'decode-'));
  try { return JSON.parse((await legacyStore(probe))._decryptData(fs.readFileSync(file))); }
  finally { fs.rmSync(probe, { recursive: true, force: true }); }
}
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** The files the storage owns (database, key, legacy file, recovery and migration folders), not Chromium's. */
function storageFiles(userData) {
  const list = [];
  const walk = (directory, relative) => {
    for (const name of fs.readdirSync(directory)) {
      const full = path.join(directory, name);
      const rel = relative ? `${relative}/${name}` : name;
      const stats = fs.lstatSync(full);
      if (stats.isDirectory()) { if (['recovery', 'migration', 'backups', 'attachments'].includes(rel.split('/')[0])) walk(full, rel); }
      else if (!relative && !/^(helferlein-|invoice-app-data)/.test(name)) continue;
      else list.push(rel);
    }
  };
  walk(userData, '');
  return list.sort();
}
function assertNoPlaintext(userData) {
  for (const rel of storageFiles(userData)) {
    if (rel.startsWith('migration/') || /\.json$/.test(rel)) continue; // Conf-encrypted legacy bytes and manifests
    const bytes = fs.readFileSync(path.join(userData, rel));
    for (const marker of plainMarkers) assert.equal(bytes.includes(Buffer.from(marker)), false, `${marker} in ${rel}`);
  }
}
/** No work files of copies or migrations survive a normal quit (the app waits for its storage worker). */
function assertNoTemporaries(userData) {
  const names = [...fs.readdirSync(userData), ...(fs.existsSync(path.join(userData, 'recovery')) ? fs.readdirSync(path.join(userData, 'recovery')).map(name => `recovery/${name}`) : [])];
  assert.deepEqual(names.filter(name => /\.tmp(-|$)|\.migrating-|-wal$|-shm$/.test(name)), []);
}
function assertNoSecrets(run, userData) {
  const texts = [run.output];
  for (const file of fs.readdirSync(userData)) {
    const full = path.join(userData, file);
    if (fs.statSync(full).isFile()) texts.push(fs.readFileSync(full, 'latin1'));
  }
  for (const text of texts) for (const secret of secrets) assert.equal(text.includes(secret), false, 'key material leaked');
  for (const marker of plainMarkers) assert.equal(run.output.includes(marker), false, `${marker} in console output`);
  const log = fs.readFileSync(path.join(userData, 'main.log'), 'utf8');
  for (const marker of plainMarkers) assert.equal(log.includes(marker), false, `${marker} in main.log`);
}
const footer = raw => JSON.parse(raw).settings.defaultFooterText;

// ── Scenarios ───────────────────────────────────────────────────────────────────────────────────────────────────
const migrated = {};

test('setup: local blank page server', async () => {
  pagePort = await listen();
  assert.ok(pagePort >= portFrom && pagePort <= portTo);
});

for (const [label, raw] of Object.entries(datasets)) {
  test(`migration of the synthetic ${label} dataset in the real app, restart and upgrade copy`, async () => {
    const target = profile(`migrate-${label}`);
    const legacyBytes = await writeLegacy(target, { [DATA_KEY]: raw, 'fachunternehmer-defaults': '{"name":"Synthetische Vorgabe"}', windowBounds: { width: 1300, height: 850 } });
    const run = await launch(target, { steps: [{ do: 'info' }, { do: 'get' }, { do: 'cached' }, { do: 'edit', value: 'Fußzeile nativ 1' }, { do: 'recoveries' }] });
    okSteps(run);
    assert.equal(run.code, 0);
    const appInfo = step(run.result, 'info').value;
    assert.equal(appInfo.path, target.userData);
    assert.equal(fs.existsSync(path.join(target.config, 'Helferlein')), false);
    const storage = appInfo.storage;
    assert.equal(storage.engine, 'sqlite');
    assert.equal(storage.encryption, 'aes-256-gcm');
    assert.equal(storage.keySource, 'test-file');
    assert.equal(storage.schemaVersion, 1);
    assert.match(storage.migratedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(storage.legacyBackup && fs.existsSync(storage.legacyBackup), 'legacy copy path');
    // Exactly the legacy data, through both read paths of the preload.
    assert.deepEqual(JSON.parse(step(run.result, 'get').value), JSON.parse(raw));
    assert.deepEqual(JSON.parse(step(run.result, 'cached').value), JSON.parse(raw));
    assert.deepEqual(step(run.result, 'edit').value, [true, true]);
    const ids = step(run.result, 'recoveries').value.map(entry => entry.id);
    assert.ok(ids.some(id => id.startsWith('migration:')), ids.join(', '));
    // Files: database and key private, byte-identical legacy copy, the legacy file now the tombstone.
    const { userData } = target;
    for (const file of ['helferlein-data.sqlite', 'helferlein-data.key'].filter(name => fs.existsSync(path.join(userData, name)))) {
      assert.equal(fs.statSync(path.join(userData, file)).mode & 0o777, 0o600, file);
    }
    assert.ok(fs.existsSync(path.join(userData, 'helferlein-data.sqlite')));
    assert.equal(path.basename(storage.legacyBackup), `${NAME}.json`);
    assert.deepEqual(fs.readFileSync(storage.legacyBackup), legacyBytes);
    const tombstone = await decodeLegacy(path.join(userData, `${NAME}.json`));
    assert.deepEqual(Object.keys(tombstone), [DATA_KEY]);
    assert.equal(JSON.parse(tombstone[DATA_KEY]).schemaVersion, 2);
    assertNoPlaintext(userData);
    assertNoSecrets(run, userData);
    assertNoTemporaries(userData);
    assert.match(fs.readFileSync(path.join(userData, 'main.log'), 'utf8'), /Storage engine: \{"engine":"sqlite","keySource":"test-file","schemaVersion":1,"legacyState":"migrated"\}/);

    // Restart (same version): the edit, the auxiliary values and the migration point are there.
    const again = await launch(target, { steps: [{ do: 'info' }, { do: 'get' }, { do: 'get', key: 'fachunternehmer-defaults' }, { do: 'get-recovery', prefix: 'migration:' }] });
    okSteps(again);
    assert.equal(footer(step(again.result, 'get').value), 'Fußzeile nativ 1');
    assert.equal(again.result.steps[2].value, '{"name":"Synthetische Vorgabe"}');
    assert.deepEqual(JSON.parse(again.result.steps[3].value), JSON.parse(raw));
    assert.equal(step(again.result, 'info').value.storage.migratedAt, storage.migratedAt);
    assert.match(fs.readFileSync(path.join(userData, 'main.log'), 'utf8'), /"legacyState":"tombstone"/);

    // A newer app version keeps an encrypted copy of the database before its first start.
    const upgraded = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }, { do: 'recoveries' }] });
    okSteps(upgraded);
    assert.ok(fs.existsSync(path.join(userData, 'recovery', 'before-1.5.1.sqlite')));
    assert.ok(step(upgraded.result, 'recoveries').value.some(entry => entry.id.endsWith('before-1.5.1.sqlite')));
    assert.ok(fs.readdirSync(path.join(userData, 'recovery')).some(name => /^auto-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)));
    assertNoPlaintext(userData);
    assertNoSecrets(upgraded, userData);
    assertNoTemporaries(userData);
    migrated[label] = target;
  });
}

test('an acknowledged edit survives SIGKILL; a crash inside the commit leaves the last committed state', async () => {
  const target = migrated.current;
  assert.ok(target, 'needs the migrated profile');
  const killed = await launch(target, { version: '1.5.1', steps: [{ do: 'edit', value: 'nach Kill' }, { do: 'kill' }] });
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(step(killed.result, 'edit').ok, true);
  assert.deepEqual(step(killed.result, 'edit').value, [true, true]);
  const afterKill = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }] });
  okSteps(afterKill);
  assert.equal(footer(step(afterKill.result, 'get').value), 'nach Kill');

  // The worker dies inside its first commit (test hook, test key only): nothing half-written.
  const before = sha256(path.join(target.userData, 'helferlein-data.sqlite'));
  const crashed = await launch(target, { version: '1.5.1', env: { HELFERLEIN_SQLITE_TEST_CRASH_AT: 'commit:1' }, steps: [{ do: 'edit', value: 'nie gespeichert' }], timeoutMs: 30000 });
  assert.equal(crashed.signal, 'SIGKILL');
  assert.notEqual(step(crashed.result, 'edit')?.ok, true);
  const afterCrash = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }, { do: 'edit', value: 'nach Absturz' }, { do: 'get' }] });
  okSteps(afterCrash);
  assert.equal(footer(afterCrash.result.steps[0].value), 'nach Kill');
  assert.equal(footer(afterCrash.result.steps[2].value), 'nach Absturz');
  assert.ok(before);
});

test('while the app runs: a second instance quits, another process cannot open the database', async () => {
  const target = migrated.current;
  const release = path.join(root, 'release-hold');
  let first;
  const running = launch(target, { version: '1.5.1', steps: [{ do: 'get' }, { do: 'hold', release }, { do: 'edit', value: 'nach Sperre' }], onStart: value => { first = value; } });
  await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(first.resultFile, 'utf8')).steps.some(entry => entry.step === 'hold'); } catch { return false; }
  });
  const database = path.join(target.userData, 'helferlein-data.sqlite');
  const before = fs.readFileSync(database);
  // A second app start on the same profile hands over to the running one and ends without a window.
  const second = await launch(target, { version: '1.5.1', steps: [{ do: 'info' }], timeoutMs: 30000 });
  assert.equal(second.code, 0);
  assert.deepEqual(second.result?.windows ?? [], []);
  // Any other process (here node:sqlite, read-only) is locked out.
  assert.throws(() => {
    const db = new DatabaseSync(database, { readOnly: true, timeout: 200 });
    try { db.prepare('SELECT count(*) AS n FROM records').get(); } finally { db.close(); }
  }, /locked|busy/i);
  assert.deepEqual(fs.readFileSync(database), before);
  fs.writeFileSync(release, '');
  const result = await running;
  okSteps(result);
  const check = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }] });
  okSteps(check);
  assert.equal(footer(step(check.result, 'get').value), 'nach Sperre');
});

// The installed versions before the switch, started for real on a migrated profile (downgrade or a second, older
// installation): their own main process, preload and storage worker, taken read-only from git (git archive).
const BASELINES = { 'v1.4.0': '8de2ae8e54d19aa220667b26c6b061710695f37d', '1.4.1': '88818edebb89ac2d43c5362dab4ecbc9ba6b08b4' };
function baselineEntry(label, sha) {
  try { execFileSync('git', ['-C', repository, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }); } catch { return null; }
  const tree = path.join(root, `baseline-${label}`);
  fs.mkdirSync(tree);
  execFileSync('tar', ['-x', '-C', tree], { input: execFileSync('git', ['-C', repository, 'archive', '--format=tar', sha, 'electron', 'public/icon.png', 'package.json'], { maxBuffer: 512 * 1024 * 1024 }) });
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
  const version = JSON.parse(fs.readFileSync(path.join(tree, 'package.json'), 'utf8')).version;
  const directory = path.join(root, `baseline-entry-${label}`);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), `${JSON.stringify({ name: 'invoice-app', version, main: 'entry.cjs', build: { productName: 'Helferlein' } }, null, 2)}\n`);
  fs.writeFileSync(path.join(directory, 'entry.cjs'), `'use strict';\nrequire(${JSON.stringify(path.join(__dirname, 'sqlite-probe.cjs'))});\nrequire(${JSON.stringify(path.join(tree, 'electron/main.js'))});\n`);
  return { directory, version };
}

for (const [label, sha] of Object.entries(BASELINES)) {
  test(`${label} started on the migrated profile: no empty data, edits refused; a forced replacement stops the new version safely`, async t => {
    const target = migrated.current;
    assert.ok(target, 'needs the migrated profile');
    const baseline = baselineEntry(label, sha);
    if (!baseline) { t.skip(`baseline ${sha} not available in this checkout`); return; }
    const userData = target.userData;
    const files = () => storageFiles(userData).filter(name => !/^recovery\/|before-|last-good|main\.log/.test(name)).map(name => [name, sha256(path.join(userData, name))]);
    const current = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }] });
    okSteps(current);
    const data = step(current.result, 'get').value;
    // The state the current version leaves behind after a clean quit; from here on only the old version runs.
    const before = files();
    const old = steps => launch(target, { entryDir: baseline.directory, key: null, job: { serveOrigin: 'http://127.0.0.1:3000', exitHard: true }, steps });

    // A) Normal use of the old version: its worker loads the tombstone (its interface then blocks storage with a
    //    message, see tests/runtime/sqlite-baseline.test.cjs) and refuses edits. Nothing changes on disk.
    const run = await old([{ do: 'get' }, { do: 'edit', value: 'ältere Version', mayFail: true }, { do: 'get' }]);
    assert.ok(run.result, run.output.slice(-3000));
    assert.equal(run.result.timeout, undefined);
    assert.equal(run.result.errorPage, undefined);
    const [read, edit, reread] = run.result.steps;
    assert.equal(read.ok, true, read.error);
    assert.equal(JSON.parse(read.value).schemaVersion, 2, 'the old version sees the tombstone, not empty data');
    assert.notDeepEqual(edit.value, [true, true], 'an edit must not be confirmed');
    assert.equal(JSON.parse(reread.value).schemaVersion, 2);
    assert.deepEqual(files(), before, 'tombstone, database and key byte-identical');
    const again = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }, { do: 'recoveries' }] });
    okSteps(again);
    assert.equal(step(again.result, 'get').value, data);
    for (const entry of step(again.result, 'recoveries').value) assert.equal(entry.id.includes(`before-${baseline.version}.json`), false, entry.id);

    // B) Documented residual risk: the old worker accepts a complete replacement through its API (its interface does
    //    not offer one while storage is blocked). The new version then refuses to start and changes nothing ...
    const database = sha256(path.join(userData, 'helferlein-data.sqlite'));
    const forced = await old([{ do: 'set-data', value: JSON.stringify({ schemaVersion: 1, settings: { defaultFooterText: 'ältere Version' }, invoices: [], customers: [] }), mayFail: true }]);
    assert.ok(forced.result, forced.output.slice(-3000));
    const changed = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }], timeoutMs: 30000 });
    assert.ok(changed.result?.errorPage?.includes('HELFERLEIN_SQLITE_LEGACY_CHANGED'), 'LEGACY_CHANGED error page');
    assert.equal(sha256(path.join(userData, 'helferlein-data.sqlite')), database);
    // ... until the documented way out: move the changed legacy file aside (not delete) and start again.
    const aside = path.join(target.home, `beiseite-${label}`);
    fs.mkdirSync(aside);
    fs.renameSync(path.join(userData, `${NAME}.json`), path.join(aside, `${NAME}.json`));
    const resolved = await launch(target, { version: '1.5.1', steps: [{ do: 'get' }] });
    okSteps(resolved);
    assert.equal(step(resolved.result, 'get').value, data, 'the database state is intact');
    assert.match(fs.readFileSync(path.join(userData, 'main.log'), 'utf8'), /"legacyState":"tombstone-recreated"/);
    assert.equal(JSON.parse((await decodeLegacy(path.join(userData, `${NAME}.json`)))[DATA_KEY]).schemaVersion, 2);
    assert.equal(footer((await decodeLegacy(path.join(aside, `${NAME}.json`)))[DATA_KEY]), 'ältere Version', 'the old version\'s state is kept for import');
  });
}

test('missing or wrong test key: the error page instead of the app, data untouched', async () => {
  const target = migrated['v1.4.0'];
  assert.ok(target, 'needs the migrated profile');
  const files = () => storageFiles(target.userData).filter(name => name !== 'main.log').map(name => [name, sha256(path.join(target.userData, name))]);
  const before = files();
  for (const [key, code] of [[null, 'HELFERLEIN_SQLITE_TEST_KEY_REQUIRED'], [otherKeyFile, 'HELFERLEIN_SQLITE_KEY_MISMATCH']]) {
    const run = await launch(target, { version: '1.5.1', key, steps: [{ do: 'info' }], timeoutMs: 30000 });
    assert.equal(run.code, 0, run.output.slice(-2000));
    assert.ok(run.result?.errorPage, `no error page for ${code}`);
    assert.ok(run.result.errorPage.includes(code), code);
    assert.match(run.result.errorPage, /Daten konnten nicht geöffnet werden/);
    assert.ok(run.result.errorPage.includes(path.join(target.userData, 'helferlein-data.sqlite')));
    assert.equal(run.result.steps.length, 0, 'no app window, no IPC');
    assert.deepEqual(run.result.dialogs, []);
    assert.deepEqual(files(), before);
    assert.match(fs.readFileSync(path.join(target.userData, 'main.log'), 'utf8'), new RegExp(`Failed to initialize storage: \\{"code":"${code}"`));
  }
});

test('without a secure keystore (basic password store, no test key) the legacy file stays in use', async () => {
  const target = profile('legacy-basic');
  await writeLegacy(target, { [DATA_KEY]: datasets.current });
  const run = await launch(target, { key: null, steps: [{ do: 'info' }, { do: 'get' }, { do: 'edit', value: 'Fußzeile Altformat' }] });
  okSteps(run);
  const storage = step(run.result, 'info').value.storage;
  // Electron reports the basic store either as unavailable encryption or as the basic_text backend.
  const { reason, ...rest } = storage;
  assert.match(reason, /^(linux-basic_text|safe-storage-unavailable)$/);
  assert.deepEqual(rest, { engine: 'legacy-json', encryption: 'electron-store-fixed-key', keySource: 'built-in', schemaVersion: null });
  assert.deepEqual(JSON.parse(step(run.result, 'get').value), JSON.parse(datasets.current));
  for (const name of ['helferlein-data.sqlite', 'helferlein-data.key', 'migration']) assert.equal(fs.existsSync(path.join(target.userData, name)), false, name);
  const legacy = await decodeLegacy(path.join(target.userData, `${NAME}.json`));
  assert.equal(footer(legacy[DATA_KEY]), 'Fußzeile Altformat');
  assertNoSecrets(run, target.userData);
});

test('a new profile starts with an empty encrypted database and keeps what is saved', async () => {
  const target = profile('new');
  const sample = { schemaVersion: 1, settings: { companyName: 'Muster Haustechnik GmbH', defaultFooterText: 'neu' }, invoices: [], customers: [{ id: 'c1', name: 'Bäckerei Krümelmann' }] };
  const run = await launch(target, { steps: [{ do: 'info' }, { do: 'get' }, { do: 'set-data', value: JSON.stringify(sample) }] });
  okSteps(run);
  const storage = step(run.result, 'info').value.storage;
  assert.equal(storage.engine, 'sqlite');
  assert.equal(storage.migratedAt, undefined);
  assert.equal(step(run.result, 'get').value ?? null, null);
  const tombstone = await decodeLegacy(path.join(target.userData, `${NAME}.json`));
  assert.equal(JSON.parse(tombstone[DATA_KEY]).schemaVersion, 2);
  const again = await launch(target, { steps: [{ do: 'get' }] });
  okSteps(again);
  assert.deepEqual(JSON.parse(step(again.result, 'get').value), sample);
  assertNoPlaintext(target.userData);
  assertNoSecrets(again, target.userData);
});

test('the real interface on migrated data (opt-in: --renderer=<dev server port>)', { skip: rendererPort ? false : 'pass --renderer=<port> of a running dev server' }, async () => {
  const target = profile('renderer');
  await writeLegacy(target, { [DATA_KEY]: datasets.current });
  const run = await launch(target, { port: rendererPort, timeoutMs: 240000, steps: [
    { do: 'wait-text', text: 'Rechnungen', timeoutMs: 180000 },
    { do: 'goto', path: '/invoices' },
    { do: 'wait-text', text: 'Krümelmann', timeoutMs: 180000 },
    { do: 'info' },
    { do: 'get' },
    { do: 'alerts' },
  ] });
  okSteps(run);
  assert.equal(step(run.result, 'info').value.storage.engine, 'sqlite');
  assert.deepEqual(step(run.result, 'alerts').value, []);
  assert.equal(JSON.parse(step(run.result, 'get').value).invoices.length, JSON.parse(datasets.current).invoices.length);
  assertNoPlaintext(target.userData);
});
