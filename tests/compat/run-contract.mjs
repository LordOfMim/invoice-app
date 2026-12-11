#!/usr/bin/env node
// Contract run against a real (packaged or source) Helferlein app, invisible and isolated:
//
//   node tests/compat/run-contract.mjs <app-dir> <out.json> [--label name] [--variant main|v1.4.0]
//        [--sqlite-test-key] [--work <dir>] [--einvoice-source <git-ref|source-dir>] [--dev-port 3591] [--headless]
//        [--legacy <userData-dir> --expected-sha <sha256>]
//
// Run 1 "full": fresh profile, seeded with the synthetic data set through the app's own store API, then the preload
// API is exercised for real (reads, patch commits, idempotent replay, rejected writes, recovery points, files,
// backups, save dialogs, printToPDF, export archive, e-invoice export with validation, e-mail draft, app info).
// Dialogs and shell are stubbed by the harness; files go to <work>/out-*. Run 2 "restart": same profile, app
// started again, persistence checked. After each run the profile on disk is inspected (electron-store file decrypted
// with the app's documented key, attachments, recovery points, SQLite files if present).
//
// --sqlite-test-key: candidate with SQLite storage; HELFERLEIN_INSECURE_TEST_KEY_FILE points at a 32-byte key file in
// the work directory (never the system keyring).
// --legacy: copies an existing userData folder (e.g. ../evidence/fixtures/legacy-v1.4.0/userData) into the profile and
// only runs the "restart" phase against it (no seeding), expecting the data hash given with --expected-sha.
// E-invoice documents are computed once from --einvoice-source (default: main 88818ed) so every app gets the same
// input; differences then come from the app, not from the renderer code.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describeApp, runHarness, REPO_ROOT } from '../harness/launch.mjs';
import { indexedPng } from '../fixtures/synthetic/images.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const seed = require('../fixtures/synthetic/seed.cjs');
const { readStoreFile } = require('./store-file.cjs');

const args = process.argv.slice(2);
const flags = new Set(['--sqlite-test-key', '--headless', '--keep-work']);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const positional = args.filter((arg, index) => !arg.startsWith('--') && (index === 0 || !args[index - 1].startsWith('--') || flags.has(args[index - 1])));
const [appDir, outFile] = positional;
if (!appDir || !outFile) {
  console.error('Usage: node tests/compat/run-contract.mjs <app-dir> <out.json> [--label name] [--variant main|v1.4.0] [--sqlite-test-key] [--work dir] [--einvoice-source ref|dir] [--legacy userData --expected-sha sha]');
  process.exit(2);
}
const app = describeApp(appDir);
const label = option('--label', `${app.kind}-${app.version}`);
const variant = option('--variant', app.version === '1.4.0' ? 'v1.4.0' : 'main');
const sqlite = args.includes('--sqlite-test-key');
const legacy = option('--legacy');
const work = path.resolve(option('--work') ?? fs.mkdtempSync(path.join(os.tmpdir(), `helferlein-compat-contract-${label.replace(/[^a-zA-Z0-9.-]/g, '_')}-`)));
fs.mkdirSync(work, { recursive: true });
const manifest = seed.manifest();
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
console.log(`contract ${label}: ${app.kind} ${app.root} (${app.version}), variant ${variant}${sqlite ? ', SQLite test key' : ''}${legacy ? `, legacy ${legacy}` : ''}\n  work ${work}`);

// ── E-invoice documents (same input for every app) ─────────────────────────────────────────────────────────────
function einvoiceInputs() {
  const sourceArg = option('--einvoice-source', '88818edebb89ac2d43c5362dab4ecbc9ba6b08b4');
  let root = sourceArg;
  if (!(fs.existsSync(sourceArg) && fs.statSync(sourceArg).isDirectory())) {
    root = path.join(work, 'einvoice-source');
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const archive = execFileSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', sourceArg, 'src'], { maxBuffer: 512 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', root], { input: archive });
  }
  const { createLoader } = require(path.join(REPO_ROOT, 'tests/runtime/helpers/load-typescript.cjs'));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    const load = createLoader();
    const { prepareEInvoice } = load('src/lib/einvoice/index.ts');
    const data = seed.loadDataset('main');
    const pick = (number, format) => {
      const invoice = data.invoices.find((entry) => entry.invoiceNumber === number);
      const result = prepareEInvoice(invoice, format);
      if (!result.ok) throw new Error(`prepareEInvoice(${number}, ${format}) failed: ${JSON.stringify(result.errors)}`);
      return { format, number, document: result.document };
    };
    const documents = {
      'xrechnung-behoerde': pick('2026-028', 'xrechnung'),
      'zugferd-offen': pick('2026-031', 'zugferd'),
      'zugferd-reverse-charge': pick('2026-013', 'zugferd'),
    };
    const invalid = structuredClone(documents['xrechnung-behoerde'].document);
    invalid.buyerReference = '';
    invalid.seller = { ...invalid.seller, name: '' };
    invalid.number = 'UNGUELTIG-1';
    return { source: sourceArg, documents, invalid };
  } finally {
    process.chdir(cwd);
  }
}

// ── Profile inspection ──────────────────────────────────────────────────────────────────────────────────────────
const CHROMIUM = new Set(['blob_storage', 'Cache', 'Code Cache', 'Cookies', 'Cookies-journal', 'Crashpad', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Dictionaries', 'DIPS', 'DIPS-journal', 'GPUCache', 'Local State', 'Local Storage', 'Network Persistent State', 'Preferences', 'Session Storage', 'Shared Dictionary', 'SharedStorage', 'Trust Tokens', 'Trust Tokens-journal', 'TransportSecurity', 'WebStorage', 'shared_proto_db', 'VideoDecodeStats', 'Service Worker', 'IndexedDB', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'main.log']);
function inspectProfile(userData, knownIds) {
  if (!fs.existsSync(userData)) return { exists: false };
  const today = new Date().toLocaleDateString('sv-SE');
  const normName = (name) => name.split(today).join('<today>').replace(/[0-9a-f]{64}/g, (hex) => (knownIds.has(hex) ? hex : '<sha256>'));
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!prefix && CHROMIUM.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`);
      else if (entry.isFile()) files.push({ name: normName(`${prefix}${entry.name}`), mode: (fs.statSync(full).mode & 0o777).toString(8) });
    }
  };
  walk(userData, '');
  const result = { exists: true, files, chromiumEntriesIgnored: true };
  const storeFile = path.join(userData, 'invoice-app-data.json');
  if (fs.existsSync(storeFile)) {
    try {
      const store = readStoreFile(storeFile);
      const value = store.value;
      result.electronStore = {
        encrypted: store.encrypted,
        scheme: store.scheme ?? null,
        keys: Object.keys(value).sort(),
        dataSha: typeof value['invoice-app:v1'] === 'string' ? sha256(value['invoice-app:v1']) : null,
        declarationSha: typeof value['fachunternehmer-defaults'] === 'string' ? sha256(value['fachunternehmer-defaults']) : null,
        plaintextVisible: fs.readFileSync(storeFile).includes(Buffer.from('Muster Haustechnik')),
      };
    } catch (error) { result.electronStore = { error: String(error.message || error) }; }
  }
  const attachments = path.join(userData, 'attachments');
  if (fs.existsSync(attachments)) {
    result.attachments = fs.readdirSync(attachments).filter((name) => /^[0-9a-f]{64}$/.test(name)).sort().map((name) => ({ id: knownIds.has(name) ? name : '<sha256>', matches: sha256(fs.readFileSync(path.join(attachments, name))) === name }));
  }
  result.sqlite = ['helferlein-data.sqlite', 'helferlein-data.key'].filter((name) => fs.existsSync(path.join(userData, name)));
  return result;
}

// ── Runs ────────────────────────────────────────────────────────────────────────────────────────────────────────
const einvoice = legacy ? null : einvoiceInputs();
const knownFileIds = seed.files().map((file) => file.id);
const newPng = indexedPng(4, 4, [['#000000', 0], ['#0f766e']], (x, y) => ((x + y) % 2 ? 1 : 0));
const knownIds = new Set([...knownFileIds, sha256(newPng)]);
const dataset = seed.loadDataset(variant);
const knownUuids = [...new Set(JSON.stringify(dataset).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [])];
const env = { HARNESS_RAW_IPC: '1' };
if (sqlite) {
  const keyFile = path.join(work, 'sqlite-test.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.createHash('sha256').update(`helferlein-compat-test-key:${label}`).digest(), { mode: 0o600 });
  env.HELFERLEIN_INSECURE_TEST_KEY_FILE = keyFile;
}
const profileDir = path.join(work, 'profile');
if (legacy) {
  const target = path.join(profileDir, 'config', app.userDataName);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.resolve(legacy), target, { recursive: true, preserveTimestamps: true });
}

async function run(phase, extra) {
  const outDir = path.join(work, `out-${phase}`);
  const inputFile = path.join(work, `input-${phase}.json`);
  fs.writeFileSync(inputFile, JSON.stringify({
    phase,
    outDir,
    knownFileIds: [...knownIds],
    knownUuids,
    newFilePngBase64: newPng.toString('base64'),
    legacyBackupJson: JSON.stringify(seed.embedFiles(seed.loadDataset('v1.4.0')).data),
    einvoice: einvoice?.documents,
    einvoiceInvalid: einvoice?.invalid,
    ...extra,
  }));
  const started = Date.now();
  const result = await runHarness({
    app,
    workDir: path.join(work, 'harness'),
    profileDir,
    scenario: path.join(here, 'contract-scenario.cjs'),
    resultFile: path.join(work, `run-${phase}.json`),
    seed: phase === 'full' ? variant : undefined,
    now: manifest.referenceTime,
    windowSize: '1400x900',
    devPort: Number(option('--dev-port', 3591)),
    headless: args.includes('--headless'),
    timeoutMs: 600000,
    env: { ...env, CONTRACT_INPUT: inputFile },
  });
  const value = result.result?.value;
  return {
    phase,
    exitCode: result.code,
    signal: result.signal,
    ok: result.code === 0 && result.result?.ok === true,
    error: result.result?.ok === false ? String(result.result.error).split('\n')[0] : undefined,
    seconds: Math.round((Date.now() - started) / 1000),
    seed: result.result?.seed ?? null,
    steps: value?.steps ?? [],
    facts: value?.facts ?? null,
    harnessCalls: (result.result?.calls ?? []).map((call) => `${call.api}.${call.method}`),
    disk: inspectProfile(result.userData, knownIds),
    log: result.logFile,
  };
}

const runs = [];
if (legacy) {
  // Legacy fixtures (make-legacy-fixture.mjs) hold the synthetic declaration defaults unchanged.
  runs.push(await run('restart', { expectedDataSha: option('--expected-sha') ?? null, expectedDeclarationSha: sha256(JSON.stringify(seed.declarationDefaults())) }));
} else {
  const full = await run('full', { expectedDataSha: sha256(seed.compactJson(variant)), expectedDeclarationSha: sha256(JSON.stringify(seed.declarationDefaults())) });
  runs.push(full);
  runs.push(await run('restart', { expectedDataSha: full.facts?.finalSha ?? null, expectedDeclarationSha: sha256(JSON.stringify(seed.declarationDefaults())), expectedNewFile: full.facts?.newFile ?? null }));
}

let baseline = null;
for (const candidate of [path.join(app.root, '..', 'baseline.json')]) {
  try { const report = JSON.parse(fs.readFileSync(candidate, 'utf8')); baseline = { label: report.label, commit: report.commit ?? null, version: report.version, versions: report.versions }; } catch {}
}
const report = {
  contract: 'helferlein-desktop-contract/1',
  label,
  createdAt: new Date().toISOString(),
  app: { kind: app.kind, version: app.version, root: app.root, executable: app.executable, userDataName: app.userDataName },
  baseline,
  variant,
  sqliteTestKey: sqlite,
  legacy: legacy ? path.resolve(legacy) : null,
  dataset: { referenceTime: manifest.referenceTime, sha256: manifest.sha256 },
  einvoiceSource: einvoice?.source ?? null,
  work,
  runs,
};
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
const failedSteps = runs.flatMap((entry) => entry.steps.filter((stepResult) => !stepResult.ok).map((stepResult) => `${entry.phase}:${stepResult.id}`));
console.log(`${runs.every((entry) => entry.ok) ? 'PASS' : 'FAIL'} contract ${label}: ${runs.map((entry) => `${entry.phase}=${entry.ok ? 'ok' : `exit ${entry.exitCode}${entry.error ? ` (${entry.error})` : ''}`} ${entry.steps.length} steps ${entry.seconds}s`).join(', ')}`);
if (failedSteps.length) console.log(`  scenario steps that threw: ${failedSteps.join(', ')}`);
console.log(`  → ${path.resolve(outFile)}`);
process.exit(runs.every((entry) => entry.ok) ? 0 : 1);
