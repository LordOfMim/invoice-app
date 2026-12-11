#!/usr/bin/env node
// Creates an isolated Helferlein profile with the synthetic data set, written by the app itself (preload store API,
// its own file store and encryption), then quits the app normally.
//
//   node tests/harness/seed-userdata.mjs <app-dir> <profile-dir> [--variant main|v1.4.0|<file.json>]
//        [--now 2026-12-05T10:00:00+01:00] [--dev-port 3591] [--headless]
//
// <app-dir>: unpacked packaged app (…/linux-unpacked) or a source checkout (needs a dev server, --dev-port).
// The profile directory receives home/, config/<userData>/, cache/, data/ and a harness work folder.
// Start the app on that profile later with tests/harness/launch.mjs (runHarness({ profileDir })).
import path from 'node:path';
import { describeApp, runHarness } from './launch.mjs';
import seed from '../fixtures/synthetic/seed.cjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const [appDir, profileDir] = args.filter((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'));
if (!appDir || !profileDir) {
  console.error('Usage: node tests/harness/seed-userdata.mjs <app-dir> <profile-dir> [--variant main|v1.4.0|file] [--now iso] [--dev-port n] [--headless]');
  process.exit(2);
}
const app = describeApp(appDir);
const variant = option('--variant', 'main');
const run = await runHarness({
  app,
  workDir: path.join(path.resolve(profileDir), 'harness'),
  profileDir,
  seed: variant,
  now: option('--now', seed.manifest().referenceTime),
  devPort: Number(option('--dev-port', 3591)),
  headless: args.includes('--headless'),
  resultFile: path.join(path.resolve(profileDir), 'harness', 'seed-result.json'),
});
const ok = run.code === 0 && run.result?.ok && run.result.seed?.readBackEqual === true;
console.log(JSON.stringify({ ok, app: { kind: app.kind, root: app.root, version: app.version }, userData: run.userData, seed: run.result?.seed, code: run.code, log: run.logFile }, null, 2));
process.exit(ok ? 0 : 1);
