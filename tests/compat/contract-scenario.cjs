'use strict';
// Contract scenario (runs inside the Electron main process under tests/harness/app-harness.cjs, HARNESS_RAW_IPC=1).
// Calls the app's real preload API (window.electronAPI) from the app's own page, plus a few raw IPC calls through the
// harness session preload, and records normalised results. Input: CONTRACT_INPUT (JSON file written by
// tests/compat/run-contract.mjs). Each step has a stable id so tests/compat/diff-contract.mjs can compare runs.
//
// Phases: "full" (seeded profile: everything), "restart" (same profile, app started again: persistence only).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zip = require('./zip.cjs');

const DATA_KEY = 'invoice-app:v1';
const AUX_KEY = 'fachunternehmer-defaults';
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const pad = (n) => String(n).padStart(2, '0');

module.exports = async function contract(ctx) {
  const input = JSON.parse(fs.readFileSync(process.env.CONTRACT_INPUT, 'utf8'));
  const out = input.outDir;
  fs.mkdirSync(out, { recursive: true });
  const { app } = ctx;
  const userData = app.getPath('userData');
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const knownIds = new Set(input.knownFileIds ?? []);
  const replacements = [[userData, '<userData>'], [out, '<out>'], [app.getPath('temp'), '<temp>'], [app.getPath('home'), '<home>']]
    .filter(([from]) => from && from.length > 1).sort((a, b) => b[0].length - a[0].length);

  function normString(text) {
    let value = text;
    for (const [from, to] of replacements) value = value.split(from).join(to);
    value = value.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<iso>');
    value = value.split(today).join('<today>');
    value = value.replace(/\b[0-9a-f]{64}\b/g, (hex) => (knownIds.has(hex) ? hex : '<sha256>'));
    value = value.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, (id) => (input.knownUuids?.includes(id) ? id : '<uuid>'));
    value = value.replace(/invoice-app-[A-Za-z0-9]{6}/g, 'invoice-app-<rand>');
    return value;
  }
  function norm(value) {
    if (typeof value === 'string') return normString(value);
    if (Array.isArray(value)) return value.map(norm);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [normString(key), norm(inner)]));
    return value;
  }

  const steps = [];
  const facts = {};
  async function step(id, fn) {
    const started = Date.now();
    try {
      const value = await fn();
      steps.push({ id, ok: true, value: norm(value), ms: Date.now() - started });
    } catch (error) {
      steps.push({ id, ok: false, error: norm(String(error?.message || error)), ms: Date.now() - started });
    }
  }
  /** Runs `expression` (may use await) in the app page and returns { ok, value } or { ok: false, error }. */
  const page = (expression) => ctx.evaluate(`(async () => {
    try { return { ok: true, value: await (async () => { ${expression} })() }; }
    catch (error) { return { ok: false, error: String(error && error.message || error) }; }
  })()`);
  /** Like page(), but a rejected call is a contract result (expected error), not a scenario failure. */
  const call = async (expression) => {
    const result = await page(expression);
    return result.ok ? { resolved: result.value } : { rejected: result.error };
  };
  const value = async (expression) => {
    const result = await page(expression);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const dataSha = async () => sha256(await value(`return await window.electronAPI.store.get(${JSON.stringify(DATA_KEY)});`));
  const lastCall = (api, method) => [...ctx.calls].reverse().find((entry) => entry.api === api && entry.method === method);
  const listDir = (dir) => {
    if (!fs.existsSync(dir)) return null;
    const result = [];
    const walk = (current, prefix) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`);
        else result.push({ name: `${prefix}${entry.name}`, size: fs.statSync(full).size });
      }
    };
    walk(dir, '');
    return result;
  };
  const pdfSummary = (bytes) => {
    const text = Buffer.from(bytes).toString('latin1');
    return {
      magic: text.slice(0, 8).replace(/[\r\n].*$/s, ''),
      pages: (text.match(/\/Type\s*\/Page(?!s)\b/g) ?? []).length,
      eof: /%%EOF\s*$/.test(text),
      embeddedXml: ['factur-x.xml', 'zugferd-invoice.xml', 'xrechnung.xml'].filter((name) => text.includes(name)),
      pdfA: /pdfaid:part/.test(text),
      afRelationship: /\/AFRelationship/.test(text),
    };
  };
  const xmlSummary = (text) => {
    const tag = (name, within = text) => within.match(new RegExp(`<(?:[A-Za-z]+:)?${name}[^>]*>([^<]*)<`))?.[1] ?? null;
    const section = (name) => text.match(new RegExp(`<(?:[A-Za-z]+:)?${name}[\\s>][\\s\\S]*?</(?:[A-Za-z]+:)?${name}>`))?.[0] ?? '';
    const cii = /CrossIndustryInvoice/.test(text);
    return {
      root: text.match(/<([A-Za-z]+:)?([A-Za-z]+)[\s>]/g)?.find((entry) => !entry.startsWith('<?'))?.replace(/[<\s>]/g, '') ?? null,
      syntax: cii ? 'CII' : 'UBL',
      customization: cii ? tag('ID', section('GuidelineSpecifiedDocumentContextParameter')) : tag('CustomizationID'),
      businessProcess: cii ? tag('ID', section('BusinessProcessSpecifiedDocumentContextParameter')) : tag('ProfileID'),
      invoiceNumber: cii ? tag('ID', section('ExchangedDocument')) : tag('ID'),
      typeCode: cii ? tag('TypeCode', section('ExchangedDocument')) : tag('InvoiceTypeCode'),
      buyerReference: tag('BuyerReference'),
      iban: text.match(/DE\d{20}/)?.[0] ?? null,
      currency: tag('DocumentCurrencyCode') ?? tag('InvoiceCurrencyCode'),
      payable: tag('PayableAmount') ?? tag('DuePayableAmount'),
      lines: (text.match(/<(?:cac:InvoiceLine|ram:IncludedSupplyChainTradeLineItem)\b/g) ?? []).length,
    };
  };
  const zipSummary = (file) => {
    const archive = zip.entries(file);
    return archive.list.map((entry) => ({ name: entry.name, size: /\.pdf$/i.test(entry.name) ? '<pdf>' : entry.size }));
  };
  const queueSave = (name) => { const filePath = path.join(out, name); ctx.queueDialog({ canceled: false, filePath }); return filePath; };
  const queueOpen = (filePath) => ctx.queueDialog({ canceled: false, filePaths: [filePath] });
  const queueCancel = (kind) => ctx.queueDialog(kind === 'open' ? { canceled: true, filePaths: [] } : { canceled: true, filePath: undefined });

  // Wait for the app page and its preload.
  await ctx.waitFor(`!!(window.electronAPI && window.electronAPI.store && document.body && document.body.innerText.length > 100)`, { timeout: 90000 });
  await ctx.sleep(Number(input.settleMs ?? 2500));

  // ── Environment ──────────────────────────────────────────────────────────────────────────────────────────────
  await step('env.api-shape', () => value(`
    const describe = (object, depth = 0) => Object.fromEntries(Object.keys(object).sort().map((key) => {
      const entry = object[key];
      return [key, entry && typeof entry === 'object' && depth < 3 ? describe(entry, depth + 1) : typeof entry];
    }));
    return describe(window.electronAPI);`));
  await step('env.platform', () => value(`return { platform: window.electronAPI.platform, isElectron: window.electronAPI.isElectron };`));
  await step('env.app-info', () => value(`return await window.electronAPI.getAppInfo();`));
  // The userData folder name below the platform's app-data folder must never change (existing installations).
  await step('env.user-data-folder', () => ({ appDataRelative: path.relative(app.getPath('appData'), userData), name: app.getName(), packaged: app.isPackaged }));
  await step('env.startup-logs', () => value(`const logs = await window.electronAPI.getStartupLogs(); return { array: Array.isArray(logs), nonEmpty: logs.length > 0 };`));
  await step('env.raw-ipc-available', () => value(`return typeof window.__harnessIpc?.invoke === 'function';`));
  await step('env.window', () => {
    const win = ctx.window;
    const [minWidth, minHeight] = win.getMinimumSize();
    return { minWidth, minHeight, title: win.getTitle() ? 'set' : 'empty' };
  });

  // ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────
  await step('read.data', async () => {
    const raw = await value(`return window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)});`);
    const data = JSON.parse(raw);
    facts.startSha = sha256(raw);
    return {
      equalsExpected: input.expectedDataSha ? sha256(raw) === input.expectedDataSha : null,
      counts: Object.fromEntries(['invoices', 'customers', 'products', 'tags', 'creditNotes', 'recurringInvoices', 'templateVariants', 'quotes', 'contractorDeclarations'].map((key) => [key, Array.isArray(data[key]) ? data[key].length : null])),
      schemaVersion: data.schemaVersion,
    };
  });
  await step('read.data-get-equals-cached', async () => (await value(`return (await window.electronAPI.store.get(${JSON.stringify(DATA_KEY)})) === window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)});`)));
  await step('read.data-sync-equals-cached', async () => (await value(`return window.electronAPI.store.getSync(${JSON.stringify(DATA_KEY)}) === window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)});`)));
  await step('read.declaration', async () => {
    const raw = await value(`return await window.electronAPI.store.get(${JSON.stringify(AUX_KEY)});`);
    return { type: typeof raw, equalsExpected: input.expectedDeclarationSha && typeof raw === 'string' ? sha256(raw) === input.expectedDeclarationSha : null };
  });
  await step('read.blocked-key', () => call(`return await window.electronAPI.store.get('windowBounds');`));
  await step('read.blocked-key-sync', () => call(`return window.electronAPI.store.getSync('autoBackupFolder');`));

  if (input.phase === 'full') {
    // ── Writing through the preload API (as the renderer does) ─────────────────────────────────────────────────
    await step('write.blocked-key', () => call(`return await window.electronAPI.store.set('autoBackupFolder', '/tmp');`));
    await step('write.clear', () => call(`return await window.electronAPI.store.clear();`));
    await step('write.delete-data', () => call(`return await window.electronAPI.store.delete(${JSON.stringify(DATA_KEY)});`));
    await step('write.patch-set', async () => {
      const result = await call(`
        const ok = window.electronAPI.store.applyPatches([{ op: 'set', path: ['settings', 'defaultPaymentTermDays'], value: 21 }]);
        const flushed = await window.electronAPI.store.flush();
        const data = JSON.parse(await window.electronAPI.store.get(${JSON.stringify(DATA_KEY)}));
        return { accepted: ok, flushed, value: data.settings.defaultPaymentTermDays };`);
      return result;
    });
    await step('write.patch-splice', () => call(`
      const before = JSON.parse(await window.electronAPI.store.get(${JSON.stringify(DATA_KEY)})).tags.length;
      window.electronAPI.store.applyPatches([{ op: 'splice', path: ['tags'], start: before, deleteCount: 0, items: [{ id: 'tag-vertragstest-1', name: 'Vertragstest', color: '#64748b', createdAt: '2026-12-05T09:00:00.000Z' }] }]);
      await window.electronAPI.store.flush();
      const after = JSON.parse(await window.electronAPI.store.get(${JSON.stringify(DATA_KEY)})).tags;
      return { before, after: after.length, last: after.at(-1).id };`));
    await step('write.status-events', () => value(`
      const seen = [];
      const stop = window.electronAPI.store.onStatus((status) => seen.push(status));
      window.electronAPI.store.applyPatches([{ op: 'set', path: ['settings', 'defaultPaymentTermDays'], value: 14 }]);
      await window.electronAPI.store.flush();
      stop();
      return { first: seen[0], last: seen.at(-1), sawSaving: seen.includes('saving') };`));

    // ── Raw IPC: idempotent replay and rejected writes ─────────────────────────────────────────────────────────
    const batch = { session: 'harness-contract', sequence: 1, operations: [{ type: 'patch', patches: [{ op: 'splice', path: ['tags'], start: 7, deleteCount: 0, items: [{ id: 'tag-vertragstest-2', name: 'Wiederholung', color: '#0f766e', createdAt: '2026-12-05T09:00:00.000Z' }] }] }] };
    const tagCount = `JSON.parse(await window.__harnessIpc.invoke('store-get', ${JSON.stringify(DATA_KEY)})).tags.length`;
    await step('raw.commit', () => call(`const result = await window.__harnessIpc.invoke('store-commit', [${JSON.stringify(batch)}]); return { result, tags: ${tagCount} };`));
    await step('raw.commit-replay', () => call(`const result = await window.__harnessIpc.invoke('store-commit', [${JSON.stringify(batch)}]); return { result, tags: ${tagCount} };`));
    await step('raw.commit-older-sequence', () => call(`const result = await window.__harnessIpc.invoke('store-commit', [${JSON.stringify({ ...batch, sequence: 1, operations: [{ type: 'patch', patches: [{ op: 'set', path: ['settings', 'defaultPaymentTermDays'], value: 99 }] }] })}]);
      return { result, term: JSON.parse(await window.__harnessIpc.invoke('store-get', ${JSON.stringify(DATA_KEY)})).settings.defaultPaymentTermDays };`));
    await step('raw.commit-invalid-sequence', () => call(`return await window.__harnessIpc.invoke('store-commit', [{ session: 'harness-contract', sequence: 0, operations: [] }]);`));
    const before = await dataSha();
    await step('raw.commit-invalid-data', async () => ({ ...(await call(`return await window.__harnessIpc.invoke('store-commit', [${JSON.stringify({ session: 'harness-contract', sequence: 2, operations: [{ type: 'patch', patches: [{ op: 'set', path: ['invoices'], value: 'kaputt' }] }] })}]);`)), unchanged: (await dataSha()) === before }));
    await step('raw.commit-invalid-patch', async () => ({ ...(await call(`return await window.__harnessIpc.invoke('store-commit', [${JSON.stringify({ session: 'harness-contract', sequence: 3, operations: [{ type: 'patch', patches: [{ op: 'explode', path: ['settings'] }] }] })}]);`)), unchanged: (await dataSha()) === before }));
    await step('raw.set-invalid-json', async () => ({ ...(await call(`return await window.__harnessIpc.invoke('store-set', ${JSON.stringify(DATA_KEY)}, '{kaputt');`)), unchanged: (await dataSha()) === before }));
    await step('raw.set-invalid-shape', async () => ({ ...(await call(`return await window.__harnessIpc.invoke('store-set', ${JSON.stringify(DATA_KEY)}, JSON.stringify({ invoices: 'nein' }));`)), unchanged: (await dataSha()) === before }));
    await step('raw.set-sync-blocked-key', () => call(`return window.__harnessIpc.sendSync('store-set-sync', 'windowBounds', '{}');`));
    await step('raw.flush-sync-empty', () => call(`return window.__harnessIpc.sendSync('store-flush-sync', []);`));
    await step('raw.unknown-channel', () => call(`return await window.__harnessIpc.invoke('store-drop-everything');`));
  }

  // ── Recovery points ──────────────────────────────────────────────────────────────────────────────────────────
  await step('recovery.list', async () => {
    const list = await value(`return await window.electronAPI.store.listRecoveries();`);
    facts.recoveries = list;
    return Array.isArray(list)
      ? { count: list.length, entries: list.map((entry) => ({ ...entry, id: String(entry.id ?? '').replace(/\d{4}-\d{2}-\d{2}/, '<date>') })).sort((a, b) => String(a.id).localeCompare(String(b.id))) }
      : { notAnArray: typeof list };
  });
  await step('recovery.get', async () => {
    const list = facts.recoveries ?? [];
    if (!list.length) return { none: true };
    const entry = list.find((item) => String(item.id).includes('last-good')) ?? list[0];
    const raw = await value(`return await window.electronAPI.store.getRecovery(${JSON.stringify(entry.id)});`);
    let parsed = null;
    try { parsed = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw)); } catch {}
    return { id: entry.id, type: typeof raw, parses: !!parsed, hasInvoices: Array.isArray(parsed?.invoices) };
  });
  await step('recovery.get-unknown', () => call(`return await window.electronAPI.store.getRecovery('archive:recovery-${'0'.repeat(64)}.json');`));

  // ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────
  await step('files.data-url', async () => {
    const result = await value(`const data = JSON.parse(window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)})); const ref = data.settings.defaultLogoFile; return { ref, url: ref ? window.electronAPI.files.dataUrlSync(ref) : null };`);
    if (!result.url) return { ref: result.ref, url: null };
    const [head, base64] = result.url.split(',');
    return { ref: result.ref, head, matchesId: sha256(Buffer.from(base64, 'base64')) === result.ref.id };
  });
  await step('files.data-url-unknown', () => call(`return window.electronAPI.files.dataUrlSync({ id: '${'1'.repeat(64)}', type: 'image/png', size: 10 });`));
  if (input.phase === 'full') {
    const png = input.newFilePngBase64;
    await step('files.put', async () => {
      const result = await value(`return await window.electronAPI.files.put('data:image/png;base64,${png}');`);
      facts.newFile = result?.file;
      return { ...result, onDisk: result?.file ? fs.existsSync(path.join(userData, 'attachments', result.file.id)) : false, idIsSha: result?.file?.id === sha256(Buffer.from(png, 'base64')) };
    });
    await step('files.put-again', () => value(`return await window.electronAPI.files.put('data:image/png;base64,${png}');`));
    await step('files.put-invalid', () => call(`return await window.electronAPI.files.put('kein data url');`));
    await step('files.put-wrong-type', () => call(`return await window.electronAPI.files.put('data:application/x-msdownload;base64,TVqQAAMAAAAEAAAA');`));
    await step('files.save', async () => {
      const target = queueSave('Aufmass-gespeichert.pdf');
      const result = await call(`const data = JSON.parse(window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)})); const ref = data.invoices.flatMap((invoice) => invoice.attachments ?? []).find((attachment) => attachment.file?.type === 'application/pdf')?.file; return await window.electronAPI.files.save(ref, 'Aufmass.pdf');`);
      return { ...result, written: fs.existsSync(target) ? pdfSummary(fs.readFileSync(target)) : null };
    });
    await step('files.save-invalid-ref', () => call(`return await window.electronAPI.files.save({ id: '../../etc/passwd', type: 'text/plain', size: 1 }, 'x');`));
  } else if (input.expectedNewFile) {
    await step('files.persisted-new-file', () => value(`const url = window.electronAPI.files.dataUrlSync(${JSON.stringify(input.expectedNewFile)}); return { found: typeof url === 'string' && url.startsWith('data:image/png;base64,') };`));
  }

  // ── Backups ──────────────────────────────────────────────────────────────────────────────────────────────────
  await step('backup.folder-get', () => value(`return await window.electronAPI.backup.getFolder();`));
  if (input.phase === 'full') {
    const autoFolder = path.join(out, 'auto-backup');
    fs.mkdirSync(autoFolder, { recursive: true });
    await step('backup.folder-choose-canceled', () => { queueCancel('open'); return value(`return await window.electronAPI.backup.chooseFolder();`); });
    await step('backup.folder-choose', () => { queueOpen(autoFolder); return value(`return await window.electronAPI.backup.chooseFolder();`); });
    await step('backup.write', async () => {
      const result = await value(`return await window.electronAPI.backup.write(window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)}));`);
      const listing = listDir(autoFolder);
      const json = listing?.find((entry) => entry.name.endsWith('.json') && !entry.name.includes('/'));
      let valid = null;
      if (json) { try { valid = Array.isArray(JSON.parse(fs.readFileSync(path.join(autoFolder, json.name), 'utf8')).invoices); } catch { valid = false; } }
      return { result, listing: listing?.map((entry) => ({ name: entry.name, size: entry.name.endsWith('.json') ? '<json>' : entry.size })), jsonParses: valid };
    });
    await step('backup.write-invalid', () => value(`return await window.electronAPI.backup.write('{"invoices": 1}');`));
    await step('backup.folder-open', async () => ({ result: await value(`return await window.electronAPI.backup.openFolder();`), openPath: lastCall('shell', 'openPath')?.args }));
    await step('backup.save-archive', async () => {
      const target = queueSave('Helferlein-Sicherung-Vertragstest.zip');
      const result = await value(`return await window.electronAPI.backup.saveArchive(window.electronAPI.store.getCached(${JSON.stringify(DATA_KEY)}), 'Helferlein-Sicherung-Vertragstest');`);
      facts.archive = target;
      let entries = null, dataEntry = null;
      if (fs.existsSync(target)) {
        entries = zipSummary(target);
        const archive = zip.entries(target);
        const jsonEntry = archive.list.find((entry) => entry.name.endsWith('.json'));
        if (jsonEntry) { const text = archive.read(jsonEntry.name).toString('utf8'); dataEntry = { name: jsonEntry.name, parses: (() => { try { return Array.isArray(JSON.parse(text).invoices); } catch { return false; } })() }; }
      }
      return { result, entries, dataEntry };
    });
    await step('backup.save-archive-canceled', () => { queueCancel('save'); return value(`return await window.electronAPI.backup.saveArchive('{}', 'x');`); });
    await step('backup.open-zip', async () => {
      queueOpen(facts.archive);
      const result = await value(`const result = await window.electronAPI.backup.open(); return { ...result, json: typeof result.json === 'string' ? result.json.length : result.json };`);
      return result;
    });
    await step('backup.open-legacy-json', async () => {
      const file = path.join(out, 'legacy-backup-embedded.json');
      fs.writeFileSync(file, input.legacyBackupJson);
      queueOpen(file);
      const result = await value(`const result = await window.electronAPI.backup.open(); let parsed = null; try { parsed = JSON.parse(result.json); } catch {}
        const text = typeof result.json === 'string' ? result.json : '';
        return { ok: result.ok, error: result.error, missingFiles: result.missingFiles, invoices: parsed?.invoices?.length ?? null, embeddedDataUrls: (text.match(/data:image|data:application/g) ?? []).length, fileRefs: (text.match(/"id":"[0-9a-f]{64}"/g) ?? []).length };`);
      return result;
    });
    await step('backup.open-broken', async () => {
      const file = path.join(out, 'kaputt.zip');
      fs.writeFileSync(file, 'PK kaputt');
      queueOpen(file);
      return value(`return await window.electronAPI.backup.open();`);
    });
    await step('backup.open-canceled', () => { queueCancel('open'); return value(`return await window.electronAPI.backup.open();`); });
    await step('backup.folder-clear', () => value(`return await window.electronAPI.backup.clearFolder();`));
    await step('backup.folder-after-clear', () => value(`return await window.electronAPI.backup.getFolder();`));

    // ── Save dialogs for text and documents ──────────────────────────────────────────────────────────────────
    await step('text.save-csv', async () => {
      const target = queueSave('Kundenliste.csv');
      const result = await value(`return await window.electronAPI.saveTextFile({ filename: 'Kundenliste', extension: 'csv', text: 'Name;Ort\\nBäckerei Krümelmann;Musterstadt\\n' });`);
      return { result, content: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null };
    });
    await step('text.save-json', async () => {
      const target = queueSave('Sicherung.json');
      const result = await value(`return await window.electronAPI.saveTextFile({ filename: 'Sicherung', extension: 'json', text: '{"ok":true}' });`);
      return { result, content: fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null };
    });
    await step('text.save-invalid-extension', () => value(`return await window.electronAPI.saveTextFile({ filename: 'x', extension: 'exe', text: 'MZ' });`));
    await step('text.save-empty', () => value(`return await window.electronAPI.saveTextFile({ filename: 'x', extension: 'csv', text: '' });`));
    await step('text.save-canceled', () => { queueCancel('save'); return value(`return await window.electronAPI.saveTextFile({ filename: 'x', extension: 'csv', text: 'a' });`); });
    await step('doc.save-invalid-pdf', () => value(`return await window.electronAPI.saveDocument({ filename: 'Rechnung', bytes: new Uint8Array([1, 2, 3]) });`));

    // ── printToPDF and saving the PDF ────────────────────────────────────────────────────────────────────────
    await step('pdf.print', async () => {
      const result = await value(`const bytes = await window.electronAPI.printToPDF({ pageSize: 'A4', printBackground: true }); return bytes ? { type: Object.prototype.toString.call(bytes), base64: btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join('')) } : null;`);
      if (!result) return null;
      const bytes = Buffer.from(result.base64, 'base64');
      return { type: result.type, ...pdfSummary(bytes), pages: '<ui>' };
    });
    await step('doc.save-pdf', async () => {
      const target = queueSave('Rechnung-2026-001.pdf');
      const result = await value(`const bytes = await window.electronAPI.printToPDF({ pageSize: 'A4' }); return await window.electronAPI.saveDocument({ filename: 'Rechnung 2026-001', bytes });`);
      return { result, written: fs.existsSync(target) ? { magic: fs.readFileSync(target).subarray(0, 5).toString() } : null, dialog: lastCall('dialog', 'showSaveDialog')?.args?.[0] };
    });

    // ── Export archive (tax advisor) ─────────────────────────────────────────────────────────────────────────
    await step('archive.finish-without-session', () => value(`return await window.electronAPI.exportArchive.finish({ reveal: false });`));
    await step('archive.add-without-session', () => value(`return await window.electronAPI.exportArchive.addText('Liste', 'csv', 'a;b');`));
    await step('archive.flow', async () => {
      const target = queueSave('Helferlein-Export-Vertragstest.zip');
      const result = await value(`const api = window.electronAPI.exportArchive;
        const begin = await api.begin('Helferlein-Export-Vertragstest');
        const pdf = await api.addPdf('Rechnung 2026-001');
        const pdfAgain = await api.addPdf('Rechnung 2026-001');
        const list = await api.addText('Rechnungsliste', 'csv', 'Nummer;Betrag\\n2026-001;100,00\\n');
        const invalid = await api.addText('Programm', 'exe', 'MZ');
        const finish = await api.finish({ reveal: false });
        return { begin, pdf, pdfAgain, list, invalid, finish };`);
      return { result, entries: fs.existsSync(target) ? zipSummary(target) : null };
    });
    await step('archive.canceled', () => { queueCancel('save'); return value(`return await window.electronAPI.exportArchive.begin('x');`); });
    await step('archive.cancel-session', async () => {
      queueSave('Helferlein-Export-abgebrochen.zip');
      const result = await value(`const api = window.electronAPI.exportArchive; const begin = await api.begin('abgebrochen'); await api.addText('a', 'txt', 'a'); return { begin, finish: await api.finish({ cancel: true }) };`);
      return { result, fileExists: fs.existsSync(path.join(out, 'Helferlein-Export-abgebrochen.zip')) };
    });
    await step('archive.reveal', async () => {
      queueSave('Helferlein-Export-anzeigen.zip');
      const result = await value(`const api = window.electronAPI.exportArchive; await api.begin('anzeigen'); await api.addText('Liste', 'txt', 'x'); return await api.finish();`);
      return { result, showItemInFolder: lastCall('shell', 'showItemInFolder')?.args };
    });

    // ── E-invoice export (validated in the bundled runtime) ──────────────────────────────────────────────────
    for (const [id, entry] of Object.entries(input.einvoice ?? {})) {
      await step(`einvoice.${id}`, async () => {
        const fileName = `${entry.format === 'xrechnung' ? 'XRechnung' : 'ZUGFeRD'}-${entry.number}.${entry.format === 'xrechnung' ? 'xml' : 'pdf'}`;
        const target = queueSave(fileName);
        const result = await value(`return await window.electronAPI.exportEInvoice(${JSON.stringify({ format: entry.format, document: entry.document, delivery: 'download' })});`);
        let written = null;
        if (fs.existsSync(target)) {
          const bytes = fs.readFileSync(target);
          written = entry.format === 'xrechnung' ? xmlSummary(bytes.toString('utf8')) : pdfSummary(bytes);
        }
        return { result, written, dialog: lastCall('dialog', 'showSaveDialog')?.args?.[0] };
      });
    }
    await step('einvoice.unknown-format', () => value(`return await window.electronAPI.exportEInvoice({ format: 'pdf', document: {} });`));
    await step('einvoice.unknown-delivery', () => value(`return await window.electronAPI.exportEInvoice({ format: 'xrechnung', document: {}, delivery: 'fax' });`));
    await step('einvoice.missing-document', () => value(`return await window.electronAPI.exportEInvoice({ format: 'xrechnung' });`));
    if (input.einvoiceInvalid) {
      await step('einvoice.invalid-document', () => { queueSave('ungueltig.xml'); return value(`return await window.electronAPI.exportEInvoice(${JSON.stringify({ format: 'xrechnung', document: input.einvoiceInvalid, delivery: 'download' })});`); });
    }

    // ── E-mail draft with PDF (Linux: .eml opened with the default program – stubbed) ─────────────────────────
    await step('email.prepare', async () => {
      const result = await value(`return await window.electronAPI.emailInvoiceWithPdf({ to: 'buchhaltung@example.invalid', subject: 'Rechnung 2026-001', body: 'Guten Tag,\\nanbei die Rechnung.', filename: 'Rechnung 2026-001.pdf' });`);
      const opened = lastCall('shell', 'openPath')?.args?.[0];
      let eml = null;
      if (opened && fs.existsSync(opened)) {
        const text = fs.readFileSync(opened, 'utf8');
        eml = {
          to: text.match(/^To: (.*)$/m)?.[1] ?? null,
          subject: text.match(/^Subject: (.*)$/m)?.[1] ?? null,
          multipart: /Content-Type: multipart\/mixed/i.test(text),
          attachment: text.match(/filename\*?=(?:"([^"]+)"|([^\s;]+))/i)?.slice(1).find(Boolean) ?? null,
          pdfPart: /Content-Type: application\/pdf/i.test(text),
          xUnsent: /^X-Unsent: 1/m.test(text),
        };
      }
      return { result, opened: opened ? path.basename(opened) : null, eml };
    });
    await step('email.header-injection', () => value(`return await window.electronAPI.emailInvoiceWithPdf({ to: 'a@example.invalid\\nBcc: b@example.invalid', subject: 'x', body: 'y', filename: 'x.pdf' });`));

    // ── Mailbox (no account; nothing leaves the machine) ─────────────────────────────────────────────────────
    await step('mail.status', () => call(`return await window.electronAPI.mail?.status?.();`));
  }

  await step('final.flush', () => call(`return await window.electronAPI.store.flush();`));
  facts.finalSha = await dataSha().catch(() => null);
  await step('final.data', () => ({ equalsStart: facts.finalSha === facts.startSha }));
  return { phase: input.phase, steps, facts: { startSha: facts.startSha, finalSha: facts.finalSha, newFile: facts.newFile ?? null }, dialogs: ctx.calls.filter((entry) => entry.api === 'dialog').length };
};
