'use strict';
// Words the findings of the pinned validators (Mustang/veraPDF, KoSIT) as German sentences at the field they concern:
// { code, field, message, rule?, detail? }. `field` uses the editor's keys (see areaOf/controlFor in
// src/lib/einvoice/readiness.ts; "" means a general message shown with the workspace's main action). The release decision
// stays with the validators: this file only explains a failure, it never turns one into a success.

const SELLER = 'Rechnungssteller', BUYER = 'Rechnungsempfänger';
const DETAIL_LIMIT = 600;

const PDF_GENERAL = { code: 'PDF_NOT_ARCHIVABLE', field: '', message: 'Das PDF dieser Rechnung erfüllt die Archivvorgaben (PDF/A-3) der E-Rechnung nicht. Bitte die Rechnung als gewöhnliches PDF versenden.' };
const UNKNOWN = { code: 'VALIDATION_FAILED', field: '', message: 'Die Prüfung hat diese E-Rechnung nicht freigegeben. Die technischen Einzelheiten nennen den Grund. Als gewöhnliches PDF lässt sich die Rechnung weiter versenden.' };
const KOSIT_GENERAL = { code: 'KOSIT_FAILED', field: '', message: 'Die XRechnung-Prüfung (KoSIT) hat die Datei nicht freigegeben. Bitte unter „Ihre Angaben“ Kontaktperson, Telefon und E-Mail, unter „Zahlung“ die Bankverbindung und beim Kunden die Käuferreferenz (Leitweg-ID) prüfen.' };
const REASON_MISSING = { code: 'TAX_EXEMPTION_REASON_MISSING', field: 'einvoice.taxExemptionReason', message: 'Bitte eintragen, warum keine Umsatzsteuer berechnet wird.' };
const CATEGORY_MIX = { code: 'TAX_CATEGORY_MIX', field: 'einvoice.taxCategory', message: 'Nicht steuerbare Leistungen und Positionen mit Umsatzsteuer passen nicht in eine E-Rechnung. Bitte dafür zwei Rechnungen schreiben.' };
const REASON_NOT_ALLOWED = { code: 'TAX_EXEMPTION_REASON_NOT_ALLOWED', field: 'einvoice.taxCategory', message: 'Bei diesem Steuersatz darf kein Grund für eine Steuerbefreiung in der E-Rechnung stehen. Bitte die Steuerkategorie prüfen.' };
const ROUNDING = { code: 'TAX_ROUNDING', field: 'lineItems', message: 'Die Umsatzsteuer dieser Rechnung ist je Position gerundet und passt nicht zur Summe je Steuersatz, die die E-Rechnung verlangt. Bitte die Positionen anpassen oder die Rechnung als gewöhnliches PDF versenden.' };
const SELLER_ID = { code: 'SELLER_ID_MISSING', field: 'einvoice.seller.taxId', message: `${SELLER}: Bitte die Steuernummer oder die Umsatzsteuer-ID eintragen.` };
const IBAN_MISSING = { code: 'IBAN_MISSING', field: 'einvoice.iban', message: 'Bankverbindung: Bitte die IBAN eintragen, auf die überwiesen werden soll.' };
const IBAN_INVALID = { code: 'IBAN_INVALID', field: 'einvoice.iban', message: 'Bankverbindung: Die IBAN enthält einen Tippfehler. Bitte prüfen.' };
const SELLER_ELECTRONIC_ADDRESS = { code: 'SELLER_ELECTRONIC_ADDRESS_MISSING', field: 'einvoice.seller.electronicAddress', message: `${SELLER}: Bitte eine elektronische Adresse eintragen (z. B. die E-Mail-Adresse).` };
const BUYER_ELECTRONIC_ADDRESS = { code: 'BUYER_ELECTRONIC_ADDRESS_MISSING', field: 'einvoice.buyer.electronicAddress', message: `${BUYER}: Bitte eine elektronische Adresse eintragen (z. B. die E-Mail-Adresse).` };
// The country codes BR-CL-14 accepts: ISO 3166-1 as listed in the pinned KoSIT/EN 16931 rules (configuration/EN16931-CII-validation.xsl).
const COUNTRY_CODES = new Set('1A AD AE AF AG AI AL AM AN AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BL BJ BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XI YE YT ZA ZM ZW'.split(' '));
const SELLER_COUNTRY_INVALID = { code: 'SELLER_COUNTRY_INVALID', field: 'einvoice.seller.countryCode', message: `${SELLER}: Diesen Ländercode kennt die E-Rechnung nicht. Bitte den zweistelligen ISO-Code eintragen, z. B. DE, für Großbritannien GB.` };
const BUYER_COUNTRY_INVALID = { code: 'BUYER_COUNTRY_INVALID', field: 'einvoice.buyer.countryCode', message: `${BUYER}: Diesen Ländercode kennt die E-Rechnung nicht. Bitte den zweistelligen ISO-Code eintragen, z. B. DE, für Großbritannien GB.` };
const SELLER_VAT_ID_FORMAT = { code: 'SELLER_VAT_ID_INVALID', field: 'einvoice.seller.vatId', message: `${SELLER}: Die Umsatzsteuer-ID beginnt mit dem Länderkürzel in Großbuchstaben, z. B. DE123456789.` };
const BUYER_VAT_ID_FORMAT = { code: 'BUYER_VAT_ID_INVALID', field: 'einvoice.buyer.vatId', message: `${BUYER}: Die Umsatzsteuer-ID beginnt mit dem Länderkürzel in Großbuchstaben, z. B. ATU12345678.` };

/** Rule ID → explanation. The rule is looked up in the validator's message (or the KoSIT `code` attribute). */
const RULES = {
  'BR-CO-26': SELLER_ID, 'BR-E-02': SELLER_ID, 'BR-S-02': SELLER_ID, 'BR-DE-16': SELLER_ID,
  // BR-CO-09 concerns both sides; which one is meant follows from the document (see vatIdFindings).
  'BR-CO-09': SELLER_VAT_ID_FORMAT,
  'BR-CO-10': ROUNDING, 'BR-CO-13': ROUNDING, 'BR-CO-14': ROUNDING, 'BR-CO-15': ROUNDING, 'BR-CO-16': ROUNDING, 'BR-CO-17': ROUNDING,
  'BR-S-08': ROUNDING, 'BR-S-09': ROUNDING, 'BR-E-08': ROUNDING, 'BR-Z-08': ROUNDING, 'BR-AE-08': ROUNDING, 'BR-IC-08': ROUNDING, 'BR-G-08': ROUNDING, 'BR-O-08': ROUNDING,
  'BR-CO-25': { code: 'PAYMENT_TERMS_MISSING', field: 'dueDate', message: 'Bitte ein Fälligkeitsdatum oder eine Zahlungsbedingung eintragen.' },
  'BR-CL-23': { code: 'UNIT_UNKNOWN', field: 'lineItems', message: 'Bitte bei jeder Position eine Einheit aus der Liste wählen, z. B. Stunde oder Stück.' },
  'BR-27': { code: 'LINE_PRICE_NEGATIVE', field: 'lineItems', message: 'Ein Preis darf in der E-Rechnung nicht negativ sein. Bitte Nachlässe mit negativer Menge eintragen.' },
  'BR-01': UNKNOWN,
  'BR-02': { code: 'INVOICE_NUMBER_MISSING', field: 'invoiceNumber', message: 'Bitte eine Rechnungsnummer vergeben.' },
  'BR-03': { code: 'INVOICE_DATE_INVALID', field: 'invoiceDate', message: 'Bitte ein gültiges Rechnungsdatum eintragen.' },
  'BR-06': { code: 'SELLER_NAME_MISSING', field: 'seller', message: `${SELLER}: Bitte den Namen eintragen.` },
  'BR-07': { code: 'BUYER_NAME_MISSING', field: 'buyer', message: `${BUYER}: Bitte den Namen eintragen.` },
  'BR-08': { code: 'SELLER_ADDRESS_MISSING', field: 'einvoice.seller.street', message: `${SELLER}: Bitte die vollständige Anschrift eintragen.` },
  'BR-09': { code: 'SELLER_COUNTRY_MISSING', field: 'einvoice.seller.countryCode', message: `${SELLER}: Bitte den Ländercode eintragen, z. B. DE.` },
  'BR-10': { code: 'BUYER_ADDRESS_MISSING', field: 'einvoice.buyer.street', message: `${BUYER}: Bitte die vollständige Anschrift eintragen.` },
  'BR-11': { code: 'BUYER_COUNTRY_MISSING', field: 'einvoice.buyer.countryCode', message: `${BUYER}: Bitte den Ländercode eintragen, z. B. DE.` },
  'BR-16': { code: 'LINES_MISSING', field: 'lineItems', message: 'Bitte mindestens eine Position hinzufügen.' },
  'BR-25': { code: 'LINE_DESCRIPTION_MISSING', field: 'lineItems', message: 'Bitte jeder Position eine Beschreibung geben.' },
  'BR-50': IBAN_MISSING, 'BR-61': IBAN_MISSING, 'BR-DE-1': IBAN_MISSING,
  'BR-DE-19': IBAN_INVALID, 'BR-DE-20': IBAN_INVALID,
  'BR-E-10': REASON_MISSING, 'BR-AE-10': REASON_MISSING, 'BR-IC-10': REASON_MISSING, 'BR-G-10': REASON_MISSING, 'BR-O-10': REASON_MISSING,
  'BR-S-10': REASON_NOT_ALLOWED, 'BR-Z-10': REASON_NOT_ALLOWED,
  // What EN 16931 additionally requires for the reason of a 0 % line.
  'BR-AE-02': { code: 'BUYER_VAT_ID_MISSING', field: 'einvoice.buyer.vatId', message: `${BUYER}: Bitte die Umsatzsteuer-ID eintragen. Bei Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG) verlangt die E-Rechnung sie.` },
  'BR-IC-02': { code: 'VAT_IDS_MISSING', field: 'einvoice.buyer.vatId', message: 'Bitte die eigene Umsatzsteuer-ID und die des Rechnungsempfängers eintragen. Bei einer innergemeinschaftlichen Lieferung müssen beide in der E-Rechnung stehen.' },
  'BR-IC-11': { code: 'DELIVERY_DATE_MISSING', field: 'einvoice.serviceDate', message: 'Bitte das Liefer- bzw. Leistungsdatum eintragen. Bei einer innergemeinschaftlichen Lieferung gehört es in die E-Rechnung.' },
  'BR-IC-12': { code: 'DELIVERY_COUNTRY_MISSING', field: 'einvoice.buyer.countryCode', message: `${BUYER}: Bitte den Ländercode eintragen. Bei einer innergemeinschaftlichen Lieferung braucht die E-Rechnung das Lieferland.` },
  'BR-G-02': { code: 'SELLER_VAT_ID_MISSING', field: 'einvoice.seller.vatId', message: `${SELLER}: Bitte die Umsatzsteuer-ID eintragen. Bei einer Ausfuhrlieferung muss sie in der E-Rechnung stehen.` },
  'BR-O-02': { code: 'VAT_ID_NOT_ALLOWED', field: 'einvoice.seller.taxId', message: `${SELLER}: Bei nicht steuerbaren Leistungen darf keine Umsatzsteuer-ID in der E-Rechnung stehen. Bitte die Steuernummer eintragen.` },
  'BR-O-11': CATEGORY_MIX, 'BR-O-12': CATEGORY_MIX, 'BR-O-13': CATEGORY_MIX, 'BR-O-14': CATEGORY_MIX,
  'BR-DE-2': { code: 'SELLER_CONTACT_MISSING', field: 'einvoice.seller.contactName', message: `${SELLER}: Bitte Kontaktperson, Kontakttelefon und Kontakt-E-Mail eintragen. Die XRechnung verlangt sie.` },
  'BR-DE-3': { code: 'SELLER_CITY_MISSING', field: 'einvoice.seller.city', message: `${SELLER}: Bitte den Ort eintragen.` },
  'BR-DE-4': { code: 'SELLER_POSTAL_CODE_MISSING', field: 'einvoice.seller.postalCode', message: `${SELLER}: Bitte die Postleitzahl eintragen.` },
  'BR-DE-5': { code: 'SELLER_CONTACT_NAME_MISSING', field: 'einvoice.seller.contactName', message: `${SELLER}: Bitte eine Kontaktperson eintragen. Die XRechnung verlangt sie.` },
  'BR-DE-6': { code: 'SELLER_CONTACT_PHONE_MISSING', field: 'einvoice.seller.contactPhone', message: `${SELLER}: Bitte ein Kontakttelefon eintragen.` },
  'BR-DE-7': { code: 'SELLER_CONTACT_EMAIL_MISSING', field: 'einvoice.seller.email', message: `${SELLER}: Bitte eine Kontakt-E-Mail eintragen.` },
  'BR-DE-8': { code: 'BUYER_CITY_MISSING', field: 'einvoice.buyer.city', message: `${BUYER}: Bitte den Ort eintragen.` },
  'BR-DE-9': { code: 'BUYER_POSTAL_CODE_MISSING', field: 'einvoice.buyer.postalCode', message: `${BUYER}: Bitte die Postleitzahl eintragen.` },
  'BR-DE-15': { code: 'BUYER_REFERENCE_MISSING', field: 'einvoice.buyerReference', message: 'Bitte die Käuferreferenz eintragen, bei Behörden die mitgeteilte Leitweg-ID.' },
  'BR-DE-27': { code: 'SELLER_CONTACT_PHONE_INVALID', field: 'einvoice.seller.contactPhone', message: `${SELLER}: Das Kontakttelefon braucht für die XRechnung mindestens drei Ziffern.` },
  'BR-DE-28': { code: 'SELLER_CONTACT_EMAIL_INVALID', field: 'einvoice.seller.email', message: `${SELLER}: Die Kontakt-E-Mail ist nicht vollständig. Bitte prüfen.` },
  'BR-DE-31': SELLER_ELECTRONIC_ADDRESS, 'PEPPOL-EN16931-R020': SELLER_ELECTRONIC_ADDRESS,
  'PEPPOL-EN16931-R010': BUYER_ELECTRONIC_ADDRESS,
};

const withoutCountryPrefix = (id) => typeof id === 'string' && id.trim() !== '' && !/^[A-Z]{2}/.test(id.replace(/\s/g, ''));
/** BR-CO-09 names both sides. The document shows which VAT ID lacks the prefix (if neither visibly does: the seller's). */
function vatIdFindings(document) {
  const seller = withoutCountryPrefix(document?.seller?.vatId), buyer = withoutCountryPrefix(document?.buyer?.vatId);
  return [...(seller || !buyer ? [SELLER_VAT_ID_FORMAT] : []), ...(buyer ? [BUYER_VAT_ID_FORMAT] : [])];
}

/** BR-CL-14 names no side. The document shows whose country code the list does not know (the delivery place is the buyer's). */
function countryFindings(document) {
  const unknown = (code) => typeof code === 'string' && code.trim() !== '' && !COUNTRY_CODES.has(code.trim().toUpperCase());
  return [
    ...(unknown(document?.seller?.countryCode) ? [SELLER_COUNTRY_INVALID] : []),
    ...(unknown(document?.buyer?.countryCode) || unknown(document?.deliverTo?.countryCode) ? [BUYER_COUNTRY_INVALID] : []),
  ];
}

/**
 * Fallback for rules without their own entry: when the message names a field of the standard (BT-…), say where it is
 * entered. It only replaces an English sentence by a place to look.
 */
const BT_FIELDS = {
  1: ['invoiceNumber', 'die Rechnungsnummer'], 2: ['invoiceDate', 'das Rechnungsdatum'], 9: ['dueDate', 'das Fälligkeitsdatum'],
  10: ['einvoice.buyerReference', 'die Käuferreferenz (Leitweg-ID)'], 72: ['einvoice.serviceDate', 'das Leistungsdatum'],
  27: ['seller', `beim ${SELLER} den Namen`], 29: ['einvoice.seller.taxId', `beim ${SELLER} die Steuernummer`], 31: ['einvoice.seller.vatId', `beim ${SELLER} die Umsatzsteuer-ID`],
  32: ['einvoice.seller.taxId', `beim ${SELLER} die Steuernummer`], 34: ['einvoice.seller.electronicAddress', `beim ${SELLER} die elektronische Adresse`],
  35: ['einvoice.seller.street', `beim ${SELLER} Straße und Hausnummer`], 37: ['einvoice.seller.city', `beim ${SELLER} den Ort`], 38: ['einvoice.seller.postalCode', `beim ${SELLER} die Postleitzahl`],
  40: ['einvoice.seller.countryCode', `beim ${SELLER} den Ländercode`], 41: ['einvoice.seller.contactName', `beim ${SELLER} die Kontaktperson`],
  42: ['einvoice.seller.contactPhone', `beim ${SELLER} das Kontakttelefon`], 43: ['einvoice.seller.email', `beim ${SELLER} die Kontakt-E-Mail`],
  44: ['buyer', `beim ${BUYER} den Namen`], 48: ['einvoice.buyer.vatId', `beim ${BUYER} die Umsatzsteuer-ID`], 49: ['einvoice.buyer.electronicAddress', `beim ${BUYER} die elektronische Adresse`],
  50: ['einvoice.buyer.street', `beim ${BUYER} Straße und Hausnummer`], 52: ['einvoice.buyer.city', `beim ${BUYER} den Ort`], 53: ['einvoice.buyer.postalCode', `beim ${BUYER} die Postleitzahl`],
  55: ['einvoice.buyer.countryCode', `beim ${BUYER} den Ländercode`], 84: ['einvoice.iban', 'die IBAN'],
};
function findingFromBt(text) {
  for (const match of String(text).matchAll(/\bBT-(\d+)\b/g)) {
    const entry = BT_FIELDS[Number(match[1])];
    if (entry) return { code: `CHECK_FIELD_BT${match[1]}`, field: entry[0], message: `Bitte ${entry[1]} prüfen. In dieser Form nimmt die Prüfung die E-Rechnung nicht an.` };
  }
  return undefined;
}

/** The rule a validator message names, e.g. "[BR-IC-12]-In an Invoice …" → BR-IC-12 (BR-E-2 is BR-E-02). */
function ruleId(text) {
  const match = /\b(PEPPOL-EN16931-R\d+|BR-DE-\d+|BR-[A-Z]{1,3}-\d+|BR-\d+)\b/.exec(String(text ?? ''));
  return match ? match[1].replace(/^(BR-[A-Z]{1,2})-(\d)$/, '$1-0$2') : undefined;
}
const knownRule = (rule) => rule && (RULES[rule] || RULES[rule.replace(/-0(\d)$/, '-$1')]);
const detailOf = (text) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > DETAIL_LIMIT ? `${value.slice(0, DETAIL_LIMIT - 1)}…` : value; };

/**
 * German findings for the blocking messages of one validator run.
 * @param {{ severity: string, message: string, code?: string }[]} messages the messages that blocked the release
 * @param {{ seller?: { vatId?: string }, buyer?: { vatId?: string } }} [document] the checked document (decides which side BR-CO-09 means)
 * @param {{ pdfInvalid?: boolean, fallback?: { code: string, field: string, message: string } }} [options]
 * @returns {{ code: string, field: string, message: string, rule?: string, detail?: string }[]}
 */
function translateValidationMessages(messages, document, { pdfInvalid = false, fallback = UNKNOWN } = {}) {
  const findings = [];
  const add = (entry, rule, original) => {
    if (findings.some((finding) => finding.code === entry.code)) return;
    findings.push({ ...entry, ...(rule ? { rule } : {}), ...(original ? { detail: detailOf(original) } : {}) });
  };
  for (const item of Array.isArray(messages) ? messages : []) {
    const rule = ruleId(item?.code) ?? ruleId(item?.message);
    if (rule === 'BR-CO-09') { for (const entry of vatIdFindings(document)) add(entry, rule, item.message); continue; }
    const countries = rule === 'BR-CL-14' ? countryFindings(document) : [];
    if (countries.length) { for (const entry of countries) add(entry, rule, item.message); continue; }
    const entry = knownRule(rule) || findingFromBt(item?.message);
    if (entry && entry !== UNKNOWN) add(entry, rule, item.message);
  }
  if (pdfInvalid) add(PDF_GENERAL);
  if (!findings.length) {
    const original = (Array.isArray(messages) ? messages : []).slice(0, 3).map((item) => item?.message).filter(Boolean).join(' | ');
    add(fallback, undefined, original || undefined);
  }
  return findings;
}

/** Findings of a failed Mustang run: its errors (warnings do not block Mustang), the PDF/A verdict separately. */
function mustangFindings(validation, document) {
  const messages = (validation?.messages ?? []).filter((item) => item.severity === 'error');
  return translateValidationMessages(messages, document, { pdfInvalid: validation?.pdfValid === false && validation?.xmlValid !== false });
}

/** Findings of a failed KoSIT run: every message except plain information blocks the release, so each is explained. */
function kositFindings(messages, document) {
  return translateValidationMessages((messages ?? []).filter((item) => item.severity !== 'information'), document, { fallback: KOSIT_GENERAL });
}

/** The renderer gets only what it shows; the raw report stays in the main process. */
function serializableFindings(findings) {
  return (Array.isArray(findings) ? findings : []).slice(0, 20).map(({ code, field, message, rule, detail }) => ({
    code: String(code), field: typeof field === 'string' ? field : '', message: String(message),
    ...(rule ? { rule: String(rule) } : {}), ...(detail ? { detail: String(detail) } : {}),
  }));
}

module.exports = { translateValidationMessages, mustangFindings, kositFindings, serializableFindings, ruleId, RULES, PDF_GENERAL, UNKNOWN, KOSIT_GENERAL };
