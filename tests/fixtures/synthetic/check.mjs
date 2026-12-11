#!/usr/bin/env node
// Verifies the synthetic data set against the storage rules of v1.4.0 and main (and optionally the working tree):
//   - electron/storage-validation.cjs accepts it,
//   - parsePersistedData of src/lib/storage/store.ts returns it unchanged (canonical: no schema-adoption rewrite),
//   - every referenced file exists under files/ with matching SHA-256, type and size,
//   - invoices marked "einvoiceReady" pass prepareEInvoice of each version for their formats,
//   - the status of every invoice at the reference date matches manifest.json (invoiceStatus of each version).
//
//   node tests/fixtures/synthetic/check.mjs [--refs v1.4.0=8de2ae8,main=88818ed] [--worktree] [--json out.json]
//
// Old versions are read with `git archive` into a private temp directory (no git writes, the checkout is untouched).
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);
const { createLoader } = require(path.join(repoRoot, 'tests/runtime/helpers/load-typescript.cjs'));

const args = process.argv.slice(2);
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const refs = (option('--refs') ?? 'v1.4.0=8de2ae8e54d19aa220667b26c6b061710695f37d,main=88818edebb89ac2d43c5362dab4ecbc9ba6b08b4')
  .split(',').map((entry) => entry.split('='));
const includeWorktree = args.includes('--worktree');
const jsonOut = option('--json');

const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const datasets = {
  'dataset.json': JSON.parse(fs.readFileSync(path.join(here, 'dataset.json'), 'utf8')),
  'dataset-v1.4.0.json': JSON.parse(fs.readFileSync(path.join(here, 'dataset-v1.4.0.json'), 'utf8')),
};
const declarationDefaults = JSON.parse(fs.readFileSync(path.join(here, 'declaration-defaults.json'), 'utf8'));
const results = [];
let failures = 0;
function record(version, check, ok, detail) {
  results.push({ version, check, ok, ...(detail === undefined ? {} : { detail }) });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${version}] ${check}${detail && !ok ? ` – ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`);
}

// ── Files ─────────────────────────────────────────────────────────────────────────────────────────────────────
const { referencedFileIds, isFileRef } = require(path.join(repoRoot, 'electron/file-refs.cjs'));
const fileList = JSON.parse(fs.readFileSync(path.join(here, 'files.json'), 'utf8'));
for (const file of fileList) {
  const bytes = fs.readFileSync(path.join(here, 'files', file.id));
  const ok = crypto.createHash('sha256').update(bytes).digest('hex') === file.id && bytes.length === file.size;
  record('files', `files/${file.id.slice(0, 12)}… (${file.name}) matches its SHA-256 and size`, ok);
}
for (const [name, data] of Object.entries(datasets)) {
  const ids = referencedFileIds(data);
  const known = new Set(fileList.map((file) => file.id));
  record('files', `${name}: every referenced file exists (${ids.length} references)`, ids.every((id) => known.has(id)), ids.filter((id) => !known.has(id)));
  const embedded = JSON.stringify(data).includes('data:image') || JSON.stringify(data).includes(';base64,');
  record('files', `${name}: no embedded file content (desktop form)`, !embedded);
}
record('files', 'declaration-defaults.json: signatureFile is a valid reference to an existing file',
  isFileRef(declarationDefaults.signatureFile) && fileList.some((file) => file.id === declarationDefaults.signatureFile.id));

// ── Per version ───────────────────────────────────────────────────────────────────────────────────────────────
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-compat-check-'));
function extract(ref) {
  const target = path.join(temp, ref.replace(/[^a-zA-Z0-9._-]/g, '_'));
  fs.mkdirSync(target, { recursive: true });
  const archive = execFileSync('git', ['-C', repoRoot, 'archive', '--format=tar', ref, 'src', 'electron'], { maxBuffer: 256 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', target], { input: archive });
  return target;
}

function withCwd(dir, fn) {
  const cwd = process.cwd();
  process.chdir(dir);
  try { return fn(); } finally { process.chdir(cwd); }
}

function checkVersion(label, root) {
  const { isValidPersistedData } = require(path.join(root, 'electron/storage-validation.cjs'));
  const load = withCwd(root, () => createLoader());
  const modules = withCwd(root, () => ({
    store: load('src/lib/storage/store.ts'),
    calc: load('src/lib/calc.ts'),
    einvoice: fs.existsSync(path.join(root, 'src/lib/einvoice/index.ts')) ? load('src/lib/einvoice/index.ts') : null,
    status: fs.existsSync(path.join(root, 'src/components/invoiceStatus.ts')) ? load('src/components/invoiceStatus.ts') : null,
  }));
  for (const [name, data] of Object.entries(datasets)) {
    record(label, `${name}: storage-validation accepts it`, isValidPersistedData(data) === true);
    const compact = JSON.stringify(data);
    const parsed = withCwd(root, () => modules.store.parsePersistedData(compact));
    record(label, `${name}: parsePersistedData accepts it`, !!parsed);
    if (parsed) record(label, `${name}: canonical (JSON.stringify(parsePersistedData(x)) === x, no schema-adoption rewrite)`, JSON.stringify(parsed) === compact);
  }
  const data = datasets['dataset.json'];
  const today = manifest.referenceDate;
  const creditNotesById = new Map(data.creditNotes.map((note) => [note.id, note]));
  const wrong = [];
  for (const expected of manifest.invoices) {
    const invoice = data.invoices.find((entry) => entry.id === expected.id);
    const notes = (invoice.creditNoteIds ?? []).map((id) => creditNotesById.get(id)).filter(Boolean);
    const balance = modules.calc.computeInvoiceBalance(invoice, notes, today);
    const status = modules.status ? modules.status.invoiceStatus(invoice, balance, 'de').key : balance.status;
    // Status rules changed between versions: v1.4.0 (drafts with an amount are "open") and 1.5.0 (a fully cancelled
    // unpaid invoice is "cancelled", no longer "paid"). The worktree is the 1.5 line.
    const want = label === 'v1.4.0' && expected.statusAtReferenceDateV140 ? expected.statusAtReferenceDateV140
      : label === 'worktree' && expected.statusAtReferenceDateSince150 ? expected.statusAtReferenceDateSince150
      : expected.statusAtReferenceDate;
    if (status !== want) wrong.push({ key: expected.key, want, got: status });
    if (Math.abs(balance.invoiceTotal - expected.payable) > 0.001) wrong.push({ key: expected.key, payable: expected.payable, got: balance.invoiceTotal });
  }
  record(label, `invoice status and amount at ${today} match manifest (${manifest.invoices.length} invoices)`, wrong.length === 0, wrong);
  if (modules.einvoice) {
    for (const expected of manifest.invoices.filter((entry) => entry.einvoiceReady)) {
      const invoice = data.invoices.find((entry) => entry.id === expected.id);
      for (const format of expected.einvoiceReady) {
        const result = modules.einvoice.prepareEInvoice(invoice, format);
        record(label, `prepareEInvoice(${expected.invoiceNumber}, ${format}) ok`, result.ok, result.errors);
      }
    }
  }
}

try {
  for (const [label, ref] of refs) checkVersion(label, extract(ref));
  if (includeWorktree) checkVersion('worktree', repoRoot);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify({ refs: Object.fromEntries(refs), worktree: includeWorktree, failures, results }, null, 2)}\n`);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
