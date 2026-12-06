'use strict';
// The input mask of 1.5 („Rechnung ausfüllen“): data entered once (customer takeover, contact e-mail for PDF and
// e-invoice) and the readiness model that puts every open detail at its field, per chosen output.
process.env.TZ = 'Europe/Berlin';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { isValidPersistedData } = require('../../electron/storage-validation.cjs');

const load = createLoader();
const { withCustomer, profileComparison, applyProfileFields } = load('src/lib/recipient.ts');
const { buyerEmailSource, effectiveParty, mailRecipient, withAddress, withContact, profileEInvoiceEmail } = load('src/lib/einvoice/derived.ts');
const { prepareEInvoice } = load('src/lib/einvoice/index.ts');
const readiness = load('src/lib/einvoice/readiness.ts');

const line = (id, quantity, unitPrice, description = `Leistung ${id}`) => ({ id, type: 'item', description, quantity, unitPrice, taxRate: 0.19, unit: 'Stück' });
function invoice(extra = {}) {
  return {
    id: 'i', invoiceNumber: '', invoiceDate: '2026-12-05', dueDate: '2026-12-19', currency: 'EUR',
    sender: { name: 'Muster Haustechnik GmbH', address: 'Musterstraße 12\n12345 Musterstadt', contact: 'Tel. 030 23125 000\nrechnung@muster-haustechnik.example' },
    recipient: { name: '', address: '', contact: '' },
    lineItems: [line('a', 2, 49.9, 'Wartung Gas-Brennwerttherme'), line('b', 1, 20.2, 'Anfahrtspauschale')],
    payments: [], attachments: [], tagIds: [], creditNoteIds: [],
    texts: { documentTitle: 'Rechnung' }, layout: { showLogo: false },
    einvoice: { seller: { taxId: '12/345/67890', vatId: 'DE123456789', contactName: 'Erika Mustermann', contactPhone: '030 23125 000' }, paymentMeansCode: '58', iban: 'DE02120300000000202051', serviceDate: '2026-12-02' },
    ...extra,
  };
}
const kiessling = {
  id: 'k', name: 'Hausverwaltung Kießling & Partner mbB', address: 'Kaiserdamm 88\n12355 Musterstadt',
  contact: 'Frau Sabine Kießling\nTel. 030 23125 108\nverwaltung@kiessling-partner.example', email: 'verwaltung@kiessling-partner.example',
};
const bezirksamt = {
  id: 'b', name: 'Bezirksamt Musterstadt – Fachbereich Hochbau', address: 'Rathausplatz 1\n12345 Musterstadt',
  contact: 'Sachgebiet Haustechnik\nTel. 030 23125 105\ne-rechnung@bezirksamt-musterstadt.example', email: 'e-rechnung@bezirksamt-musterstadt.example', buyerReference: '04011000-1234512345-06',
};
const buyerEmail = (document) => effectiveParty(document, 'buyer').party.email;
const xmlBuyer = (document, format = 'xrechnung') => {
  const prepared = prepareEInvoice({ ...document, invoiceNumber: '2026-040' }, format);
  return { ok: prepared.ok, errors: prepared.errors, email: prepared.document?.buyer.email, address: prepared.document?.buyer.electronicAddress, contact: prepared.document?.presentation.buyerContact };
};

// ── One e-mail for PDF and e-invoice ─────────────────────────────────────────────────────────────────────────────

test('a customer whose profile e-mail is in the contact lines is taken over without a second copy of it', () => {
  const taken = withCustomer(invoice(), kiessling, 0.19, []);
  assert.equal(taken.einvoice.buyer, undefined, 'no stored copy of the e-mail');
  assert.equal(buyerEmail(taken), 'verwaltung@kiessling-partner.example', 'the e-invoice reads it from the contact lines');
  assert.equal(profileEInvoiceEmail(kiessling), undefined);
  // A profile e-mail the printed contact does not show stays a value of its own, as before.
  const krumel = { id: 'c', name: 'Bäckerei Krümelmann', address: 'Backstraße 1\n12345 Musterstadt', contact: 'Frau Annegret Krümelmann\nTel. 030 23125 101', email: 'buchhaltung@kruemelmann.example', taxId: 'de 811 111 111' };
  const other = withCustomer(invoice(), krumel, 0.19, []);
  assert.deepEqual(other.einvoice.buyer, { vatId: 'DE811111111', email: 'buchhaltung@kruemelmann.example' });
});

test('root case: both values identical at first, a new e-mail entered once in the contact lines reaches PDF and XML', () => {
  const taken = withCustomer(invoice(), bezirksamt, 0.19, []);
  const changed = withContact(taken, 'buyer', bezirksamt.contact.replace('e-rechnung@', 'rechnungseingang@'));
  const xml = xmlBuyer(changed);
  assert.equal(xml.ok, true, JSON.stringify(xml.errors));
  assert.equal(xml.email, 'rechnungseingang@bezirksamt-musterstadt.example');
  assert.equal(xml.address, 'rechnungseingang@bezirksamt-musterstadt.example');
  assert.match(xml.contact, /rechnungseingang@bezirksamt-musterstadt\.example/, 'the printed contact lines carry the same address');
  // Stored and read back (closing and reopening the app keeps exactly these fields).
  const reopened = JSON.parse(JSON.stringify(changed));
  assert.equal(xmlBuyer(reopened).email, 'rechnungseingang@bezirksamt-musterstadt.example');
});

test('an e-mail copied by 1.4/1.5 next to identical contact lines follows a change there, also while typing over it', () => {
  // Draft as 1.4.1 and 747e308 stored it after taking the customer over: the profile e-mail as a value of its own.
  const legacy = invoice({ customerId: 'k', recipient: { name: kiessling.name, address: kiessling.address, contact: kiessling.contact }, einvoice: { ...invoice().einvoice, buyer: { email: 'verwaltung@kiessling-partner.example' } } });
  assert.equal(xmlBuyer(legacy, 'zugferd').email, 'verwaltung@kiessling-partner.example');
  const replaced = withContact(legacy, 'buyer', kiessling.contact.replace('verwaltung@', 'buchhaltung@'));
  assert.equal(replaced.einvoice.buyer.email, undefined);
  assert.equal(xmlBuyer(replaced, 'zugferd').email, 'buchhaltung@kiessling-partner.example');
  // Selecting the address and typing a new one: the first key press removes the old address from the lines.
  let typed = legacy;
  const target = kiessling.contact.replace('verwaltung@kiessling-partner.example', 'rechnung@kiessling.example');
  const prefix = kiessling.contact.slice(0, kiessling.contact.indexOf('verwaltung@'));
  for (let index = 1; index <= 'rechnung@kiessling.example'.length; index += 1) typed = withContact(typed, 'buyer', prefix + 'rechnung@kiessling.example'.slice(0, index));
  assert.equal(typed.recipient.contact, target);
  assert.equal(xmlBuyer(typed, 'zugferd').email, 'rechnung@kiessling.example');
  // Other details of the recipient's e-invoice block stay.
  const withVat = withContact({ ...legacy, einvoice: { ...legacy.einvoice, buyer: { email: 'verwaltung@kiessling-partner.example', vatId: 'DE999999999' } } }, 'buyer', 'Tel. 030 1\nneu@kiessling.example');
  assert.deepEqual(withVat.einvoice.buyer, { vatId: 'DE999999999' });
});

test('a deviating e-invoice e-mail and other changes of the contact lines leave the e-mail as entered', () => {
  const deviating = invoice({ recipient: { name: kiessling.name, address: kiessling.address, contact: kiessling.contact }, einvoice: { ...invoice().einvoice, buyer: { email: 'eingangsrechnungen@kiessling-partner.example' } } });
  const changed = withContact(deviating, 'buyer', kiessling.contact.replace('verwaltung@', 'buchhaltung@'));
  assert.equal(changed.einvoice.buyer.email, 'eingangsrechnungen@kiessling-partner.example', 'deliberate deviation kept');
  // Lines without any e-mail: the stored one is the only one and stays, whatever is typed into the lines.
  const lines = invoice({ recipient: { name: 'Bäckerei', address: 'Backstraße 1\n12345 Musterstadt', contact: 'Tel. 030 1' }, einvoice: { ...invoice().einvoice, buyer: { email: 'buchhaltung@kruemelmann.example' } } });
  assert.equal(withContact(lines, 'buyer', 'Tel. 030 1\nfiliale@kruemelmann.example').einvoice.buyer.email, 'buchhaltung@kruemelmann.example');
  // A telephone change next to the same e-mail changes nothing in the e-invoice block.
  const legacy = { ...deviating, einvoice: { ...deviating.einvoice, buyer: { email: 'verwaltung@kiessling-partner.example' } } };
  assert.equal(withContact(legacy, 'buyer', kiessling.contact.replace('108', '199')).einvoice.buyer.email, 'verwaltung@kiessling-partner.example');
});

test('the recipient area asks for an e-invoice e-mail of its own only when it differs from contact lines and profile', () => {
  const lines = { name: kiessling.name, address: kiessling.address, contact: kiessling.contact };
  const withBuyerEmail = (email, contact = kiessling.contact) => invoice({ recipient: { ...lines, contact }, einvoice: { ...invoice().einvoice, ...(email === undefined ? {} : { buyer: { email } }) } });
  // An older invoice without a customer link keeps a copy of the address in its contact lines: one line, no second field.
  assert.deepEqual(buyerEmailSource(withBuyerEmail('verwaltung@kiessling-partner.example')), { email: 'verwaltung@kiessling-partner.example', source: 'lines' });
  assert.deepEqual(buyerEmailSource(withBuyerEmail(' Verwaltung@Kiessling-Partner.example ')), { email: 'Verwaltung@Kiessling-Partner.example', source: 'lines' }, 'same address in other case');
  assert.deepEqual(buyerEmailSource(withBuyerEmail(undefined)), { email: 'verwaltung@kiessling-partner.example', source: 'lines' });
  // The profile names an address the printed lines do not show.
  assert.deepEqual(buyerEmailSource(withBuyerEmail('rechnung@kiessling-partner.example'), 'rechnung@kiessling-partner.example'), { email: 'rechnung@kiessling-partner.example', source: 'profile' });
  // A deliberate deviation stays a field of its own, and so does a missing address.
  assert.equal(buyerEmailSource(withBuyerEmail('eingangsrechnungen@kiessling-partner.example'), kiessling.email).source, 'own');
  assert.deepEqual(buyerEmailSource(withBuyerEmail(undefined, 'Tel. 030 23125 108')), { source: 'none' });
});

test('the send dialog names where the proposed recipient comes from (audit: mail recipient with its source)', () => {
  const lines = { name: kiessling.name, address: kiessling.address, contact: kiessling.contact };
  const pdf = { structured: false, customer: kiessling };
  const xml = { structured: true, customer: kiessling };
  // Contact lines of the document: for the PDF and the e-invoice alike.
  assert.deepEqual(mailRecipient(invoice({ customerId: 'k', recipient: lines }), pdf), { to: 'verwaltung@kiessling-partner.example', source: 'Aus den Kontaktzeilen des Empfängers.' });
  assert.equal(mailRecipient(invoice({ customerId: 'k', recipient: lines }), xml).source, 'Aus den Kontaktzeilen des Empfängers.', 'an EM copy of the lines is not an e-invoice address of its own');
  // „E-Rechnung an“ of the profile goes to the e-invoice only; the PDF still goes to the lines.
  const routed = invoice({ customerId: 'k', recipient: lines, einvoice: { ...invoice().einvoice, buyer: { electronicAddress: 'eingang@kiessling-partner.example', electronicAddressScheme: 'EM' } } });
  const withRouting = { ...kiessling, einvoiceAddress: 'eingang@kiessling-partner.example' };
  assert.deepEqual(mailRecipient(routed, { structured: true, customer: withRouting }), { to: 'eingang@kiessling-partner.example', source: '„E-Rechnung an“ aus dem Kundenprofil „Hausverwaltung Kießling & Partner mbB“.' });
  assert.equal(mailRecipient(routed, { structured: true }).source, '„E-Rechnung an“ beim Empfänger dieses Dokuments.');
  assert.equal(mailRecipient(routed, { structured: false, customer: withRouting }).to, 'verwaltung@kiessling-partner.example');
  // A Leitweg-ID is no mail address: the mail goes to the e-mail.
  const leitweg = invoice({ recipient: lines, einvoice: { ...invoice().einvoice, buyer: { electronicAddress: '04011000-1234512345-06', electronicAddressScheme: '0204' } } });
  assert.equal(mailRecipient(leitweg, { structured: true }).to, 'verwaltung@kiessling-partner.example');
  // E-mail of the profile kept for the e-invoice, and a value of its own.
  const profileMail = invoice({ customerId: 'k', recipient: lines, einvoice: { ...invoice().einvoice, buyer: { email: 'rechnung@kiessling-partner.example' } } });
  assert.deepEqual(mailRecipient(profileMail, { structured: true, customer: { ...kiessling, email: 'rechnung@kiessling-partner.example' } }), { to: 'rechnung@kiessling-partner.example', source: 'E-Mail für die E-Rechnung aus dem Kundenprofil „Hausverwaltung Kießling & Partner mbB“.' });
  assert.equal(mailRecipient(profileMail, { structured: true, customer: kiessling }).source, 'E-Mail für die E-Rechnung beim Empfänger dieses Dokuments.');
  // The document names no e-mail: the linked profile fills in, and says so; without any, the dialog says that too.
  const noMail = invoice({ customerId: 'k', recipient: { ...lines, contact: 'Tel. 030 23125 108' } });
  assert.deepEqual(mailRecipient(noMail, pdf), { to: 'verwaltung@kiessling-partner.example', source: 'Aus dem Kundenprofil „Hausverwaltung Kießling & Partner mbB“; das Dokument selbst nennt keine E-Mail.' });
  assert.deepEqual(mailRecipient(noMail, { structured: false }), { to: '', source: 'Beim Empfänger ist keine E-Mail-Adresse hinterlegt.' });
});

test('the sender e-mail and its electronic address follow the contact lines the same way, a routing address stays', () => {
  const copied = invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, email: 'rechnung@muster-haustechnik.example', electronicAddress: 'rechnung@muster-haustechnik.example', electronicAddressScheme: 'EM' } } });
  const moved = withContact(copied, 'seller', 'Tel. 030 23125 000\nbuero@muster-haustechnik.example');
  assert.equal(moved.einvoice.seller.email, undefined);
  assert.equal(moved.einvoice.seller.electronicAddress, undefined);
  const seller = effectiveParty(moved, 'seller').party;
  assert.equal(seller.email, 'buero@muster-haustechnik.example');
  assert.equal(seller.electronicAddress, 'buero@muster-haustechnik.example');
  assert.equal(moved.einvoice.seller.taxId, '12/345/67890', 'tax number untouched');
  const routed = invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, electronicAddress: 'rechnung@muster-haustechnik.example', electronicAddressScheme: '0204' } } });
  assert.equal(withContact(routed, 'seller', 'buero@muster-haustechnik.example').einvoice.seller.electronicAddress, 'rechnung@muster-haustechnik.example');
});

test('choosing the same customer again overwrites nothing; the profile changes are offered and taken over on request', () => {
  // 1.5.1: the same customer completes the document only. Before, choosing it again replaced address and contact
  // silently; now the changed fields are offered (`profileComparison`) and taken over field by field.
  const legacy = invoice({ customerId: 'k', recipient: { name: kiessling.name, address: kiessling.address, contact: kiessling.contact }, einvoice: { ...invoice().einvoice, buyer: { email: 'verwaltung@kiessling-partner.example' }, output: 'zugferd' } });
  const moved = { ...kiessling, address: 'Neue Straße 2\n12355 Musterstadt', contact: 'Tel. 030 23125 108\nbuchhaltung@kiessling-partner.example', email: 'buchhaltung@kiessling-partner.example' };
  const again = withCustomer(legacy, moved, 0.19, []);
  assert.equal(again.recipient.address, kiessling.address, 'nothing overwritten');
  assert.equal(again.einvoice.output, 'zugferd', 'same customer: the chosen output stays');
  const offered = profileComparison(again, moved);
  assert.deepEqual(offered.map((entry) => [entry.key, entry.kind]), [['address', 'conflict'], ['contact', 'conflict']]);
  const updated = applyProfileFields(again, moved, ['address', 'contact']);
  assert.equal(updated.recipient.address, 'Neue Straße 2\n12355 Musterstadt');
  assert.equal(buyerEmail(updated), 'buchhaltung@kiessling-partner.example', 'the copied e-mail follows the new contact lines');
  const other = withCustomer(legacy, bezirksamt, 0.19, []);
  assert.equal(other.einvoice.output, undefined);
  assert.equal(other.einvoice.buyerReference, '04011000-1234512345-06');
  assert.equal(other.einvoice.iban, 'DE02120300000000202051', 'own bank details stay');
});

test('a structured address copied into the e-invoice follows the address lines, a deviating one stays', () => {
  // Found while re-checking audit H-2 (comparison after a profile change): a duplicate of an older invoice whose
  // E-Rechnung tab held the address a second time. Taking the new address over from the profile changed the printed
  // lines only; the XML kept „Rathausplatz 1“.
  const copy = { street: 'Rathausplatz 1', postalCode: '12345', city: 'Musterstadt', countryCode: 'DE' };
  const old = invoice({ customerId: 'b', recipient: { name: bezirksamt.name, address: bezirksamt.address, contact: bezirksamt.contact }, einvoice: { ...invoice().einvoice, buyer: { ...copy, vatId: 'DE298765431' }, buyerReference: bezirksamt.buyerReference } });
  const moved = { ...bezirksamt, address: 'Rathausplatz 2\n12345 Musterstadt' };
  const offered = profileComparison(old, moved);
  assert.deepEqual(offered.map((entry) => [entry.key, entry.kind]), [['address', 'conflict']]);
  const applied = applyProfileFields(old, moved, ['address']);
  assert.equal(applied.recipient.address, 'Rathausplatz 2\n12345 Musterstadt');
  assert.deepEqual(applied.einvoice.buyer, { vatId: 'DE298765431' }, 'the copy is gone, the VAT ID stays');
  const party = effectiveParty(applied, 'buyer').party;
  assert.deepEqual([party.street, party.postalCode, party.city, party.countryCode], ['Rathausplatz 2', '12345', 'Musterstadt', 'DE']);
  const prepared = prepareEInvoice({ ...applied, invoiceNumber: '2026-040' }, 'xrechnung');
  assert.equal(prepared.ok, true, JSON.stringify(prepared.errors));
  assert.equal(prepared.document.buyer.street, 'Rathausplatz 2', 'the XML carries the new street');
  assert.deepEqual(profileComparison(applied, moved), [], 'nothing left to compare');

  // Typed by hand, keystroke by keystroke: the same.
  let typed = old;
  for (const text of ['Rathausplatz ', 'Rathausplatz 2', 'Rathausplatz 2\n12345 Musterstadt']) typed = withAddress(typed, 'buyer', text);
  assert.equal(effectiveParty(typed, 'buyer').party.street, 'Rathausplatz 2');
  // A change that reads the same (spaces) keeps the stored values untouched.
  assert.equal(withAddress(old, 'buyer', 'Rathausplatz 1 \n12345  Musterstadt').einvoice, old.einvoice);

  // A structured address entered as a deviation (a P.O. box for invoices) stays as a whole.
  const box = invoice({ recipient: { name: bezirksamt.name, address: bezirksamt.address, contact: '' }, einvoice: { ...invoice().einvoice, buyer: { street: 'Postfach 12 34', postalCode: '12345', city: 'Musterstadt' } } });
  assert.deepEqual(withAddress(box, 'buyer', 'Rathausplatz 2\n12345 Musterstadt').einvoice.buyer, box.einvoice.buyer);
  // A country the lines did not state stays when the new lines do not state one either.
  const vienna = invoice({ recipient: { name: 'Wiener Kunde', address: 'Ring 1\n1010 Wien', contact: '' }, einvoice: { ...invoice().einvoice, buyer: { street: 'Ring 1', postalCode: '1010', city: 'Wien', countryCode: 'AT' } } });
  const viennaMoved = withAddress(vienna, 'buyer', 'Ring 3\n1010 Wien');
  assert.deepEqual(viennaMoved.einvoice.buyer, { countryCode: 'AT' });
  assert.equal(effectiveParty(viennaMoved, 'buyer').party.street, 'Ring 3');
  // The sender side behaves the same.
  const seller = invoice({ einvoice: { ...invoice().einvoice, seller: { ...invoice().einvoice.seller, street: 'Musterstraße 12', postalCode: '12345', city: 'Musterstadt' } } });
  const sellerMoved = withAddress(seller, 'seller', 'Werkstattweg 4\n12345 Musterstadt');
  assert.equal(effectiveParty(sellerMoved, 'seller').party.street, 'Werkstattweg 4');
  assert.equal(sellerMoved.einvoice.seller.taxId, '12/345/67890', 'tax number untouched');
});

// ── Readiness per output ─────────────────────────────────────────────────────────────────────────────────────────

test('the suggested output follows the buyer reference of invoice or customer, never invents one', () => {
  assert.equal(readiness.suggestedFormat({ einvoice: {} }), 'zugferd');
  assert.equal(readiness.suggestedFormat({ einvoice: {} }, { buyerReference: '04011000-1234512345-06' }), 'xrechnung');
  assert.equal(readiness.suggestedFormat({ einvoice: { buyerReference: ' 04011000-12345-03 ' } }), 'xrechnung');
  const taken = withCustomer(invoice(), kiessling, 0.19, []);
  assert.equal(taken.einvoice.buyerReference, undefined, 'no reference made up for a customer without one');
});

test('an XRechnung draft without BT-10 has exactly one open detail, at the reference field in the recipient area', () => {
  const draft = invoice({ recipient: { name: kiessling.name, address: kiessling.address, contact: kiessling.contact }, einvoice: { ...invoice().einvoice, output: 'xrechnung' } });
  const result = readiness.readinessFor(draft, 'xrechnung');
  assert.equal(result.ready, false);
  assert.deepEqual(result.open.map((item) => [item.control, item.area, item.label]), [['einvoice.buyerReference', 'recipient', 'Leitweg-ID oder Käuferreferenz']]);
  assert.deepEqual(result.later.map((item) => item.field), ['invoiceNumber'], 'the number of a draft comes with issuing');
  const fixed = readiness.readinessFor({ ...draft, einvoice: { ...draft.einvoice, buyerReference: '04011000-12345-03' } }, 'xrechnung');
  assert.equal(fixed.ready, true);
  // The same invoice is ready for ZUGFeRD and the plain PDF, which do not need BT-10.
  assert.equal(readiness.readinessFor(draft, 'zugferd').ready, true);
  assert.equal(readiness.readinessFor(draft, 'pdf').ready, true);
});

test('several gaps are listed in the order of the form, so the primary action jumps from the top down', () => {
  const draft = invoice({
    recipient: { name: kiessling.name, address: kiessling.address, contact: kiessling.contact },
    lineItems: [line('a', 2, 49.9, 'Wartung Gas-Brennwerttherme'), line('b', 1, 20.2, ''), line('c', 1, 10, '')],
    einvoice: { ...invoice().einvoice, iban: undefined, output: 'xrechnung' },
  });
  const result = readiness.readinessFor(draft, 'xrechnung');
  // The validator reports the bank details before the positions; the mask must not jump Kunde → Zahlung → Leistungen.
  assert.deepEqual(result.open.map((item) => [item.area, item.control]), [
    ['recipient', 'einvoice.buyerReference'],
    ['items', 'lineItems.1.description'],
    ['items', 'lineItems.2.description'],
    ['payment', 'einvoice.iban'],
  ]);
  const byArea = readiness.openByArea(result);
  assert.deepEqual([byArea.recipient.length, byArea.items.length, byArea.payment.length], [1, 2, 1]);
});

test('fields map to their area and control; the plain PDF checks the basic details only', () => {
  assert.equal(readiness.areaOf('lineItems.1.description'), 'items');
  assert.equal(readiness.areaOf('einvoice.iban'), 'payment');
  assert.equal(readiness.areaOf('einvoice.serviceDate'), 'details');
  assert.equal(readiness.controlFor('einvoice.buyer.street', { einvoice: {} }), 'recipient.address');
  assert.equal(readiness.controlFor('einvoice.buyer.street', { einvoice: { buyer: { street: 'Alt 1' } } }), 'einvoice.buyer.street');
  assert.equal(readiness.controlFor('einvoice.seller.electronicAddress', { einvoice: {} }), 'sender.contact');
  assert.equal(readiness.controlFor('lineItems.3', { einvoice: {} }), 'lineItems.3.description');
  const empty = invoice({ lineItems: [], einvoice: {}, sender: { name: 'Muster Haustechnik GmbH', address: 'Musterstraße 12\n12345 Musterstadt', contact: '' } });
  const pdf = readiness.readinessFor(empty, 'pdf');
  assert.deepEqual(pdf.open.map((item) => item.control).sort(), ['buyer', 'einvoice.seller.taxId', 'positionen', 'recipient.address'].map((field) => readiness.controlFor(field, empty)).sort());
  // A tax number typed into the footer is on the paper as well.
  assert.equal(readiness.readinessFor({ ...empty, footerText: 'Steuernummer 12/345/67890' }, 'pdf').open.some((item) => item.field === 'einvoice.seller.taxId'), false);
});

test('the chosen output is an optional, additive field that 1.4 data never needs', () => {
  const data = (output) => ({ schemaVersion: 1, settings: {}, customers: [], products: [], invoices: [{ ...invoice({ invoiceNumber: '2026-1' }), einvoice: { ...invoice().einvoice, ...(output === undefined ? {} : { output }) } }] });
  assert.equal(isValidPersistedData(data(undefined)), true);
  for (const output of ['pdf', 'zugferd', 'xrechnung']) assert.equal(isValidPersistedData(data(output)), true, output);
  assert.equal(isValidPersistedData(data('excel')), false);
});
