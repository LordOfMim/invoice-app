import type { EInvoiceParty, Invoice } from "../domain";
import { computeInvoicePayable, computeLineTotal, computeTaxForBasis, taxPerRate } from "../calc";
import { roundMoney } from "../money";
import { effectiveParty, effectivePaymentTerms, unitCodeFor } from "./derived";
import { taxExemptionFor } from "./taxExemption";

export { buyerEmailSource, derivedPaymentTerms, effectiveParty, effectivePaymentTerms, firstEmail, firstPhone, mailRecipient, paymentTermDaysIn, paymentTermsConflict, postalAddressLine, splitPostalAddress, unitCodeFor, withAddress, withContact } from "./derived";
export { suggestedExemptionReason, TAX_EXEMPTIONS, taxExemptionFor, type TaxCategory, type TaxExemption } from "./taxExemption";

export type EInvoiceFormat = "xrechnung" | "zugferd";
/**
 * One finding of the E-Rechnung check. `field` names the control (see `areaOf`/`controlFor` in `readiness.ts`), `message` is a
 * German sentence. Findings of the pinned validator also carry the rule (e.g. BR-IC-12) and, as `detail`, the
 * validator's own wording for "technical details".
 */
export type EInvoiceError = { field: string; message: string; rule?: string; detail?: string };
export type EInvoicePartyData = Required<Pick<EInvoiceParty, "street" | "postalCode" | "city" | "countryCode">> & EInvoiceParty & { name: string };
export type EInvoiceDocument = {
  number: string; date: string; dueDate: string; currency: string;
  seller: EInvoicePartyData; buyer: EInvoicePartyData;
  buyerReference: string; paymentMeansCode: string; iban: string; bic: string;
  accountName: string; paymentTerms: string; serviceDate: string;
  /** BT-13, the customer's order number (since 1.5.1); absent when the invoice names none. */
  orderReference?: string;
  taxExemptionReason: string;
  /** BT-121: VATEX code of the 0 % reason (e.g. VATEX-EU-IC); empty when the category has no single code. */
  taxExemptionReasonCode?: string;
  /** BG-13/BG-15: deliver-to address; only for an intra-community supply (BR-IC-12), then the recipient's address. */
  deliverTo?: { name: string; street: string; postalCode: string; city: string; countryCode: string };
  lines: { id: string; description: string; quantity: number; unitCode: string; unitPrice: number; taxRate: number; taxCategory: string; net: number }[];
  taxes: { rate: number; category: string; basis: number; amount: number }[];
  /** `prepaid` is what earlier advance invoices already demanded; `payable` is what this document still demands. */
  totals: { subtotal: number; taxTotal: number; total: number; prepaid: number; payable: number };
  /** Advance invoices a final invoice deducts, for the visible PDF and the invoice note. */
  deductions: { number: string; date: string; gross: number; tax: number }[];
  projectReference: string;
  /** Additional structured notes (BT-22), e.g. the list of deducted advance invoices. */
  extraNotes: string[];
  presentation: { title: string; sellerAddress: string; buyerAddress: string; sellerContact: string; buyerContact: string; notes: string; footer: string; logoDataUrl?: string; labels: Invoice["texts"] };
};

const supportedUnits = new Set(["C62", "H87", "HUR", "DAY", "WEE", "MON", "ANN", "KGM", "GRM", "TNE", "MTR", "MTK", "MTQ", "KMT", "LTR", "MIN", "SEC", "SET", "NAR"]);
function validDate(value: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value; }
const text = (value?: string) => (value ?? "").trim();
const emailOk = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
// What the pinned KoSIT configuration accepts for the seller's contact (BR-DE-27/28). KoSIT reports these as
// warnings, but any message blocks the release, so the pre-check names the field first.
const XRECHNUNG_EMAIL = /^[^@\s]+@([^@.\s]+\.)+[^@.\s]+$/;
const digitCount = (value: string) => value.replace(/\D/g, "").length;
/** BR-CO-09: a VAT identifier starts with the two-letter country prefix (EL for Greece). */
export const vatIdHasCountryPrefix = (value: string) => /^[A-Z]{2}/.test(value.replace(/\s/g, ""));

/** IBAN check digits (ISO 13616, mod 97). Expects the IBAN without spaces, upper case. */
export function ibanChecksumValid(iban: string): boolean {
  const value = iban.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return false;
  let rest = 0;
  for (const char of value.slice(4) + value.slice(0, 4)) {
    const code = char.charCodeAt(0);
    for (const digit of code >= 65 ? String(code - 55) : char) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** No mutations and no mandatory migration: missing legacy fields only block E-invoice export. */
export function prepareEInvoice(invoice: Invoice, format: EInvoiceFormat): { ok: boolean; errors: EInvoiceError[]; document?: EInvoiceDocument } {
  const errors: EInvoiceError[] = [];
  const add = (field: string, message: string) => { if (!errors.some((error) => error.field === field && error.message === message)) errors.push({ field, message }); };
  const details = invoice.einvoice ?? {};
  // Entered values first; gaps are filled from the invoice's own address and contact lines (see derived.ts).
  const party = (side: "seller" | "buyer", name: string): EInvoicePartyData => {
    const p = effectiveParty(invoice, side).party;
    const prefix = side === "seller" ? "Rechnungssteller" : "Rechnungsempfänger";
    if (!text(name)) add(side, `${prefix}: Name fehlt.`);
    for (const [key, label] of [["street", "Straße und Hausnummer"], ["postalCode", "Postleitzahl"], ["city", "Ort"], ["countryCode", "Ländercode"]] as const) if (!text(p[key])) add(`einvoice.${side}.${key}`, `${prefix}: ${label} fehlt.`);
    const country = text(p.countryCode).toUpperCase();
    if (country && !/^[A-Z]{2}$/.test(country)) add(`einvoice.${side}.countryCode`, `${prefix}: zweistelligen ISO-Ländercode verwenden, z. B. DE.`);
    if (p.email && !emailOk(p.email)) add(`einvoice.${side}.email`, `${prefix}: E-Mail-Adresse ist ungültig.`);
    if (text(p.vatId) && !vatIdHasCountryPrefix(text(p.vatId))) add(`einvoice.${side}.vatId`, `${prefix}: Die Umsatzsteuer-ID beginnt mit dem Länderkürzel in Großbuchstaben, z. B. DE123456789.`);
    if (format === "xrechnung") {
      if (!text(p.electronicAddress)) add(`einvoice.${side}.electronicAddress`, `${prefix}: elektronische Adresse fehlt (z. B. E-Mail).`);
      if (!text(p.electronicAddressScheme)) add(`einvoice.${side}.electronicAddressScheme`, `${prefix}: Schema der elektronischen Adresse fehlt (für E-Mail: EM).`);
    }
    return { ...p, name: text(name), street: text(p.street), postalCode: text(p.postalCode), city: text(p.city), countryCode: country };
  };
  const seller = party("seller", invoice.sender.name), buyer = party("buyer", invoice.recipient.name);
  if (!seller.vatId && !seller.taxId) add("einvoice.seller.taxId", "Rechnungssteller: Umsatzsteuer-ID oder Steuernummer fehlt.");
  if (format === "xrechnung") {
    if (!text(details.buyerReference)) add("einvoice.buyerReference", "Käuferreferenz fehlt; bei Behörden die mitgeteilte Leitweg-ID eintragen.");
    for (const [key, label] of [["contactName", "Kontaktperson"], ["contactPhone", "Kontakttelefon"], ["email", "Kontakt-E-Mail"]] as const) if (!text(seller[key])) add(`einvoice.seller.${key}`, `Rechnungssteller: ${label} fehlt für XRechnung.`);
    const phone = text(seller.contactPhone), mail = text(seller.email);
    if (phone && digitCount(phone) < 3) add("einvoice.seller.contactPhone", "Rechnungssteller: Das Kontakttelefon braucht für die XRechnung mindestens drei Ziffern.");
    if (mail && emailOk(mail) && !XRECHNUNG_EMAIL.test(mail)) add("einvoice.seller.email", "Rechnungssteller: Die Kontakt-E-Mail hat nach dem @ einen Punkt an einer Stelle, die die XRechnung nicht annimmt.");
  }
  if (!text(invoice.invoiceNumber)) add("invoiceNumber", "Rechnungsnummer fehlt.");
  if (!validDate(invoice.invoiceDate)) add("invoiceDate", "Rechnungsdatum ist ungültig.");
  if (!validDate(invoice.dueDate)) add("dueDate", "Fälligkeitsdatum ist ungültig.");
  if (details.serviceDate && !validDate(details.serviceDate)) add("einvoice.serviceDate", "Leistungsdatum ist ungültig.");
  const currency = text(invoice.currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) add("currency", "Dreistelligen ISO-Währungscode verwenden, z. B. EUR.");
  const paymentMeansCode = details.paymentMeansCode ?? "58";
  if (!["58", "30", "10"].includes(paymentMeansCode)) add("einvoice.paymentMeansCode", "Zahlungsart ist ungültig.");
  const iban = text(details.iban).replace(/\s/g, "").toUpperCase();
  if (paymentMeansCode !== "10" && !iban) add("einvoice.iban", "Bankverbindung: IBAN fehlt.");
  if (iban && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) add("einvoice.iban", "Bankverbindung: IBAN-Format ist ungültig.");
  else if (iban && !ibanChecksumValid(iban)) add("einvoice.iban", "Bankverbindung: Die Prüfziffer der IBAN stimmt nicht. Bitte auf Zahlendreher prüfen.");
  // New documents compute the VAT per rate (calcVersion 2) exactly as below; older ones per line (see calc.ts).
  const perRate = taxPerRate(invoice);
  const groups = new Map<string, { rate: number; category: string; basis: number; amount: number; lineTax: number }>();
  const lines: EInvoiceDocument["lines"] = [];
  for (const [i, item] of invoice.lineItems.entries()) {
    if (item.type !== "item") {
      if (computeLineTotal(item).net !== 0) add(`lineItems.${i}`, "Überschriften mit einem Betrag müssen vor dem E-Rechnungsexport in Positionen umgewandelt werden.");
      continue;
    }
    const field = `lineItems.${i}`, label = `Position ${lines.length + 1}`;
    if (!text(item.description)) add(`${field}.description`, `${label}: Beschreibung fehlt.`);
    // A discount line may carry a negative quantity or a negative price (EN 16931 only forbids the negative price,
    // BR-27; the document below turns it into a negative quantity with the same net amount).
    if (!Number.isFinite(item.quantity) || item.quantity === 0) add(`${field}.quantity`, `${label}: Menge darf nicht 0 sein.`);
    if (!Number.isFinite(item.unitPrice)) add(`${field}.unitPrice`, `${label}: Preis ist ungültig.`);
    const rate = item.taxRate ?? 0;
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) add(`${field}.taxRate`, `${label}: Steuersatz ist ungültig.`);
    const category = rate > 0 ? "S" : details.taxCategory;
    if (!category || !["S", "Z", "E", "AE", "K", "G", "O"].includes(category) || category === "S" && rate === 0) add("einvoice.taxCategory", `${label}: Für 0 % Steuer eine Steuerkategorie auswählen.`);
    if (category && !["S", "Z"].includes(category) && !text(details.taxExemptionReason)) add("einvoice.taxExemptionReason", "Begründung für die Steuerbefreiung fehlt.");
    const unitCode = details.unitCodes?.[item.id] ?? unitCodeFor(item.unit) ?? "";
    if (!supportedUnits.has(unitCode)) add(`einvoice.unitCodes.${item.id}`, `${label}: Einheit als UNECE-Code angeben (z. B. HUR für Stunden, C62 für Stück).`);
    const { net, tax } = computeLineTotal(item);
    const key = `${category}:${rate}`;
    const g = groups.get(key) ?? { rate: roundMoney(rate * 100), category: category ?? "Z", basis: 0, amount: 0, lineTax: 0 };
    g.basis = roundMoney(g.basis + net); g.lineTax = roundMoney(g.lineTax + tax); groups.set(key, g);
    const negativePrice = Number.isFinite(item.unitPrice) && item.unitPrice < 0;
    lines.push({ id: String(lines.length + 1), description: text(item.description), quantity: negativePrice ? -item.quantity : item.quantity, unitCode, unitPrice: negativePrice ? -item.unitPrice : item.unitPrice, taxRate: roundMoney(rate * 100), taxCategory: category ?? "Z", net });
  }
  if (!lines.length) add("lineItems", "Mindestens eine Rechnungsposition ist erforderlich.");
  for (const [key, g] of groups) {
    g.amount = perRate ? computeTaxForBasis(g.basis, Number(key.slice(key.indexOf(":") + 1))) : roundMoney(g.basis * g.rate / 100);
    if (!perRate && g.amount !== g.lineTax) add("lineItems", `Steuerrundung bei ${g.rate} % weicht um ${Math.abs(g.amount - g.lineTax).toFixed(2)} ${currency} ab. Die Positionsrundung dieser Rechnung entspricht nicht der E-Rechnungssumme; bitte Positionen anpassen.`);
  }
  // What EN 16931 additionally requires for the reason of the 0 % lines (BR-AE-02, BR-IC-02/11/12, BR-G-02, BR-O-02/11-14).
  const zeroCategory = lines.some((line) => line.taxRate === 0) ? details.taxCategory : undefined;
  const exemption = taxExemptionFor(zeroCategory);
  if (exemption?.buyerNeedsVatId && !text(buyer.vatId)) add("einvoice.buyer.vatId", zeroCategory === "AE"
    ? "Rechnungsempfänger: Umsatzsteuer-ID fehlt. Bei Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG) verlangt die E-Rechnung die USt-IdNr. des Empfängers."
    : "Rechnungsempfänger: Umsatzsteuer-ID fehlt. Bei einer innergemeinschaftlichen Lieferung verlangt die E-Rechnung die USt-IdNr. des Empfängers.");
  if (exemption?.sellerNeedsVatId && !text(seller.vatId)) add("einvoice.seller.vatId", zeroCategory === "K"
    ? "Rechnungssteller: Umsatzsteuer-ID fehlt. Bei einer innergemeinschaftlichen Lieferung muss die eigene USt-IdNr. in der E-Rechnung stehen."
    : "Rechnungssteller: Umsatzsteuer-ID fehlt. Bei einer Ausfuhrlieferung muss die eigene USt-IdNr. in der E-Rechnung stehen.");
  if (zeroCategory === "K" && !text(details.serviceDate)) add("einvoice.serviceDate", "Liefer- bzw. Leistungsdatum fehlt. Bei einer innergemeinschaftlichen Lieferung gehört es in die E-Rechnung.");
  if (zeroCategory === "O") {
    if (lines.some((line) => line.taxRate > 0)) add("einvoice.taxCategory", "Nicht steuerbare Leistungen und Positionen mit Umsatzsteuer passen nicht in eine E-Rechnung. Bitte dafür zwei Rechnungen schreiben.");
    if (!text(seller.taxId)) add("einvoice.seller.taxId", "Rechnungssteller: Steuernummer fehlt. Bei nicht steuerbaren Leistungen darf keine Umsatzsteuer-ID in der E-Rechnung stehen; die Steuernummer dient dann als Kennung.");
  }
  const amounts = computeInvoicePayable(invoice);
  const totals = { subtotal: amounts.subtotal, taxTotal: amounts.taxTotal, total: amounts.total, prepaid: amounts.deducted, payable: amounts.payable };
  if (![totals.subtotal, totals.taxTotal, totals.total, totals.prepaid, totals.payable].every(Number.isFinite) || totals.total < 0) add("lineItems", "Rechnungssummen sind ungültig.");
  if (totals.prepaid < 0) add("advanceDeductions", "Die abgezogenen Abschlagsrechnungen ergeben einen negativen Betrag.");
  if (totals.payable < 0) add("advanceDeductions", "Die Abschlagsrechnungen übersteigen den Rechnungsbetrag. Ein Guthaben lässt sich nicht als E-Rechnung ausgeben; bitte eine Gutschrift erstellen oder die Abzüge prüfen.");
  const deductions = invoice.invoiceKind === "final"
    ? (invoice.advanceDeductions ?? []).map((item) => ({ number: text(item.invoiceNumber), date: item.invoiceDate, gross: roundMoney((Number.isFinite(item.net) ? item.net : 0) + (Number.isFinite(item.tax) ? item.tax : 0)), tax: roundMoney(Number.isFinite(item.tax) ? item.tax : 0) }))
    : [];
  const germanDate = (value: string) => (validDate(value) ? `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}` : value);
  const amountText = (value: number) => `${value.toFixed(2).replace(".", ",")} ${currency}`;
  const projectReference = text(invoice.projectReference);
  const extraNotes: string[] = [];
  if (projectReference) extraNotes.push(`${text(invoice.texts.projectReferenceLabel) || "Bauvorhaben"}: ${projectReference}`);
  if (invoice.invoiceKind === "advance") extraNotes.push("Abschlagsrechnung");
  if (invoice.invoiceKind === "final") extraNotes.push("Schlussrechnung");
  if (deductions.length) extraNotes.push(`Abzüglich bereits gestellter Abschlagsrechnungen: ${deductions.map((item) => `${item.number || "ohne Nummer"}${item.date ? ` vom ${germanDate(item.date)}` : ""} über ${amountText(item.gross)} (darin Umsatzsteuer ${amountText(item.tax)})`).join("; ")}. Restbetrag: ${amountText(totals.payable)}.`);
  const document: EInvoiceDocument = {
    number: text(invoice.invoiceNumber), date: invoice.invoiceDate, dueDate: invoice.dueDate, currency,
    seller, buyer, buyerReference: text(details.buyerReference), ...(text(details.orderReference) ? { orderReference: text(details.orderReference) } : {}), paymentMeansCode, iban, bic: text(details.bic), accountName: text(details.accountName), paymentTerms: effectivePaymentTerms(invoice), serviceDate: details.serviceDate ?? "", taxExemptionReason: text(details.taxExemptionReason),
    ...(exemption?.code ? { taxExemptionReasonCode: exemption.code } : {}),
    ...(zeroCategory === "K" ? { deliverTo: { name: buyer.name, street: buyer.street, postalCode: buyer.postalCode, city: buyer.city, countryCode: buyer.countryCode } } : {}),
    lines, taxes: [...groups.values()].map(({ rate, category, basis, amount }) => ({ rate, category, basis, amount })), totals, deductions, projectReference, extraNotes,
    presentation: { title: invoice.texts.documentTitle, sellerAddress: invoice.sender.address, buyerAddress: invoice.recipient.address, sellerContact: invoice.sender.contact, buyerContact: invoice.recipient.contact, notes: invoice.notesText, footer: [invoice.footerLeftText ?? invoice.footerText, invoice.footerRightText].filter(Boolean).join("\n"), logoDataUrl: invoice.layout.showLogo ? invoice.logoDataUrl : undefined, labels: invoice.texts },
  };
  return { ok: errors.length === 0, errors, ...(errors.length ? {} : { document }) };
}

export function validateEInvoice(invoice: Invoice, format: EInvoiceFormat): EInvoiceError[] { return prepareEInvoice(invoice, format).errors; }
