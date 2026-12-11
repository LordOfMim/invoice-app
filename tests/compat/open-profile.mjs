#!/usr/bin/env node
// Opens a COPY of an existing userData folder with an app (invisible, isolated, offline) and reports what the app
// shows, what its store API returns, every page dialog it raised, and every file it added, changed or removed:
//
//   node tests/compat/open-profile.mjs <app-dir> <userData-dir> <out.json> [--label name] [--shot file.png]
//        [--route /dashboard] [--settle-ms 4000] [--sqlite-test-key <32-byte key file>] [--dev-port 3591] [--headless]
//
// Typical uses: downgrade (a profile written by a newer build opened by an older one: it must refuse safely, never
// overwrite), and checking that an upgrade left the original files untouched. The source folder is never changed.
// --sqlite-test-key: key file for a profile whose SQLite key was wrapped with the insecure test key (Linux only).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describeApp, runHarness } from '../harness/launch.mjs';

const require = createRequire(import.meta.url);
const { readStoreFile } = require('./store-file.cjs');
const seed = require('../fixtures/synthetic/seed.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flags = new Set(['--headless']);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const positional = args.filter((arg, index) => !arg.startsWith('--') && (index === 0 || !args[index - 1].startsWith('--') || flags.has(args[index - 1])));
const [appDir, sourceArg, outArg] = positional;
if (!appDir || !sourceArg || !outArg) {
  console.error('Usage: node tests/compat/open-profile.mjs <app-dir> <userData-dir> <out.json> [--label name] [--shot file.png] [--route path] [--settle-ms n] [--sqlite-test-key file] [--dev-port n] [--headless]');
  process.exit(2);
}
const app = describeApp(appDir);
const source = path.resolve(sourceArg);
const label = option('--label', `open-${app.version}`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), `helferlein-compat-open-${label.replace(/[^a-zA-Z0-9.-]/g, '_')}-`));
const profileDir = path.join(work, 'profile');
const userData = path.join(profileDir, 'config', app.userDataName);
fs.mkdirSync(path.dirname(userData), { recursive: true });
fs.cpSync(source, userData, { recursive: true, preserveTimestamps: true });

// Chromium's own state is not part of the comparison.
const CHROMIUM = /^(Cache|Code Cache|GPUCache|Dawn\w*|ShaderCache|GrShaderCache|blob_storage|Crashpad|Shared Dictionary|SharedStorage|Dictionaries|Cookies(-journal)?|DIPS(-journal)?|Trust Tokens(-journal)?|Network Persistent State|TransportSecurity|Session Storage|Local Storage|Local State|Preferences|Singleton\w+|IndexedDB|WebStorage|Service Worker|VideoDecodeStats|databases)$/;
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
function snapshot(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (dir === root && CHROMIUM.test(entry.name)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files[path.relative(root, full)] = { size: fs.statSync(full).size, sha256: sha256(fs.readFileSync(full)) };
    }
  };
  walk(root);
  return files;
}
function storeSummary(root) {
  const file = path.join(root, 'invoice-app-data.json');
  if (!fs.existsSync(file)) return null;
  try {
    const store = readStoreFile(file);
    const data = store.value['invoice-app:v1'];
    return { keys: Object.keys(store.value).sort(), dataSha256: typeof data === 'string' ? sha256(data) : null, dataHead: typeof data === 'string' ? data.slice(0, 160) : null };
  } catch (error) { return { error: String(error.message || error) }; }
}

const before = snapshot(userData);
const storeBefore = storeSummary(userData);
const inputFile = path.join(work, 'input.json');
const shot = option('--shot') ? path.resolve(option('--shot')) : null;
fs.writeFileSync(inputFile, JSON.stringify({ settleMs: Number(option('--settle-ms', 4000)), shot, route: option('--route') ?? null }));
const env = { OPEN_PROFILE_INPUT: inputFile };
if (option('--sqlite-test-key')) env.HELFERLEIN_INSECURE_TEST_KEY_FILE = path.resolve(option('--sqlite-test-key'));
const run = await runHarness({
  app,
  workDir: path.join(work, 'harness'),
  profileDir,
  scenario: path.join(here, 'open-profile-scenario.cjs'),
  resultFile: path.join(work, 'result.json'),
  now: seed.manifest().referenceTime,
  windowSize: '1440x900',
  devPort: Number(option('--dev-port', 3591)),
  headless: args.includes('--headless'),
  timeoutMs: 180000,
  env,
});
const after = snapshot(userData);
const storeAfter = storeSummary(userData);
const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
const changes = {
  added: names.filter((name) => !before[name] && after[name]),
  removed: names.filter((name) => before[name] && !after[name]),
  changed: names.filter((name) => before[name] && after[name] && before[name].sha256 !== after[name].sha256),
};
const report = {
  tool: 'tests/compat/open-profile.mjs',
  label,
  createdAt: new Date().toISOString(),
  app: { kind: app.kind, version: app.version, root: app.root, userDataName: app.userDataName },
  source,
  exitCode: run.code,
  ok: run.code === 0 && run.result?.ok === true,
  error: run.result?.ok === false ? String(run.result.error).split('\n')[0] : undefined,
  result: run.result?.value ?? null,
  pageDialogs: (run.result?.calls ?? []).filter((call) => call.api === 'renderer').map((call) => ({ kind: call.method, message: call.args[0] })),
  mainDialogs: (run.result?.calls ?? []).filter((call) => call.api === 'dialog').map((call) => ({ method: call.method, args: call.args })),
  blockedRequests: run.result?.blockedRequests ?? [],
  electronStore: { before: storeBefore, after: storeAfter, unchanged: JSON.stringify(storeBefore) === JSON.stringify(storeAfter) },
  changes,
  filesBefore: before,
  log: run.logFile,
};
fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
fs.writeFileSync(path.resolve(outArg), `${JSON.stringify(report, null, 2)}\n`);
console.log(`${report.ok ? 'RAN' : 'FAILED'} open-profile ${label}: exit ${run.code}, dialogs ${report.pageDialogs.length + report.mainDialogs.length}, added ${changes.added.length}, changed ${changes.changed.length}, removed ${changes.removed.length}, electron-store ${report.electronStore.unchanged ? 'unchanged' : 'CHANGED'} → ${path.resolve(outArg)}`);
fs.rmSync(work, { recursive: true, force: true });
process.exit(report.ok ? 0 : 1);
