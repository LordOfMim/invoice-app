'use strict';
// 1.5.1, audit H-1 to H-5 and N1: taking a customer into a document the same way everywhere (picker, customer page,
// quote → invoice, duplicate, recurring run, existing draft). Replacing a recipient keeps nothing of the previous one;
// the same recipient is completed without overwriting what was edited; values of a former customer kept as a copy
// block the export until the user decides; the new profile fields reach the e-invoice (LineTwo, BT-13, BT-49).
process.env.TZ = 'Europe/Berlin';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { isValidPersistedData } = require('../../electron/storage-validation.cjs');
const { buildCii } = require('../../electron/einvoice-xml.cjs');
const { assertDocument } = require('../../electron/einvoice.cjs');

const load = createLoader();
const recipient = load('src/lib/recipient.ts');
const { prepareEInvoice } = load('src/lib/einvoice/index.ts');
const readiness = load('src/lib/einvoice/readiness.ts');
const { effectiveParty } = load('src/lib/einvoice/derived.ts');

const NOW = '2026-12-06T10:00:00.000Z';
const line = (id, unitPrice = 100, taxRate = 0.19) => ({ id, type: 'item', description: `Leistung ${id}`, quantity: 1, unitPrice, taxRate, unit: 'Stück' });
function invoice(extra = {}) {
  return {
    id: 'i', invoiceNumber: '', invoiceDate: '2026-12-05', dueDate: '2026-12-19', currency: 'EUR',
    sender: { name: 'Muster Haustechnik GmbH', address: 'Musterstraße 12\n12345 Musterstadt', contact: 'rechnung@muster-haustechnik.example' },
    recipient: { name: '', address: '', contact: '' },
    lineItems: [line('a'), line('b', 50)],
    payments: [], attachments: [], tagIds: [], creditNoteIds: [],
    texts: { documentTitle: 'Rechnung' }, layout: { showLogo: false },
    einvoice: { seller: { taxId: '12/345/67890', vatId: 'DE123456789' }, paymentMeansCode: '58', iban: 'DE02120300000000202051', serviceDate: '2026-12-02' },
    ...extra,
  };
}
const bezirksamt = {
  id: 'b', name: 'Bezirksamt Musterstadt', salutation: 'Sehr geehrte Damen und Herren', address: 'Rathausplatz 1\n12345 Musterstadt',
  contact: 'Sachgebiet Haustechnik\ne-rechnung@bezirksamt.example', email: 'e-rechnung@bezirksamt.example', buyerReference: '04011000-1234512345-06',
  taxId: 'DE111222333', einvoiceAddress: '04011000-1234512345-06', einvoiceAddressScheme: '0204', preferredOutput: 'xrechnung', paymentTermDays: 30,
};
const schaefer = {
  id: 's', name: 'Schäfer Bau GmbH', salutation: 'Sehr geehrter Herr Schäfer', address: 'Baustraße 7\n12347 Musterstadt',
  contact: 'Herr Schäfer\nbauleitung@schaefer-bau.example', email: 'bauleitung@schaefer-bau.example', taxId: 'DE276543219', reverseCharge: true,
};
const kiessling = { id: 'k', name: 'Hausverwaltung Kießling', address: 'Kaiserdamm 88\n12355 Musterstadt', contact: 'verwaltung@kiessling.example', email: 'verwaltung@kiessling.example' };
const options = { draft: true, now: NOW, defaultTaxRate: 0.19, products: [], settings: { defaultPaymentTermDays: 14 } };
const take = (document, customer) => recipient.takeOverCustomer(document, customer, options);

// ── Replacing a recipient (H-1) ──────────────────────────────────────────────────────────────────────────────────

test('another customer replaces the recipient completely: no BT-10, BT-49, VAT ID, salutation or order number of the previous one', () => {
  const first = take(invoice(), bezirksamt).document;
  const ordered = { ...first, einvoice: { ...first.einvoice, orderReference: 'B-4711', output: 'xrechnung' } };
  assert.equal(ordered.einvoice.buyerReference, '04011000-1234512345-06');
  assert.equal(ordered.einvoice.buyer.electronicAddress, '04011000-1234512345-06');
  assert.equal(ordered.einvoice.buyer.electronicAddressScheme, '0204');
  assert.equal(ordered.dueDate, '2027-01-04', 'the profile\'s 30 days');

  const { document: next, notices } = take(ordered, kiessling);
  assert.equal(next.customerId, 'k');
  assert.equal(next.recipient.name, kiessling.name);
  assert.equal(next.recipient.salutation, undefined);
  assert.equal(next.einvoice.buyerReference, undefined);
  assert.equal(next.einvoice.orderReference, undefined);
  assert.equal(next.einvoice.output, undefined, 'the chosen output belonged to the previous recipient');
  assert.equal(next.einvoice.buyer, undefined, 'no VAT ID, e-mail or e-invoice address of the Bezirksamt');
  assert.equal(next.einvoice.iban, 'DE02120300000000202051', 'own bank details stay');
  assert.equal(next.dueDate, '2026-12-19', 'the previous profile\'s payment term goes, the default applies');
  const text = recipient.noticeText(notices, next);
  assert.match(text[0], /Empfänger ersetzt\. Nicht übernommen von Bezirksamt Musterstadt: .*Leitweg-ID \/ Käuferreferenz 04011000-1234512345-06.*Bestellnummer B-4711/);
  assert.ok(text.some((entry) => /gewählte Ausgabe \(XRechnung\)/.test(entry)));
  const party = effectiveParty(next, 'buyer').party;
  assert.equal(party.electronicAddress, 'verwaltung@kiessling.example', 'BT-49 follows the new contact lines');
  assert.equal(party.street, 'Kaiserdamm 88');
});

test('§ 13b follows the new profile on replace, with the previous tax rates restored and a notice', () => {
  const rc = take(invoice(), schaefer);
  assert.equal(rc.document.reverseCharge, true);
  assert.equal(rc.document.lineItems[0].taxRate, 0);
  assert.equal(rc.document.einvoice.buyer.vatId, 'DE276543219');
  assert.ok(recipient.noticeText(rc.notices, rc.document).some((entry) => /ohne Umsatzsteuer \(§ 13b UStG\)/.test(entry)));

  const { document: next, notices } = take(rc.document, kiessling);
  assert.ok(!next.reverseCharge);
  assert.equal(next.lineItems[0].taxRate, 0.19, 'rates from before the switch');
  assert.equal(next.einvoice.buyer, undefined, 'no VAT ID of Schäfer');
  assert.equal(next.recipient.salutation, undefined);
  assert.ok(recipient.noticeText(notices, next).some((entry) => /§ 13b UStG ist ausgeschaltet/.test(entry)));
});

test('„Anderen Empfänger eingeben“ clears everything of the customer; „Angaben behalten“ keeps a marked copy', () => {
  const rc = take(invoice(), schaefer).document;
  const cleared = recipient.clearRecipient(rc, options);
  assert.equal(cleared.document.customerId, undefined);
  assert.equal(cleared.document.recipientSource, undefined);
  assert.deepEqual(cleared.document.recipient, { salutation: undefined, name: '', address: '', contact: '' });
  assert.ok(!cleared.document.reverseCharge);
  assert.equal(cleared.document.einvoice.buyer, undefined);
  assert.equal(recipient.foreignValues(cleared.document), null);

  const kept = recipient.unlinkKeepingCopy(rc);
  assert.equal(kept.customerId, undefined);
  assert.equal(kept.recipient.name, schaefer.name, 'a copy, unchanged');
  assert.equal(recipient.foreignValues(kept), null, 'same name: still the same recipient, nothing to decide');
});

test('kept values of the previous customer under a new name block the export until removed or confirmed (A6b)', () => {
  const rc = take(invoice(), schaefer).document;
  const renamed = { ...recipient.unlinkKeepingCopy(rc), recipient: { ...rc.recipient, name: 'Familie Beispiel', address: 'Gartenweg 3\n12345 Musterstadt', contact: '' } };
  const foreign = recipient.foreignValues(renamed);
  assert.equal(foreign.from, 'Schäfer Bau GmbH');
  assert.deepEqual(foreign.values.map((entry) => entry.key), ['salutation', 'vatId', 'reverseCharge']);
  for (const format of ['zugferd', 'xrechnung', 'pdf']) {
    const result = readiness.readinessFor(renamed, format);
    const item = result.open.find((entry) => entry.field === 'customer');
    assert.ok(item, `${format}: blocking item`);
    assert.equal(item.area, 'recipient');
    assert.match(item.message, /noch von Schäfer Bau GmbH/);
  }
  const dropped = recipient.dropForeignValues(renamed, options);
  assert.equal(dropped.recipient.salutation, undefined);
  assert.equal(dropped.einvoice.buyer, undefined);
  assert.ok(!dropped.reverseCharge);
  assert.equal(dropped.lineItems[0].taxRate, 0.19);
  assert.equal(readiness.readinessFor(dropped, 'zugferd').open.some((entry) => entry.field === 'customer'), false);
  const accepted = recipient.acceptForeignValues(renamed);
  assert.equal(accepted.reverseCharge, true, 'a conscious decision keeps § 13b');
  assert.equal(accepted.einvoice.buyer.vatId, 'DE276543219');
  assert.equal(readiness.readinessFor(accepted, 'zugferd').open.some((entry) => entry.field === 'customer'), false);
});

test('another name typed over a still linked customer asks the same question; removing also unlinks (A6 without the picker)', () => {
  const linked = take(invoice(), bezirksamt).document;
  assert.equal(recipient.foreignValues(linked), null, 'the name taken from the profile: nothing to decide');
  assert.equal(recipient.foreignValues({ ...linked, recipient: { ...linked.recipient, name: ' bezirksamt musterstadt ' } }), null, 'same name in other case');
  const typed = { ...linked, recipient: { ...linked.recipient, name: 'Muster Handel GmbH', address: 'Hafenstraße 3\n20457 Hamburg', contact: 'petra.muster@muster-handel.example' } };
  const foreign = recipient.foreignValues(typed);
  assert.equal(foreign.from, 'Bezirksamt Musterstadt');
  assert.deepEqual(foreign.values.map((entry) => entry.key), ['salutation', 'electronicAddress', 'vatId', 'buyerReference']);
  for (const format of ['xrechnung', 'zugferd', 'pdf']) {
    assert.ok(readiness.readinessFor(typed, format).open.some((entry) => entry.field === 'customer'), `${format}: blocking item`);
  }

  const dropped = recipient.dropForeignValues(typed, options);
  assert.equal(dropped.customerId, undefined, 'unlinked: the document names someone else');
  assert.equal(dropped.recipientSource, undefined);
  assert.equal(dropped.einvoice.buyerReference, undefined, 'no BT-10 of the Bezirksamt');
  assert.equal(dropped.einvoice.buyer?.electronicAddress, undefined, 'no BT-49 of the Bezirksamt');
  assert.equal(dropped.einvoice.buyer?.vatId, undefined);
  assert.equal(dropped.recipient.salutation, undefined);
  assert.equal(dropped.recipient.name, 'Muster Handel GmbH', 'what was typed stays');
  const party = effectiveParty(dropped, 'buyer').party;
  assert.equal(party.electronicAddress, 'petra.muster@muster-handel.example');
  assert.equal(party.electronicAddressScheme, 'EM');
  assert.equal(readiness.readinessFor(dropped, 'zugferd').open.some((entry) => entry.field === 'customer'), false);

  // A department of the same customer: kept consciously, still linked, and not asked again.
  const department = { ...linked, recipient: { ...linked.recipient, name: 'Bezirksamt Musterstadt – Tiefbau' } };
  const accepted = recipient.acceptForeignValues(department);
  assert.equal(accepted.customerId, 'b');
  assert.equal(accepted.einvoice.buyerReference, '04011000-1234512345-06');
  assert.equal(recipient.foreignValues(accepted), null);
  assert.equal(readiness.readinessFor(accepted, 'xrechnung').open.some((entry) => entry.field === 'customer'), false);
  assert.ok(isValidPersistedData({ schemaVersion: 1, settings: {}, invoices: [{ ...accepted, ...stamp }] }), 'the remembered name is a string value of the existing record');
  // The name still differs from the profile and is offered as before, not as an update back to the profile's name.
  const name = recipient.profileComparison(accepted, bezirksamt).find((entry) => entry.key === 'name');
  assert.equal(name?.kind, 'conflict');
  // Another name later asks again.
  assert.ok(recipient.foreignValues({ ...accepted, recipient: { ...accepted.recipient, name: 'Muster Handel GmbH' } }));
});

// ── The same recipient is completed, never overwritten (H-2, H-3) ────────────────────────────────────────────────

test('the same customer again fills gaps only; edited values are offered as conflicts, unchanged ones as updates', () => {
  const taken = take(invoice(), bezirksamt).document;
  const edited = { ...taken, recipient: { ...taken.recipient, address: 'Rathausplatz 1\nZimmer 12\n12345 Musterstadt' }, einvoice: { ...taken.einvoice, buyerReference: undefined } };
  const moved = { ...bezirksamt, address: 'Rathausplatz 2\n12345 Musterstadt', buyerReference: '04011000-9999999999-42', taxId: 'DE111222334' };
  const comparison = recipient.profileComparison(edited, moved);
  const kinds = Object.fromEntries(comparison.map((entry) => [entry.key, entry.kind]));
  assert.equal(kinds.address, 'conflict', 'edited here');
  assert.equal(kinds.buyerReference, 'fill', 'empty here');
  assert.equal(kinds.vatId, 'update', 'unchanged since the takeover, changed in the profile');

  const { document: again, notices } = take(edited, moved);
  assert.equal(again.recipient.address, 'Rathausplatz 1\nZimmer 12\n12345 Musterstadt', 'never overwritten');
  assert.equal(again.einvoice.buyerReference, '04011000-9999999999-42', 'the gap is filled');
  assert.equal(again.einvoice.buyer.vatId, 'DE111222333', 'an update is only offered');
  assert.deepEqual(recipient.noticeText(notices, again), ['Aus dem Kundenprofil ergänzt: Leitweg-ID / Käuferreferenz.']);

  const applied = recipient.applyProfileFields(again, moved, ['vatId', 'address'], options);
  assert.equal(applied.einvoice.buyer.vatId, 'DE111222334');
  assert.equal(applied.recipient.address, moved.address);
  assert.deepEqual(recipient.profileComparison(applied, moved), []);
});

test('a hand-typed recipient of the same name is linked and completed; § 13b of the profile is switched on with a notice', () => {
  const typed = invoice({ recipient: { name: 'schäfer bau gmbh', address: 'Baustraße 7\n12347 Musterstadt', contact: '' } });
  const { document, notices } = take(typed, schaefer);
  assert.equal(document.customerId, 's');
  assert.equal(document.recipient.name, 'schäfer bau gmbh', 'the typed name stays');
  assert.equal(document.recipient.contact, schaefer.contact, 'the empty contact is filled');
  assert.equal(document.reverseCharge, true);
  assert.ok(recipient.noticeText(notices, document).some((entry) => /§ 13b/.test(entry)));
});

test('quotes take no e-invoice values and no payment term', () => {
  const quote = invoice({ documentKind: 'quote', dueDate: '2027-01-04' });
  const { document } = take(quote, bezirksamt);
  assert.equal(document.einvoice.buyerReference, undefined);
  assert.equal(document.einvoice.buyer, undefined);
  assert.equal(document.dueDate, '2027-01-04', 'the validity date stays');
  assert.equal(document.recipient.salutation, bezirksamt.salutation);
  assert.deepEqual(recipient.profileComparison(document, bezirksamt), []);
});

test('the preferred output of the profile comes first in the suggestion', () => {
  assert.equal(readiness.suggestedFormat({ einvoice: {} }, { preferredOutput: 'pdf', buyerReference: '04011000-1234512345-06' }), 'pdf');
  assert.equal(readiness.suggestedFormat({ einvoice: {} }, { buyerReference: '04011000-1234512345-06' }), 'xrechnung');
});

// ── Store paths: duplicate, quote → invoice, recurring run, customer page (H-2, H-4) ─────────────────────────────

function setup(seed) {
  const fresh = createLoader();
  const store = fresh.load ? fresh.load('src/lib/storage/store.ts') : fresh('src/lib/storage/store.ts');
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  values.set('invoice-app:v1', JSON.stringify({ schemaVersion: 1, settings: { defaultPaymentTermDays: 14, defaultTaxRate: 0.19 }, invoices: [], ...seed }));
  return { store, storage, data: () => store.loadData(storage), valid: () => isValidPersistedData(JSON.parse(values.get('invoice-app:v1'))) };
}
const stamp = { createdAt: NOW, updatedAt: NOW };
const customers = [
  { ...bezirksamt, ...stamp, address: 'Rathausplatz 2\n12345 Musterstadt', email: 'rechnungseingang@bezirksamt.example', contact: 'Sachgebiet Haustechnik\nrechnungseingang@bezirksamt.example', buyerReference: '04011000-9999999999-42', einvoiceAddress: '04011000-9999999999-42' },
  { id: 'g', name: 'Wohnungsgenossenschaft Grüne Höfe eG', address: 'Genossenschaftsring 1–5\nHaus C, 3. Obergeschoss\n12349 Musterstadt', contact: 'rechnung@gruene-hoefe.example', email: 'rechnung@gruene-hoefe.example', taxId: 'DE298765431', buyerReference: 'GH-BESTELL-4711', ...stamp },
];

test('duplicate: values unchanged since the takeover follow the profile, the order number stays with the original', () => {
  const original = take(invoice({ id: 'orig', invoiceNumber: '2026-028', ...stamp }), bezirksamt).document;
  original.einvoice.orderReference = 'B-1';
  const env = setup({ customers, invoices: [original] });
  const copy = env.store.duplicateInvoiceById(env.storage, 'orig');
  assert.equal(copy.recipient.address, 'Rathausplatz 2\n12345 Musterstadt');
  assert.equal(copy.einvoice.buyerReference, '04011000-9999999999-42', 'audit E: no old Leitweg-ID');
  assert.equal(copy.einvoice.buyer.electronicAddress, '04011000-9999999999-42');
  assert.equal(copy.einvoice.orderReference, undefined);
  assert.equal(effectiveParty(copy, 'buyer').party.email, 'rechnungseingang@bezirksamt.example');
  assert.equal(env.valid(), true);
});

test('duplicate of an invoice edited by hand keeps the edit and offers the profile value', () => {
  const original = take(invoice({ id: 'orig', invoiceNumber: '2026-028', ...stamp }), bezirksamt).document;
  original.einvoice.buyerReference = '04011000-1111111111-11';
  const env = setup({ customers, invoices: [original] });
  const copy = env.store.duplicateInvoiceById(env.storage, 'orig');
  assert.equal(copy.einvoice.buyerReference, '04011000-1111111111-11');
  const offered = recipient.profileComparison(copy, customers[0]).find((entry) => entry.key === 'buyerReference');
  assert.equal(offered.kind, 'conflict');
});

test('quote → invoice completes the invoice details from the profile (audit D, H1: VAT ID, Leitweg-ID, three-line address)', () => {
  const quote = { ...invoice({ id: 'q', documentKind: 'quote', quoteStatus: 'open', invoiceNumber: 'A-2026-004', ...stamp }), customerId: 'g', einvoice: undefined,
    recipient: { name: customers[1].name, address: customers[1].address, contact: customers[1].contact } };
  const env = setup({ customers, quotes: [quote] });
  const created = env.store.convertQuoteToInvoice(env.storage, 'q');
  assert.equal(created.einvoice.buyerReference, 'GH-BESTELL-4711');
  assert.equal(created.einvoice.buyer.vatId, 'DE298765431');
  const party = effectiveParty(created, 'buyer').party;
  assert.equal(party.street, 'Genossenschaftsring 1–5');
  assert.equal(party.addressLine2, 'Haus C, 3. Obergeschoss');
  assert.equal(env.valid(), true);
});

test('a recurring run takes the customer exactly like the editor (profile term, BT-49, § 13b) and stays valid', () => {
  const series = { id: 'rec', name: 'Wartung', frequency: 'monthly', nextRunDate: '2026-12-01', active: true, autoGenerate: false, reminderDays: 7,
    sender: { name: 'Muster', address: 'Musterstraße 12\n12345 Musterstadt', contact: '' }, recipient: { name: 'Alter Name', address: 'Alte Straße 1', contact: '' },
    customerId: 'b', lineItems: [line('r1', 80)], footerText: '', currency: 'EUR', ...stamp };
  const env = setup({ customers, recurringInvoices: [series] });
  const created = env.store.generateInvoiceFromRecurring(env.storage, 'rec', '2026-12-01');
  assert.equal(created.customerId, 'b');
  assert.equal(created.recipient.name, bezirksamt.name);
  assert.equal(created.recipient.address, 'Rathausplatz 2\n12345 Musterstadt');
  assert.equal(created.einvoice.buyerReference, '04011000-9999999999-42');
  assert.equal(created.einvoice.buyer.electronicAddressScheme, '0204');
  assert.equal(created.dueDate, '2026-12-31', '30 days from the profile');
  assert.equal(created.recipientSource.customerId, 'b');
  assert.equal(env.valid(), true);
});

// ── New fields: validation, older versions, e-invoice content ────────────────────────────────────────────────────

test('the new fields are optional and validated; data without them stays valid (1.4/1.5)', () => {
  const base = { schemaVersion: 1, settings: {}, invoices: [] };
  assert.equal(isValidPersistedData(base), true);
  const withAll = {
    ...base,
    settings: { appearance: 'calm' },
    customers: [{ id: 'c', name: 'X', address: '', contact: '', createdAt: NOW, updatedAt: NOW, countryCode: 'AT', preferredOutput: 'xrechnung', einvoiceAddress: 'x@y.example', einvoiceAddressScheme: 'EM', paymentTermDays: 30 }],
    invoices: [{ ...take(invoice(), bezirksamt).document, ...stamp, einvoice: { ...take(invoice(), bezirksamt).document.einvoice, orderReference: 'B-1', buyer: { addressLine2: 'Haus C' } } }],
  };
  assert.equal(isValidPersistedData(withAll), true);
  for (const broken of [
    { ...withAll, settings: { appearance: 'dark' } },
    { ...withAll, customers: [{ ...withAll.customers[0], preferredOutput: 'docx' }] },
    { ...withAll, customers: [{ ...withAll.customers[0], paymentTermDays: '30' }] },
    { ...withAll, invoices: [{ ...withAll.invoices[0], recipientSource: { customerId: 1 } }] },
    { ...withAll, invoices: [{ ...withAll.invoices[0], einvoice: { orderReference: 7 } }] },
  ]) assert.equal(isValidPersistedData(broken), false);
});

test('XML: street, LineTwo and BT-13 come from the document; the country of the profile wins over the guess', () => {
  const grueneHoefe = { ...customers[1], countryCode: 'AT' };
  const base = invoice({ invoiceNumber: '2026-050' });
  base.einvoice.seller = { ...base.einvoice.seller, contactName: 'Erika Mustermann', contactPhone: '030 23125 000' };
  const taken = take(base, grueneHoefe).document;
  const ordered = { ...taken, einvoice: { ...taken.einvoice, orderReference: 'PO-77' } };
  const prepared = prepareEInvoice(ordered, 'xrechnung');
  assert.equal(prepared.ok, true, JSON.stringify(prepared.errors));
  assertDocument(prepared.document);
  const xml = buildCii(prepared.document, 'xrechnung');
  const buyer = xml.slice(xml.indexOf('<ram:BuyerTradeParty>'), xml.indexOf('</ram:BuyerTradeParty>'));
  assert.match(buyer, /<ram:LineOne>Genossenschaftsring 1–5<\/ram:LineOne><ram:LineTwo>Haus C, 3\. Obergeschoss<\/ram:LineTwo><ram:CityName>Musterstadt<\/ram:CityName>/);
  assert.match(buyer, /<ram:CountryID>AT<\/ram:CountryID>/);
  assert.match(xml, /<ram:BuyerOrderReferencedDocument><ram:IssuerAssignedID>PO-77<\/ram:IssuerAssignedID><\/ram:BuyerOrderReferencedDocument>/);
  assert.match(xml, /<ram:BuyerReference>GH-BESTELL-4711<\/ram:BuyerReference>/);
  assert.throws(() => assertDocument({ ...prepared.document, orderReference: 'x'.repeat(201) }));
});

// ── Older versions read the new fields (storage-validation and store of v1.4.0/v1.4.1 from git, no git writes) ─────

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const REFS = { 'v1.4.0': '8de2ae8e54d19aa220667b26c6b061710695f37d', 'v1.4.1 (main)': '88818edebb89ac2d43c5362dab4ecbc9ba6b08b4' };
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-takeover-'));
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));
const git = (args) => { try { return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return null; } };
function oldRelease(ref) {
  const target = path.join(temp, ref.slice(0, 7));
  const archive = git(['archive', ref, 'src/lib', 'electron']);
  if (!archive) return null;
  fs.mkdirSync(target, { recursive: true });
  execFileSync('tar', ['-x', '-C', target], { input: archive });
  const previous = process.cwd();
  process.chdir(target);
  try { return { validation: require(path.join(target, 'electron/storage-validation.cjs')), store: createLoader()('src/lib/storage/store.ts') }; } finally { process.chdir(previous); }
}

test('1.4.0 and 1.4.1 open data with every new optional field, and what 1.4.1 writes back opens here', (t) => {
  const data = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/synthetic/dataset.json'), 'utf8'));
  data.settings = { ...data.settings, appearance: 'calm' };
  const customer = data.customers.find((entry) => entry.buyerReference) ?? data.customers[0];
  Object.assign(customer, { countryCode: 'DE', preferredOutput: 'xrechnung', einvoiceAddress: 'e-rechnung@behoerde.example', einvoiceAddressScheme: 'EM', paymentTermDays: 30 });
  const document = data.invoices.find((entry) => entry.customerId === customer.id) ?? data.invoices[0];
  document.recipientSource = { customerId: customer.id, customerName: customer.name, takenAt: NOW, values: { name: customer.name, confirmedName: `${customer.name} – Abteilung` } };
  document.einvoice = { ...document.einvoice, orderReference: 'B-2026-77', buyer: { ...document.einvoice?.buyer, addressLine2: 'Haus C, 2. OG' } };
  assert.equal(isValidPersistedData(data), true, 'this version');
  const releases = Object.entries(REFS).map(([label, ref]) => [label, oldRelease(ref)]).filter(([, release]) => release);
  if (releases.length < 2) { t.skip('git history of v1.4.0/v1.4.1 is not available'); return; }
  for (const [label, { validation, store }] of releases) {
    assert.equal(validation.isValidPersistedData(data), true, `${label} validation accepts the new fields`);
    const parsed = store.parsePersistedData(JSON.stringify(data));
    assert.ok(parsed, `${label} opens the data`);
    assert.equal(parsed.invoices.length, data.invoices.length, `${label} keeps every invoice`);
    // What the older version writes back (its canonical form) opens here and is still valid.
    assert.equal(isValidPersistedData(JSON.parse(JSON.stringify(parsed))), true, `this version opens what ${label} wrote`);
  }
});
