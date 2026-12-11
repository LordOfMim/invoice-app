import { isDraftInvoice } from "../calc";
import type { Customer, Invoice } from "../domain";
import { foreignValues } from "../recipient";
import { prepareEInvoice, type EInvoiceError, type EInvoiceFormat } from "./index";

/*
 * What the invoice still needs before it can go out, computed from the same check that guards the structured export
 * (`prepareEInvoice`), for the format the invoice is heading for. It answers three questions of the input mask:
 * which details are open, in which area of the mask each one is entered (so a click on the list leads to the control
 * and focuses it), and whether the invoice is ready. Nothing here writes to the invoice.
 *
 * Messages are re-worded for the place where they are fixed: an address part the check could not read is fixed in
 * the free-text address, not in a second, structured copy of it; the electronic address of the recipient is the e-mail
 * address in the contact lines. Structured fields are named only where the invoice already carries a value of its own
 * there (older invoices, deviating details).
 */

/** The areas of the input mask, in the order of the document („extras“: layout, texts, currency, tags, attachments). */
export type FormArea = "recipient" | "details" | "items" | "payment" | "sender" | "extras" | "finish";

export const AREA_ORDER: readonly FormArea[] = ["recipient", "details", "items", "payment", "sender", "extras", "finish"];

export const AREA_LABEL: Record<FormArea, string> = {
  recipient: "Empfänger",
  details: "Rechnungsdaten",
  items: "Positionen",
  payment: "Zahlung",
  sender: "Ihre Angaben",
  extras: "Gestaltung",
  finish: "Fertigstellen",
};

/** How the finished invoice leaves the app: one of the two structured formats, or the ordinary PDF only. */
export type OutputChoice = EInvoiceFormat | "pdf";

export const OUTPUT_LABEL: Record<OutputChoice, string> = {
  zugferd: "ZUGFeRD-PDF",
  xrechnung: "XRechnung",
  pdf: "Nur PDF",
};

/** One open detail: the check's finding plus where it is entered (`control` is the key for `fieldId`). */
export type OpenItem = EInvoiceError & {
  area: FormArea;
  control: string;
  /** Short name of the detail for lists and status words, e.g. „IBAN“. */
  label: string;
};

export type Readiness = {
  format: OutputChoice;
  /** Details that block the chosen output. */
  open: OpenItem[];
  /** Details the invoice receives on the way out (the number of a draft is assigned when it is issued). */
  later: OpenItem[];
  /** Recommended but not required for the chosen output (e.g. the service date when it is not in the text). */
  advice: OpenItem[];
  ready: boolean;
};

const PARTY_ADDRESS = new Set(["street", "postalCode", "city", "countryCode"]);
const text = (value?: string) => (value ?? "").trim();
/** A tax number or VAT ID the sender typed into the footer or the sender lines is on the paper as well (as in 747e308). */
const TAX_NUMBER_IN_TEXT = /steuer[-\s]?n(?:umme)?r|st\.?[-\s]?nr|ust\.?[-\s]?id|umsatzsteuer[-\s]?id|vat[-\s]?(?:id|no)/i;

/**
 * The format an invoice is heading for when nobody chose one: XRechnung when the recipient gave a buyer reference
 * (Leitweg-ID, usually a public authority), otherwise the ZUGFeRD-PDF, which every recipient can also read as a PDF.
 */
export function suggestedFormat(invoice: Pick<Invoice, "einvoice">, customer?: Pick<Customer, "buyerReference" | "preferredOutput">): OutputChoice {
  // The output the customer asked for (profile, since 1.5.1) comes first.
  if (customer?.preferredOutput === "zugferd" || customer?.preferredOutput === "xrechnung" || customer?.preferredOutput === "pdf") return customer.preferredOutput;
  return text(invoice.einvoice?.buyerReference) || text(customer?.buyerReference) ? "xrechnung" : "zugferd";
}

/** The area of the mask a field key of the check belongs to. */
export function areaOf(field: string): FormArea {
  if (field.startsWith("recipient.") || field === "customer") return "recipient";
  if (field.startsWith("sender.")) return "sender";
  if (field === "currency") return "extras";
  if (field === "buyer" || field.startsWith("einvoice.buyer.") || field === "einvoice.buyerReference") return "recipient";
  if (field === "seller" || field.startsWith("einvoice.seller.")) return "sender";
  if (field === "invoiceNumber" || field === "invoiceDate" || field === "dueDate"
    || field === "einvoice.serviceDate" || field === "advanceDeductions" || field === "projectReference") return "details";
  if (field === "lineItems" || field.startsWith("lineItems.") || field.startsWith("einvoice.unitCodes.")
    || field === "einvoice.taxCategory" || field === "einvoice.taxExemptionReason") return "items";
  if (["einvoice.paymentMeansCode", "einvoice.iban", "einvoice.bic", "einvoice.accountName", "einvoice.paymentTerms"].includes(field)) return "payment";
  return "finish";
}

/**
 * The control a finding is fixed in. Address parts and e-mail lead to the address and contact lines the invoice
 * prints, unless the invoice carries a structured value of its own for that part (then that value is what is wrong).
 */
export function controlFor(field: string, invoice: Pick<Invoice, "einvoice">): string {
  const party = /^einvoice\.(seller|buyer)\.([A-Za-z]+)$/.exec(field);
  if (party) {
    const side = party[1] as "seller" | "buyer";
    const key = party[2];
    const own = text((invoice.einvoice?.[side] as Record<string, string | undefined> | undefined)?.[key]);
    const lines = side === "seller" ? "sender" : "recipient";
    if (PARTY_ADDRESS.has(key)) return own ? field : `${lines}.address`;
    if (key === "email" || key === "electronicAddress" || key === "electronicAddressScheme") {
      // An electronic address of its own is fixed where it is; otherwise the e-mail address supplies it: for the
      // recipient the e-mail field of the recipient area (the customer profile fills it), for the sender the contact lines.
      if (key !== "email" && text(invoice.einvoice?.[side]?.electronicAddress)) return `einvoice.${side}.electronicAddress`;
      if (side === "buyer") return "einvoice.buyer.email";
      return text(invoice.einvoice?.seller?.email) ? "einvoice.seller.email" : "sender.contact";
    }
    if (key === "contactPhone") return own ? field : "sender.contact";
    if (key === "contactName") return own ? field : "sender.name";
    return field; // vatId, taxId
  }
  if (field === "seller") return "sender.name";
  if (field === "buyer") return "recipient.name";
  if (field === "einvoice.serviceDate") return "einvoice.serviceDate.edit";
  if (field === "lineItems") return "positionen";
  if (field === "advanceDeductions") return "rechnungsdaten";
  if (field.startsWith("lineItems.") && field.split(".").length === 2) return `${field}.description`;
  return field || "finish";
}

/** A message that says what to do at the place where the user stands. */
function maskMessage(error: EInvoiceError, control: string, format: OutputChoice): { message: string; label: string } {
  const { field, message } = error;
  const forFormat = format === "xrechnung" ? "für die XRechnung" : format === "zugferd" ? "für die E-Rechnung" : "";
  const party = /^einvoice\.(seller|buyer)\.([A-Za-z]+)$/.exec(field);
  if (party && control.endsWith(".address")) {
    const who = party[1] === "buyer" ? "des Empfängers" : "Ihrer Anschrift";
    if (party[2] === "countryCode") return { label: "Land", message: `Das Land ${who} ist nicht erkennbar. Schreiben Sie es als letzte Zeile in die Adresse, z. B. „Österreich“${party[1] === "buyer" ? ", oder wählen Sie es im Kundenprofil unter „Land“" : ""}.` };
    if (party[2] === "street") return { label: "Straße", message: `Straße und Hausnummer ${who} fehlen. Schreiben Sie sie in eine Zeile über Postleitzahl und Ort.` };
    return { label: "Postleitzahl und Ort", message: `Postleitzahl und Ort ${who} sind nicht erkennbar. Schreiben Sie sie in eine eigene Zeile, z. B. „12345 Musterstadt“.` };
  }
  if (party && control === "einvoice.buyer.email") {
    return message.includes("ungültig")
      ? { label: "E-Mail des Empfängers", message: "Die E-Mail-Adresse des Empfängers ist ungültig." }
      : { label: "E-Mail des Empfängers", message: `Die E-Mail-Adresse des Empfängers fehlt ${forFormat}. Die XRechnung wird an diese Adresse adressiert.` };
  }
  if (party && control.endsWith(".contact")) {
    return party[2] === "contactPhone"
        ? { label: "Ihre Telefonnummer", message: "Ihre Telefonnummer fehlt für die XRechnung. Tragen Sie sie in Ihre Kontaktzeilen ein." }
        : { label: "Ihre E-Mail-Adresse", message: `Ihre E-Mail-Adresse fehlt ${forFormat}. Tragen Sie sie in Ihre Kontaktzeilen ein.` };
  }
  if (field === "recipient.address") return { label: "Anschrift des Empfängers", message };
  if (field === "customer") return { label: "Angaben des vorherigen Kunden", message };
  if (field === "sender.address") return { label: "Ihre Anschrift", message };
  if (field === "einvoice.buyerReference") return { label: "Leitweg-ID oder Käuferreferenz", message: "Die XRechnung braucht die Leitweg-ID oder eine andere Käuferreferenz des Empfängers. Übernehmen Sie sie genau so, wie der Empfänger sie mitgeteilt hat." };
  if (field === "einvoice.iban") return { label: "IBAN", message: message.replace(/^Bankverbindung: /, "") };
  if (field === "einvoice.seller.taxId") return { label: "Steuernummer oder USt-IdNr.", message: message.replace(/^Rechnungssteller: /, "") };
  if (field === "einvoice.seller.vatId") return { label: "Ihre USt-IdNr.", message: message.replace(/^Rechnungssteller: /, "") };
  if (field === "einvoice.buyer.vatId") return { label: "USt-IdNr. des Empfängers", message: message.replace(/^Rechnungsempfänger: /, "") };
  if (field === "einvoice.taxCategory") return { label: "Grund für 0 % Steuer", message };
  if (field === "einvoice.taxExemptionReason") return { label: "Begründung der Steuerbefreiung", message };
  if (field.startsWith("einvoice.unitCodes.")) return { label: "Einheit", message };
  if (field === "einvoice.serviceDate") return { label: "Leistungsdatum", message };
  if (field === "buyer") return { label: "Name des Empfängers", message: "Der Name des Empfängers fehlt." };
  if (field === "seller") return { label: "Ihr Name", message: "Ihr Name bzw. Firmenname als Absender fehlt." };
  if (field === "invoiceNumber") return { label: "Rechnungsnummer", message };
  if (field === "lineItems") return { label: "Positionen", message };
  const position = /^lineItems\.(\d+)\.?(\w+)?$/.exec(field);
  if (position) return { label: message.split(":")[0] || "Position", message };
  return { label: message.replace(/^(Rechnungssteller|Rechnungsempfänger|Bankverbindung): /, "").replace(/\.$/, ""), message };
}

/** Whether the sender's tax number or VAT ID is on the invoice (structured, or typed into footer or sender lines). */
export function hasSellerTaxNumber(invoice: Invoice): boolean {
  return !!text(invoice.einvoice?.seller?.taxId) || !!text(invoice.einvoice?.seller?.vatId)
    || TAX_NUMBER_IN_TEXT.test([invoice.footerText, invoice.footerLeftText, invoice.footerRightText, invoice.sender.address, invoice.sender.contact].join(" "));
}

/**
 * Basic details every invoice carries (§ 14 UStG), checked for the ordinary PDF as well; quotes need only who, from
 * whom and what. The service date is advice (it may stand in the text), the number of a draft comes with issuing.
 */
function basicItems(invoice: Invoice, kind: "invoice" | "quote"): EInvoiceError[] {
  const errors: EInvoiceError[] = [];
  if (!text(invoice.recipient.name)) errors.push({ field: "buyer", message: "Der Name des Empfängers fehlt." });

  if (!text(invoice.recipient.address)) errors.push({ field: "recipient.address", message: "Die Anschrift des Empfängers fehlt." });
  if (!text(invoice.sender.name)) errors.push({ field: "seller", message: "Ihr Name bzw. Firmenname als Absender fehlt." });
  if (!text(invoice.sender.address)) errors.push({ field: "sender.address", message: "Ihre Anschrift als Absender fehlt." });
  if (!invoice.lineItems.some((item) => (item.type ?? "item") === "item")) errors.push({ field: "lineItems", message: "Mindestens eine Rechnungsposition ist erforderlich." });
  if (kind === "invoice" && !hasSellerTaxNumber(invoice)) errors.push({ field: "einvoice.seller.taxId", message: "Steuernummer oder USt-IdNr. des Absenders fehlt (§ 14 UStG)." });
  if (kind === "invoice" && !text(invoice.invoiceNumber)) errors.push({ field: "invoiceNumber", message: "Die Rechnungsnummer fehlt." });
  return errors;
}

/** Values of another customer's profile next to a new recipient name (after „Angaben behalten“): decided, never guessed. */
function foreignItems(invoice: Invoice): EInvoiceError[] {
  const foreign = foreignValues(invoice);
  return foreign ? [{ field: "customer", message: `${foreign.values.map((entry) => entry.label).join(", ")}: noch von ${foreign.from}. Entfernen oder für diesen Empfänger behalten.` }] : [];
}

/** An empty address is one open detail („Anschrift fehlt“), not one per address part the check could not read. */
function oneMessagePerEmptyAddress(invoice: Invoice, items: OpenItem[]): OpenItem[] {
  const empty = { "recipient.address": !text(invoice.recipient.address), "sender.address": !text(invoice.sender.address) } as Record<string, boolean>;
  const kept: OpenItem[] = [];
  for (const item of items) {
    if (!empty[item.control]) { kept.push(item); continue; }
    if (kept.some((other) => other.control === item.control)) continue;
    const recipient = item.control === "recipient.address";
    kept.push({ ...item, label: recipient ? "Anschrift des Empfängers" : "Ihre Anschrift", message: recipient ? "Die Anschrift des Empfängers fehlt." : "Ihre Anschrift als Absender fehlt." });
  }
  return kept;
}

function toItem(invoice: Invoice, format: OutputChoice, error: EInvoiceError): OpenItem {
  const control = controlFor(error.field, invoice);
  const { message, label } = maskMessage(error, control, format);
  return { ...error, message, label, area: areaOf(error.field), control };
}

/** Removes repeated findings at the same control (e.g. electronic address and its scheme, both fixed by one e-mail). */
function unique(items: OpenItem[]): OpenItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.control}|${item.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Open details in the order of the form – Kunde, Leistungen (positions by number), Zahlung, Fertigstellen – so the
 * first open detail is the first gap from the top and the list reads like the page. The validator reports in its own
 * order (e.g. bank details before positions); within one area that order is kept.
 */
function inFormOrder(items: OpenItem[]): OpenItem[] {
  const position = (control: string) => Number(/^lineItems\.(\d+)/.exec(control)?.[1] ?? -1);
  return items.map((item, index) => ({ item, index }))
    .sort((a, b) => AREA_ORDER.indexOf(a.item.area) - AREA_ORDER.indexOf(b.item.area) || position(a.item.control) - position(b.item.control) || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * What is open for the chosen output. `extra` are findings the pinned validator reported at the last export that
 * still apply (see `liveEInvoiceErrors`); they join the list at their fields.
 */
export function readinessFor(invoice: Invoice, format: OutputChoice, extra: readonly EInvoiceError[] = [], kind: "invoice" | "quote" = "invoice"): Readiness {
  const draft = kind === "invoice" && isDraftInvoice(invoice);
  const findings = [...(format === "pdf" || kind === "quote" ? basicItems(invoice, kind) : prepareEInvoice(invoice, format).errors), ...foreignItems(invoice)];
  const all = inFormOrder(oneMessagePerEmptyAddress(invoice, unique([...findings, ...extra.filter((error) => !findings.some((known) => known.field === error.field && known.message === error.message))]
    .map((error) => toItem(invoice, format, error)))));
  const later = all.filter((item) => draft && item.field === "invoiceNumber");
  const open = all.filter((item) => !later.includes(item));
  const advice: OpenItem[] = [];
  if (kind === "invoice" && !invoice.einvoice?.serviceDate && !/leistungs(zeitraum|datum)|ausgeführt|ausführung/i.test(`${invoice.notesText ?? ""} ${invoice.lineItems.map((item) => item.description).join(" ")}`)) {
    advice.push({ field: "einvoice.serviceDate", message: "Leistungsdatum oder Leistungszeitraum eintragen, falls er nicht schon im Text steht.", label: "Leistungsdatum", area: "details", control: "einvoice.serviceDate.edit" });
  }
  return { format, open, later, advice, ready: open.length === 0 };
}

/** Open details per area, for status words such as „2 offen“ at an area. */
export function openByArea(readiness: Readiness): Record<FormArea, OpenItem[]> {
  const result = Object.fromEntries(AREA_ORDER.map((area) => [area, [] as OpenItem[]])) as Record<FormArea, OpenItem[]>;
  for (const item of readiness.open) result[item.area].push(item);
  return result;
}

/** The message at one control, if the readiness lists it. */
export function messageAt(readiness: Readiness, control: string): string | undefined {
  return readiness.open.find((item) => item.control === control)?.message;
}
