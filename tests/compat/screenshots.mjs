#!/usr/bin/env node
// Screenshots of a Helferlein app with the synthetic data set, invisible (offscreen windows) and isolated:
//
//   node tests/compat/screenshots.mjs <app-dir> <out-dir> [--routes views.json] [--variant main|v1.4.0]
//        [--label name] [--note "text"] [--profile <dir>] [--dev-port 3591] [--headless] [--sqlite-test-key]
//
// <app-dir>: unpacked packaged app or a source checkout (then against a dev server, --dev-port). The profile is seeded
// through the app's own store API at the reference time of the data set (clock frozen in the window, Europe/Berlin).
// --profile <dir>: reuse/keep a profile directory (otherwise a fresh temp profile).
// --sqlite-test-key: 1.5+ with the encrypted SQLite database (a random insecure test key in the work folder, Linux
// tests only) instead of the legacy file the app keeps without a secure key store; with --profile the key is kept there.
// --routes: JSON array of views { name, path, width?, height?, waitFor?, scrollY?, settleMs? } – the default list
// below is what the "before" pictures use; pass the same list for the "after" pictures to get comparable images.
// Output: <out-dir>/<name>.png, <out-dir>/index.json (app, version, commit, sizes, SHA-256) and <out-dir>/README.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describeApp, runHarness } from '../harness/launch.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const seed = require('../fixtures/synthetic/seed.cjs');
const manifest = seed.manifest();

export const DEFAULT_VIEWS = [
  { name: '01-dashboard', path: '/dashboard', width: 1440, height: 900 },
  { name: '02-rechnungsliste', path: '/invoices', width: 1440, height: 900 },
  { name: '03-rechnungsentwurf-vorschau', path: manifest.routes.invoiceDraftWithPreview, width: 1440, height: 900 },
  { name: '04-rechnung-ausgestellt-lang', path: manifest.routes.invoiceIssuedLong, width: 1440, height: 900 },
  { name: '05-kunden', path: '/customers', width: 1440, height: 900 },
  { name: '06-einstellungen', path: '/settings', width: 1440, height: 900 },
  { name: '07-datensicherung', path: '/backup', width: 1440, height: 900 },
  { name: '08-mindestfenster-dashboard', path: '/dashboard', width: 1024, height: 700 },
  { name: '09-mindestfenster-rechnungsentwurf', path: manifest.routes.invoiceDraftWithPreview, width: 1024, height: 700 },
];

const args = process.argv.slice(2);
const flags = new Set(['--headless', '--sqlite-test-key']);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const positional = args.filter((arg, index) => !arg.startsWith('--') && (index === 0 || !args[index - 1].startsWith('--') || flags.has(args[index - 1])));
const [appDir, outArg] = positional;
if (!appDir || !outArg) {
  console.error('Usage: node tests/compat/screenshots.mjs <app-dir> <out-dir> [--routes views.json] [--variant main|v1.4.0] [--label name] [--note text] [--profile dir] [--dev-port n] [--headless]');
  process.exit(2);
}
const app = describeApp(appDir);
const out = path.resolve(outArg);
const label = option('--label', `${app.kind}-${app.version}`);
const variant = option('--variant', app.version === '1.4.0' ? 'v1.4.0' : 'main');
const views = (option('--routes') ? JSON.parse(fs.readFileSync(option('--routes'), 'utf8')) : DEFAULT_VIEWS).map((view) => ({ width: 1440, height: 900, ...view }));
const work = fs.mkdtempSync(path.join(os.tmpdir(), `helferlein-compat-shots-${label.replace(/[^a-zA-Z0-9.-]/g, '_')}-`));
const profileDir = option('--profile') ? path.resolve(option('--profile')) : path.join(work, 'profile');
const existingProfile = option('--profile') && fs.existsSync(path.join(profileDir, 'config', app.userDataName, 'invoice-app-data.json'));
fs.mkdirSync(out, { recursive: true });
const inputFile = path.join(work, 'input.json');
fs.writeFileSync(inputFile, JSON.stringify({ outDir: out, views, settleMs: Number(option('--settle-ms', 1200)) }));

const sqliteKey = args.includes('--sqlite-test-key') ? path.join(option('--profile') ? profileDir : work, 'sqlite-test-key.bin') : null;
if (sqliteKey && !fs.existsSync(sqliteKey)) {
  fs.mkdirSync(path.dirname(sqliteKey), { recursive: true });
  fs.writeFileSync(sqliteKey, crypto.randomBytes(32), { mode: 0o600 });
}

const run = await runHarness({
  app,
  workDir: path.join(work, 'harness'),
  profileDir,
  seed: existingProfile ? undefined : variant,
  now: manifest.referenceTime,
  windowSize: `${views[0].width}x${views[0].height}`,
  scenario: path.join(here, 'screenshots-scenario.cjs'),
  resultFile: path.join(work, 'result.json'),
  devPort: Number(option('--dev-port', 3591)),
  headless: args.includes('--headless'),
  timeoutMs: 420000,
  env: { SCREENSHOT_INPUT: inputFile, ...(sqliteKey ? { HELFERLEIN_INSECURE_TEST_KEY_FILE: sqliteKey } : {}) },
});
const shots = run.result?.value?.views ?? [];
const baseline = (() => { try { const report = JSON.parse(fs.readFileSync(path.join(app.root, '..', 'baseline.json'), 'utf8')); return { label: report.label, commit: report.commit ?? null, version: report.version }; } catch { return null; } })();
const index = {
  label,
  note: option('--note') ?? null,
  createdAt: new Date().toISOString(),
  app: { kind: app.kind, version: app.version, root: app.root },
  baseline,
  dataset: { variant, referenceTime: manifest.referenceTime, sha256: variant === 'v1.4.0' ? manifest.sha256['dataset-v1.4.0.json'] : manifest.sha256['dataset.json'] },
  storage: sqliteKey ? 'sqlite (insecure test key, Linux test only)' : 'default of the app on this host',
  capture: { method: 'Electron offscreen window (show: false, offscreen rendering), webContents.capturePage', deviceScaleFactor: 1, timezone: 'Europe/Berlin', clock: manifest.referenceTime, seededProfile: !existingProfile },
  ibanNote: 'Die sichtbare IBAN DE02120300000000202051 ist die offizielle Beispiel-IBAN (keine echten Kontodaten); alle Daten sind synthetisch.',
  views: shots,
  blockedNetworkRequests: run.result?.blockedRequests ?? [],
  exitCode: run.code,
  log: run.logFile,
};
fs.writeFileSync(path.join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
const readme = [
  `# Screenshots ${label}`,
  '',
  index.note ? `${index.note}\n` : '',
  `App: ${app.kind} ${app.version}${baseline?.commit ? ` (Commit ${baseline.commit})` : ''}. Datensatz: synthetisch (${variant}), Uhr ${manifest.referenceTime}, Europe/Berlin.`,
  'Aufgenommen unsichtbar (Offscreen-Fenster) mit `tests/compat/screenshots.mjs`; gleiche Ansichten für Nachher-Bilder: dasselbe Skript mit derselben `--routes`-Liste.',
  index.ibanNote,
  '',
  '| Datei | Route | Größe | Hinweis |',
  '|---|---|---|---|',
  ...shots.map((shot) => `| ${shot.file ?? '–'} | \`${shot.path}\` | ${shot.size ? `${shot.size.width}×${shot.size.height}` : '–'} | ${shot.error ? `Fehler: ${shot.error}` : shot.page?.infiniteAnimations?.length ? `laufende Animationen: ${shot.page.infiniteAnimations.join(', ')}` : ''} |`),
  '',
].join('\n');
fs.writeFileSync(path.join(out, 'README.md'), readme);
const failed = shots.filter((shot) => shot.error);
console.log(`${run.code === 0 && !failed.length && shots.length === views.length ? 'PASS' : 'FAIL'} screenshots ${label}: ${shots.length - failed.length}/${views.length} → ${out}`);
for (const shot of failed) console.log(`  ${shot.name}: ${shot.error}`);
if (!option('--profile')) fs.rmSync(work, { recursive: true, force: true });
process.exit(run.code === 0 && !failed.length && shots.length === views.length ? 0 : 1);
