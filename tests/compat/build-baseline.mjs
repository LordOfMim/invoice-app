#!/usr/bin/env node
// Builds a baseline Helferlein (Linux, unpacked) from a git revision of this repository in an own directory:
//
//   node tests/compat/build-baseline.mjs <git-ref|source-dir> <target-dir> [--keep-build-tree] [--label name]
//        [--allow-einvoice-download]
//
// Steps (all inside <target-dir>, nothing in the shared checkout changes, no git writes):
//   1. git archive <ref> | tar -x  → <target>/src     (or a copy of <source-dir>, without node_modules/.next/dist*)
//   2. npm ci                                            (npm registry only; Electron zip from ~/.cache/electron)
//   3. e-invoice runtime: copied from this checkout (electron/einvoice-runtime, electron/einvoice-assets) when the
//      baseline pins the same runtime (scripts/einvoice-prepare.mjs identical, same `pins` exported by
//      electron/einvoice-kosit.cjs), then verified with `scripts/einvoice-prepare.mjs --check` – no download. Otherwise
//      the build stops, unless --allow-einvoice-download lets build-electron.mjs fetch the pinned files from GitHub.
//   4. npm run build:app                                 (next build + prepare-electron-standalone)
//   5. node scripts/build-electron.mjs --linux --dir      → <target>/src/dist-electron/linux-unpacked
//   6. The unpacked app is moved to <target>/app; unless --keep-build-tree, node_modules, .next, dist-electron and the
//      copied runtime are removed afterwards (the unpacked app is self-contained; /tmp is memory-backed).
//   7. <target>/baseline.json: ref, commit, versions, commands with duration and status, SHA-256 of key files.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const args = process.argv.slice(2);
const positional = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--label');
const [source, targetArg] = positional;
if (!source || !targetArg) {
  console.error('Usage: node tests/compat/build-baseline.mjs <git-ref|source-dir> <target-dir> [--keep-build-tree] [--label name] [--allow-einvoice-download]');
  process.exit(2);
}
const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : source;
const target = path.resolve(targetArg);
const src = path.join(target, 'src');
const appOut = path.join(target, 'app');
const report = { label, source, startedAt: new Date().toISOString(), host: { node: process.version, platform: process.platform, arch: process.arch }, steps: [] };
const writeReport = () => fs.writeFileSync(path.join(target, 'baseline.json'), `${JSON.stringify(report, null, 2)}\n`);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function step(name, command, commandArgs, options = {}) {
  const started = Date.now();
  console.log(`\n▶ ${name}: ${command} ${commandArgs.join(' ')}`);
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? src,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', ...options.env },
  });
  const entry = { name, command: [command, ...commandArgs].join(' '), cwd: path.relative(target, options.cwd ?? src) || '.', status: result.status, signal: result.signal, seconds: Math.round((Date.now() - started) / 100) / 10 };
  report.steps.push(entry);
  writeReport();
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${name} failed (status ${result.status ?? result.signal})`);
  return entry;
}

fs.mkdirSync(target, { recursive: true });
if (fs.existsSync(src) || fs.existsSync(appOut)) throw new Error(`${target} already contains a build (src/ or app/). Use an empty target directory.`);
fs.mkdirSync(src);

try {
  // 1. Sources
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) {
    report.kind = 'directory';
    const exclude = new Set(['node_modules', '.next', 'dist-electron', '.git']);
    fs.cpSync(path.resolve(source), src, { recursive: true, filter: (file) => !exclude.has(path.basename(file)) });
  } else {
    report.kind = 'git';
    report.commit = execFileSync('git', ['-C', repoRoot, 'rev-parse', `${source}^{commit}`], { encoding: 'utf8' }).trim();
    report.commitSubject = execFileSync('git', ['-C', repoRoot, 'log', '-1', '--format=%s (%ci)', report.commit], { encoding: 'utf8' }).trim();
    const archive = execFileSync('git', ['-C', repoRoot, 'archive', '--format=tar', report.commit], { maxBuffer: 1024 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', src], { input: archive, maxBuffer: 1024 * 1024 * 1024 });
    report.steps.push({ name: 'git archive', command: `git archive --format=tar ${report.commit} | tar -x -C src`, status: 0 });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  report.version = pkg.version;
  writeReport();

  // 2. Dependencies
  step('npm ci', 'npm', ['ci', '--no-audit', '--no-fund']);
  const electronBinary = path.join(src, 'node_modules', 'electron', 'dist', 'electron');
  if (!fs.existsSync(electronBinary)) step('electron install', process.execPath, ['node_modules/electron/install.js']);
  const lock = JSON.parse(fs.readFileSync(path.join(src, 'package-lock.json'), 'utf8'));
  report.versions = Object.fromEntries(['electron', 'electron-builder', 'next', 'react', 'electron-store'].map((name) => [name, lock.packages?.[`node_modules/${name}`]?.version ?? null]));

  // 3. E-invoice runtime (pinned, verified, never downloaded here). The prepare script must be identical; for the
  // KoSIT module only its exported pins count (other code in that file may differ between versions).
  const kositPins = (root) => { try { return JSON.stringify(createRequire(path.join(root, 'package.json'))('./electron/einvoice-kosit.cjs').pins); } catch { return null; } };
  const prepareSame = fs.existsSync(path.join(src, 'scripts/einvoice-prepare.mjs')) && sha256(path.join(src, 'scripts/einvoice-prepare.mjs')) === sha256(path.join(repoRoot, 'scripts/einvoice-prepare.mjs'));
  const srcKosit = kositPins(src);
  const samePins = prepareSame && srcKosit !== null && srcKosit === kositPins(repoRoot);
  report.einvoiceRuntime = { samePinsAsCheckout: samePins, prepareScriptIdentical: prepareSame, kositPinsIdentical: srcKosit !== null && srcKosit === kositPins(repoRoot) };
  if (samePins && fs.existsSync(path.join(repoRoot, 'electron/einvoice-runtime/manifest.json'))) {
    for (const dir of ['electron/einvoice-runtime', 'electron/einvoice-assets']) {
      fs.rmSync(path.join(src, dir), { recursive: true, force: true });
      fs.cpSync(path.join(repoRoot, dir), path.join(src, dir), { recursive: true, verbatimSymlinks: true });
    }
    step('e-invoice runtime check', process.execPath, ['scripts/einvoice-prepare.mjs', '--platform', 'linux', '--arch', 'x64', '--check']);
    report.einvoiceRuntime.source = 'copied from checkout, verified with --check';
  } else if (args.includes('--allow-einvoice-download')) {
    report.einvoiceRuntime.source = 'not copyable – build-electron.mjs downloads the pinned runtime (--allow-einvoice-download)';
  } else {
    // build-electron.mjs would download JRE, Mustang, fonts and KoSIT from GitHub; tests stay offline unless asked.
    throw new Error('E-invoice runtime cannot be copied from this checkout (different pins or no prepared runtime); pass --allow-einvoice-download to let build-electron.mjs download the pinned files.');
  }

  // 4./5. Build
  step('build:app', 'npm', ['run', 'build:app']);
  step('build-electron (linux --dir)', process.execPath, ['scripts/build-electron.mjs', '--linux', '--dir']);
  const unpacked = path.join(src, 'dist-electron', 'linux-unpacked');
  if (!fs.existsSync(path.join(unpacked, 'resources', 'app', 'package.json'))) throw new Error(`Missing ${unpacked}`);
  fs.renameSync(unpacked, appOut);

  // 6. Prune
  if (!args.includes('--keep-build-tree')) {
    for (const dir of ['node_modules', '.next', 'dist-electron', 'electron/einvoice-runtime']) fs.rmSync(path.join(src, dir), { recursive: true, force: true });
    report.pruned = ['src/node_modules', 'src/.next', 'src/dist-electron', 'src/electron/einvoice-runtime'];
  }

  // 7. Report
  const appPkg = JSON.parse(fs.readFileSync(path.join(appOut, 'resources', 'app', 'package.json'), 'utf8'));
  const executable = fs.readdirSync(appOut).find((name) => name === appPkg.name || name === String(appPkg.productName || '').toLowerCase()) ?? null;
  report.output = {
    app: appOut,
    executable: executable && path.join(appOut, executable),
    packageName: appPkg.name,
    productName: appPkg.productName ?? null,
    version: appPkg.version,
    main: appPkg.main,
    sha256: Object.fromEntries(['resources/app/package.json', 'resources/app/electron/main.js', 'resources/app/electron/preload.js', 'resources/app/electron/storage-validation.cjs']
      .filter((file) => fs.existsSync(path.join(appOut, file))).map((file) => [file, sha256(path.join(appOut, file))])),
    buildId: fs.existsSync(path.join(appOut, 'resources/app/.next/standalone/.next/BUILD_ID')) ? fs.readFileSync(path.join(appOut, 'resources/app/.next/standalone/.next/BUILD_ID'), 'utf8').trim() : null,
  };
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = String(error?.stack || error);
  console.error(report.error);
} finally {
  report.finishedAt = new Date().toISOString();
  writeReport();
}
console.log(`\n${report.ok ? 'PASS' : 'FAIL'} baseline ${label} → ${appOut}`);
process.exit(report.ok ? 0 : 1);
