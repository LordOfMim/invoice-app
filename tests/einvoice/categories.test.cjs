'use strict';
// 0 % reasons (E, AE, K, G, O), discount lines, VAT per rate and a seller with only a tax number: the pre-check in
// prepareEInvoice, the document it builds and, with the pinned runtime, the real Mustang/veraPDF and KoSIT verdicts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./fixture.cjs');
const { createLoader } = require('../runtime/helpers/load-typescript.cjs');
const { buildCii } = require('../../electron/einvoice-xml.cjs');
const { assertDocument } = require('../../electron/einvoice.cjs');
const { generateValidatedEInvoice } = require('../../electron/einvoice-validated.cjs');

const root = path.resolve(__dirname, '../..');
const load = createLoader();
const { prepareEInvoice, ibanChecksumValid, vatIdHasCountryPrefix, TAX_EXEMPTIONS } = load(path.join(root, 'src/lib/einvoice/index.ts'));
const runtimeDir = process.env.EINVOICE_RUNTIME_DIR || path.join(root, 'electron/einvoice-runtime');
const assetsDir = process.env.EINVOICE_ASSETS_DIR || path.join(root, 'electron/einvoice-assets');
const integrationAvailable = fs.existsSync(path.join(runtimeDir, 'manifest.json'));
if (process.env.EINVOICE_REQUIRE_INTEGRATION === '1' && !integrationAvailable) throw new Error('EINVOICE_REQUIRE_INTEGRATION=1, aber die gepinnte Runtime fehlt.');

// Synthetic data only: example companies, test VAT IDs with valid check digits, the ECBS example IBAN.
function invoice(overrides = {}) {
  const d = fixture();
  return {
    invoiceNumber: 'RE-2026-101', invoiceDate: '2026-10-27', dueDate: '2026-11-10', currency: 'EUR',
    sender: { name: d.seller.name, address: '', contact: '' }, recipient: { name: d.buyer.name, address: '', contact: '' },
    lineItems: [{ id: 'l1', type: 'item', description: 'Beratung', quantity: 2, unit: 'Stunden', unitPrice: 100, taxRate: 0.19 }],
    einvoice: { seller: { ...d.seller }, buyer: { ...d.buyer }, buyerReference: d.buyerReference, iban: d.iban, serviceDate: '2026-10-26' },
    texts: { documentTitle: 'Rechnung' }, layout: { showLogo: false }, notesText: '', footerText: '',
    ...overrides,
  };
}
const zero = (category, einvoice = {}) => {
  const base = invoice();
  return { ...base, lineItems: base.lineItems.map((item) => ({ ...item, taxRate: 0 })), einvoice: { ...base.einvoice, taxCategory: category, taxExemptionReason: TAX_EXEMPTIONS[category].text || 'Steuerfreie Leistung.', ...einvoice } };
};
const austrianBuyer = { name: 'Beispiel Handel GmbH', street: 'Ringstraße 1', postalCode: '1010', city: 'Wien', countryCode: 'AT', vatId: 'ATU12345675', email: 'einkauf@example.org', electronicAddress: 'einkauf@example.org', electronicAddressScheme: 'EM' };
const swissBuyer = { name: 'Beispiel AG', street: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', countryCode: 'CH', vatId: '', email: 'einkauf@example.org', electronicAddress: 'einkauf@example.org', electronicAddressScheme: 'EM' };
const cases = () => ({
  E: zero('E', { taxExemptionReason: 'Steuerfreie Leistung nach § 4 Nr. 14 UStG.' }),
  AE: zero('AE'),
  K: { ...zero('K'), recipient: { name: austrianBuyer.name, address: '', contact: '' }, einvoice: { ...zero('K').einvoice, buyer: austrianBuyer } },
  G: { ...zero('G'), recipient: { name: swissBuyer.name, address: '', contact: '' }, einvoice: { ...zero('G').einvoice, buyer: swissBuyer } },
  O: { ...zero('O'), einvoice: { ...zero('O').einvoice, seller: { ...invoice().einvoice.seller, taxId: '201/123/45678' } } },
  discountPrice: invoice({ lineItems: [...invoice().lineItems, { id: 'l2', type: 'item', description: 'Nachlass', quantity: 1, unit: 'Stück', unitPrice: -50, taxRate: 0.19 }] }),
  discountQuantity: invoice({ lineItems: [...invoice().lineItems, { id: 'l2', type: 'item', description: 'Rücknahme Material', quantity: -1, unit: 'Stück', unitPrice: 50, taxRate: 0.19 }] }),
  perRate: invoice({ calcVersion: 2, lineItems: [1, 2, 3].map((n) => ({ id: `l${n}`, type: 'item', description: `Material ${n}`, quantity: 1, unit: 'Stück', unitPrice: 10.01, taxRate: 0.19 })) }),
  perRateMixed: invoice({ calcVersion: 2, lineItems: [{ id: 'a', type: 'item', description: 'Arbeit', quantity: 3, unit: 'Stunden', unitPrice: 33.33, taxRate: 0.19 }, { id: 'b', type: 'item', description: 'Buch', quantity: 3, unit: 'Stück', unitPrice: 9.99, taxRate: 0.07 }, { id: 'c', type: 'item', description: 'Material', quantity: 1, unit: 'Stück', unitPrice: 10.01, taxRate: 0.19 }] }),
  taxNumberOnly: invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, vatId: '', taxId: '201/123/45678' } } }),
});

test('every 0 % category builds a document with its reason code and the parts EN 16931 asks for', () => {
  const all = cases();
  for (const [category, code] of [['E', undefined], ['AE', 'VATEX-EU-AE'], ['K', 'VATEX-EU-IC'], ['G', 'VATEX-EU-G'], ['O', 'VATEX-EU-O']]) {
    const prepared = prepareEInvoice(all[category], 'xrechnung');
    assert.equal(prepared.ok, true, `${category}: ${JSON.stringify(prepared.errors)}`);
    assert.equal(prepared.document.taxExemptionReasonCode, code, category);
    assertDocument(prepared.document);
    const xml = buildCii(prepared.document, 'xrechnung');
    if (code) assert.match(xml, new RegExp(`<ram:CategoryCode>${category}</ram:CategoryCode><ram:ExemptionReasonCode>${code}</ram:ExemptionReasonCode><ram:RateApplicablePercent>0.00</ram:RateApplicablePercent>`), category);
    else assert.doesNotMatch(xml, /ExemptionReasonCode/);
  }
  const k = buildCii(prepareEInvoice(all.K, 'xrechnung').document, 'xrechnung');
  // BR-IC-12: the deliver-to country, written before the delivery date.
  assert.match(k, /<ram:ApplicableHeaderTradeDelivery><ram:ShipToTradeParty><ram:Name>Beispiel Handel GmbH<\/ram:Name><ram:PostalTradeAddress><ram:PostcodeCode>1010<\/ram:PostcodeCode><ram:LineOne>Ringstraße 1<\/ram:LineOne><ram:CityName>Wien<\/ram:CityName><ram:CountryID>AT<\/ram:CountryID><\/ram:PostalTradeAddress><\/ram:ShipToTradeParty><ram:ActualDeliverySupplyChainEvent>/);
  const o = buildCii(prepareEInvoice(all.O, 'xrechnung').document, 'xrechnung');
  // BR-O-02: no VAT ID of either side; BR-CO-26: the tax number identifies the seller (BT-29); BR-O-05 / BR-DE-14.
  assert.doesNotMatch(o, /schemeID="VA"/);
  assert.match(o, /<ram:SellerTradeParty><ram:ID>201\/123\/45678<\/ram:ID><ram:Name>/);
  assert.match(o, /<ram:CategoryCode>O<\/ram:CategoryCode><\/ram:ApplicableTradeTax><ram:SpecifiedTradeSettlementLineMonetarySummation>/);
  // Standard-rated invoices with a VAT ID keep their seller block without BT-29.
  assert.match(buildCii(fixture(), 'xrechnung'), /<ram:SellerTradeParty><ram:Name>/);
  assert.match(buildCii(prepareEInvoice(all.taxNumberOnly, 'xrechnung').document, 'xrechnung'), /<ram:SellerTradeParty><ram:ID>201\/123\/45678<\/ram:ID>/);
});

test('the pre-check names the fields K, G and O additionally need', () => {
  const fields = (source) => prepareEInvoice(source, 'zugferd').errors.map((error) => error.field);
  const all = cases();
  const kWithout = { ...all.K, einvoice: { ...all.K.einvoice, serviceDate: '', buyer: { ...austrianBuyer, vatId: '' }, seller: { ...all.K.einvoice.seller, vatId: '', taxId: '201/123/45678' } } };
  assert.deepEqual(['einvoice.buyer.vatId', 'einvoice.seller.vatId', 'einvoice.serviceDate'].filter((field) => fields(kWithout).includes(field)), ['einvoice.buyer.vatId', 'einvoice.seller.vatId', 'einvoice.serviceDate']);
  const gWithout = { ...all.G, einvoice: { ...all.G.einvoice, seller: { ...all.G.einvoice.seller, vatId: '', taxId: '201/123/45678' } } };
  assert.ok(fields(gWithout).includes('einvoice.seller.vatId'));
  const oWithout = { ...all.O, einvoice: { ...all.O.einvoice, seller: { ...all.O.einvoice.seller, taxId: '' } } };
  assert.ok(fields(oWithout).includes('einvoice.seller.taxId'));
  const mixed = { ...all.O, lineItems: [...all.O.lineItems, { id: 'x', type: 'item', description: 'Material', quantity: 1, unit: 'Stück', unitPrice: 10, taxRate: 0.19 }] };
  assert.ok(prepareEInvoice(mixed, 'zugferd').errors.some((error) => error.field === 'einvoice.taxCategory' && /zwei Rechnungen/.test(error.message)));
  // A reason with its own error is reported once, however many lines need it.
  const twice = { ...all.E, lineItems: [...all.E.lineItems, { ...all.E.lineItems[0], id: 'l2' }], einvoice: { ...all.E.einvoice, taxExemptionReason: '' } };
  assert.equal(prepareEInvoice(twice, 'zugferd').errors.filter((error) => error.field === 'einvoice.taxExemptionReason').length, 1);
});

test('a discount line keeps its amount; the document never carries a negative price', () => {
  const all = cases();
  for (const key of ['discountPrice', 'discountQuantity']) {
    const prepared = prepareEInvoice(all[key], 'zugferd');
    assert.equal(prepared.ok, true, JSON.stringify(prepared.errors));
    const line = prepared.document.lines[1];
    assert.deepEqual([line.quantity, line.unitPrice, line.net], [-1, 50, -50]);
    assert.deepEqual({ ...prepared.document.totals }, { subtotal: 150, taxTotal: 28.5, total: 178.5, prepaid: 0, payable: 178.5 });
    assertDocument(prepared.document);
  }
  const nothing = invoice({ lineItems: [{ ...invoice().lineItems[0], quantity: 0 }] });
  assert.ok(prepareEInvoice(nothing, 'zugferd').errors.some((error) => error.field === 'lineItems.0.quantity'));
  const broken = invoice({ lineItems: [{ ...invoice().lineItems[0], unitPrice: Number.NaN }] });
  assert.ok(prepareEInvoice(broken, 'zugferd').errors.some((error) => error.field === 'lineItems.0.unitPrice'));
  const document = prepareEInvoice(all.discountPrice, 'zugferd').document;
  assert.throws(() => assertDocument({ ...document, lines: document.lines.map((l, i) => (i === 1 ? { ...l, quantity: 1, unitPrice: -50 } : l)) }), /Positionsbeträge/);
  assert.throws(() => assertDocument({ ...document, lines: document.lines.map((l, i) => (i === 1 ? { ...l, quantity: 0 } : l)) }), /Positionsbeträge/);
});

test('VAT per rate (calcVersion 2) passes the pre-check where per-line rounding is blocked', () => {
  const all = cases();
  const legacy = { ...all.perRate, calcVersion: undefined };
  assert.ok(prepareEInvoice(legacy, 'zugferd').errors.some((error) => /Steuerrundung/.test(error.message)));
  const prepared = prepareEInvoice(all.perRate, 'zugferd');
  assert.equal(prepared.ok, true, JSON.stringify(prepared.errors));
  assert.deepEqual(prepared.document.taxes, [{ rate: 19, category: 'S', basis: 30.03, amount: 5.71 }]);
  assert.deepEqual({ ...prepared.document.totals }, { subtotal: 30.03, taxTotal: 5.71, total: 35.74, prepaid: 0, payable: 35.74 });
  assertDocument(prepared.document);
  const mixed = prepareEInvoice(all.perRateMixed, 'zugferd');
  assert.equal(mixed.ok, true, JSON.stringify(mixed.errors));
  assert.deepEqual(mixed.document.taxes, [{ rate: 19, category: 'S', basis: 110, amount: 20.9 }, { rate: 7, category: 'S', basis: 29.97, amount: 2.1 }]);
  assertDocument(mixed.document);
});

test('IBAN check digits, VAT ID prefix and the XRechnung contact are checked before the validator', () => {
  assert.equal(ibanChecksumValid('DE89370400440532013000'), true);
  assert.equal(ibanChecksumValid('DE89 3704 0044 0532 0130 00'), true);
  assert.equal(ibanChecksumValid('DE89370400440532013001'), false);
  assert.equal(ibanChecksumValid('GB82WEST12345698765432'), true);
  assert.equal(vatIdHasCountryPrefix('DE123456788'), true);
  assert.equal(vatIdHasCountryPrefix('123456788'), false);
  const typo = invoice({ einvoice: { ...invoice().einvoice, iban: 'DE89370400440532013001' } });
  assert.ok(prepareEInvoice(typo, 'zugferd').errors.some((error) => error.field === 'einvoice.iban' && /Prüfziffer/.test(error.message)));
  const noPrefix = invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, vatId: '123456788' }, buyer: { ...invoice().einvoice.buyer, vatId: 'de987654328' } } });
  const prefixFields = prepareEInvoice(noPrefix, 'zugferd').errors.map((error) => error.field);
  assert.ok(prefixFields.includes('einvoice.seller.vatId') && prefixFields.includes('einvoice.buyer.vatId'));
  const contact = invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, contactPhone: '12', email: 'rechnung@example.org.' } } });
  const xr = prepareEInvoice(contact, 'xrechnung').errors.map((error) => error.field);
  assert.ok(xr.includes('einvoice.seller.contactPhone') && xr.includes('einvoice.seller.email'));
  // ZUGFeRD has no such contact rules.
  assert.equal(prepareEInvoice(contact, 'zugferd').ok, true);
});

test('payment terms that contradict the due date are replaced in the document, never in the invoice', () => {
  const stale = invoice({ dueDate: '2026-11-26', einvoice: { ...invoice().einvoice, paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' } });
  const before = JSON.stringify(stale);
  assert.equal(prepareEInvoice(stale, 'zugferd').document.paymentTerms, 'Zahlbar ohne Abzug bis 26.11.2026.');
  assert.equal(JSON.stringify(stale), before);
  const fitting = invoice({ dueDate: '2026-11-10', einvoice: { ...invoice().einvoice, paymentTerms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' } });
  assert.equal(prepareEInvoice(fitting, 'zugferd').document.paymentTerms, 'Zahlbar innerhalb von 14 Tagen ohne Abzug.');
});

// Up to three Java validators at once keeps the run short without starving the machine.
async function inBatches(jobs, size = 3) {
  const results = [];
  for (let index = 0; index < jobs.length; index += size) results.push(...await Promise.all(jobs.slice(index, index + size).map((job) => job())));
  return results;
}

test('0 % categories, discount lines, VAT per rate and a tax number alone pass the pinned validators', { skip: !integrationAvailable, timeout: 900000 }, async () => {
  const all = cases();
  const jobs = [];
  for (const [name, source] of Object.entries(all)) for (const format of ['xrechnung', 'zugferd']) jobs.push(async () => {
    const prepared = prepareEInvoice(source, format);
    assert.equal(prepared.ok, true, `${name}/${format}: ${JSON.stringify(prepared.errors)}`);
    try {
      const result = await generateValidatedEInvoice({ format, document: prepared.document, runtimeDir, assetsDir });
      return { name, format, valid: result.validation.valid, kosit: format === 'xrechnung' ? result.validation.kosit?.valid : true };
    } catch (error) { return { name, format, valid: false, error: `${error.message} ${JSON.stringify(error.errors ?? [])}` }; }
  });
  const results = await inBatches(jobs);
  const failed = results.filter((result) => !result.valid || !result.kosit);
  assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
  assert.equal(results.length, Object.keys(all).length * 2);
});

test('validator rejections arrive as German findings at the field', { skip: !integrationAvailable, timeout: 600000 }, async () => {
  // Past the pre-check on purpose: what the validators say must reach the right field.
  const noPrefix = fixture(); noPrefix.seller.vatId = '123456788';
  const mustang = await generateValidatedEInvoice({ format: 'zugferd', document: noPrefix, runtimeDir, assetsDir }).then(() => undefined, (error) => error);
  assert.ok(mustang, 'expected a rejection');
  assert.match(mustang.message, /nicht freigegeben/);
  const vat = mustang.errors.find((error) => error.rule === 'BR-CO-09');
  assert.equal(vat?.field, 'einvoice.seller.vatId', JSON.stringify(mustang.errors));
  assert.match(vat.message, /Länderkürzel/);
  assert.match(vat.detail, /BR-CO-09/);

  const noReference = fixture(); noReference.buyerReference = '';
  const kosit = await generateValidatedEInvoice({ format: 'xrechnung', document: noReference, runtimeDir, assetsDir }).then(() => undefined, (error) => error);
  assert.ok(kosit, 'expected a rejection');
  assert.ok(kosit.errors.some((error) => error.field === 'einvoice.buyerReference'), JSON.stringify(kosit.errors));
  for (const error of [...mustang.errors, ...kosit.errors]) assert.doesNotMatch(error.message, /\b(shall|must|Invoice)\b/, 'German sentences only');

  const shortPhone = fixture(); shortPhone.seller.contactPhone = '12';
  const phone = await generateValidatedEInvoice({ format: 'xrechnung', document: shortPhone, runtimeDir, assetsDir }).then(() => undefined, (error) => error);
  assert.ok(phone, 'a KoSIT warning still blocks the release');
  assert.ok(phone.errors.some((error) => error.field === 'einvoice.seller.contactPhone'), JSON.stringify(phone.errors));
});
