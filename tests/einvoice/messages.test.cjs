'use strict';
// German findings for validator messages (electron/einvoice-messages.cjs) and the live error list of the E-Rechnung
// tab (src/lib/einvoice/live.ts). No validator runs here; see categories.test.cjs for those.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fork } = require('node:child_process');
const fixture = require('./fixture.cjs');
const { translateValidationMessages, mustangFindings, kositFindings, serializableFindings, ruleId, UNKNOWN, KOSIT_GENERAL, PDF_GENERAL } = require('../../electron/einvoice-messages.cjs');
const { kositMessages } = require('../../electron/einvoice-kosit.cjs');
const { parseValidationReport } = require('../../electron/einvoice.cjs');
const { createLoader } = require('../runtime/helpers/load-typescript.cjs');

const root = path.resolve(__dirname, '../..');
const load = createLoader();
const { liveEInvoiceErrors, recordEInvoiceCheck, fieldFingerprint } = load(path.join(root, 'src/lib/einvoice/live.ts'));

test('rule IDs are read from the message text or the KoSIT code', () => {
  assert.equal(ruleId('[BR-IC-12]-In an Invoice with a VAT breakdown …'), 'BR-IC-12');
  assert.equal(ruleId('[BR-E-2]-An Invoice …'), 'BR-E-02');
  assert.equal(ruleId('[BR-DE-15] Das Element …'), 'BR-DE-15');
  assert.equal(ruleId('PEPPOL-EN16931-R020: Seller electronic address MUST be provided'), 'PEPPOL-EN16931-R020');
  assert.equal(ruleId('[BR-27]-The Item net price (BT-146) shall NOT be negative.'), 'BR-27');
  assert.equal(ruleId('nothing here'), undefined);
});

test('known rules become a German sentence at the editor field, with the original as detail', () => {
  const findings = translateValidationMessages([
    { severity: 'error', message: '[BR-IC-12]-In an Invoice with a VAT breakdown (BG-23) where the VAT category code (BT-118) is "Intra-community supply" the Deliver to country code (BT-80) shall not be blank.' },
    { severity: 'error', message: '[BR-CO-26]-In order for the buyer to automatically identify a supplier, the Seller identifier (BT-29) …' },
    { severity: 'error', message: '[BR-S-09]-The VAT category tax amount (BT-117) …' },
    { severity: 'error', message: '[BR-S-09]-second message of the same rule' },
  ]);
  assert.deepEqual(findings.map((f) => [f.field, f.rule]), [['einvoice.buyer.countryCode', 'BR-IC-12'], ['einvoice.seller.taxId', 'BR-CO-26'], ['lineItems', 'BR-S-09']]);
  assert.match(findings[0].detail, /^\[BR-IC-12\]/);
  for (const finding of findings) assert.doesNotMatch(finding.message, /\b(du|dein|deine|Trage|Prüfe)\b/, 'Sie-Form as in main');
});

test('BR-CO-09 names the side whose VAT ID lacks the country prefix', () => {
  const message = [{ severity: 'error', message: '[BR-CO-09]-The Seller VAT identifier (BT-31), the Seller tax representative VAT identifier (BT-63) and the Buyer VAT identifier (BT-48) shall have a prefix …' }];
  const d = fixture();
  assert.deepEqual(translateValidationMessages(message, { ...d, buyer: { ...d.buyer, vatId: '987654328' } }).map((f) => f.field), ['einvoice.buyer.vatId']);
  assert.deepEqual(translateValidationMessages(message, { ...d, seller: { ...d.seller, vatId: '123456788' } }).map((f) => f.field), ['einvoice.seller.vatId']);
  assert.deepEqual(translateValidationMessages(message, { ...d, seller: { ...d.seller, vatId: '1' }, buyer: { ...d.buyer, vatId: '2' } }).map((f) => f.field), ['einvoice.seller.vatId', 'einvoice.buyer.vatId']);
  assert.deepEqual(translateValidationMessages(message, d).map((f) => f.field), ['einvoice.seller.vatId']);
});

test('BR-CL-14 names the side whose country code the ISO list of the validator does not know', () => {
  const message = [{ severity: 'error', message: '[BR-CL-14]-Country codes in an invoice MUST be coded using ISO code list 3166-1' }];
  const d = fixture();
  assert.deepEqual(kositFindings(message, { ...d, buyer: { ...d.buyer, countryCode: 'UK' } }).map((f) => [f.code, f.field]), [['BUYER_COUNTRY_INVALID', 'einvoice.buyer.countryCode']]);
  assert.deepEqual(kositFindings(message, { ...d, seller: { ...d.seller, countryCode: 'XX' } }).map((f) => f.field), ['einvoice.seller.countryCode']);
  assert.deepEqual(kositFindings(message, { ...d, deliverTo: { countryCode: 'EL' } }).map((f) => f.field), ['einvoice.buyer.countryCode']);
  // Every code of the document known: no guess, the general sentence with the original as detail.
  const general = kositFindings(message, d);
  assert.deepEqual(general.map((f) => [f.code, f.field]), [[KOSIT_GENERAL.code, '']]);
  assert.match(general[0].detail, /BR-CL-14/);
  assert.doesNotMatch(KOSIT_GENERAL.message, /Reiter/, 'no reference to the former E-Rechnung tab');
});

test('unknown rules fall back to the BT field, then to one general sentence', () => {
  const bt = translateValidationMessages([{ severity: 'error', message: '[BR-XY-99]-Something about the Buyer post code (BT-53).' }]);
  assert.deepEqual(bt.map((f) => [f.code, f.field]), [['CHECK_FIELD_BT53', 'einvoice.buyer.postalCode']]);
  const unknown = translateValidationMessages([{ severity: 'error', message: 'Schema error: cvc-complex-type.2.4.a' }]);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].code, UNKNOWN.code);
  assert.equal(unknown[0].field, '');
  assert.match(unknown[0].detail, /cvc-complex-type/);
  assert.equal(translateValidationMessages([]).at(0).code, UNKNOWN.code);
  assert.equal(kositFindings([{ severity: 'error', message: 'unexpected' }]).at(0).code, KOSIT_GENERAL.code);
  // Plain information never blocks KoSIT and is not explained.
  assert.equal(kositFindings([{ severity: 'information', message: '[BR-DE-15] …' }]).at(0).code, KOSIT_GENERAL.code);
  assert.equal(kositFindings([{ severity: 'warning', message: 'x', code: 'BR-DE-27' }]).at(0).field, 'einvoice.seller.contactPhone');
});

test('a failed Mustang run explains its errors and a PDF/A failure, not its warnings', () => {
  const pdfOnly = parseValidationReport('<validation filename="x"><pdf>isCompliant=false<summary status="invalid"/></pdf><xml><summary status="valid"/></xml><summary status="invalid"/></validation>', 'zugferd');
  assert.equal(pdfOnly.valid, false);
  assert.equal(pdfOnly.pdfValid, false);
  assert.equal(pdfOnly.xmlValid, true);
  assert.deepEqual(mustangFindings(pdfOnly).map((f) => f.code), [PDF_GENERAL.code]);
  const report = '<validation filename="x"><xml><messages><error type="4">[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden.</error><warning type="9">[BR-DE-27] In BT-42 sollen mindestens drei Ziffern enthalten sein.</warning></messages><summary status="invalid"/></xml><summary status="invalid"/></validation>';
  assert.deepEqual(mustangFindings(parseValidationReport(report, 'xrechnung')).map((f) => f.field), ['einvoice.buyerReference']);
});

test('KoSIT report messages are decoded with level and code', () => {
  const report = '<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1" valid="false"><rep:scenarioMatched><rep:validationStepResult valid="false"><rep:message id="1" level="error" code="BR-DE-15" location="/x">[BR-DE-15] Das Element &quot;Buyer reference&quot; (BT-10) muss &#252;bermittelt werden.</rep:message><rep:message id="2" level="information" code="X">Hinweis</rep:message></rep:validationStepResult></rep:scenarioMatched></rep:report>';
  assert.deepEqual(kositMessages(report), [
    { severity: 'error', message: '[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden.', code: 'BR-DE-15' },
    { severity: 'information', message: 'Hinweis', code: 'X' },
  ]);
  assert.deepEqual(kositFindings(kositMessages(report)).map((f) => f.field), ['einvoice.buyerReference']);
});

test('only code, field, message, rule and a bounded detail reach the renderer', () => {
  const long = 'x'.repeat(5000);
  const [finding] = translateValidationMessages([{ severity: 'error', message: `[BR-DE-15] ${long}` }]);
  assert.ok(finding.detail.length <= 600);
  const sent = serializableFindings([{ ...finding, report: '<huge/>', validation: {} }, ...Array.from({ length: 30 }, () => finding)]);
  assert.equal(sent.length, 20);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['code', 'detail', 'field', 'message', 'rule']);
  assert.deepEqual(serializableFindings(undefined), []);
});

test('the worker reports a failure without findings when no validator ran', { timeout: 60000 }, async () => {
  const message = await new Promise((resolve, reject) => {
    const child = fork(path.join(root, 'electron/einvoice-worker.cjs'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.once('message', resolve); child.once('error', reject);
    child.send({ format: 'zugferd', document: { lines: [] } });
  });
  assert.equal(message.ok, false);
  assert.match(message.error, /Ungültige E-Rechnungsdaten/);
  assert.equal('errors' in message, false);
});

// Live list after a check (audit point 4).
function invoice() {
  const d = fixture();
  return { invoiceNumber: 'RE-2026-201', invoiceDate: '2026-10-27', dueDate: '2026-11-10', currency: 'EUR', sender: { name: d.seller.name, address: '', contact: '' }, recipient: { name: d.buyer.name, address: '', contact: '' }, lineItems: [{ id: 'l1', type: 'item', description: 'Beratung', quantity: 2, unit: 'Stunden', unitPrice: 100, taxRate: 0.19 }], einvoice: { seller: { ...d.seller }, buyer: { ...d.buyer }, buyerReference: d.buyerReference, iban: d.iban }, texts: { documentTitle: 'Rechnung' }, layout: { showLogo: false }, notesText: '', footerText: '' };
}

test('fixing one field keeps the other errors; a validator finding stays until its field changes', () => {
  const start = invoice();
  start.einvoice.seller = { ...start.einvoice.seller, street: '', city: '' };
  start.einvoice.buyerReference = '';
  const fromValidator = [{ field: 'einvoice.seller.contactPhone', message: 'Rechnungssteller: Das Kontakttelefon braucht für die XRechnung mindestens drei Ziffern.', rule: 'BR-DE-27' }, { field: '', message: 'Allgemeiner Hinweis' }];
  const check = recordEInvoiceCheck(start, 'xrechnung', fromValidator);
  const fields = (current) => liveEInvoiceErrors(current, check).map((e) => e.field);
  assert.deepEqual(fields(start), ['einvoice.seller.street', 'einvoice.seller.city', 'einvoice.buyerReference', 'einvoice.seller.contactPhone', '']);
  const streetFixed = { ...start, einvoice: { ...start.einvoice, seller: { ...start.einvoice.seller, street: 'Musterstraße 1' } } };
  // The street is fixed; the city, the reference and the validator's phone finding remain. Any change ends the general one.
  assert.deepEqual(fields(streetFixed), ['einvoice.seller.city', 'einvoice.buyerReference', 'einvoice.seller.contactPhone']);
  const phoneChanged = { ...streetFixed, einvoice: { ...streetFixed.einvoice, seller: { ...streetFixed.einvoice.seller, contactPhone: '+49 30 1234567' } } };
  assert.deepEqual(fields(phoneChanged), ['einvoice.seller.city', 'einvoice.buyerReference']);
  assert.deepEqual(liveEInvoiceErrors(start, undefined), []);
});

test('a derived party value counts as changed when the invoice address changes', () => {
  const start = invoice();
  start.einvoice.seller = { ...start.einvoice.seller, city: '' };
  start.sender = { ...start.sender, address: 'Musterstraße 1\n10115 Berlin' };
  const before = fieldFingerprint(start, 'einvoice.seller.city');
  const moved = { ...start, sender: { ...start.sender, address: 'Musterstraße 1\n20095 Hamburg' } };
  assert.notEqual(fieldFingerprint(moved, 'einvoice.seller.city'), before);
  assert.equal(fieldFingerprint({ ...start, notesText: 'anders' }, 'einvoice.seller.city'), before);
  // Tax category findings also follow the rates of the lines.
  assert.notEqual(fieldFingerprint({ ...start, lineItems: [{ ...start.lineItems[0], taxRate: 0 }] }, 'einvoice.taxCategory'), fieldFingerprint(start, 'einvoice.taxCategory'));
});
