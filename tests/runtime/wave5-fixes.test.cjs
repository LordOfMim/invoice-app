'use strict';
// Wave-5 audit points ported to main: VAT per rate for new documents only (1), dates of copies and the due date that
// follows the document date (5), cash flow without phantom refunds (6), "Storniert" instead of "Bezahlt" (7) and the
// declaration text as a remembered standard (10). Synthetic data only.
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isValidPersistedData } = require('../../electron/storage-validation.cjs');
const { createLoader } = require('./helpers/load-typescript.cjs');

const root = path.resolve(__dirname, '../..');
const KEY = 'invoice-app:v1';
const REFS = { 'v1.4.0': '8de2ae8e54d19aa220667b26c6b061710695f37d', 'v1.4.1 (main)': '88818edebb89ac2d43c5362dab4ecbc9ba6b08b4' };
const load = createLoader();
const calc = load('src/lib/calc.ts');
const defaults = load('src/lib/defaults.ts');
const documents = load('src/lib/documents.ts');
const date = load('src/lib/date.ts');
const { invoiceStatus } = load('src/components/invoiceStatus.ts');

const line = (id, quantity, unitPrice, taxRate = 0.19) => ({ id, type: 'item', description: id, quantity, unit: 'Stück', unitPrice, taxRate });
const settings = () => ({ ...defaults.createDefaultSettings(), defaultTaxRate: 0.19, defaultPaymentTermDays: 14 });
const plain = (value) => JSON.parse(JSON.stringify(value));

function setup(seed = {}) {
  const store = createLoader()('src/lib/storage/store.ts');
  const values = new Map(); const invalid = [];
  const storage = { values, getItem: (key) => values.get(key) ?? null, setItem(key, value) { if (key === KEY && !isValidPersistedData(JSON.parse(value))) invalid.push(value); values.set(key, value); } };
  values.set(KEY, JSON.stringify({ schemaVersion: 1, settings: {}, invoices: [], ...seed }));
  store.clearDataCache();
  return { store, storage, data: () => store.loadData(storage), invalid };
}

// ─── Older versions, read with git (no git writes) ──────────────────────────────────────────────────────────────────

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-fixes-wave5-'));
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));
function git(args, options = {}) {
  try { return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, ...options }); } catch { return null; }
}
/** storage-validation.cjs of an older release, or null when the history is not available (shallow clone). */
function oldValidation(ref) {
  const source = git(['show', `${ref}:electron/storage-validation.cjs`]);
  if (!source) return null;
  const file = path.join(temp, `storage-validation-${ref.slice(0, 7)}.cjs`);
  fs.writeFileSync(file, source);
  return require(file);
}
/** calc.ts and store.ts of an older release, extracted with `git archive` into a private directory. */
function oldModules(ref) {
  const target = path.join(temp, ref.slice(0, 7));
  const archive = git(['archive', ref, 'src/lib', 'electron']);
  if (!archive) return null;
  fs.mkdirSync(target, { recursive: true });
  execFileSync('tar', ['-x', '-C', target], { input: archive });
  const previous = process.cwd();
  process.chdir(target);
  try { const loadOld = createLoader(); return { calc: loadOld('src/lib/calc.ts'), store: loadOld('src/lib/storage/store.ts') }; } finally { process.chdir(previous); }
}
const main = oldModules(REFS['v1.4.1 (main)']);
const NO_HISTORY = main ? false : 'git history of 88818ed is not available';

// ─── 1. VAT per rate for new documents only ──────────────────────────────────────────────────────────────────────────

function existingDocuments() {
  const synthetic = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/synthetic/dataset.json'), 'utf8'));
  const synthetic140 = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/synthetic/dataset-v1.4.0.json'), 'utf8'));
  const legacy = JSON.parse(fs.readFileSync(path.join(root, 'tests/runtime/fixtures/legacy-ae06259/payload.json'), 'utf8'));
  return [...synthetic.invoices, ...(synthetic.quotes ?? []), ...synthetic140.invoices, ...(synthetic140.quotes ?? []), ...legacy.invoices]
    .map((invoice) => ({ invoice, creditNotes: [...synthetic.creditNotes, ...synthetic140.creditNotes, ...(legacy.creditNotes ?? [])].filter((note) => note.linkedInvoiceId === invoice.id) }));
}

test('stored documents carry no calcVersion and compute exactly as before: the per-line formula, cent for cent', () => {
  const all = existingDocuments();
  assert.ok(all.length >= 80, `expected the synthetic data set and the legacy fixture, got ${all.length}`);
  for (const { invoice } of all) {
    assert.equal('calcVersion' in invoice, false, invoice.id);
    // The formula of every release so far, written out: round each line, add the rounded line taxes.
    const lines = invoice.lineItems.map((item) => { const net = Math.round((item.quantity * item.unitPrice + Number.EPSILON) * 100) / 100; return { net, tax: Math.round((net * (item.taxRate ?? 0) + Number.EPSILON) * 100) / 100 }; });
    const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
    const subtotal = round(lines.reduce((sum, l) => sum + l.net, 0)), taxTotal = round(lines.reduce((sum, l) => sum + l.tax, 0));
    assert.deepStrictEqual(calc.computeInvoiceTotals(invoice), { subtotal, taxTotal, total: round(subtotal + taxTotal) }, invoice.id);
    for (const item of invoice.lineItems) { const { net, tax } = calc.computeLineTotal(item); assert.ok(Object.is(calc.lineDisplayTotal(item, invoice), net + tax)); }
    assert.ok(Object.is(calc.computeTaxGroups(invoice).reduce((sum, group) => sum + group.amount, 0) === 0 ? 0 : round(calc.computeTaxGroups(invoice).reduce((sum, group) => sum + group.amount, 0)), taxTotal === 0 ? 0 : taxTotal), invoice.id);
  }
});

test('stored documents: totals, payable amount and balance are bit-identical to v1.4.1', { skip: NO_HISTORY }, () => {
  for (const { invoice, creditNotes } of existingDocuments()) {
    assert.deepStrictEqual(calc.computeInvoiceTotals(invoice), main.calc.computeInvoiceTotals(invoice), invoice.id);
    assert.deepStrictEqual(calc.computeInvoicePayable(invoice), main.calc.computeInvoicePayable(invoice), invoice.id);
    const { isCredited, isCancelled, ...balance } = calc.computeInvoiceBalance(invoice, creditNotes, '2026-11-30');
    assert.equal(typeof isCredited, 'boolean'); assert.equal(typeof isCancelled, 'boolean');
    assert.deepStrictEqual(balance, main.calc.computeInvoiceBalance(invoice, creditNotes, '2026-11-30'), invoice.id);
  }
});

test('new documents compute the VAT per rate: 3 × 10.01 € at 19 % and mixed rates', () => {
  const invoice = { ...defaults.createInvoiceFromDefaults(settings()), lineItems: [line('a', 1, 10.01), line('b', 1, 10.01), line('c', 1, 10.01)] };
  assert.equal(invoice.calcVersion, 2);
  assert.deepStrictEqual(calc.computeInvoiceTotals(invoice), { subtotal: 30.03, taxTotal: 5.71, total: 35.74 });
  assert.deepStrictEqual(calc.computeInvoiceTotals({ ...invoice, calcVersion: undefined }), { subtotal: 30.03, taxTotal: 5.7, total: 35.73 });
  assert.deepStrictEqual(calc.computeTaxGroups(invoice), [{ rate: 0.19, basis: 30.03, amount: 5.71 }]);
  assert.equal(calc.lineDisplayTotal(invoice.lineItems[0], invoice), 10.01, 'a per-rate document prints net per line');
  const mixed = { ...invoice, lineItems: [line('a', 3, 33.33), line('b', 3, 9.99, 0.07), line('c', 1, 10.01), line('d', 2, 5, 0)] };
  assert.deepStrictEqual(calc.computeTaxGroups(mixed), [{ rate: 0.19, basis: 110, amount: 20.9 }, { rate: 0.07, basis: 29.97, amount: 2.1 }, { rate: 0, basis: 10, amount: 0 }]);
  assert.deepStrictEqual(calc.computeInvoiceTotals(mixed), { subtotal: 149.97, taxTotal: 23, total: 172.97 });
  // A discount line reduces the basis of its rate.
  const discount = { ...invoice, lineItems: [line('a', 2, 100), line('n', 1, -50)] };
  assert.deepStrictEqual(calc.computeInvoiceTotals(discount), { subtotal: 150, taxTotal: 28.5, total: 178.5 });
});

test('a cancellation equals the invoice amount, and a final invoice deducts its advances, for both methods', () => {
  for (const calcVersion of [undefined, 2]) {
    const invoice = { ...defaults.createInvoiceFromDefaults(settings()), calcVersion, invoiceNumber: 'RE-1', lineItems: [line('a', 1, 10.01), line('b', 1, 10.01), line('c', 1, 10.01)] };
    const storno = defaults.createCreditNoteFromInvoice(invoice, 'storno');
    assert.equal(storno.amount, calc.computeInvoiceTotals(invoice).total);
    const balance = calc.computeInvoiceBalance(invoice, [storno], '2026-11-30');
    assert.deepEqual([balance.remainingAmount, balance.isCredited, balance.isCancelled], [0, true, true]);
    const final = { ...invoice, invoiceKind: 'final', advanceDeductions: [{ id: 'd', invoiceNumber: 'AB-1', invoiceDate: '2026-09-01', net: 10, tax: 1.9 }] };
    const payable = calc.computeInvoicePayable(final);
    assert.equal(payable.payable, Math.round((payable.total - 11.9) * 100) / 100);
    assert.equal(defaults.createCreditNoteFromInvoice(final, 'storno').amount, payable.payable);
  }
});

test('only new documents get calcVersion 2; copies, conversions and schedule runs are new documents', () => {
  const legacy = plain({ ...defaults.createInvoiceFromDefaults(settings()), calcVersion: undefined, id: 'old', invoiceNumber: 'RE-OLD', lineItems: [line('a', 1, 10.01)] });
  assert.equal(defaults.duplicateInvoice(legacy).calcVersion, 2);
  assert.equal(documents.createQuoteFromDefaults(settings()).calcVersion, 2);
  assert.equal(documents.invoiceFromQuote({ ...legacy, documentKind: 'quote', quoteStatus: 'accepted' }, settings(), '2026-11-30').calcVersion, 2);
  assert.equal('calcVersion' in legacy, false, 'the original is not touched');
  const env = setup({ invoices: [legacy], quotes: [{ ...legacy, id: 'q-old', documentKind: 'quote', quoteStatus: 'open' }], recurringInvoices: [{ id: 'rec-1', name: 'Wartung', frequency: 'monthly', nextRunDate: '2026-11-30', active: true, autoGenerate: true, sender: { name: 'A', address: '', contact: '' }, recipient: { name: 'B', address: '', contact: '' }, lineItems: [line('r', 1, 10)], footerText: '', currency: 'EUR' }] });
  assert.equal('calcVersion' in env.data().invoices[0], false, 'loading does not add it');
  env.store.updateInvoice(env.storage, 'old', (prev) => ({ ...prev, notesText: 'bearbeitet' }));
  assert.equal('calcVersion' in env.store.getInvoice(env.storage, 'old'), false, 'editing does not add it');
  assert.equal(env.store.createInvoice(env.storage).calcVersion, 2);
  assert.equal(env.store.duplicateInvoiceById(env.storage, 'old').calcVersion, 2);
  assert.equal(env.store.duplicateQuoteById(env.storage, 'q-old').calcVersion, 2);
  assert.equal(env.store.convertQuoteToInvoice(env.storage, 'q-old').calcVersion, 2);
  assert.equal(env.store.generateInvoiceFromRecurring(env.storage, 'rec-1').calcVersion, 2);
  assert.equal(env.store.createQuote(env.storage).calcVersion, 2);
  assert.deepEqual(env.invalid, [], 'every snapshot passes the current validation');
  // A legacy schedule's draft and a default invoice template (settings.defaultInvoiceId) also start new.
  const withTemplate = setup({ settings: { defaultInvoiceId: 'old' }, invoices: [legacy] });
  assert.equal(withTemplate.store.createInvoice(withTemplate.storage).calcVersion, 2);
});

test('v1.4.0 and v1.4.1 validation accept documents with calcVersion', () => {
  const data = plain({ schemaVersion: 1, settings: settings(), invoices: [{ ...defaults.createInvoiceFromDefaults(settings()), id: 'n', lineItems: [line('a', 1, 10.01)] }], quotes: [{ ...documents.createQuoteFromDefaults(settings()), id: 'q' }] });
  assert.equal(data.invoices[0].calcVersion, 2);
  assert.equal(isValidPersistedData(data), true);
  for (const bad of ['2', 0, -1, 1.5, null, Number.NaN]) assert.equal(isValidPersistedData({ ...data, invoices: [{ ...data.invoices[0], calcVersion: bad }] }), false, String(bad));
  assert.equal(isValidPersistedData({ ...data, invoices: [{ ...data.invoices[0], calcVersion: 3 }] }), true, 'a later method stays readable');
  let checked = 0;
  for (const [label, ref] of Object.entries(REFS)) {
    const old = oldValidation(ref);
    if (!old) continue;
    assert.equal(old.isValidPersistedData(data), true, `${label} accepts calcVersion`);
    checked++;
  }
  if (git(['cat-file', '-e', `${REFS['v1.4.0']}^{commit}`])) assert.equal(checked, 2);
});

test('round trip with v1.4.1: the field survives, and v1.4.1 computes such a document per line (downgrade)', { skip: NO_HISTORY }, () => {
  const invoice = { ...defaults.createInvoiceFromDefaults(settings()), id: 'n', invoiceNumber: 'RE-NEU', lineItems: [line('a', 1, 10.01), line('b', 1, 10.01), line('c', 1, 10.01)] };
  const json = JSON.stringify(plain({ schemaVersion: 1, settings: settings(), invoices: [invoice] }));
  const parsed = main.store.parsePersistedData(json);
  assert.ok(parsed, 'v1.4.1 opens the data');
  assert.equal(parsed.invoices[0].calcVersion, 2, 'v1.4.1 keeps the unknown field');
  // v1.4.1 writes its own canonical form (empty lists, line fields); saving and reopening there keeps the field.
  assert.equal(JSON.stringify(main.store.parsePersistedData(JSON.stringify(parsed))), JSON.stringify(parsed));
  assert.equal(isValidPersistedData(parsed), true, 'and this version opens what v1.4.1 wrote');
  // Documented downgrade behaviour: 1.4.x ignores the field and shows the per-line amount, here 1 ct less.
  assert.equal(main.calc.computeInvoiceTotals(parsed.invoices[0]).total, 35.73);
  assert.equal(calc.computeInvoiceTotals(parsed.invoices[0]).total, 35.74);
  // Back in this version the document computes per rate again.
  const current = setup(JSON.parse(json));
  assert.equal(calc.computeInvoiceTotals(current.data().invoices[0]).total, 35.74);
});

// ─── 5. Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('moving the document date moves the due date by the same days, unless there is nothing sensible to keep', () => {
  assert.equal(date.shiftDueDate('2026-11-01', '2026-11-06', '2026-11-15'), '2026-11-20');
  assert.equal(date.shiftDueDate('2026-11-20', '2026-11-01', '2026-12-04'), '2026-11-15');
  assert.equal(date.shiftDueDate('2026-01-31', '2026-02-28', '2026-03-02'), '2026-03-30');
  assert.equal(date.shiftDueDate('2026-03-20', '2026-03-31', '2026-03-27'), '2026-04-07', 'across the clock change');
  assert.equal(date.shiftDueDate('2026-11-01', '2026-11-06', '2026-11-01'), '2026-11-06', 'due at once stays due at once');
  assert.equal(date.shiftDueDate('2026-11-10', '2026-11-12', '2026-11-01'), '2026-11-01', 'a due date before the old date stays');
  assert.equal(date.shiftDueDate('2026-11-01', '2026-11-06', ''), '');
  assert.equal(date.shiftDueDate('2026-11-01', '2026-02-30', '2026-11-15'), '2026-11-15');
  assert.equal(date.shiftDueDate('', '2026-11-06', '2026-11-15'), '2026-11-15');
});

test('a copied invoice is dated today with the usual payment term; a copied quote is valid for the usual period', () => {
  const old = { id: 'old', invoiceNumber: 'RE-2026-003', invoiceDate: '2026-03-01', dueDate: '2026-03-15', lineItems: [line('a', 1, 100)] };
  const env = setup({ settings: { defaultPaymentTermDays: 21 }, invoices: [old], quotes: [{ ...old, id: 'q', invoiceNumber: '', documentKind: 'quote', quoteStatus: 'declined' }] });
  const today = date.todayLocalISO();
  const copy = env.store.duplicateInvoiceById(env.storage, 'old');
  assert.deepEqual([copy.invoiceDate, copy.dueDate], [today, date.addDays(today, 21)]);
  const quote = env.store.duplicateQuoteById(env.storage, 'q');
  assert.deepEqual([quote.invoiceDate, quote.dueDate, quote.quoteStatus], [today, date.addDays(today, documents.QUOTE_VALIDITY_DAYS), 'open']);
  const original = env.store.getInvoice(env.storage, 'old');
  assert.deepEqual([original.invoiceDate, original.dueDate], ['2026-03-01', '2026-03-15'], 'the original keeps its dates');
  // The pure copy keeps the source dates; the store sets the frame (as createInvoice does).
  assert.equal(defaults.duplicateInvoice({ ...defaults.createInvoiceFromDefaults(settings()), invoiceDate: '2026-03-01' }).invoiceDate, '2026-03-01');
  assert.deepEqual(env.invalid, []);
});

// ─── 6. Cash flow on the dashboard ───────────────────────────────────────────────────────────────────────────────────

const issued = (id, extra = {}) => ({ id, invoiceNumber: `RE-${id}`, invoiceDate: '2026-09-01', dueDate: '2026-09-15', lineItems: [line(`${id}-l`, 1, 1000, 0)], ...extra });
const revenue = (stats, month) => stats.revenueByMonth.find((entry) => entry.month === month)?.revenue ?? 0;

test('cancelling an unpaid invoice refunds nothing; after payment the refund is booked at the credit note date', () => {
  const env = setup({
    invoices: [
      issued('unpaid', { creditNoteIds: ['c1'] }),
      issued('paid', { payments: [{ id: 'p1', amount: 1000, date: '2026-09-10' }], creditNoteIds: ['c2'] }),
      issued('partial', { payments: [{ id: 'p2', amount: 400, date: '2026-09-12' }], creditNoteIds: ['c3', 'c4'] }),
    ],
    creditNotes: [
      { id: 'c1', type: 'storno', linkedInvoiceId: 'unpaid', amount: 1000, creditNoteDate: '2026-10-05' },
      { id: 'c2', type: 'storno', linkedInvoiceId: 'paid', amount: 1000, creditNoteDate: '2026-10-06' },
      // 400 received; a 300 credit leaves 700 to pay, so nothing goes back. A further 500 leaves 200: 200 go back.
      { id: 'c3', type: 'gutschrift', linkedInvoiceId: 'partial', amount: 300, creditNoteDate: '2026-10-07' },
      { id: 'c4', type: 'gutschrift', linkedInvoiceId: 'partial', amount: 500, creditNoteDate: '2026-11-02' },
    ],
  });
  const stats = env.store.getDashboardStats(env.storage);
  assert.equal(revenue(stats, '2026-09'), 1400);
  assert.equal(revenue(stats, '2026-10'), -1000, 'only the refund of the paid invoice');
  assert.equal(revenue(stats, '2026-11'), -200);
  assert.equal(calc.computeRefundedAmount(1000, 1000, 0), 0);
  assert.equal(calc.computeRefundedAmount(1000, 1000, 1000), 1000);
  assert.equal(calc.computeRefundedAmount(1000, 300, 400), 0);
  assert.equal(calc.computeRefundedAmount(1000, 800, 400), 200);
});

// ─── 7. Status of a cancelled invoice ────────────────────────────────────────────────────────────────────────────────

test('a cancelled unpaid invoice is "Storniert" (or "Gutgeschrieben"), never "Bezahlt"; paid and credited stays "Bezahlt"', () => {
  const invoice = { ...defaults.createInvoiceFromDefaults(settings()), calcVersion: undefined, invoiceNumber: 'RE-7', invoiceDate: '2026-09-01', dueDate: '2026-09-15', lineItems: [line('a', 1, 100)] };
  const storno = { id: 's', type: 'storno', linkedInvoiceId: invoice.id, amount: 119 };
  const credit = { id: 'g', type: 'gutschrift', linkedInvoiceId: invoice.id, amount: 119 };
  const status = (inv, notes) => invoiceStatus(inv, calc.computeInvoiceBalance(inv, notes, '2026-11-30'), 'de');
  assert.deepEqual(status(invoice, [storno]), { key: 'cancelled', tone: 'muted', label: 'Storniert' });
  assert.deepEqual(status(invoice, [credit]), { key: 'cancelled', tone: 'muted', label: 'Gutgeschrieben' });
  assert.equal(invoiceStatus(invoice, calc.computeInvoiceBalance(invoice, [storno], '2026-11-30'), 'en').label, 'Cancelled');
  assert.equal(status({ ...invoice, payments: [{ id: 'p', amount: 119, date: '2026-09-10' }] }, [storno]).key, 'paid');
  assert.equal(status({ ...invoice, paid: true }, [storno]).key, 'paid');
  assert.equal(status(invoice, [{ ...credit, amount: 50 }]).key, 'overdue', 'a partial credit leaves the rest open');
  assert.equal(status({ ...invoice, invoiceNumber: '' }, [storno]).key, 'draft');
  assert.equal(status(invoice, []).key, 'overdue');

  const env = setup({ invoices: [{ ...invoice, id: 'x', creditNoteIds: ['s'] }, { ...invoice, id: 'y', payments: [{ id: 'p', amount: 119, date: '2026-09-10' }] }], creditNotes: [{ ...storno, linkedInvoiceId: 'x' }] });
  const counts = env.store.getDashboardStats(env.storage).statusCounts;
  assert.deepEqual(counts, { paid: 1, partial: 0, overdue: 0, unpaid: 0, cancelled: 1 });
});

// ─── 10. Declaration text as standard ────────────────────────────────────────────────────────────────────────────────

test('a remembered declaration text starts new declarations; saving keeps keys of other versions', () => {
  const store = createLoader();
  const declarationDefaults = store('src/lib/declarationDefaults.ts');
  const values = new Map();
  const adapter = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const base = { senderAddress: 'Muster Bau · Weg 1', recipientName: 'Kunde', recipientAddress: 'Ring 2', kommission: '', signatureName: 'M. Muster', signatureImage: null };
  assert.equal(documents.createDeclaration(base, '2026-11-30').bodyText, documents.DECLARATION_BODY_TEXT);
  assert.equal(documents.createDeclaration({ ...base, bodyText: '   ' }, '2026-11-30').bodyText, documents.DECLARATION_BODY_TEXT);
  assert.equal(documents.createDeclaration({ ...base, bodyText: 'Eigener Text.' }, '2026-11-30').bodyText, 'Eigener Text.');

  // A value written by another version, with keys this version does not know.
  values.set(declarationDefaults.DECLARATION_DEFAULTS_KEY, JSON.stringify({ ...base, ueberschrift: 'Erklärung', gruss: 'Mit freundlichen Grüßen', signatureFile: { id: 'a'.repeat(64), type: 'image/png', size: 3 } }));
  declarationDefaults.saveDeclarationDefaults(adapter, { ...declarationDefaults.loadDeclarationDefaults(adapter, null), recipientName: 'Neuer Kunde', bodyText: 'Eigener Text.' });
  let stored = JSON.parse(values.get(declarationDefaults.DECLARATION_DEFAULTS_KEY));
  assert.deepEqual([stored.ueberschrift, stored.gruss, stored.recipientName, stored.bodyText, stored.signatureFile.id], ['Erklärung', 'Mit freundlichen Grüßen', 'Neuer Kunde', 'Eigener Text.', 'a'.repeat(64)]);
  assert.equal(declarationDefaults.loadDeclarationDefaults(adapter, null).bodyText, 'Eigener Text.');
  assert.equal(documents.createDeclaration(declarationDefaults.loadDeclarationDefaults(adapter, null)).bodyText, 'Eigener Text.');

  // Saving without the text (today's "Als Standard speichern") keeps the remembered text.
  const { bodyText: _ignored, ...withoutText } = declarationDefaults.loadDeclarationDefaults(adapter, null);
  declarationDefaults.saveDeclarationDefaults(adapter, withoutText);
  assert.equal(JSON.parse(values.get(declarationDefaults.DECLARATION_DEFAULTS_KEY)).bodyText, 'Eigener Text.');
  // Removing the signature removes the file reference (a key set to undefined).
  declarationDefaults.saveDeclarationDefaults(adapter, { ...declarationDefaults.loadDeclarationDefaults(adapter, null), signatureImage: null, signatureFile: undefined });
  stored = JSON.parse(values.get(declarationDefaults.DECLARATION_DEFAULTS_KEY));
  assert.equal('signatureFile' in stored, false);
  assert.equal(stored.ueberschrift, 'Erklärung');
  // An empty text or the standard text is not remembered.
  for (const text of ['', '  ', documents.DECLARATION_BODY_TEXT]) {
    declarationDefaults.saveDeclarationDefaults(adapter, { ...declarationDefaults.loadDeclarationDefaults(adapter, null), bodyText: text });
    assert.equal('bodyText' in JSON.parse(values.get(declarationDefaults.DECLARATION_DEFAULTS_KEY)), false, JSON.stringify(text));
  }
  // An unreadable old value does not stop saving.
  values.set(declarationDefaults.DECLARATION_DEFAULTS_KEY, '{kaputt');
  declarationDefaults.saveDeclarationDefaults(adapter, base);
  assert.deepEqual(JSON.parse(values.get(declarationDefaults.DECLARATION_DEFAULTS_KEY)), base);
});
