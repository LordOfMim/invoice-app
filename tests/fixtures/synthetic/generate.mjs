#!/usr/bin/env node
// Deterministic synthetic data set for compatibility, migration and screenshot tests (never real customer data).
//
//   node tests/fixtures/synthetic/generate.mjs            writes dataset.json, dataset-v1.4.0.json,
//                                                         declaration-defaults.json, files/ and manifest.json
//
// The company "Muster Haustechnik GmbH" and every customer are invented. Bank details use the officially documented
// example IBAN DE02 1203 0000 0000 2020 51 and are labelled as example data wherever they are printed. E-mail
// addresses use the reserved .example / example.com domains. All dates are fixed around REFERENCE_DATE; tests that
// show statuses (overdue, due soon) freeze the clock to that day (see tests/harness/app-harness.cjs).
//
// The written dataset.json is in the canonical form of the current app (`parsePersistedData` of src/lib/storage/
// store.ts), so the desktop app adopts it without a schema-adoption rewrite. Run check.mjs to verify it against
// v1.4.0 and main.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { logoPng, measurementPdf, photoPng, signaturePng } from './images.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

export const SEED = 20261205;
export const REFERENCE_DATE = '2026-12-05';
/** Wall clock the harness freezes the renderer to (local time Europe/Berlin). */
export const REFERENCE_TIME = '2026-12-05T10:00:00+01:00';
export const EXAMPLE_IBAN = 'DE02120300000000202051';
const LEITWEG_ID = '04011000-1234512345-06';

// ── Deterministic helpers ─────────────────────────────────────────────────────────────────────────────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const randInt = (min, max) => min + Math.floor(rng() * (max - min + 1));
function uuid() {
  const bytes = Array.from({ length: 16 }, () => Math.floor(rng() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const minDate = (a, b) => (a < b ? a : b);
const stamp = (date, time = '08:30:00') => `${date}T${time}.000Z`;
const euro = (value) => `${value.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')} €`;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// ── Files (logo, signature, attachments) ──────────────────────────────────────────────────────────────────────

const FILE_SOURCES = [
  { key: 'logo', name: 'logo-muster-haustechnik.png', type: 'image/png', bytes: logoPng(), usage: 'settings.defaultLogoFile' },
  { key: 'logoMono', name: 'logo-muster-haustechnik-mono.png', type: 'image/png', bytes: logoPng({ mono: true }), usage: 'quote logoFile override' },
  { key: 'signature', name: 'unterschrift-erika-mustermann.png', type: 'image/png', bytes: signaturePng(), usage: 'fachunternehmer-defaults.signatureFile' },
  { key: 'photo', name: 'foto-heizkoerper.png', type: 'image/png', bytes: photoPng(), usage: 'invoice attachments (stored once, used twice)' },
  { key: 'measurement', name: 'aufmass-heizkoerper-2og.pdf', type: 'application/pdf', bytes: measurementPdf(), usage: 'invoice attachment' },
];
const FILES = Object.fromEntries(FILE_SOURCES.map((file) => [file.key, { ...file, ref: { id: sha256(file.bytes), type: file.type, size: file.bytes.length } }]));

// ── Company and settings ──────────────────────────────────────────────────────────────────────────────────────

const COMPANY = 'Muster Haustechnik GmbH';
const SENDER = {
  name: COMPANY,
  address: 'Musterstraße 12\n12345 Musterstadt',
  contact: 'Tel. 030 23125 000\nrechnung@muster-haustechnik.example\nwww.muster-haustechnik.example',
};
// Address before the move in January 2026: invoices of 2025 keep it (history is never rewritten).
const SENDER_2025 = { ...SENDER, address: 'Musterstraße 10\n12345 Musterstadt', contact: 'Tel. 030 23125 000\ninfo@muster-haustechnik.example' };
const FOOTER_LEFT = 'Muster Haustechnik GmbH · Geschäftsführerin: Erika Mustermann\nAmtsgericht Musterstadt HRB 12345 · USt-IdNr. DE123456789';
const FOOTER_RIGHT = 'Beispielbank (Testdaten) · BIC BYLADEM1001\nIBAN DE02 1203 0000 0000 2020 51 (offizielle Beispiel-IBAN)';
const FOOTER_2025 = 'Muster Haustechnik GmbH · Musterstraße 10 · 12345 Musterstadt · Beispielbank (Testdaten) · IBAN DE02 1203 0000 0000 2020 51 (Beispiel-IBAN)';
const DEFAULT_EINVOICE = {
  seller: {
    street: 'Musterstraße 12', postalCode: '12345', city: 'Musterstadt', countryCode: 'DE',
    email: 'rechnung@muster-haustechnik.example', electronicAddress: 'rechnung@muster-haustechnik.example', electronicAddressScheme: 'EM',
    vatId: 'DE123456789', taxId: '12/345/67890', contactName: 'Erika Mustermann', contactPhone: '030 23125 000',
  },
  paymentMeansCode: '58',
  iban: EXAMPLE_IBAN,
  bic: 'BYLADEM1001',
  accountName: COMPANY,
};
const TEXTS = {
  documentTitle: 'Rechnung', senderHeading: 'Absender', recipientHeading: 'Empfänger',
  invoiceNumberLabel: 'Rechnungsnummer', invoiceDateLabel: 'Rechnungsdatum', dueDateLabel: 'Fällig am',
  itemsDescriptionLabel: 'Beschreibung', itemsQuantityLabel: 'Menge', itemsUnitPriceLabel: 'Einzelpreis',
  itemsTaxRateLabel: 'MwSt.', itemsLineTotalLabel: 'Summe', subtotalLabel: 'Zwischensumme', taxTotalLabel: 'Steuer',
  totalLabel: 'Gesamt', notesHeading: 'Hinweise', footerHeading: '',
};
const QUOTE_TEXTS = { documentTitle: 'Angebot', invoiceNumberLabel: 'Angebotsnummer', invoiceDateLabel: 'Angebotsdatum', dueDateLabel: 'Gültig bis' };
const CREDIT_TEXTS = {
  documentTitle: 'Gutschrift', creditNoteNumberLabel: 'Gutschriftnummer', creditNoteDateLabel: 'Datum',
  linkedInvoiceLabel: 'Zu Rechnung', reasonLabel: 'Grund', amountLabel: 'Betrag', footerHeading: 'Hinweise',
};
const DEFAULT_LAYOUT = {
  showLogo: true, logoPosition: 'left', logoSize: 'medium', logoMaxHeight: 80, logoFitMode: 'contain',
  showFooter: true, senderPosition: 'left', recipientPosition: 'right',
};
const layout = (templateId = 'classic', extra = {}) => ({ templateId, ...DEFAULT_LAYOUT, ...extra });
const REVERSE_CHARGE_NOTE = 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG).';
const DECLARATION_BODY_TEXT =
  'Die von uns ausgeführten Arbeiten an den oben genannten Bauvorhaben wurden nach den anerkannten Regeln der Technik, ' +
  'sowie nach den DIN-Normen und Herstellervorschrift fachgerecht eingebaut.';

const settings = {
  schemaVersion: 1,
  language: 'de',
  currency: 'EUR',
  defaultTaxRate: 0.19,
  defaultSender: { ...SENDER },
  defaultEInvoice: structuredClone(DEFAULT_EINVOICE),
  defaultFooterText: '',
  // Added in 1.4.1 (main). v1.4.0 keeps unknown settings untouched; dataset-v1.4.0.json leaves them out.
  defaultFooterLeftText: FOOTER_LEFT,
  defaultFooterRightText: FOOTER_RIGHT,
  defaultTemplateId: 'classic',
  defaultLayout: { ...DEFAULT_LAYOUT },
  defaultLogoFile: FILES.logo.ref,
  pdfFilenamePattern: 'Rechnung-{invoiceNumber}.pdf',
  defaultTexts: { ...TEXTS },
  backupEnabled: false,
  lastBackupDate: '2026-11-28',
  dashboardPeriod: 'month',
  backgroundChoice: 'auto',
  uiScale: 'normal',
  defaultPaymentTermDays: 14,
};

// ── Customers ─────────────────────────────────────────────────────────────────────────────────────────────────

const CUSTOMER_SPECS = [
  { key: 'baeckerei', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Bäckerei Krümelmann GmbH & Co. KG', address: 'Brotgasse 7\n12345 Musterstadt', contact: 'Frau Annegret Krümelmann\nTel. 030 23125 101', email: 'buchhaltung@kruemelmann.example', phone: '030 23125 101', taxId: 'DE811111110', created: '2025-03-14' },
  { key: 'weissgerber', kind: 'privat', salutation: 'Sehr geehrter Herr Weißgerber', name: 'Jürgen Weißgerber', address: 'Am Mühlbach 3a\n12347 Musterstadt', contact: 'Tel. 030 23125 102\nj.weissgerber@example.com', email: 'j.weissgerber@example.com', phone: '030 23125 102', created: '2025-05-02' },
  { key: 'lindqvist', kind: 'privat', salutation: 'Sehr geehrte Frau Lindqvist-Öztürk, sehr geehrter Herr Lindqvist-Öztürk', name: 'Ayşe und Björn Lindqvist-Öztürk', address: 'Höhenweg 112\n23456 Beispielhausen', contact: 'Tel. 0421 23125 103\nfamilie.lo@example.com', email: 'familie.lo@example.com', notes: 'Hund im Haus – vor Arbeitsbeginn klingeln und warten. Schlüssel bei Nachbarin Frau Köhler (Nr. 110).', created: '2025-06-20' },
  { key: 'genossenschaft', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Wohnungsbaugenossenschaft „Grüne Höfe“ Musterstadt-Friedrichsfelde-Nord eG – Technische Abteilung Instandhaltung und Modernisierung', address: 'Genossenschaftsring 1–5\nHaus C, 3. Obergeschoss\n12349 Musterstadt', contact: 'Herr Dipl.-Ing. Hans-Joachim Großkopf-Bräutigam\nTel. 030 23125 104\ntechnik@gruene-hoefe.example', email: 'technik@gruene-hoefe.example', phone: '030 23125 104', taxId: 'DE298765431', notes: 'Rechnungen bitte immer mit Bauvorhaben und Hausnummer; Abschläge laut Zahlungsplan vom 20.10.2025.', created: '2025-09-30' },
  { key: 'behoerde', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Bezirksamt Musterstadt – Fachbereich Hochbau und Gebäudemanagement', address: 'Rathausplatz 1\n12345 Musterstadt', contact: 'Sachgebiet Haustechnik\nTel. 030 23125 105\ne-rechnung@bezirksamt-musterstadt.example', email: 'e-rechnung@bezirksamt-musterstadt.example', phone: '030 23125 105', buyerReference: LEITWEG_ID, notes: 'Öffentlicher Auftraggeber: Rechnungen nur als XRechnung mit Leitweg-ID.', created: '2025-11-03' },
  { key: 'schaefer', kind: 'firma', salutation: 'Sehr geehrter Herr Schäfer', name: 'Schäfer Bauunternehmung GmbH', address: 'Industriestraße 40\n34567 Neudorf an der Probe', contact: 'Bauleitung: Herr Tobias Schäfer\nTel. 0561 23125 106', email: 'bauleitung@schaefer-bau.example', phone: '0561 23125 106', taxId: 'DE276543219', reverseCharge: true, notes: 'Bauleistungen nach § 13b UStG – Freistellungsbescheinigung liegt vor.', created: '2025-11-28' },
  { key: 'groessmann', kind: 'privat', salutation: 'Sehr geehrte Frau Dr. Größmann-Überall', name: 'Dr. Ingrid Größmann-Überall', address: 'Lindenallee 9\n12345 Musterstadt', contact: 'Tel. 030 23125 107\ningrid.groessmann@example.com', email: 'ingrid.groessmann@example.com', created: '2025-07-08' },
  { key: 'kiessling', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Hausverwaltung Kießling & Partner mbB', address: 'Kaiserdamm 88\n12355 Musterstadt', contact: 'Frau Sabine Kießling\nTel. 030 23125 108\nverwaltung@kiessling-partner.example', email: 'verwaltung@kiessling-partner.example', phone: '030 23125 108', taxId: 'DE265432198', created: '2024-11-18' },
  { key: 'celik', kind: 'privat', salutation: 'Sehr geehrter Herr Çelik', name: 'Mehmet Çelik', address: 'Gartenstraße 15, Hinterhaus\n23458 Beispielhausen', contact: 'Tel. 0421 23125 109', phone: '0421 23125 109', created: '2025-11-20' },
  { key: 'zahnarzt', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Zahnarztpraxis Dr. Süß & Kollegen', address: 'Marktplatz 2\n23456 Beispielhausen', contact: 'Praxismanagement Frau Jördis Hübner\nTel. 0421 23125 110', email: 'praxis@dr-suess.example', phone: '0421 23125 110', taxId: 'DE287654320', created: '2025-02-11' },
  { key: 'lefevre', kind: 'privat', salutation: 'Sehr geehrte Frau Lefèvre-Hoffmann', name: 'Renée Lefèvre-Hoffmann', address: 'Schloßstraße 21\n34569 Neudorf an der Probe', contact: 'Tel. 0561 23125 111\nrenee.lh@example.com', email: 'renee.lh@example.com', created: '2026-02-12' },
  { key: 'cafe', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Café Mühlenhof UG (haftungsbeschränkt)', address: 'Mühlenweg 4\n34567 Neudorf an der Probe', contact: 'Inhaber Herr Konstantin Ćosić\nTel. 0561 23125 112', email: 'hallo@cafe-muehlenhof.example', phone: '0561 23125 112', taxId: 'DE299887766', notes: 'Wegen Umbau seit Juli 2026 geschlossen; Wartungsplan pausiert.', created: '2025-12-15' },
  { key: 'wisniewski', kind: 'privat', salutation: 'Sehr geehrter Herr Wiśniewski', name: 'Łukasz Wiśniewski', address: 'Ahornweg 6\n12351 Musterstadt', contact: 'Tel. 030 23125 113\nl.wisniewski@example.com', email: 'l.wisniewski@example.com', created: '2026-01-20' },
  { key: 'aerztehaus', kind: 'firma', salutation: 'Sehr geehrte Damen und Herren', name: 'Ärztehaus am Schloßpark Betriebs-GmbH', address: 'Schloßpark 1–3\n34567 Neudorf an der Probe', contact: 'Facility Management, Herr Øystein Brandtner\nTel. 0561 23125 114\nfm@aerztehaus-schlosspark.example', email: 'fm@aerztehaus-schlosspark.example', phone: '0561 23125 114', taxId: 'DE254321987', created: '2025-10-28' },
];
const customers = CUSTOMER_SPECS.map((spec) => {
  const record = {
    id: uuid(),
    salutation: spec.salutation,
    name: spec.name,
    address: spec.address,
    contact: spec.contact,
    ...(spec.email ? { email: spec.email } : {}),
    ...(spec.phone ? { phone: spec.phone } : {}),
    ...(spec.taxId ? { taxId: spec.taxId } : {}),
    ...(spec.buyerReference ? { buyerReference: spec.buyerReference } : {}),
    ...(spec.notes ? { notes: spec.notes } : {}),
    ...(spec.reverseCharge ? { reverseCharge: true } : {}),
    createdAt: stamp(spec.created, '09:00:00'),
    updatedAt: stamp(spec.created, '09:00:00'),
  };
  return { spec, record };
});
const C = Object.fromEntries(customers.map(({ spec, record }) => [spec.key, { ...record, kind: spec.kind }]));
const party = (customer) => ({ salutation: customer.salutation, name: customer.name, address: customer.address, contact: customer.contact });

// ── Products ──────────────────────────────────────────────────────────────────────────────────────────────────

const PRODUCT_SPECS = {
  monteur: { name: 'Arbeitsstunde Monteur', description: 'Arbeitszeit Monteur Heizung/Sanitär', unit: 'Std', unitPrice: 68, category: 'Arbeitszeit', labor: true },
  meister: { name: 'Arbeitsstunde Meister', description: 'Arbeitszeit Meister', unit: 'Std', unitPrice: 82, category: 'Arbeitszeit', labor: true },
  azubi: { name: 'Arbeitsstunde Auszubildende/r', description: 'Arbeitszeit Auszubildende/r', unit: 'Std', unitPrice: 34, category: 'Arbeitszeit', labor: true },
  anfahrt: { name: 'Anfahrtspauschale', description: 'Anfahrt im Stadtgebiet', unit: 'pauschal', unitPrice: 45, category: 'Pauschalen', labor: true },
  notdienst: { name: 'Notdienstzuschlag', description: 'Zuschlag Notdienst (nachts, an Sonn- und Feiertagen)', unit: 'pauschal', unitPrice: 95, category: 'Pauschalen', labor: true },
  wartungGas: { name: 'Wartung Gas-Brennwerttherme', description: 'Jährliche Wartung Gas-Brennwerttherme inkl. Abgasmessung, Reinigung des Wärmetauschers und Funktionsprüfung', unit: 'pauschal', unitPrice: 189, category: 'Wartung', labor: true },
  wartungWp: { name: 'Wartung Wärmepumpe', description: 'Jahreswartung Luft-Wasser-Wärmepumpe inkl. Dichtheitsprüfung Kältekreis und Protokoll', unit: 'pauschal', unitPrice: 249, category: 'Wartung', labor: true },
  thermostat: { name: 'Thermostatventil', description: 'Thermostatkopf mit Ventilunterteil, voreinstellbar', unit: 'Stück', unitPrice: 24.9, category: 'Material' },
  heizkoerper: { name: 'Kompaktheizkörper Typ 22 / 600 / 1000', description: 'Kompaktheizkörper Typ 22, Bauhöhe 600 mm, Baulänge 1000 mm, weiß', unit: 'Stück', unitPrice: 289, category: 'Material' },
  spuelkasten: { name: 'Reparaturset Spülkasten', description: 'Reparaturset Unterputz-Spülkasten (Füllventil, Ablaufventil, Dichtungen)', unit: 'Stück', unitPrice: 39.5, category: 'Material' },
  kleinmaterial: { name: 'Kleinmaterial', description: 'Kleinmaterial: Dichtungen, Hanf, Fittings, Befestigungsmaterial', unit: 'pauschal', unitPrice: 12.5, category: 'Material' },
  rohrreinigung: { name: 'Rohrreinigung maschinell', description: 'Maschinelle Rohrreinigung inkl. Kamerabefahrung bis 15 m', unit: 'pauschal', unitPrice: 149, category: 'Pauschalen', labor: true },
  abgleich: { name: 'Hydraulischer Abgleich je Heizkörper', description: 'Hydraulischer Abgleich nach Verfahren B je Heizkörper inkl. Berechnung und Einstellung', unit: 'Stück', unitPrice: 35, category: 'Wartung', labor: true },
  entsorgung: { name: 'Entsorgung Altgerät', description: 'Abbau, Abtransport und fachgerechte Entsorgung des Altgeräts', unit: 'pauschal', unitPrice: 60, category: 'Pauschalen' },
  rohr: { name: 'Mehrschichtverbundrohr 16 × 2 mm', description: 'Mehrschichtverbundrohr 16 × 2 mm inkl. Pressfittings', unit: 'm', unitPrice: 7.8, category: 'Material' },
  fettabscheider: { name: 'Kontrolle Fettabscheider', description: 'Monatliche Eigenkontrolle Fettabscheider mit Protokoll nach DIN 4040-100', unit: 'pauschal', unitPrice: 85, category: 'Wartung', labor: true },
};
const productList = Object.entries(PRODUCT_SPECS).map(([key, spec], index) => ({
  key,
  record: {
    id: uuid(), name: spec.name, description: spec.description, unit: spec.unit, unitPrice: spec.unitPrice, taxRate: 0.19,
    category: spec.category, createdAt: stamp(addDays('2025-01-06', index), '07:45:00'), updatedAt: stamp(addDays('2025-01-06', index), '07:45:00'),
  },
}));
const P = Object.fromEntries(productList.map(({ key, record }) => [key, record]));

// ── Tags and template variant ─────────────────────────────────────────────────────────────────────────────────

const TAG_SPECS = {
  wartung: ['Wartungsvertrag', '#3b82f6'],
  notdienst: ['Notdienst', '#ef4444'],
  lindenhof: ['Neubau Lindenhof', '#22c55e'],
  bad: ['Badsanierung', '#a855f7'],
  beg: ['Förderung BEG', '#f59e0b'],
  strang: ['Strangsanierung Haus C', '#06b6d4'],
};
const tags = Object.entries(TAG_SPECS).map(([key, [name, color]], index) => ({ key, record: { id: uuid(), name, color, createdAt: stamp(addDays('2025-09-01', index * 9), '10:00:00') } }));
const T = Object.fromEntries(tags.map(({ key, record }) => [key, record]));

const templateVariant = {
  id: uuid(),
  name: 'Klassisch kompakt mit Akzent',
  baseTemplateId: 'classic',
  customization: {
    fontSizeScale: 0.95, lineSpacing: 1.3, tablePadding: 'compact', showTaxColumn: true, showQuantityColumn: true,
    showUnitPriceColumn: true, footerColumns: 2, headerStyle: 'underlined', accentColor: '#0f766e',
  },
  createdAt: stamp('2026-03-10', '16:20:00'),
  updatedAt: stamp('2026-03-10', '16:20:00'),
};

// ── Line items ────────────────────────────────────────────────────────────────────────────────────────────────

/** `["monteur", 2]`, `["thermostat", 3, { description }]`, `{ text, qty, unit, price }`, `{ header }`, `{ subheader }`. */
function lineItem(spec) {
  if (spec.header !== undefined || spec.subheader !== undefined) {
    return { id: uuid(), type: spec.header !== undefined ? 'header' : 'subheader', positionNumber: spec.pos ?? '', description: spec.header ?? spec.subheader, quantity: 0, unitPrice: 0 };
  }
  if (Array.isArray(spec)) {
    const [key, quantity, extra = {}] = spec;
    const product = P[key];
    return {
      id: uuid(), type: 'item', positionNumber: extra.pos ?? '', description: extra.description ?? product.description, quantity,
      unit: product.unit, unitPrice: extra.price ?? product.unitPrice, taxRate: 0.19, productId: product.id, labor: PRODUCT_SPECS[key].labor,
    };
  }
  return { id: uuid(), type: 'item', positionNumber: spec.pos ?? '', description: spec.text, quantity: spec.qty, unit: spec.unit, unitPrice: spec.price, taxRate: spec.taxRate ?? 0.19, labor: spec.labor };
}
const stripLabor = (items) => items.map(({ labor, ...item }) => item);
function totals(items) {
  let subtotal = 0, taxTotal = 0, laborGross = 0;
  for (const item of items) {
    if (item.type !== 'item') continue;
    const net = roundMoney(item.quantity * item.unitPrice);
    const tax = roundMoney(net * (item.taxRate ?? 0));
    subtotal += net; taxTotal += tax;
    if (item.labor) laborGross += net + tax;
  }
  subtotal = roundMoney(subtotal); taxTotal = roundMoney(taxTotal);
  return { subtotal, taxTotal, total: roundMoney(subtotal + taxTotal), laborGross: roundMoney(laborGross) };
}

// ── Invoices ──────────────────────────────────────────────────────────────────────────────────────────────────

const recurring = { wartung: uuid(), waermepumpe: uuid(), cafe: uuid() };

/*
 * Issued invoices in date order; numbers are assigned per year (2025 continues at 041, 2026 starts at 001).
 * status: paid | paidFlag (legacy: paid without payments) | partial | open | overdue | storno | credited
 */
const ISSUED = [
  { key: 'w25-1', date: '2025-10-06', customer: 'weissgerber', status: 'paid', lines: [['anfahrt', 1], ['monteur', 2], ['thermostat', 2], ['kleinmaterial', 1]], method: 'bank_transfer' },
  { key: 'k25-1', date: '2025-10-14', customer: 'kiessling', status: 'paidFlag', due: 30, lines: [['rohrreinigung', 1], ['monteur', 1.5], { text: 'Strang Nord, Hausnummer 88 – Küchenstrang 1. bis 4. OG', qty: 1, unit: 'pauschal', price: 0 }] },
  { key: 'b25-1', date: '2025-10-27', customer: 'baeckerei', status: 'paid', lines: [['wartungGas', 1], ['kleinmaterial', 1]], method: 'bank_transfer' },
  { key: 'l25-1', date: '2025-11-04', customer: 'lindqvist', status: 'paid', lines: [['heizkoerper', 2], ['thermostat', 2], ['monteur', 6], ['azubi', 6], ['entsorgung', 1]], method: 'bank_transfer' },
  { key: 'g-adv1', date: '2025-11-12', customer: 'genossenschaft', status: 'paid', kind: 'advance', due: 21, project: 'Strangsanierung Genossenschaftsring 3, Haus C', tags: ['strang'], lines: [{ text: '1. Abschlagszahlung gemäß Zahlungsplan vom 20.10.2025: 30 % der Auftragssumme von 48.000,00 € netto', qty: 1, unit: 'pauschal', price: 14400 }] },
  { key: 'c25-1', date: '2025-11-20', customer: 'celik', status: 'paid', tags: ['notdienst'], lines: [['notdienst', 1], ['anfahrt', 1], ['monteur', 2.5], ['rohr', 3.5], ['kleinmaterial', 1]], method: 'cash', note: 'Rohrbruch in der Küche am Sonntagabend, provisorisch abgedichtet und Leitung erneuert.' },
  { key: 'a25-1', date: '2025-12-02', customer: 'aerztehaus', status: 'paid', lines: [['abgleich', 24], ['thermostat', 24, { price: 24.9 }], ['meister', 3]], method: 'bank_transfer' },
  { key: 's25-1', date: '2025-12-10', customer: 'schaefer', status: 'paid', reverseCharge: true, project: 'BV Lindenhof, Haus A – Rohinstallation Sanitär', tags: ['lindenhof'], lines: [['monteur', 64], ['azubi', 32], ['rohr', 180, { price: 8 }], { text: 'Vorwandelemente WC inkl. Befestigung', qty: 12, unit: 'Stück', price: 142 }] },
  { key: 'gr25-1', date: '2025-12-18', customer: 'groessmann', status: 'paid', twoPayments: true, tags: ['bad'], project: 'Badsanierung Obergeschoss', big: true },
  { key: 'cafe-1', date: '2026-01-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'k-q1', date: '2026-01-15', customer: 'kiessling', status: 'paid', recurring: 'wartung', due: 30, tags: ['wartung'], lines: [['wartungGas', 4, { description: 'Wartung Gas-Brennwertthermen Kaiserdamm 88, Wohnungen 1–4 (Quartal I)' }], ['anfahrt', 1]] },
  { key: 'g-adv2', date: '2026-01-22', customer: 'genossenschaft', status: 'paid', kind: 'advance', due: 21, project: 'Strangsanierung Genossenschaftsring 3, Haus C', tags: ['strang'], lines: [{ text: '2. Abschlagszahlung gemäß Zahlungsplan vom 20.10.2025: 30 % der Auftragssumme von 48.000,00 € netto', qty: 1, unit: 'pauschal', price: 14400 }] },
  { key: 'wi-storno', date: '2026-01-27', customer: 'wisniewski', status: 'storno', lines: [['anfahrt', 1], ['monteur', 1], ['spuelkasten', 1]] },
  { key: 'wi-1', date: '2026-01-29', customer: 'wisniewski', status: 'paid', lines: [['anfahrt', 1], ['monteur', 1], ['spuelkasten', 1]], note: 'Ersetzt Rechnung 2026-004 (storniert wegen falscher Anschrift).' },
  { key: 'cafe-2', date: '2026-02-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'le-1', date: '2026-02-19', customer: 'lefevre', status: 'paid', method: 'paypal', lines: [['wartungGas', 1], { text: 'Zündelektrode mit Dichtung (Ersatzteil)', qty: 1, unit: 'Stück', price: 38.4 }, ['anfahrt', 1]] },
  { key: 'z-wp', date: '2026-03-02', customer: 'zahnarzt', status: 'paid', recurring: 'waermepumpe', lines: [['wartungWp', 1], ['anfahrt', 1]], einvoiceReady: ['zugferd'] },
  { key: 'cafe-3', date: '2026-03-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'amt-1', date: '2026-03-24', customer: 'behoerde', status: 'paid', due: 30, project: 'Rathaus Musterstadt, Heizzentrale', lines: [{ text: 'Wartung Heizzentrale Rathaus (2 Gas-Brennwertkessel je 120 kW) inkl. Abgasmessung', qty: 2, unit: 'Stück', price: 420 }, { text: 'Prüfung Druckhaltung und Sicherheitsventile', qty: 1, unit: 'pauschal', price: 165 }, ['meister', 2]], einvoiceReady: ['xrechnung', 'zugferd'] },
  { key: 'cafe-4', date: '2026-04-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'k-q2', date: '2026-04-15', customer: 'kiessling', status: 'paid', recurring: 'wartung', due: 30, tags: ['wartung'], lines: [['wartungGas', 4, { description: 'Wartung Gas-Brennwertthermen Kaiserdamm 88, Wohnungen 5–8 (Quartal II)' }], ['anfahrt', 1]] },
  { key: 's-b', date: '2026-04-28', customer: 'schaefer', status: 'paid', reverseCharge: true, project: 'BV Lindenhof, Haus B – Heizung und Sanitär', tags: ['lindenhof'], lines: [['monteur', 80], ['azubi', 40], { text: 'Fußbodenheizungsverteiler 8 Heizkreise inkl. Schrank', qty: 6, unit: 'Stück', price: 465 }, { text: 'Systemrohr Fußbodenheizung 16 × 2 mm', qty: 1200, unit: 'm', price: 2 }], einvoiceReady: ['zugferd'] },
  { key: 'cafe-5', date: '2026-05-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'g-final', date: '2026-05-19', customer: 'genossenschaft', status: 'partial', kind: 'final', project: 'Strangsanierung Genossenschaftsring 3, Haus C', tags: ['strang'], partial: [[20000, 21, 'Teilzahlung laut Freigabe Bauleitung']], finalLines: true },
  { key: 'w-gs', date: '2026-05-26', customer: 'weissgerber', status: 'credited', lines: [['anfahrt', 1], ['monteur', 3], ['heizkoerper', 1], ['entsorgung', 1]] },
  { key: 'cafe-6', date: '2026-06-05', customer: 'cafe', status: 'paid', recurring: 'cafe', lines: [['fettabscheider', 1]] },
  { key: 'a-legio', date: '2026-06-17', customer: 'aerztehaus', status: 'paid', lines: [{ text: 'Vorbereitung Legionellenprüfung: Probenahmeventile setzen und Leitungsplan aktualisieren', qty: 1, unit: 'pauschal', price: 380 }, ['monteur', 4], ['kleinmaterial', 2]] },
  { key: 'k-q3', date: '2026-07-15', customer: 'kiessling', status: 'paid', recurring: 'wartung', due: 30, tags: ['wartung'], lines: [['wartungGas', 4, { description: 'Wartung Gas-Brennwertthermen Kaiserdamm 88, Wohnungen 9–12 (Quartal III)' }], ['anfahrt', 1]] },
  { key: 'l-2', date: '2026-07-22', customer: 'lindqvist', status: 'paid', lines: [['wartungGas', 1], ['kleinmaterial', 1]] },
  { key: 'b-overdue', date: '2026-08-11', customer: 'baeckerei', status: 'overdue', lines: [{ text: 'Austausch Sicherheitsgruppe am Warmwasserbereiter Backstube', qty: 1, unit: 'pauschal', price: 186 }, ['monteur', 3], ['anfahrt', 1]], reminders: [[1, '2026-09-08', '2026-09-18'], [2, '2026-09-29', '2026-10-09', 5], [3, '2026-10-20', '2026-10-30', 10, 'Trotz unserer Zahlungserinnerung und der ersten Mahnung konnten wir bislang keinen Zahlungseingang feststellen. Bitte überweisen Sie den offenen Betrag zuzüglich Mahngebühr bis zum 30.10.2026.']] },
  { key: 'c-partial', date: '2026-08-27', customer: 'celik', status: 'partial', tags: ['notdienst'], lines: [['notdienst', 1], ['anfahrt', 1], ['monteur', 4], ['rohr', 6], ['kleinmaterial', 2]], partial: [[150, 9, 'Rate 1 von 3'], [150, 39, 'Rate 2 von 3']] },
  { key: 'gr-overdue', date: '2026-09-08', customer: 'groessmann', status: 'overdue', lines: [['abgleich', 9], ['thermostat', 9], ['meister', 1]], reminders: [[1, '2026-10-06', '2026-10-16']] },
  { key: 'a-att', date: '2026-09-29', customer: 'aerztehaus', status: 'paid', template: 'modern', attachments: [['measurement', 'Aufmaß Heizkörper 2. OG.pdf']], lines: [['heizkoerper', 4], ['thermostat', 4], ['monteur', 7], ['entsorgung', 1]] },
  { key: 'k-q4', date: '2026-10-15', customer: 'kiessling', status: 'paid', recurring: 'wartung', due: 30, tags: ['wartung'], lines: [['wartungGas', 4, { description: 'Wartung Gas-Brennwertthermen Kaiserdamm 88, Wohnungen 13–16 (Quartal IV)' }], ['anfahrt', 1]] },
  { key: 'le-overdue', date: '2026-10-20', customer: 'lefevre', status: 'overdue', lines: [['anfahrt', 1], ['monteur', 2], { text: 'Ausdehnungsgefäß 25 l', qty: 1, unit: 'Stück', price: 79 }] },
  { key: 's-c', date: '2026-10-30', customer: 'schaefer', status: 'partial', reverseCharge: true, template: 'minimal', project: 'BV Lindenhof, Haus C – Heizung und Sanitär', tags: ['lindenhof'], partialShare: 0.95, partialNote: 'Abzüglich 5 % Sicherheitseinbehalt', lines: [['monteur', 72], ['azubi', 36], { text: 'Fußbodenheizungsverteiler 6 Heizkreise inkl. Schrank', qty: 6, unit: 'Stück', price: 398 }] },
  { key: 'amt-2', date: '2026-11-12', customer: 'behoerde', status: 'open', due: 30, project: 'Grundschule am Mühlbach, Sanitärräume', lines: [{ text: 'Austausch Urinal-Druckspüler inkl. Vorabsperrung', qty: 6, unit: 'Stück', price: 185 }, ['monteur', 9], ['entsorgung', 1]], einvoiceReady: ['xrechnung', 'zugferd'] },
  { key: 'z-overdue', date: '2026-11-19', customer: 'zahnarzt', status: 'overdue', lines: [{ text: 'Störungsbeseitigung Wärmepumpe: Austausch Durchflusssensor', qty: 1, unit: 'pauschal', price: 214 }, ['monteur', 2], ['anfahrt', 1]] },
  { key: 'w-open', date: '2026-11-26', customer: 'weissgerber', status: 'open', attachments: [['photo', 'Foto Heizkörper vorher.png']], lines: [['thermostat', 5], ['monteur', 2], ['anfahrt', 1]] },
  { key: 'wi-open', date: '2026-12-01', customer: 'wisniewski', status: 'open', lines: [['wartungGas', 1], ['anfahrt', 1]], einvoiceReady: ['zugferd'] },
];

const BIG_BATH_LINES = [
  { header: 'Rückbau', pos: '01' },
  { text: 'Demontage Sanitärobjekte (WC, Waschtisch, Badewanne) inkl. Abtransport', qty: 1, unit: 'pauschal', price: 420, pos: '01.001', labor: true },
  { text: 'Rückbau Wasser- und Abwasserleitungen bis Steigstrang', qty: 1, unit: 'pauschal', price: 365, pos: '01.002', labor: true },
  { text: 'Container 5 m³ für Bauschutt, Stellung und Entsorgung', qty: 1, unit: 'Stück', price: 410, pos: '01.003' },
  { header: 'Rohinstallation', pos: '02' },
  { subheader: 'Trinkwasser', pos: '02.1' },
  { text: 'Mehrschichtverbundrohr 16 × 2 mm inkl. Pressfittings und Dämmung', qty: 26, unit: 'm', price: 9.5, pos: '02.1.001' },
  { text: 'Mehrschichtverbundrohr 20 × 2 mm inkl. Pressfittings und Dämmung', qty: 12, unit: 'm', price: 11.2, pos: '02.1.002' },
  { text: 'Absperrventil Unterputz mit Rosette, verchromt', qty: 2, unit: 'Stück', price: 48, pos: '02.1.003' },
  { subheader: 'Abwasser', pos: '02.2' },
  { text: 'HT-Rohr DN 50 inkl. Formteile und Befestigung', qty: 9, unit: 'm', price: 14.6, pos: '02.2.001' },
  { text: 'HT-Rohr DN 100 inkl. Formteile, Anschluss an Fallstrang', qty: 3, unit: 'm', price: 26.4, pos: '02.2.002' },
  { text: 'Bodenablauf bodengleiche Dusche, Rinne 800 mm, Edelstahl', qty: 1, unit: 'Stück', price: 389, pos: '02.2.003' },
  { header: 'Vorwandinstallation', pos: '03' },
  { text: 'Vorwandelement WC, Bauhöhe 1120 mm, inkl. Unterputz-Spülkasten', qty: 1, unit: 'Stück', price: 312, pos: '03.001' },
  { text: 'Vorwandelement Waschtisch inkl. Anschlussgarnitur', qty: 1, unit: 'Stück', price: 198, pos: '03.002' },
  { text: 'Beplankung Vorwand mit imprägnierten Gipskartonplatten, zweilagig', qty: 4.5, unit: 'm²', price: 64, pos: '03.003' },
  { header: 'Ausstattung', pos: '04' },
  { text: 'Wand-WC spülrandlos inkl. Sitz mit Absenkautomatik', qty: 1, unit: 'Stück', price: 486, pos: '04.001' },
  { text: 'Betätigungsplatte Zwei-Mengen-Spülung, weiß matt', qty: 1, unit: 'Stück', price: 124, pos: '04.002' },
  { text: 'Waschtisch 80 cm mit Unterschrank, zwei Auszüge, Eiche hell', qty: 1, unit: 'Stück', price: 1180, pos: '04.003' },
  { text: 'Einhebel-Waschtischarmatur mit Ablaufgarnitur', qty: 1, unit: 'Stück', price: 236, pos: '04.004' },
  { text: 'Duschsystem Thermostat mit Kopfbrause 250 mm und Handbrause', qty: 1, unit: 'Stück', price: 712, pos: '04.005' },
  { text: 'Duschabtrennung Walk-in 1200 mm, Klarglas mit Beschichtung', qty: 1, unit: 'Stück', price: 940, pos: '04.006' },
  { text: 'Badheizkörper 1200 × 600 mm mit Heizstab für die Übergangszeit', qty: 1, unit: 'Stück', price: 455, pos: '04.007' },
  { header: 'Arbeitszeit', pos: '05' },
  { text: 'Arbeitsstunde Meister', qty: 14, unit: 'Std', price: 82, pos: '05.001', labor: true },
  { text: 'Arbeitsstunde Monteur', qty: 46, unit: 'Std', price: 68, pos: '05.002', labor: true },
  { text: 'Arbeitsstunde Auszubildende/r', qty: 30, unit: 'Std', price: 34, pos: '05.003', labor: true },
  { text: 'Dichtheitsprüfung Trinkwasser und Abwasser mit Protokoll', qty: 1, unit: 'pauschal', price: 145, pos: '05.004', labor: true },
];
const FINAL_LINES = [
  { header: 'Strangsanierung Haus C laut Auftrag vom 28.10.2025', pos: '01' },
  { text: 'Erneuerung Trinkwasserstränge (Kalt, Warm, Zirkulation) Kellerverteilung bis 6. OG', qty: 1, unit: 'pauschal', price: 26800, pos: '01.001' },
  { text: 'Erneuerung Abwasserfallstränge DN 100 inkl. Brandschutzmanschetten', qty: 1, unit: 'pauschal', price: 15400, pos: '01.002' },
  { text: 'Anbindung der Wohnungen 1–18 an die neuen Stränge', qty: 18, unit: 'Stück', price: 322.22, pos: '01.003' },
  { header: 'Nachträge', pos: '02' },
  { text: 'Nachtrag 1: zusätzliche Revisionsöffnungen in den Treppenhäusern', qty: 6, unit: 'Stück', price: 145, pos: '02.001' },
  { text: 'Nachtrag 2: Austausch Hauswasserfilter mit Rückspülautomatik', qty: 1, unit: 'Stück', price: 1480, pos: '02.002' },
];

function documentBase({ id, date, customer, sender, kind2025 }) {
  return {
    schemaVersion: 1,
    id,
    invoiceNumber: '',
    invoiceDate: date,
    dueDate: date,
    sender: { ...sender },
    recipient: customer ? party(customer) : { name: '', address: '', contact: '' },
    ...(customer ? { customerId: customer.id } : {}),
    lineItems: [],
    notesText: '',
    footerText: kind2025 ? FOOTER_2025 : '',
    footerLeftText: kind2025 ? '' : FOOTER_LEFT,
    footerRightText: kind2025 ? '' : FOOTER_RIGHT,
    paid: false,
    payments: [],
    tagIds: [],
    currency: 'EUR',
    attachments: [],
    texts: { ...TEXTS },
    layout: layout(),
    creditNoteIds: [],
    createdAt: stamp(date),
    updatedAt: stamp(date),
  };
}

function buyerDetails(customer) {
  const vatId = customer.taxId && /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(customer.taxId) ? customer.taxId : undefined;
  if (customer.buyerReference) return { electronicAddress: customer.email, electronicAddressScheme: 'EM', email: customer.email };
  return vatId ? { vatId } : undefined;
}

/** Street, postal code and city from "Street 1\n12345 City" (what a v1.4.0 user typed into the E-Rechnung tab). */
function structuredAddress(address) {
  const lines = address.split('\n');
  const index = lines.findLastIndex((line) => /^\d{5}\s/.test(line));
  const [, postalCode, city] = /^(\d{5})\s+(.+)$/.exec(lines[index]);
  return { street: lines[index - 1], postalCode, city, countryCode: 'DE' };
}

function einvoiceFor(customer, date, { reverseCharge, serviceDate, structuredBuyer }) {
  const details = structuredClone(DEFAULT_EINVOICE);
  let buyer = customer ? buyerDetails(customer) : undefined;
  // v1.4.0 does not derive the buyer address from the recipient lines (added in 1.4.1); e-invoice-ready documents
  // carry it explicitly, as entered in the E-Rechnung tab.
  if (customer && structuredBuyer) buyer = { ...structuredAddress(customer.address), ...(buyer ?? {}) };
  if (buyer) details.buyer = buyer;
  if (customer?.buyerReference) details.buyerReference = customer.buyerReference;
  if (serviceDate) details.serviceDate = serviceDate;
  if (reverseCharge) { details.taxCategory = 'AE'; details.taxExemptionReason = REVERSE_CHARGE_NOTE; }
  return details;
}

function paymentDays() { return randInt(4, 19); }

const invoiceIds = Object.fromEntries(ISSUED.map((spec) => [spec.key, uuid()]));
const creditNoteIds = { storno: uuid(), gutschrift: uuid() };
const invoices = [];
const expectations = [];
const counters = { 2025: 41, 2026: 1 };
const numberByKey = {};

for (const spec of ISSUED) {
  const year = spec.date.slice(0, 4);
  const number = `${year}-${String(counters[year]++).padStart(3, '0')}`;
  numberByKey[spec.key] = number;
}

for (const spec of ISSUED) {
  const customer = C[spec.customer];
  const is2025 = spec.date < '2026-01-01';
  const invoice = documentBase({ id: invoiceIds[spec.key], date: spec.date, customer, sender: is2025 ? SENDER_2025 : SENDER, kind2025: is2025 });
  invoice.invoiceNumber = numberByKey[spec.key];
  invoice.dueDate = addDays(spec.date, spec.due ?? 14);
  let items = spec.big ? BIG_BATH_LINES.map(lineItem) : spec.finalLines ? FINAL_LINES.map(lineItem) : spec.lines.map(lineItem);
  if (spec.reverseCharge) {
    invoice.reverseCharge = true;
    invoice.reverseChargePreviousRates = Object.fromEntries(items.filter((item) => item.type === 'item').map((item) => [item.id, item.taxRate ?? null]));
    invoice.reverseChargePreviousTax = {};
    items = items.map((item) => (item.type === 'item' ? { ...item, taxRate: 0 } : item));
  }
  const sums = totals(items);
  invoice.lineItems = stripLabor(items);
  if (!is2025 || spec.reverseCharge) {
    invoice.einvoice = einvoiceFor(customer, spec.date, { reverseCharge: spec.reverseCharge, structuredBuyer: !!spec.einvoiceReady, serviceDate: spec.key === 'g-final' ? '2026-05-08' : addDays(spec.date, -randInt(1, 6)) });
  }
  if (spec.project) invoice.projectReference = spec.project;
  if (spec.kind) invoice.invoiceKind = spec.kind;
  if (spec.tags) invoice.tagIds = spec.tags.map((key) => T[key].id);
  if (spec.recurring) invoice.recurringInvoiceId = recurring[spec.recurring];
  if (spec.template) invoice.layout = layout(spec.template);

  const notes = [];
  if (spec.note) notes.push(spec.note);
  if (customer.kind === 'privat' && sums.laborGross > 0 && !spec.reverseCharge) notes.push(`Im Rechnungsbetrag sind Arbeits- und Fahrtkosten nach § 35a EStG in Höhe von ${euro(sums.laborGross)} (brutto) enthalten.`);
  if (spec.kind === 'advance') notes.push('Abschlagsrechnung. Die Schlussrechnung folgt nach Abnahme.');
  notes.push(`Bitte überweisen Sie den Rechnungsbetrag bis zum ${invoice.dueDate.split('-').reverse().join('.')} unter Angabe der Rechnungsnummer.`);
  invoice.notesText = notes.join('\n\n');

  let payable = sums.total;
  if (spec.kind === 'final') {
    const deductions = ['g-adv1', 'g-adv2'].map((key) => {
      const source = invoices.find((entry) => entry.id === invoiceIds[key]);
      const sourceTotals = totals(source.lineItems);
      return { id: uuid(), invoiceId: source.id, invoiceNumber: source.invoiceNumber, invoiceDate: source.invoiceDate, net: sourceTotals.subtotal, tax: sourceTotals.taxTotal, sourceNet: sourceTotals.subtotal, sourceTax: sourceTotals.taxTotal };
    });
    invoice.advanceDeductions = deductions;
    payable = roundMoney(sums.total - deductions.reduce((sum, item) => sum + item.net + item.tax, 0));
  }

  const payment = (amount, date, extra = {}) => ({
    id: uuid(), amount: roundMoney(amount), date, method: extra.method ?? 'bank_transfer',
    ...(extra.reference ? { reference: extra.reference } : {}), ...(extra.notes ? { notes: extra.notes } : {}), createdAt: stamp(date, '11:15:00'),
  });
  let expectedStatus;
  let expectedSince150;
  switch (spec.status) {
    case 'paid': {
      const date = minDate(addDays(spec.date, paymentDays()), addDays(REFERENCE_DATE, -1));
      if (spec.twoPayments) {
        const first = roundMoney(Math.round(payable * 0.5));
        invoice.payments = [
          payment(first, addDays(spec.date, 3), { reference: `${invoice.invoiceNumber} Anzahlung` }),
          payment(payable - first, addDays(spec.date, 24), { reference: `${invoice.invoiceNumber} Rest` }),
        ];
      } else {
        invoice.payments = [payment(payable, date, { method: spec.method, reference: spec.method === 'cash' ? 'Barzahlung vor Ort, Quittung Nr. 0815' : `RE ${invoice.invoiceNumber}` })];
      }
      invoice.paid = true;
      invoice.updatedAt = stamp(invoice.payments.at(-1).date, '11:16:00');
      expectedStatus = 'paid';
      break;
    }
    case 'paidFlag':
      // Data from early versions: marked as paid without a recorded payment.
      invoice.paid = true;
      expectedStatus = 'paid';
      break;
    case 'partial': {
      const parts = spec.partial ?? [[roundMoney(payable * spec.partialShare), 16, spec.partialNote]];
      invoice.payments = parts.map(([amount, days, notes]) => payment(amount, addDays(spec.date, days), { reference: `RE ${invoice.invoiceNumber}`, notes }));
      invoice.updatedAt = stamp(invoice.payments.at(-1).date, '11:16:00');
      expectedStatus = 'partial';
      break;
    }
    case 'open':
      expectedStatus = 'open';
      break;
    case 'overdue':
      if (spec.reminders) {
        invoice.reminders = spec.reminders.map(([level, date, dueDate, fee, text]) => ({
          id: uuid(), level, date, dueDate, ...(fee ? { fee } : {}), ...(text ? { text } : {}), createdAt: stamp(date, '14:00:00'),
        }));
        invoice.updatedAt = stamp(spec.reminders.at(-1)[1], '14:00:00');
      }
      expectedStatus = 'overdue';
      break;
    case 'storno':
      invoice.creditNoteIds = [creditNoteIds.storno];
      invoice.updatedAt = stamp('2026-01-29', '08:05:00');
      // Up to 1.4.1 an unpaid invoice that was cancelled in full shows "paid"; since 1.5.0 it shows "cancelled".
      expectedStatus = 'paid';
      expectedSince150 = 'cancelled';
      break;
    case 'credited': {
      invoice.creditNoteIds = [creditNoteIds.gutschrift];
      invoice.payments = [payment(payable - 50, addDays(spec.date, 12), { reference: `RE ${invoice.invoiceNumber} abzgl. Gutschrift` })];
      invoice.paid = true;
      invoice.updatedAt = stamp(invoice.payments[0].date, '11:16:00');
      expectedStatus = 'paid';
      break;
    }
    default:
      throw new Error(`Unknown status ${spec.status}`);
  }
  if (spec.attachments) {
    invoice.attachments = spec.attachments.map(([fileKey, name]) => ({
      id: uuid(), name, type: FILES[fileKey].type, size: FILES[fileKey].ref.size, file: FILES[fileKey].ref, createdAt: stamp(spec.date, '15:30:00'),
    }));
  }
  invoices.push(invoice);
  expectations.push({ key: spec.key, id: invoice.id, invoiceNumber: invoice.invoiceNumber, customer: customer.name, date: spec.date, dueDate: invoice.dueDate, total: sums.total, payable, statusAtReferenceDate: expectedStatus, ...(expectedSince150 ? { statusAtReferenceDateSince150: expectedSince150 } : {}), ...(spec.einvoiceReady ? { einvoiceReady: spec.einvoiceReady } : {}) });
}

// ── Quotes ────────────────────────────────────────────────────────────────────────────────────────────────────

const QUOTES = [
  { key: 'q-strang', number: 'AN-2025-018', date: '2025-10-20', customer: 'genossenschaft', status: 'accepted', project: 'Strangsanierung Genossenschaftsring 3, Haus C', tags: ['strang'], lines: FINAL_LINES.slice(0, 4) },
  { key: 'q-lefevre', number: 'AN-2026-012', date: '2026-09-14', customer: 'lefevre', status: 'declined', lines: [{ text: 'Austausch Gas-Brennwerttherme 20 kW inkl. Abgasanlage', qty: 1, unit: 'pauschal', price: 7480 }, ['entsorgung', 1]] },
  { key: 'q-celik', number: 'AN-2026-013', date: '2026-10-01', customer: 'celik', status: 'open', lines: [{ text: 'Erneuerung Steigleitung Küche (Kalt- und Warmwasser)', qty: 1, unit: 'pauschal', price: 1240 }, ['monteur', 8]] },
  { key: 'q-wp', number: 'AN-2026-014', date: '2026-11-10', customer: 'lindqvist', status: 'accepted', converted: true, tags: ['beg'], lines: [{ header: 'Wärmepumpe', pos: '01' }, { text: 'Luft-Wasser-Wärmepumpe 9 kW, Monoblock, inkl. Aufstellung und Inbetriebnahme', qty: 1, unit: 'Stück', price: 14800, pos: '01.001' }, { text: 'Hydraulikmodul mit Pufferspeicher 100 l', qty: 1, unit: 'Stück', price: 2350, pos: '01.002' }, { header: 'Förderung', pos: '02' }, { text: 'Unterstützung Förderantrag BEG EM (Bestätigung zum Antrag, technische Projektbeschreibung)', qty: 1, unit: 'pauschal', price: 290, pos: '02.001' }] },
  { key: 'q-aerzte', number: 'AN-2026-015', date: '2026-11-18', customer: 'aerztehaus', status: 'open', variant: true, logoMono: true, lines: [{ text: 'Austausch Warmwasserspeicher 300 l inkl. Sicherheitsgruppe', qty: 1, unit: 'Stück', price: 2890 }, ['monteur', 10], ['entsorgung', 1]] },
  { key: 'q-draft', number: '', date: '2026-12-04', customer: 'behoerde', status: 'open', lines: [{ text: 'Wartung Heizzentrale Grundschule am Mühlbach', qty: 1, unit: 'pauschal', price: 640 }] },
];
const quoteIds = Object.fromEntries(QUOTES.map((spec) => [spec.key, uuid()]));
const draftFromQuoteId = uuid();
const quotes = QUOTES.map((spec) => {
  const customer = C[spec.customer];
  const quote = documentBase({ id: quoteIds[spec.key], date: spec.date, customer, sender: spec.date < '2026-01-01' ? SENDER_2025 : SENDER, kind2025: spec.date < '2026-01-01' });
  quote.invoiceNumber = spec.number;
  quote.dueDate = addDays(spec.date, 30);
  quote.documentKind = 'quote';
  quote.quoteStatus = spec.status;
  quote.texts = { ...TEXTS, ...QUOTE_TEXTS };
  let items = spec.lines.map(lineItem);
  if (customer.reverseCharge) items = items.map((item) => (item.type === 'item' ? { ...item, taxRate: 0 } : item));
  quote.lineItems = stripLabor(items);
  quote.notesText = 'Dieses Angebot ist 30 Tage gültig. Wir freuen uns auf Ihren Auftrag.';
  if (spec.date >= '2026-01-01') quote.einvoice = einvoiceFor(customer, spec.date, {});
  if (spec.project) quote.projectReference = spec.project;
  if (spec.tags) quote.tagIds = spec.tags.map((key) => T[key].id);
  if (spec.converted) quote.convertedInvoiceId = draftFromQuoteId;
  if (spec.variant) quote.layout = layout('classic', { templateVariantId: templateVariant.id, customization: { ...templateVariant.customization } });
  if (spec.logoMono) quote.logoFile = FILES.logoMono.ref;
  if (spec.status !== 'open') quote.updatedAt = stamp(addDays(spec.date, 9), '10:30:00');
  return quote;
});

// ── Drafts (no number yet) ────────────────────────────────────────────────────────────────────────────────────

const wpQuote = quotes.find((quote) => quote.id === quoteIds['q-wp']);
const draftFromQuote = {
  ...structuredClone(wpQuote),
  id: draftFromQuoteId,
  invoiceNumber: '',
  invoiceDate: '2026-12-03',
  dueDate: '2026-12-17',
  documentKind: undefined,
  quoteStatus: undefined,
  convertedInvoiceId: undefined,
  sourceQuoteId: wpQuote.id,
  texts: { ...TEXTS },
  notesText: 'Abschlagsplan: 40 % bei Auftrag, 60 % nach Inbetriebnahme.',
  lineItems: wpQuote.lineItems.map((item) => ({ ...item, id: uuid() })),
  createdAt: stamp('2026-12-03', '16:40:00'),
  updatedAt: stamp('2026-12-03', '16:52:00'),
};
delete draftFromQuote.documentKind; delete draftFromQuote.quoteStatus; delete draftFromQuote.convertedInvoiceId;
const draftCafe = documentBase({ id: uuid(), date: '2026-12-04', customer: C.cafe, sender: SENDER });
draftCafe.dueDate = '2026-12-18';
draftCafe.lineItems = stripLabor([lineItem(['fettabscheider', 1]), lineItem({ text: 'Wiederinbetriebnahme Fettabscheider nach Umbau (Aufwand noch offen)', qty: 1, unit: 'pauschal', price: 0 })]);
draftCafe.einvoice = einvoiceFor(C.cafe, '2026-12-04', {});
draftCafe.updatedAt = stamp('2026-12-04', '09:12:00');
const draftBlank = documentBase({ id: uuid(), date: '2026-11-30', customer: null, sender: SENDER });
draftBlank.dueDate = '2026-12-14';
draftBlank.lineItems = [{ id: uuid(), type: 'item', positionNumber: '', description: '', quantity: 1, unitPrice: 0, taxRate: 0.19 }];
draftBlank.einvoice = structuredClone(DEFAULT_EINVOICE);
const drafts = [draftFromQuote, draftCafe, draftBlank];
for (const draft of drafts) {
  const total = totals(draft.lineItems).total;
  // v1.4.0 calls an unnumbered invoice a draft only while its total is 0; main (1.4.1) calls every unnumbered one a draft.
  expectations.push({
    key: draft === draftBlank ? 'draft-blank' : draft === draftCafe ? 'draft-cafe' : 'draft-from-quote', id: draft.id, invoiceNumber: '',
    customer: draft.recipient.name, date: draft.invoiceDate, dueDate: draft.dueDate, total, payable: total, statusAtReferenceDate: 'draft',
    ...(total > 0 ? { statusAtReferenceDateV140: 'open' } : {}),
  });
}
invoices.push(...drafts);
draftFromQuote.tagIds = [T.beg.id];

// ── Credit notes ──────────────────────────────────────────────────────────────────────────────────────────────

const stornoSource = invoices.find((invoice) => invoice.id === invoiceIds['wi-storno']);
const creditSource = invoices.find((invoice) => invoice.id === invoiceIds['w-gs']);
const creditNotes = [
  {
    schemaVersion: 1, id: creditNoteIds.storno, type: 'storno', creditNoteNumber: 'GS-2026-001', creditNoteDate: '2026-01-29',
    linkedInvoiceId: stornoSource.id, linkedInvoiceNumber: stornoSource.invoiceNumber,
    reason: `Rechnung mit falscher Anschrift ausgestellt; ersetzt durch Rechnung ${numberByKey['wi-1']}.`,
    amount: totals(stornoSource.lineItems).total, sender: { ...stornoSource.sender }, recipient: { ...stornoSource.recipient },
    footerText: '', texts: { ...CREDIT_TEXTS, documentTitle: 'Stornorechnung' }, createdAt: stamp('2026-01-29', '08:00:00'), updatedAt: stamp('2026-01-29', '08:00:00'),
  },
  {
    schemaVersion: 1, id: creditNoteIds.gutschrift, type: 'gutschrift', creditNoteNumber: 'GS-2026-002', creditNoteDate: '2026-06-02',
    linkedInvoiceId: creditSource.id, linkedInvoiceNumber: creditSource.invoiceNumber,
    reason: 'Kulanz wegen verschobenem Montagetermin (Ersatztermin erst nach zwei Wochen).',
    amount: 50, sender: { ...creditSource.sender }, recipient: { ...creditSource.recipient },
    footerText: '', texts: { ...CREDIT_TEXTS }, createdAt: stamp('2026-06-02', '13:00:00'), updatedAt: stamp('2026-06-02', '13:00:00'),
  },
];

// ── Recurring invoices ────────────────────────────────────────────────────────────────────────────────────────

function recurringRecord({ id, name, frequency, customer, lines, nextRunDate, lastRunDate, anchorDay, active, reminderDays, autoGenerate, created }) {
  return {
    id, name, frequency, nextRunDate, lastRunDate, customerId: customer.id, sender: { ...SENDER }, recipient: party(customer),
    lineItems: stripLabor(lines.map(lineItem)), footerText: '', texts: { ...TEXTS }, layout: layout(), currency: 'EUR',
    active, reminderDays, autoGenerate, anchorDay, createdAt: stamp(created, '12:00:00'), updatedAt: stamp(lastRunDate, '12:00:00'),
  };
}
const recurringInvoices = [
  recurringRecord({ id: recurring.wartung, name: 'Wartungsvertrag Heizung – Hausverwaltung Kießling (vierteljährlich)', frequency: 'quarterly', customer: C.kiessling, lines: [['wartungGas', 4], ['anfahrt', 1]], nextRunDate: '2027-01-15', lastRunDate: '2026-10-15', anchorDay: 15, active: true, reminderDays: 45, autoGenerate: false, created: '2025-12-20' }),
  recurringRecord({ id: recurring.waermepumpe, name: 'Jahreswartung Wärmepumpe – Zahnarztpraxis Dr. Süß', frequency: 'yearly', customer: C.zahnarzt, lines: [['wartungWp', 1], ['anfahrt', 1]], nextRunDate: '2027-03-02', lastRunDate: '2026-03-02', anchorDay: 2, active: true, reminderDays: 7, autoGenerate: true, created: '2026-02-20' }),
  recurringRecord({ id: recurring.cafe, name: 'Fettabscheider-Kontrolle Café Mühlenhof (monatlich, pausiert)', frequency: 'monthly', customer: C.cafe, lines: [['fettabscheider', 1]], nextRunDate: '2026-07-05', lastRunDate: '2026-06-05', anchorDay: 5, active: false, reminderDays: 3, autoGenerate: true, created: '2025-12-28' }),
];

// ── Contractor declarations and their defaults ────────────────────────────────────────────────────────────────

const declarationFor = (key, date) => {
  const invoice = invoices.find((entry) => entry.id === invoiceIds[key]);
  return {
    id: uuid(), date, senderAddress: 'Muster Haustechnik GmbH · Musterstraße 12 · 12345 Musterstadt', recipientName: invoice.recipient.name,
    recipientAddress: invoice.recipient.address, kommission: invoice.projectReference, bodyText: DECLARATION_BODY_TEXT,
    signatureName: 'Erika Mustermann, Geschäftsführerin', invoiceId: invoice.id, customerId: invoice.customerId,
    createdAt: stamp(date, '17:00:00'), updatedAt: stamp(date, '17:00:00'),
  };
};
const contractorDeclarations = [declarationFor('s25-1', '2025-12-10'), declarationFor('s-b', '2026-04-28')];
contractorDeclarations[0].senderAddress = 'Muster Haustechnik GmbH · Musterstraße 10 · 12345 Musterstadt';
const declarationDefaults = {
  senderAddress: 'Muster Haustechnik GmbH · Musterstraße 12 · 12345 Musterstadt',
  recipientName: '',
  recipientAddress: '',
  kommission: '',
  signatureName: 'Erika Mustermann, Geschäftsführerin',
  signatureImage: null,
  signatureFile: FILES.signature.ref,
};

// ── Assemble ──────────────────────────────────────────────────────────────────────────────────────────────────

const raw = {
  schemaVersion: 1,
  settings,
  invoices,
  customers: customers.map(({ record }) => record),
  products: productList.map(({ record }) => record),
  tags: tags.map(({ record }) => record),
  creditNotes,
  recurringInvoices,
  templateVariants: [templateVariant],
  quotes,
  contractorDeclarations,
};

/** Fields v1.4.0 does not know (added in 1.4.1). v1.4.0 preserves them, but a real v1.4.0 user cannot have them. */
export function toV140(data) {
  const copy = structuredClone(data);
  delete copy.settings.defaultFooterLeftText;
  delete copy.settings.defaultFooterRightText;
  for (const customer of copy.customers) delete customer.buyerReference;
  return copy;
}

function canonicalize(data, sourceRoot) {
  const require = createRequire(import.meta.url);
  const { createLoader } = require(path.join(repoRoot, 'tests/runtime/helpers/load-typescript.cjs'));
  const cwd = process.cwd();
  process.chdir(sourceRoot);
  try {
    const { parsePersistedData } = createLoader()('src/lib/storage/store.ts');
    const first = parsePersistedData(JSON.stringify(data));
    if (!first) throw new Error(`Data set rejected by parsePersistedData of ${sourceRoot}`);
    const json = JSON.stringify(first);
    const second = JSON.stringify(parsePersistedData(json));
    if (json !== second) throw new Error('Canonical form is not a fixpoint of parsePersistedData');
    return JSON.parse(json);
  } finally {
    process.chdir(cwd);
  }
}

function write(target, text) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

export function generate({ outDir = here, sourceRoot = repoRoot } = {}) {
  const dataset = canonicalize(raw, sourceRoot);
  const datasetV140 = canonicalize(toV140(raw), sourceRoot);
  const filesDir = path.join(outDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  for (const file of Object.values(FILES)) fs.writeFileSync(path.join(filesDir, file.ref.id), file.bytes);
  const filesManifest = Object.values(FILES).map((file) => ({ key: file.key, id: file.ref.id, type: file.ref.type, size: file.ref.size, name: file.name, usage: file.usage }));
  write(path.join(outDir, 'files.json'), `${JSON.stringify(filesManifest, null, 2)}\n`);
  const datasetText = `${JSON.stringify(dataset, null, 2)}\n`;
  const datasetV140Text = `${JSON.stringify(datasetV140, null, 2)}\n`;
  const declarationText = `${JSON.stringify(declarationDefaults, null, 2)}\n`;
  write(path.join(outDir, 'dataset.json'), datasetText);
  write(path.join(outDir, 'dataset-v1.4.0.json'), datasetV140Text);
  write(path.join(outDir, 'declaration-defaults.json'), declarationText);
  const count = (list) => list.length;
  const manifest = {
    description: 'Synthetischer Datensatz „Muster Haustechnik GmbH“ (erfunden). Bank: offizielle Beispiel-IBAN DE02120300000000202051.',
    generator: 'tests/fixtures/synthetic/generate.mjs',
    seed: SEED,
    referenceDate: REFERENCE_DATE,
    referenceTime: REFERENCE_TIME,
    timezone: 'Europe/Berlin',
    storageKey: 'invoice-app:v1',
    declarationDefaultsKey: 'fachunternehmer-defaults',
    sha256: {
      'dataset.json': sha256(Buffer.from(datasetText)),
      'dataset-v1.4.0.json': sha256(Buffer.from(datasetV140Text)),
      'declaration-defaults.json': sha256(Buffer.from(declarationText)),
      compactDataset: sha256(Buffer.from(JSON.stringify(dataset))),
      compactDatasetV140: sha256(Buffer.from(JSON.stringify(datasetV140))),
    },
    counts: {
      invoices: count(dataset.invoices), issuedInvoices: ISSUED.length, drafts: drafts.length, quotes: count(dataset.quotes),
      customers: count(dataset.customers), products: count(dataset.products), tags: count(dataset.tags), creditNotes: count(dataset.creditNotes),
      recurringInvoices: count(dataset.recurringInvoices), templateVariants: count(dataset.templateVariants),
      contractorDeclarations: count(dataset.contractorDeclarations), files: filesManifest.length,
    },
    statusAtReferenceDate: expectations.reduce((acc, entry) => ({ ...acc, [entry.statusAtReferenceDate]: (acc[entry.statusAtReferenceDate] ?? 0) + 1 }), {}),
    mainOnlyFields: ['settings.defaultFooterLeftText', 'settings.defaultFooterRightText', 'customers[].buyerReference'],
    invoices: expectations,
    ids: {
      customers: Object.fromEntries(customers.map(({ spec, record }) => [spec.key, record.id])),
      quotes: quoteIds,
      recurringInvoices: recurring,
      creditNotes: creditNoteIds,
      templateVariant: templateVariant.id,
      tags: Object.fromEntries(tags.map(({ key, record }) => [key, record.id])),
    },
    routes: {
      invoiceDraftWithPreview: `/invoices/${draftFromQuoteId}`,
      invoiceIssuedLong: `/invoices/${invoiceIds['gr25-1']}`,
      invoiceOverdueWithReminders: `/invoices/${invoiceIds['b-overdue']}`,
      invoiceXRechnung: `/invoices/${invoiceIds['amt-2']}`,
      customerLongName: `/customers/${C.genossenschaft.id}`,
    },
  };
  write(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dataset, datasetV140, declarationDefaults, filesManifest, manifest };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = generate();
  console.log(JSON.stringify({ written: here, counts: result.manifest.counts, statusAtReferenceDate: result.manifest.statusAtReferenceDate, sha256: result.manifest.sha256 }, null, 2));
}
