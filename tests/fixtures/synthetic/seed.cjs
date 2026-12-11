'use strict';
// Seed helpers for the synthetic data set (tests only). Plain CommonJS without dependencies, usable from Node,
// Playwright scripts and the Electron test harness (tests/harness/app-harness.cjs).
//
// Desktop (Electron): `electronRendererSeedScript()` returns JavaScript for `webContents.executeJavaScript` in a
// page of the app's own origin. It stores every file through `electronAPI.files.put` (the app's own file store,
// userData/attachments/<sha256>) and then writes the data and the declaration defaults through
// `electronAPI.store.set` – exactly the calls the app itself uses, so the electron-store file, its encryption and the
// storage worker's recovery points are written by the app under test.
//
// Browser mode (localStorage adapter): `browserStorageEntries()` returns the localStorage values. The browser has
// no file store, so logo, signature and attachments are embedded as data URLs there, as the app itself does in a
// browser. `browserInitScript()` wraps them (plus an optional frozen clock) for Playwright's `page.addInitScript`.
const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const STORAGE_KEY = 'invoice-app:v1';
const DECLARATION_DEFAULTS_KEY = 'fachunternehmer-defaults';
const SEED_MARKER_KEY = 'helferlein-test:seeded';

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const manifest = () => readJson('manifest.json');

/** "main" (default, 1.4.1 fields included) or "v1.4.0" (without fields a v1.4.0 user cannot have). */
function loadDataset(variant = 'main') {
  if (variant !== 'main' && variant !== 'v1.4.0') throw new Error(`Unknown data set variant: ${variant}`);
  return readJson(variant === 'v1.4.0' ? 'dataset-v1.4.0.json' : 'dataset.json');
}

/** The exact string the app stores (compact JSON of the canonical form). */
function compactJson(variant = 'main') {
  return JSON.stringify(loadDataset(variant));
}

function declarationDefaults() {
  return readJson('declaration-defaults.json');
}

function files() {
  return readJson('files.json').map((file) => {
    const bytes = fs.readFileSync(path.join(DIR, 'files', file.id));
    return { ...file, bytes, dataUrl: `data:${file.type};base64,${bytes.toString('base64')}` };
  });
}

/** Data with every file reference replaced by its embedded data URL (browser form, or data of versions up to 1.3). */
function embedFiles(data, declaration = declarationDefaults()) {
  const byId = new Map(files().map((file) => [file.id, file.dataUrl]));
  const copy = structuredClone(data);
  const take = (ref) => {
    const url = byId.get(ref.id);
    if (!url) throw new Error(`Missing fixture file ${ref.id}`);
    return url;
  };
  if (copy.settings.defaultLogoFile) { copy.settings.defaultLogoDataUrl = take(copy.settings.defaultLogoFile); delete copy.settings.defaultLogoFile; }
  for (const document of [...copy.invoices, ...(copy.quotes ?? [])]) {
    if (document.logoFile) { document.logoDataUrl = take(document.logoFile); delete document.logoFile; }
    for (const attachment of document.attachments ?? []) {
      if (attachment.file) { attachment.dataUrl = take(attachment.file); delete attachment.file; }
    }
  }
  const aux = { ...declaration };
  if (aux.signatureFile) { aux.signatureImage = take(aux.signatureFile); delete aux.signatureFile; }
  return { data: copy, declaration: aux };
}

/** localStorage values for the browser mode. */
function browserStorageEntries({ variant = 'main' } = {}) {
  const { data, declaration } = embedFiles(loadDataset(variant));
  return { [STORAGE_KEY]: JSON.stringify(data), [DECLARATION_DEFAULTS_KEY]: JSON.stringify(declaration) };
}

/**
 * Source of a script that runs before any page script: it shifts `Date` so that the page starts at `isoTime` and
 * time then runs on normally. Timers are untouched. Used for the browser (addInitScript) and Electron (CDP).
 */
function clockScript(isoTime) {
  const start = Date.parse(isoTime);
  if (!Number.isFinite(start)) throw new Error(`Invalid time ${isoTime}`);
  return `(() => {
  if (globalThis.__helferleinClock) return;
  const RealDate = Date;
  const offset = ${start} - RealDate.now();
  const now = () => RealDate.now() + offset;
  const FakeDate = new Proxy(RealDate, {
    construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [now()], newTarget); },
    apply() { return new RealDate(now()).toString(); },
    get(target, key, receiver) { return key === 'now' ? now : Reflect.get(target, key, receiver); },
  });
  Object.defineProperty(globalThis, 'Date', { value: FakeDate, writable: true, configurable: true });
  globalThis.__helferleinClock = { start: ${start}, offset };
})();`;
}

/**
 * Script for Playwright's `page.addInitScript({ content })`: seeds localStorage once per origin (a marker keeps
 * later navigations from overwriting edits) and optionally freezes the start time.
 */
function browserInitScript({ variant = 'main', time = manifest().referenceTime, force = false } = {}) {
  const entries = browserStorageEntries({ variant });
  const seed = `(() => {
  try {
    if (${force ? 'true' : 'false'} || !localStorage.getItem(${JSON.stringify(SEED_MARKER_KEY)})) {
      const entries = ${JSON.stringify(entries)};
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      localStorage.setItem(${JSON.stringify(SEED_MARKER_KEY)}, ${JSON.stringify(variant)});
    }
  } catch (error) { console.error('Seeding failed', error); }
})();`;
  return time ? `${clockScript(time)}\n${seed}` : seed;
}

/**
 * JavaScript for `webContents.executeJavaScript` in any page of the app's origin (the harness uses a static file of
 * that origin so the app itself has not started yet). Resolves to a summary; rejects when a file id differs.
 */
function electronRendererSeedScript({ variant = 'main', declaration = true, data } = {}) {
  const payload = {
    files: files().map(({ id, dataUrl, name }) => ({ id, dataUrl, name })),
    data: data ?? compactJson(variant),
    declaration: declaration ? JSON.stringify(declarationDefaults()) : null,
  };
  return `(async () => {
  const payload = ${JSON.stringify(payload)};
  const api = window.electronAPI;
  if (!api?.store?.set || !api?.files?.put) throw new Error('electronAPI.store/files not available on this page');
  const stored = [];
  for (const file of payload.files) {
    const result = await api.files.put(file.dataUrl);
    if (!result?.ok || result.file?.id !== file.id) throw new Error('files.put failed for ' + file.name + ': ' + JSON.stringify(result));
    stored.push(result.file);
  }
  if (await api.store.set(${JSON.stringify(STORAGE_KEY)}, payload.data) !== true) throw new Error('store.set(data) not confirmed');
  if (payload.declaration !== null && await api.store.set(${JSON.stringify(DECLARATION_DEFAULTS_KEY)}, payload.declaration) !== true) throw new Error('store.set(declaration) not confirmed');
  if (api.store.flush) await api.store.flush();
  const readBack = await api.store.get(${JSON.stringify(STORAGE_KEY)});
  return { files: stored.length, bytes: payload.data.length, readBackEqual: readBack === payload.data };
})()`;
}

module.exports = {
  DIR,
  STORAGE_KEY,
  DECLARATION_DEFAULTS_KEY,
  SEED_MARKER_KEY,
  manifest,
  loadDataset,
  compactJson,
  declarationDefaults,
  files,
  embedFiles,
  browserStorageEntries,
  browserInitScript,
  clockScript,
  electronRendererSeedScript,
};
