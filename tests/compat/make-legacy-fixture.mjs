#!/usr/bin/env node
// Creates a legacy userData folder the way an installed baseline app leaves it, with a SHA-256 manifest:
//
//   node tests/compat/make-legacy-fixture.mjs <baseline-app-dir> <out-dir> [--variant v1.4.0|main] [--label name]
//
//   1. Start 1: the baseline app (packaged, invisible, isolated profile) is seeded with the synthetic data set through
//      its own store API (electron-store file, encryption, attachments/, recovery points written by the app).
//   2. Start 2: the same app is started again without seeding and quits normally (as after a second use).
//   3. The userData folder is copied to <out-dir>/userData without Chromium's own state (caches, cookies, network
//      state, spellchecker dictionaries, locks; list in manifest.json); the app does not keep its data there.
//   4. <out-dir>/SHA256SUMS (sha256sum -c format) and <out-dir>/manifest.json (versions, data hash inside the
//      encrypted electron-store file, recovery points, attachments, how to use it).
//
// Use a COPY for any test: an upgrade test must never change the fixture itself.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describeApp, runHarness } from '../harness/launch.mjs';

const require = createRequire(import.meta.url);
const seed = require('../fixtures/synthetic/seed.cjs');
const { readStoreFile } = require('./store-file.cjs');
const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const [appDir, outArg] = args.filter((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'));
if (!appDir || !outArg) {
  console.error('Usage: node tests/compat/make-legacy-fixture.mjs <baseline-app-dir> <out-dir> [--variant v1.4.0|main] [--label name]');
  process.exit(2);
}
const app = describeApp(appDir);
const variant = option('--variant', app.version === '1.4.0' ? 'v1.4.0' : 'main');
const label = option('--label', `legacy-${app.version}`);
const out = path.resolve(outArg);
if (fs.existsSync(path.join(out, 'userData'))) throw new Error(`${out}/userData exists already; choose an empty folder.`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), `helferlein-compat-legacy-${label.replace(/[^a-zA-Z0-9.-]/g, '_')}-`));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const manifest = seed.manifest();

const common = { app, workDir: path.join(work, 'harness'), profileDir: path.join(work, 'profile'), now: manifest.referenceTime, timeoutMs: 180000 };
const first = await runHarness({ ...common, seed: variant, resultFile: path.join(work, 'start-1.json') });
if (first.code !== 0 || first.result?.seed?.readBackEqual !== true) throw new Error(`Start 1 failed (exit ${first.code}): ${JSON.stringify(first.result)} – log ${first.logFile}`);
const second = await runHarness({ ...common, resultFile: path.join(work, 'start-2.json') });
if (second.code !== 0 || second.result?.ok !== true) throw new Error(`Start 2 failed (exit ${second.code}): ${JSON.stringify(second.result)} – log ${second.logFile}`);

// Chromium's own state is left out (caches, cookies, network state, locks); "Local Storage" stays because the window
// keeps small preferences there (UI scale, hint snooze) and older versions kept their data in it.
const EXCLUDE = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'DawnCache', 'ShaderCache', 'GrShaderCache',
  'blob_storage', 'Crashpad', 'Shared Dictionary', 'SharedStorage', 'Dictionaries', 'Cookies', 'Cookies-journal', 'DIPS', 'DIPS-journal',
  'Trust Tokens', 'Trust Tokens-journal', 'Network Persistent State', 'TransportSecurity', 'Session Storage', 'Local State', 'Preferences',
  'SingletonLock', 'SingletonCookie', 'SingletonSocket']);
const target = path.join(out, 'userData');
fs.mkdirSync(out, { recursive: true });
fs.cpSync(first.userData, target, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, filter: (source) => !EXCLUDE.has(path.basename(source)) || path.dirname(source) !== first.userData });

const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile()) files.push({ path: path.relative(out, full), size: fs.statSync(full).size, sha256: sha256(fs.readFileSync(full)), mode: (fs.statSync(full).mode & 0o777).toString(8) });
  }
};
walk(target);
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n');

const store = readStoreFile(path.join(target, 'invoice-app-data.json'));
const data = store.value['invoice-app:v1'];
const expected = seed.compactJson(variant);
const baselineReport = (() => { try { return JSON.parse(fs.readFileSync(path.join(app.root, '..', 'baseline.json'), 'utf8')); } catch { return null; } })();
const recoveryFiles = files.filter((file) => /(^|\/)recovery\/|\.before-|last-good/.test(file.path)).map((file) => file.path);
const info = {
  fixture: label,
  createdAt: new Date().toISOString(),
  createdBy: 'tests/compat/make-legacy-fixture.mjs',
  baseline: { version: app.version, commit: baselineReport?.commit ?? null, label: baselineReport?.label ?? null, app: app.root, buildId: baselineReport?.output?.buildId ?? null },
  userDataFolderName: path.basename(first.userData),
  installedPath: `~/.config/${path.basename(first.userData)} (Linux, XDG_CONFIG_HOME); macOS ~/Library/Application Support/${path.basename(first.userData)}`,
  dataset: { variant, file: variant === 'v1.4.0' ? 'tests/fixtures/synthetic/dataset-v1.4.0.json' : 'tests/fixtures/synthetic/dataset.json', compactSha256: sha256(expected), referenceTime: manifest.referenceTime },
  electronStore: {
    file: 'userData/invoice-app-data.json',
    encrypted: store.encrypted,
    scheme: store.scheme ?? null,
    encryptionKeyNote: 'electron-store name "invoice-app-data", encryptionKey as in electron/main.js (aes-256-cbc, PBKDF2-SHA512, salt = IV); reader: tests/compat/store-file.cjs',
    keys: Object.keys(store.value).sort(),
    dataSha256: sha256(data),
    dataEqualsSeed: data === expected,
    declarationEqualsSeed: store.value['fachunternehmer-defaults'] === JSON.stringify(seed.declarationDefaults()),
  },
  attachments: files.filter((file) => file.path.startsWith('userData/attachments/')).map((file) => ({ id: path.basename(file.path), size: file.size, matchesName: path.basename(file.path) === file.sha256 })),
  recoveryFiles,
  blockedNetworkRequests: [...(first.result.blockedRequests ?? []), ...(second.result.blockedRequests ?? [])],
  starts: [
    { step: 'seed through the app store API, quit', exitCode: first.code, seed: first.result.seed },
    { step: 'second start without seeding, quit', exitCode: second.code },
  ],
  excludedChromiumEntries: [...EXCLUDE],
  usage: [
    'Copy userData/ to <XDG_CONFIG_HOME>/<userDataFolderName> of an isolated profile, never use it in place.',
    'Check integrity first: (cd <fixture> && sha256sum -c SHA256SUMS).',
    'Contract against a candidate: node tests/compat/run-contract.mjs <candidate-app> out.json --legacy <fixture>/userData --expected-sha <electronStore.dataSha256>',
    'The candidate must open these data unchanged (or migrate them additively with a recovery copy first), keep every file in attachments/ and must not touch the original files without a recovery copy.',
  ],
  files,
};
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(info, null, 2)}\n`);
console.log(JSON.stringify({ ok: info.electronStore.dataEqualsSeed, out, userDataFolderName: info.userDataFolderName, files: files.length, dataSha256: info.electronStore.dataSha256, recoveryFiles }, null, 2));
fs.rmSync(work, { recursive: true, force: true });
process.exit(info.electronStore.dataEqualsSeed ? 0 : 1);
