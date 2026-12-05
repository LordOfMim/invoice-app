'use strict';
// Test harness only (never shipped). Runs inside Electron before electron/main.js; tests/native/sqlite-app.cjs
// generates the entry that loads it. Every window is an invisible offscreen window (tests/harness/offscreen-inject.cjs),
// DevTools and dialogs are stubs, page alerts are recorded instead of shown. The job (SQLITE_NATIVE_JOB) lists steps
// that run in the app window through the real preload API; the result is written as JSON to job.result.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const repository = path.resolve(__dirname, '../..');
require(path.join(repository, 'tests/harness/offscreen-inject.cjs'));
const electron = require('electron');
const { app } = electron;

const job = JSON.parse(process.env.SQLITE_NATIVE_JOB || '{}');
const result = { steps: [], dialogs: [], windows: [], alerts: [] };
let finished = false;
let running = false;

const dialogStub = {
  showErrorBox: (title, content) => { result.dialogs.push(['showErrorBox', String(title), String(content)]); },
  showMessageBox: async (...args) => { result.dialogs.push(['showMessageBox', String(args.at(-1)?.message ?? '')]); return { response: 0, checkboxChecked: false }; },
  showMessageBoxSync: (...args) => { result.dialogs.push(['showMessageBoxSync', String(args.at(-1)?.message ?? '')]); return 0; },
  showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  showSaveDialogSync: () => undefined,
  showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  showOpenDialogSync: () => undefined,
};
const electronWithStubs = new Proxy(electron, { get: (target, key) => key === 'dialog' ? dialogStub : Reflect.get(target, key) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electronWithStubs : load.call(this, request, ...rest); };

function write() {
  try { fs.writeFileSync(job.result, `${JSON.stringify(result, null, 2)}\n`); } catch {}
}
function finish(code = 0) {
  if (finished) return;
  finished = true;
  write();
  if (job.exitHard) app.exit(code);
  else app.quit();
}
const timer = setTimeout(() => { result.timeout = true; finish(3); }, job.timeoutMs ?? 90000);

// Older app versions load a fixed development origin (http://127.0.0.1:3000). job.serveOrigin answers that origin
// inside this process with a blank page, so no port is opened or used and the app's own origin checks still apply.
if (job.serveOrigin) {
  const origin = new URL(job.serveOrigin).origin;
  void app.whenReady().then(() => {
    electron.protocol.handle('http', request => new URL(request.url).origin === origin
      ? new Response('<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Helferlein Test</title></head><body>Leere Testseite</body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : electron.net.fetch(request, { bypassCustomProtocolHandlers: true }));
  });
}
app.on('will-quit', () => { clearTimeout(timer); write(); });

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const ALERT_CAPTURE = 'window.__sqliteAlerts = []; window.alert = m => { window.__sqliteAlerts.push(String(m)); }; window.confirm = m => { window.__sqliteAlerts.push(String(m)); return false; }; window.prompt = () => null;';

async function runSteps(win) {
  const page = source => win.webContents.executeJavaScript(source, true);
  for (const step of job.steps ?? []) {
    const entry = { step: step.do };
    result.steps.push(entry);
    write();
    try {
      switch (step.do) {
        case 'info': entry.value = await page('window.electronAPI.getAppInfo()'); break;
        case 'get': entry.value = await page(`window.electronAPI.store.get(${JSON.stringify(step.key ?? 'invoice-app:v1')})`); break;
        case 'cached': entry.value = await page(`window.electronAPI.store.getCached(${JSON.stringify(step.key ?? 'invoice-app:v1')})`); break;
        case 'edit':
          entry.value = await page(`(async () => { const ok = window.electronAPI.store.applyPatches([{ op: 'set', path: ['settings', 'defaultFooterText'], value: ${JSON.stringify(step.value)} }]); return [ok, await window.electronAPI.store.flush()]; })()`);
          break;
        case 'set-data': entry.value = await page(`window.electronAPI.store.set('invoice-app:v1', ${JSON.stringify(step.value)})`); break;
        case 'recoveries': entry.value = await page('window.electronAPI.store.listRecoveries()'); break;
        case 'get-recovery': entry.value = await page(`window.electronAPI.store.listRecoveries().then(list => window.electronAPI.store.getRecovery(list.find(item => item.id.startsWith(${JSON.stringify(step.prefix)})).id))`); break;
        case 'wait-text': {
          const deadline = Date.now() + (step.timeoutMs ?? 120000);
          for (;;) {
            const text = await page('document.body ? document.body.innerText : ""').catch(() => '');
            if (text.includes(step.text)) { entry.value = true; break; }
            if (Date.now() > deadline) throw new Error(`text not found: ${step.text}`);
            await pause(500);
          }
          break;
        }
        case 'goto': await win.loadURL(new URL(step.path, win.webContents.getURL()).href); entry.value = win.webContents.getURL(); break;
        case 'alerts': entry.value = await page('window.__sqliteAlerts || []'); break;
        case 'hold': {
          // Keeps the app running until the orchestrator creates the release file.
          while (!fs.existsSync(step.release)) await pause(200);
          break;
        }
        case 'kill': write(); process.kill(process.pid, 'SIGKILL'); break;
        default: throw new Error(`unknown step ${step.do}`);
      }
      entry.ok = true;
    } catch (error) {
      entry.ok = false;
      entry.error = String(error?.message || error);
      if (!step.mayFail) break;
    }
    write();
  }
  result.userData = app.getPath('userData');
  finish(0);
}

app.on('browser-window-created', (_event, win) => {
  win.webContents.openDevTools = () => { result.dialogs.push(['openDevTools']); };
  const record = { created: Date.now() };
  result.windows.push(record);
  try {
    win.webContents.debugger.attach('1.3');
    void win.webContents.debugger.sendCommand('Page.enable').then(() => win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: ALERT_CAPTURE })).catch(() => {});
  } catch {}
  win.webContents.on('did-finish-load', () => {
    const url = win.webContents.getURL();
    record.url = url.startsWith('data:') ? 'data:' : url;
    if (url.startsWith('data:text/html')) {
      // The storage error page: no scripts run there; its text is the URL.
      result.errorPage = decodeURIComponent(url.slice(url.indexOf(',') + 1));
      result.userData = app.getPath('userData');
      setTimeout(() => finish(0), 300);
      return;
    }
    if (running || !/^https?:/.test(url)) return;
    running = true;
    void runSteps(win).catch(error => { result.fatal = String(error?.stack || error); finish(1); });
  });
});

process.on('uncaughtException', error => { result.uncaught = String(error?.stack || error); write(); });
