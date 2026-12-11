'use strict';
// Test harness only (never shipped). Load from a wrapper entry before the app's electron/main.js:
//
//   require('<repo>/tests/harness/app-harness.cjs');   // loads offscreen-inject.cjs first
//   require('<app>/electron/main.js');
//
// What it adds on top of offscreen-inject.cjs (invisible offscreen windows):
//   - No visible UI at all: DevTools never open, `dialog` and `shell` are stubs that record their calls. Save/open
//     dialogs answer from a queue the scenario fills (or a path in HARNESS_OUT_DIR), message boxes answer 0.
//     Page dialogs (alert/confirm/prompt) are replaced and recorded as calls 'renderer.<kind>' (HARNESS_CONFIRM).
//   - HARNESS_NOW=<iso time>: every page of the app starts at that time (Date shifted via CDP before page scripts).
//     HARNESS_TZ (default Europe/Berlin) sets the renderer's time zone.
//   - HARNESS_SEED=main|v1.4.0|<path to a JSON file>: before the app's first page loads, a static file of the app's
//     origin is opened and the synthetic data set is written through the app's own preload API
//     (tests/fixtures/synthetic/seed.cjs). HARNESS_SEED_DECLARATION=0 skips the declaration defaults.
//   - HARNESS_SCENARIO=<module>: `module.exports = async (ctx) => result` runs once the app's page has loaded;
//     its result is written to HARNESS_RESULT (JSON). The app then quits normally (so pending writes are flushed);
//     HARNESS_KEEP_RUNNING=1 leaves it running. HARNESS_TIMEOUT_MS (default 240000) ends a hung run with code 3.
//   - HARNESS_RAW_IPC=1: an extra session preload exposes window.__harnessIpc (invoke/sendSync on the app's channels).
//   - Offline: requests of the windows to hosts other than 127.0.0.1/localhost are cancelled and listed in the result
//     (blockedRequests); spellchecker dictionaries are not downloaded.
//   - HARNESS_QUIT_AFTER_LOAD=1 (no scenario): quit HARNESS_SETTLE_MS (default 3000) after the app page loaded.
//   - HARNESS_MAIN_HOOK=<module>: loaded after the harness and before the app's electron/main.js, e.g.
//     tests/harness/mail-test-hook.cjs (the built-in mailbox against a local GreenMail).
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { OffscreenWindow } = require('./offscreen-inject.cjs');
const electron = require('electron');
const seed = require('../fixtures/synthetic/seed.cjs');

const env = process.env;
const calls = [];
const dialogQueue = [];
const log = (...args) => { try { process.stderr.write(`[harness] ${args.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ')}\n`); } catch {} };
const record = (api, method, args, result) => { calls.push({ api, method, args: sanitizeArgs(args), result, at: Date.now() }); return result; };
function sanitizeArgs(args) {
  return args.filter((arg) => !(arg && typeof arg === 'object' && arg.constructor && arg.constructor.name === 'BrowserWindow'))
    .map((arg) => { try { return JSON.parse(JSON.stringify(arg)); } catch { return String(arg); } });
}

// ── Dialog and shell stubs ───────────────────────────────────────────────────────────────────────────────────
let autoCounter = 0;
function nextDialogAnswer(kind, options) {
  const queued = dialogQueue.shift();
  if (queued !== undefined) return queued;
  if (kind === 'save' && env.HARNESS_OUT_DIR) {
    fs.mkdirSync(env.HARNESS_OUT_DIR, { recursive: true });
    const base = path.basename(String(options?.defaultPath || `harness-${++autoCounter}`));
    return { canceled: false, filePath: path.join(env.HARNESS_OUT_DIR, base) };
  }
  return kind === 'save' ? { canceled: true, filePath: undefined } : { canceled: true, filePaths: [] };
}
const dialogArgs = (args) => (args[0] && typeof args[0] === 'object' && args[0].constructor?.name === 'BrowserWindow' || args[0]?.webContents ? args.slice(1) : args);
const dialogStub = {
  showSaveDialog: async (...args) => record('dialog', 'showSaveDialog', dialogArgs(args), nextDialogAnswer('save', dialogArgs(args)[0])),
  showSaveDialogSync: (...args) => record('dialog', 'showSaveDialogSync', dialogArgs(args), nextDialogAnswer('save', dialogArgs(args)[0]).filePath),
  showOpenDialog: async (...args) => record('dialog', 'showOpenDialog', dialogArgs(args), nextDialogAnswer('open', dialogArgs(args)[0])),
  showOpenDialogSync: (...args) => record('dialog', 'showOpenDialogSync', dialogArgs(args), nextDialogAnswer('open', dialogArgs(args)[0]).filePaths),
  showMessageBox: async (...args) => record('dialog', 'showMessageBox', dialogArgs(args), { response: 0, checkboxChecked: false }),
  showMessageBoxSync: (...args) => record('dialog', 'showMessageBoxSync', dialogArgs(args), 0),
  showErrorBox: (title, content) => { log('showErrorBox', title, content); record('dialog', 'showErrorBox', [title, content], undefined); },
  showCertificateTrustDialog: async (...args) => record('dialog', 'showCertificateTrustDialog', dialogArgs(args), undefined),
};
const shellStub = {
  openPath: async (target) => record('shell', 'openPath', [target], ''),
  openExternal: async (url) => record('shell', 'openExternal', [url], undefined),
  showItemInFolder: (target) => record('shell', 'showItemInFolder', [target], undefined),
  trashItem: async (target) => record('shell', 'trashItem', [target], undefined),
  beep: () => record('shell', 'beep', [], undefined),
  writeShortcutLink: () => record('shell', 'writeShortcutLink', [], false),
  readShortcutLink: () => { throw new Error('readShortcutLink is not available in the test harness'); },
};

// offscreen-inject.cjs already answers require('electron') with a proxy; wrap that answer once more.
const previousLoad = Module._load;
const wrapped = new WeakMap();
Module._load = function (request, ...rest) {
  const loaded = previousLoad.call(this, request, ...rest);
  if (request !== 'electron' || !loaded || typeof loaded !== 'object') return loaded;
  if (!wrapped.has(loaded)) {
    wrapped.set(loaded, new Proxy(loaded, {
      get(target, key) {
        if (key === 'dialog') return dialogStub;
        if (key === 'shell') return shellStub;
        return Reflect.get(target, key);
      },
    }));
  }
  return wrapped.get(loaded);
};

// ── Windows: never DevTools, clock and time zone before page scripts, seeding before the app's first page ───────
const clockSource = env.HARNESS_NOW ? seed.clockScript(env.HARNESS_NOW) : null;
const timezone = env.HARNESS_TZ || 'Europe/Berlin';
const windows = [];
let seedState = env.HARNESS_SEED ? 'pending' : 'none';
let seedResult = null;
let resolveAppLoaded;
const appLoaded = new Promise((resolve) => { resolveAppLoaded = resolve; });
let appWindow = null;

// alert/confirm/prompt of a page would open a native (visible) message box. They are replaced before any page script
// runs: the text is logged through the console (recorded as calls 'renderer.alert' etc.), confirm answers
// HARNESS_CONFIRM ('accept' → true, default false), prompt answers null.
const DIALOG_MARK = '[harness-dialog]';
const dialogGuardSource = `(() => {
  const note = (kind, message) => { try { console.warn(${JSON.stringify(DIALOG_MARK)} + ' ' + kind + ' ' + String(message === undefined ? '' : message).slice(0, 500)); } catch {} };
  const define = (name, fn) => { try { Object.defineProperty(window, name, { value: fn, configurable: true, writable: true }); } catch { window[name] = fn; } };
  define('alert', (message) => { note('alert', message); });
  define('confirm', (message) => { note('confirm', message); return ${env.HARNESS_CONFIRM === 'accept'}; });
  define('prompt', (message) => { note('prompt', message); return null; });
})();`;

const debuggerReady = new WeakMap();
async function prepareDebugger(contents) {
  try {
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Page.enable');
    await contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: dialogGuardSource });
    if (clockSource) await contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: clockSource });
    await contents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: timezone }).catch((error) => log('timezone override failed', String(error)));
  } catch (error) {
    log('debugger setup failed', String(error));
  }
}

function seedPayloadScript() {
  const value = env.HARNESS_SEED;
  const declaration = env.HARNESS_SEED_DECLARATION !== '0';
  if (value === 'main' || value === 'v1.4.0') return seed.electronRendererSeedScript({ variant: value, declaration });
  const data = JSON.stringify(JSON.parse(fs.readFileSync(path.resolve(value), 'utf8')));
  return seed.electronRendererSeedScript({ data, declaration });
}

const originalLoadURL = electron.BrowserWindow.prototype.loadURL;
OffscreenWindow.prototype.loadURL = async function harnessLoadURL(url, options) {
  const isAppPage = /^https?:\/\/127\.0\.0\.1:\d+/.test(String(url));
  await debuggerReady.get(this.webContents);
  if (isAppPage && seedState === 'pending') {
    seedState = 'running';
    const origin = new URL(url).origin;
    try {
      log('seeding through', `${origin}/icon.png`);
      await originalLoadURL.call(this, `${origin}/icon.png`);
      seedResult = await this.webContents.executeJavaScript(seedPayloadScript(), true);
      log('seeded', seedResult);
      seedState = 'done';
    } catch (error) {
      seedState = 'failed';
      seedResult = { error: String(error?.stack || error) };
      log('seeding failed', seedResult.error);
    }
  }
  const result = originalLoadURL.call(this, url, options);
  if (isAppPage) {
    appWindow = this;
    result.then(() => resolveAppLoaded(this), (error) => { log('app page failed to load', String(error)); resolveAppLoaded(this); });
  }
  return result;
};

electron.app.on('browser-window-created', (_event, win) => {
  windows.push(win);
  win.webContents.openDevTools = () => record('webContents', 'openDevTools', [], undefined);
  debuggerReady.set(win.webContents, prepareDebugger(win.webContents));
  // Electron ≥ 35 passes one details object; older versions (level, message, …) as separate arguments.
  win.webContents.on('console-message', (details, _level, legacyMessage) => {
    const text = typeof details?.message === 'string' ? details.message : String(legacyMessage ?? '');
    if (!text.startsWith(DIALOG_MARK)) return;
    const [, kind, ...rest] = text.split(' ');
    log('page dialog', kind, rest.join(' '));
    record('renderer', kind, [rest.join(' ')], undefined);
  });
});

// ── No network beyond 127.0.0.1 ──────────────────────────────────────────────────────────────────────────────
// Chromium would fetch hunspell dictionaries from the internet; tests must stay offline. Requests of the windows to
// other hosts are cancelled and recorded (blockedRequests in the result).
const blockedRequests = [];
process.env.NEXT_TELEMETRY_DISABLED = '1';
electron.app.whenReady().then(() => {
  const ses = electron.session.defaultSession;
  try { ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/'); } catch (error) { log('spellchecker url', String(error)); }
  ses.webRequest.onBeforeRequest((details, callback) => {
    let local = false;
    try {
      const url = new URL(details.url);
      local = !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    } catch {}
    if (!local) blockedRequests.push(details.url.slice(0, 200));
    callback({ cancel: !local });
  });
});

// ── Optional raw IPC access for contract scenarios ─────────────────────────────────────────────────────────────
if (env.HARNESS_RAW_IPC === '1') {
  electron.app.whenReady().then(() => {
    const ses = electron.session.defaultSession;
    const filePath = path.join(__dirname, 'raw-ipc-preload.cjs');
    if (typeof ses.registerPreloadScript === 'function') ses.registerPreloadScript({ type: 'frame', id: 'helferlein-harness-raw-ipc', filePath });
    else ses.setPreloads([...ses.getPreloads(), filePath]);
  });
}

// ── Scenario ─────────────────────────────────────────────────────────────────────────────────────────────────
function writeResult(result) {
  if (!env.HARNESS_RESULT) return;
  fs.mkdirSync(path.dirname(env.HARNESS_RESULT), { recursive: true });
  fs.writeFileSync(env.HARNESS_RESULT, `${JSON.stringify(result, null, 2)}\n`);
}

const timeout = setTimeout(() => {
  log('timeout – ending run');
  writeResult({ ok: false, error: 'harness timeout', seed: seedResult, calls, blockedRequests });
  electron.app.exit(3);
}, Number(env.HARNESS_TIMEOUT_MS || 240000));
timeout.unref?.();

function makeContext(win) {
  const contents = win.webContents;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ctx = {
    app: electron.app,
    electron,
    window: win,
    webContents: contents,
    seed: seedResult,
    seedModule: seed,
    calls,
    log,
    sleep,
    /** Answer the next save/open dialogs, e.g. { canceled: false, filePath } or { canceled: false, filePaths: [..] }. */
    queueDialog: (...answers) => { dialogQueue.push(...answers); },
    evaluate: (source) => contents.executeJavaScript(source, true),
    async waitFor(source, { timeout: limit = 30000, interval = 100 } = {}) {
      const end = Date.now() + limit;
      let last;
      while (Date.now() < end) {
        try { last = await contents.executeJavaScript(source, true); if (last) return last; } catch (error) { last = String(error); }
        await sleep(interval);
      }
      throw new Error(`waitFor timed out: ${source.slice(0, 200)} (last: ${JSON.stringify(last)})`);
    },
    /** Navigate inside the app and wait for the load to finish. */
    async navigate(route) {
      const target = new URL(route, contents.getURL()).toString();
      await contents.loadURL(target);
      return target;
    },
    async capture(file, rect) {
      const image = await contents.capturePage(rect);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, image.toPNG());
      return image.getSize();
    },
    origin: () => new URL(contents.getURL()).origin,
  };
  return ctx;
}

electron.app.whenReady().then(async () => {
  const win = await appLoaded;
  if (!env.HARNESS_SCENARIO) {
    if (env.HARNESS_RESULT) writeResult({ ok: seedState !== 'failed', seed: seedResult, url: win.webContents.getURL(), blockedRequests });
    if (env.HARNESS_KEEP_RUNNING !== '1' && env.HARNESS_QUIT_AFTER_LOAD === '1') setTimeout(() => electron.app.quit(), Number(env.HARNESS_SETTLE_MS || 3000));
    return;
  }
  let result;
  try {
    const scenario = require(path.resolve(env.HARNESS_SCENARIO));
    const run = typeof scenario === 'function' ? scenario : scenario.run;
    result = { ok: true, seed: seedResult, value: await run(makeContext(win)) };
  } catch (error) {
    result = { ok: false, seed: seedResult, error: String(error?.stack || error) };
    log('scenario failed', result.error);
  }
  result.calls = calls;
  result.blockedRequests = blockedRequests;
  writeResult(result);
  if (env.HARNESS_KEEP_RUNNING === '1') return;
  clearTimeout(timeout);
  const hardStop = setTimeout(() => { log('quit did not finish – exiting'); electron.app.exit(result.ok ? 0 : 1); }, 20000);
  hardStop.unref?.();
  electron.app.once('will-quit', () => { process.exitCode = result.ok ? 0 : 1; });
  electron.app.quit();
}).catch((error) => {
  log('harness failed', String(error?.stack || error));
  writeResult({ ok: false, error: String(error?.stack || error), calls });
  electron.app.exit(1);
});

module.exports = { calls, blockedRequests, dialogQueue, windows, getAppWindow: () => appWindow, appLoaded, seedStatus: () => ({ state: seedState, result: seedResult }) };

// ── Optional hook before the app's main process (HARNESS_MAIN_HOOK) ─────────────────────────────────────────
if (env.HARNESS_MAIN_HOOK) require(path.resolve(env.HARNESS_MAIN_HOOK));
