#!/usr/bin/env node
// Compares contract runs (tests/compat/run-contract.mjs) step by step and classifies every step:
//
//   identisch             – all runs give the same normalised result
//   Baseline-Unterschied  – the baselines differ among themselves; the candidate matches one of them
//                           (or there is no candidate)
//   Kandidat-Abweichung   – the candidate differs from every baseline (to review: intended change or regression)
//   fehlt im Kandidaten / nur im Kandidaten / fehlt in Baseline
//
// Sizes (file and JSON byte counts) differ with the data set variant and are compared separately: a step whose
// results differ only in sizes is marked "nur Größen" and classified as if the sizes were equal.
//
//   node tests/compat/diff-contract.mjs --baseline v1.4.0=a.json --baseline main=b.json [--candidate name=c.json ...]
//        [--out diff.json] [--md diff.md]
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const collect = (name) => args.flatMap((arg, index) => (args[index - 1] === name ? [arg] : []));
const parse = (entry) => { const at = entry.indexOf('='); return { name: entry.slice(0, at), file: entry.slice(at + 1) }; };
const baselines = collect('--baseline').map(parse);
const candidates = collect('--candidate').map(parse);
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
if (!baselines.length) {
  console.error('Usage: node tests/compat/diff-contract.mjs --baseline name=file.json [--baseline …] [--candidate name=file.json …] [--out diff.json] [--md diff.md]');
  process.exit(2);
}

const SIZE_KEYS = new Set(['size', 'bytes', 'json', 'compressedSize']);
function stable(value, maskSizes) {
  if (Array.isArray(value)) return value.map((item) => stable(item, maskSizes));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((key) => key !== 'ms').map((key) => [key,
      maskSizes && SIZE_KEYS.has(key) && typeof value[key] === 'number' ? '<size>' : stable(value[key], maskSizes)]));
  }
  return value;
}
const key = (value, maskSizes) => JSON.stringify(stable(value, maskSizes));

function load({ name, file }) {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  const steps = new Map();
  for (const run of report.runs) {
    for (const step of run.steps) steps.set(`${run.phase}:${step.id}`, step.ok ? { ok: true, value: step.value } : { ok: false, error: step.error });
    steps.set(`${run.phase}:#exit`, { ok: true, value: { exitCode: run.exitCode, ok: run.ok } });
    steps.set(`${run.phase}:#seed`, { ok: true, value: run.seed });
    const disk = run.disk ?? {};
    steps.set(`${run.phase}:#disk.files`, { ok: true, value: (disk.files ?? []).map((file) => `${file.name} ${file.mode}`) });
    steps.set(`${run.phase}:#disk.electron-store`, { ok: true, value: disk.electronStore ? { ...disk.electronStore, dataSha: disk.electronStore.dataSha ? '<sha>' : null, declarationSha: disk.electronStore.declarationSha ? '<sha>' : null } : null });
    steps.set(`${run.phase}:#disk.attachments`, { ok: true, value: disk.attachments ?? null });
    steps.set(`${run.phase}:#disk.sqlite`, { ok: true, value: disk.sqlite ?? [] });
  }
  return { name, file: path.resolve(file), report, steps };
}

const base = baselines.map(load);
const cands = candidates.map(load);
const allIds = [...new Set([...base, ...cands].flatMap((entry) => [...entry.steps.keys()]))];
const phaseOrder = (id) => (id.startsWith('full:') ? 0 : id.startsWith('restart:') ? 1 : 2);
allIds.sort((a, b) => phaseOrder(a) - phaseOrder(b));

const rows = [];
for (const id of allIds) {
  const baseValues = base.map((entry) => entry.steps.get(id));
  const missingBase = base.filter((entry, index) => baseValues[index] === undefined).map((entry) => entry.name);
  const presentBase = baseValues.filter((value) => value !== undefined);
  const baseStrict = new Set(presentBase.map((value) => key(value, false)));
  const baseRelaxed = new Set(presentBase.map((value) => key(value, true)));
  const row = { id, values: {}, sizesOnly: false };
  for (const [index, entry] of base.entries()) row.values[entry.name] = baseValues[index];
  const candidateResults = cands.map((entry) => {
    const value = entry.steps.get(id);
    row.values[entry.name] = value;
    if (value === undefined) return presentBase.length ? 'fehlt im Kandidaten' : null;
    if (!presentBase.length) return 'nur im Kandidaten';
    const strict = key(value, false);
    const relaxed = key(value, true);
    if (baseRelaxed.has(relaxed)) {
      if (!baseStrict.has(strict)) row.sizesOnly = true;
      return 'match';
    }
    return 'Kandidat-Abweichung';
  });
  if (baseStrict.size > 1 && baseRelaxed.size === 1) row.sizesOnly = true;
  let classification;
  if (candidateResults.includes('Kandidat-Abweichung')) classification = 'Kandidat-Abweichung';
  else if (candidateResults.includes('fehlt im Kandidaten')) classification = 'fehlt im Kandidaten';
  else if (candidateResults.includes('nur im Kandidaten')) classification = 'nur im Kandidaten';
  else if (missingBase.length) classification = `fehlt in Baseline (${missingBase.join(', ')})`;
  else if (baseRelaxed.size > 1) {
    classification = 'Baseline-Unterschied';
    if (cands.length) {
      const matches = cands.map((entry) => base.filter((baseline) => key(baseline.steps.get(id), true) === key(entry.steps.get(id), true)).map((baseline) => baseline.name));
      row.candidateMatches = Object.fromEntries(cands.map((entry, index) => [entry.name, matches[index]]));
    }
  } else classification = 'identisch';
  row.classification = classification;
  rows.push(row);
}

const counts = rows.reduce((total, row) => { total[row.classification] = (total[row.classification] ?? 0) + 1; return total; }, {});
const result = {
  createdAt: new Date().toISOString(),
  baselines: base.map((entry) => ({ name: entry.name, file: entry.file, version: entry.report.app.version, commit: entry.report.baseline?.commit ?? null, variant: entry.report.variant })),
  candidates: cands.map((entry) => ({ name: entry.name, file: entry.file, version: entry.report.app.version, variant: entry.report.variant, sqliteTestKey: entry.report.sqliteTestKey })),
  counts,
  rows,
};
const outFile = option('--out');
if (outFile) fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

const preview = (value) => {
  if (value === undefined) return '–';
  const text = JSON.stringify(value.ok ? value.value : { error: value.error });
  return (text.length > 160 ? `${text.slice(0, 157)}…` : text).replace(/\|/g, '\\|');
};
const mdFile = option('--md');
if (mdFile) {
  const names = [...base, ...cands].map((entry) => entry.name);
  const lines = [
    '# Vertragsvergleich (Desktop-Preload/IPC)',
    '',
    `Erzeugt mit \`tests/compat/diff-contract.mjs\` am ${result.createdAt.slice(0, 10)}.`,
    '',
    `Baselines: ${result.baselines.map((entry) => `${entry.name} (${entry.version}${entry.commit ? `, ${entry.commit.slice(0, 7)}` : ''}, Datensatz ${entry.variant})`).join('; ')}.`,
    cands.length ? `Kandidaten: ${result.candidates.map((entry) => `${entry.name} (${entry.version}${entry.sqliteTestKey ? ', SQLite-Testschlüssel' : ''})`).join('; ')}.` : 'Kein Kandidat (nur Baselines verglichen).',
    '',
    `Zählung: ${Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ')}.`,
    '',
    '## Nicht identische Schritte',
    '',
    `| Schritt | Klasse | ${names.join(' | ')} |`,
    `|---|---|${names.map(() => '---').join('|')}|`,
    ...rows.filter((row) => row.classification !== 'identisch').map((row) => `| \`${row.id}\` | ${row.classification}${row.sizesOnly ? ' (Größen unterschiedlich)' : ''} | ${names.map((name) => preview(row.values[name])).join(' | ')} |`),
    '',
    '## Identische Schritte',
    '',
    rows.filter((row) => row.classification === 'identisch').map((row) => `\`${row.id}\`${row.sizesOnly ? ' (nur Größen)' : ''}`).join(', '),
    '',
  ];
  fs.writeFileSync(mdFile, lines.join('\n'));
}
console.log(`Vergleich: ${Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ')}`);
for (const row of rows.filter((entry) => entry.classification !== 'identisch')) console.log(`  ${row.classification.padEnd(22)} ${row.id}${row.sizesOnly ? ' (Größen)' : ''}`);
process.exit(rows.some((row) => row.classification === 'Kandidat-Abweichung' || row.classification === 'fehlt im Kandidaten') ? 1 : 0);
