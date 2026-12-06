import type { AppSettings, Customer, EInvoiceParty, Invoice, Product, RecipientSource } from "@/lib/domain";
import { addDays } from "@/lib/date";
import { dueDateFor } from "@/lib/defaults";
import { switchReverseCharge } from "@/lib/documents";
import { firstEmail, profileEInvoiceEmail, withContact } from "@/lib/einvoice/derived";

/*
 * Taking a customer's details into a document, the same way everywhere (the customer picker, „Rechnung schreiben“ on
 * the customer page, a quote turned into an invoice, a duplicate, a recurring run, an existing draft):
 *
 * - Replacing the recipient (another customer, or „Anderen Empfänger eingeben“) takes every recipient value from the
 *   new profile and keeps nothing of the previous recipient: no Leitweg-ID (BT-10), e-invoice address (BT-49), e-mail,
 *   VAT ID, salutation, order number, chosen output or § 13b decision. The § 13b switch follows the new profile and
 *   restores the remembered tax rates; the change is reported, never silent.
 * - The same recipient (the linked customer again, or an unlinked recipient of the same name) is completed: empty
 *   fields are filled from the profile; values that differ are only offered (`profileComparison`), so nothing edited
 *   by hand is overwritten.
 * - Every value taken from a profile is remembered in `recipientSource`; a document value still equal to it was not
 *   edited, so a later profile change can be offered as an update, while an edited value is offered as a conflict.
 * - Removing the link either keeps the values as a copy (they stay marked as that customer's until the recipient's
 *   name changes, see `foreignValues`) or clears the recipient.
 *
 * Issued invoices are never changed from here: callers offer the comparison for drafts and quotes only.
 */

export type ProfileFieldKey =
  | "name" | "salutation" | "address" | "contact" | "countryCode" | "email" | "electronicAddress" | "vatId" | "buyerReference" | "paymentTermDays";

export type TakeOverOptions = {
  defaultTaxRate?: number;
  products?: readonly Product[];
  /** The default payment term (settings); used when a payment term from a profile no longer applies. */
  settings?: Pick<AppSettings, "defaultPaymentTermDays">;
  /** A draft or a quote may get a new due date from the profile's payment term; an issued invoice never. */
  draft?: boolean;
  /** For tests: the time stamp of the takeover. */
  now?: string;
};

export type RecipientNotice =
  | { kind: "replaced"; previousName: string; removed: { label: string; value: string }[] }
  | { kind: "reverseCharge"; on: boolean }
  | { kind: "output"; previous: NonNullable<NonNullable<Invoice["einvoice"]>["output"]> }
  | { kind: "filled"; labels: string[] };

export type ComparisonKind = "fill" | "update" | "conflict";

export type ComparisonEntry = {
  key: ProfileFieldKey;
  label: string;
  documentValue: string;
  profileValue: string;
  /** fill: the document has nothing; update: unchanged since it was taken over, the profile changed; conflict: edited here or of unknown origin. */
  kind: ComparisonKind;
};

const VAT_ID = /^[A-Z]{2}[A-Z0-9]{2,12}$/;
const trimmed = (value: string | undefined | null) => (value ?? "").trim();
/** Equal for the reader: the same lines, ignoring spaces at their ends and empty lines. */
const lines = (value: string) => value.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean).join("\n");
const sameText = (a: string, b: string) => lines(a) === lines(b);
const sameName = (a: string | undefined, b: string | undefined) => !!trimmed(a) && trimmed(a).toLocaleLowerCase("de-DE") === trimmed(b).toLocaleLowerCase("de-DE");
const sameEmail = (a: string | undefined, b: string | undefined) => !!trimmed(a) && trimmed(a).toLowerCase() === trimmed(b).toLowerCase();

/** The customer's VAT ID, when the tax field of the profile holds one (a tax number is not a VAT ID). */
export function profileVatId(customer: Pick<Customer, "taxId">): string {
  const value = trimmed(customer.taxId).replace(/\s+/g, "").toUpperCase();
  return VAT_ID.test(value) ? value : "";
}

/** Electronic address as one comparable value: "EM:rechnung@…" or "0204:991-…". */
const joinAddress = (address: string | undefined, scheme: string | undefined) => (trimmed(address) ? `${trimmed(scheme) || "EM"}:${trimmed(address)}` : "");
const splitAddress = (value: string): { address?: string; scheme?: string } => {
  const index = value.indexOf(":");
  if (!value) return {};
  return index > 0 ? { scheme: value.slice(0, index), address: value.slice(index + 1) } : { scheme: "EM", address: value };
};

function withBuyer(document: Invoice, patch: Partial<EInvoiceParty>): Invoice {
  const buyer: EInvoiceParty = { ...(document.einvoice?.buyer ?? {}) };
  for (const [key, value] of Object.entries(patch) as [keyof EInvoiceParty, string | undefined][]) {
    if (trimmed(value)) buyer[key] = value; else delete buyer[key];
  }
  const einvoice = { ...(document.einvoice ?? {}), buyer: Object.keys(buyer).length ? buyer : undefined };
  return { ...document, einvoice };
}

function daysBetween(from: string, to: string): number | undefined {
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 86_400_000) : undefined;
}

type FieldSpec = {
  key: ProfileFieldKey;
  label: string;
  profile: (customer: Customer) => string;
  read: (document: Invoice) => string;
  write: (document: Invoice, value: string) => Invoice;
  /** Shown in messages and the comparison. */
  display?: (value: string) => string;
  invoiceOnly?: boolean;
};

const FIELDS: readonly FieldSpec[] = [
  {
    key: "name", label: "Name",
    profile: (customer) => customer.name ?? "",
    read: (document) => document.recipient.name ?? "",
    write: (document, value) => ({ ...document, recipient: { ...document.recipient, name: value } }),
  },
  {
    key: "address", label: "Adresse",
    profile: (customer) => customer.address ?? "",
    read: (document) => document.recipient.address ?? "",
    write: (document, value) => ({ ...document, recipient: { ...document.recipient, address: value } }),
    display: (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(", "),
  },
  {
    key: "contact", label: "Kontakt",
    profile: (customer) => customer.contact ?? "",
    read: (document) => document.recipient.contact ?? "",
    write: (document, value) => withContact(document, "buyer", value),
    display: (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(", "),
  },
  {
    key: "salutation", label: "Anrede",
    profile: (customer) => customer.salutation ?? "",
    read: (document) => document.recipient.salutation ?? "",
    write: (document, value) => ({ ...document, recipient: { ...document.recipient, salutation: value || undefined } }),
  },
  {
    key: "countryCode", label: "Land", invoiceOnly: true,
    profile: (customer) => trimmed(customer.countryCode).toUpperCase(),
    read: (document) => trimmed(document.einvoice?.buyer?.countryCode).toUpperCase(),
    write: (document, value) => withBuyer(document, { countryCode: value }),
  },
  {
    // The e-mail the e-invoice names; one that is only a copy of the contact lines' e-mail follows those lines.
    key: "email", label: "E-Mail für die E-Rechnung", invoiceOnly: true,
    profile: (customer) => profileEInvoiceEmail(customer) ?? "",
    read: (document) => {
      const email = trimmed(document.einvoice?.buyer?.email);
      return sameEmail(email, firstEmail(document.recipient.contact)) ? "" : email;
    },
    write: (document, value) => withBuyer(document, { email: value }),
  },
  {
    key: "electronicAddress", label: "E-Rechnung an", invoiceOnly: true,
    profile: (customer) => joinAddress(customer.einvoiceAddress, customer.einvoiceAddressScheme),
    read: (document) => {
      const buyer = document.einvoice?.buyer;
      const scheme = trimmed(buyer?.electronicAddressScheme) || "EM";
      // A copy of the contact lines' e-mail (kept by 1.4/1.5) is not a value of its own.
      if (scheme === "EM" && sameEmail(buyer?.electronicAddress, firstEmail(document.recipient.contact))) return "";
      return joinAddress(buyer?.electronicAddress, buyer?.electronicAddressScheme);
    },
    write: (document, value) => {
      const { address, scheme } = splitAddress(value);
      return withBuyer(document, { electronicAddress: address, electronicAddressScheme: address ? scheme : undefined });
    },
    display: (value) => {
      const { address, scheme } = splitAddress(value);
      return scheme && scheme !== "EM" ? `${address} (Schema ${scheme})` : address ?? "";
    },
  },
  {
    key: "vatId", label: "USt-IdNr.", invoiceOnly: true,
    profile: (customer) => profileVatId(customer),
    read: (document) => trimmed(document.einvoice?.buyer?.vatId),
    write: (document, value) => withBuyer(document, { vatId: value }),
  },
  {
    key: "buyerReference", label: "Leitweg-ID / Käuferreferenz", invoiceOnly: true,
    profile: (customer) => trimmed(customer.buyerReference),
    read: (document) => trimmed(document.einvoice?.buyerReference),
    write: (document, value) => ({ ...document, einvoice: { ...(document.einvoice ?? {}), buyerReference: value || undefined } }),
  },
  {
    key: "paymentTermDays", label: "Zahlungsziel", invoiceOnly: true,
    profile: (customer) => (Number.isFinite(customer.paymentTermDays) && (customer.paymentTermDays as number) >= 0 ? String(Math.min(Math.round(customer.paymentTermDays as number), 365)) : ""),
    read: (document) => {
      const days = daysBetween(document.invoiceDate, document.dueDate);
      return days === undefined ? "" : String(days);
    },
    write: (document, value) => (value && /^\d{4}-\d{2}-\d{2}$/.test(document.invoiceDate) ? { ...document, dueDate: addDays(document.invoiceDate, Number(value)) } : document),
    display: (value) => (value === "0" ? "sofort" : value ? `${value} Tage` : ""),
  },
];

const FIELD_BY_KEY = new Map(FIELDS.map((field) => [field.key, field]));
const isQuote = (document: Pick<Invoice, "documentKind">) => document.documentKind === "quote";

/** Fields that apply to this document (quotes carry no e-invoice details and keep their validity date). */
function fieldsFor(document: Invoice, customer?: Customer): FieldSpec[] {
  return FIELDS.filter((field) => {
    if (field.invoiceOnly && isQuote(document)) return false;
    // A payment term is compared only when the profile states one; otherwise the settings' default applies.
    if (field.key === "paymentTermDays") return !!customer && field.profile(customer) !== "";
    return true;
  });
}

export function fieldLabel(key: ProfileFieldKey): string {
  return FIELD_BY_KEY.get(key)?.label ?? key;
}

export function displayValue(key: ProfileFieldKey, value: string): string {
  const field = FIELD_BY_KEY.get(key);
  return field?.display ? field.display(value) : value;
}

function snapshotFor(customer: Customer, values: Record<string, string>, now: string): RecipientSource {
  return { customerId: customer.id, customerName: customer.name, takenAt: now, values };
}

function remembered(document: Invoice, customer: Customer): Record<string, string> | undefined {
  return document.recipientSource?.customerId === customer.id ? document.recipientSource.values : undefined;
}

/**
 * How the document stands against the customer's profile today, field by field; equal fields are left out. A value
 * the profile no longer has is listed only when the document still carries it unchanged from the profile.
 */
export function profileComparison(document: Invoice, customer: Customer): ComparisonEntry[] {
  const snapshot = remembered(document, customer);
  const entries: ComparisonEntry[] = [];
  for (const field of fieldsFor(document, customer)) {
    const profileValue = field.profile(customer);
    const documentValue = field.read(document);
    if (sameText(profileValue, documentValue)) continue;
    const before = snapshot?.[field.key];
    const unchanged = before !== undefined && sameText(documentValue, before);
    if (!profileValue) {
      if (unchanged && documentValue) entries.push({ key: field.key, label: field.label, documentValue, profileValue, kind: "update" });
      continue;
    }
    const kind: ComparisonKind = !trimmed(documentValue) ? "fill" : unchanged ? "update" : "conflict";
    entries.push({ key: field.key, label: field.label, documentValue, profileValue, kind });
  }
  return entries;
}

/** Sets the chosen fields to the profile's values, links the customer and remembers what was taken over. */
export function applyProfileFields(document: Invoice, customer: Customer, keys: readonly ProfileFieldKey[], options: TakeOverOptions = {}): Invoice {
  let next: Invoice = { ...document, customerId: customer.id };
  const values: Record<string, string> = { ...(remembered(document, customer) ?? {}) };
  for (const key of keys) {
    const field = FIELD_BY_KEY.get(key);
    if (!field || (field.invoiceOnly && isQuote(document))) continue;
    if (key === "paymentTermDays" && !options.draft) continue;
    const value = field.profile(customer);
    next = field.write(next, value);
    values[key] = value;
  }
  return { ...next, recipientSource: snapshotFor(customer, values, options.now ?? new Date().toISOString()) };
}

/** Fills only what the document lacks (safe at any time a document is created from another one). */
export function fillFromProfile(document: Invoice, customer: Customer, options: TakeOverOptions = {}): { document: Invoice; filled: ProfileFieldKey[] } {
  const keys = profileComparison(document, customer).filter((entry) => entry.kind === "fill" && (entry.key !== "paymentTermDays")).map((entry) => entry.key);
  // Values already equal to the profile are remembered as taken over, so a later profile change can be offered.
  const equal = fieldsFor(document, customer).filter((field) => field.profile(customer) && sameText(field.profile(customer), field.read(document))).map((field) => field.key);
  const next = applyProfileFields(document, customer, [...equal, ...keys], options);
  return { document: next, filled: keys };
}

/** Values of the document's recipient that came from the profile, with the profile's § 13b decision. */
function profileReverseCharge(document: Invoice): boolean {
  return document.recipientSource?.values.reverseCharge === "1";
}

function defaultDueDate(document: Invoice, options: TakeOverOptions): string {
  return options.settings ? dueDateFor(document.invoiceDate, options.settings) : document.dueDate;
}

/**
 * The customer chosen for this document. Another recipient is replaced completely; the same recipient (linked, or
 * unlinked with the same name) is linked and completed without overwriting anything (see the module comment).
 */
export function takeOverCustomer(document: Invoice, customer: Customer, options: TakeOverOptions = {}): { document: Invoice; notices: RecipientNotice[] } {
  const now = options.now ?? new Date().toISOString();
  // The same recipient: the linked customer, or an unlinked recipient of the same name that came from no other profile.
  const same = document.customerId === customer.id
    || (!document.customerId && sameName(document.recipient.name, customer.name)
      && (!document.recipientSource || document.recipientSource.customerId === customer.id));
  const notices: RecipientNotice[] = [];

  if (same) {
    const linking = document.customerId !== customer.id;
    const { document: filled, filled: keys } = fillFromProfile(document, customer, { ...options, now });
    let next = filled;
    if (keys.length) notices.push({ kind: "filled", labels: keys.map(fieldLabel) });
    // Linking a recipient typed by hand to its profile follows the profile's § 13b decision (reported).
    if (linking && customer.reverseCharge) {
      if (!next.reverseCharge) {
        next = switchReverseCharge(next, true, options.defaultTaxRate, options.products);
        notices.push({ kind: "reverseCharge", on: true });
      }
      next = { ...next, recipientSource: { ...next.recipientSource!, values: { ...next.recipientSource!.values, reverseCharge: "1" } } };
    }
    return { document: next, notices };
  }

  // Another recipient: nothing of the previous one stays.
  const removed: { label: string; value: string }[] = [];
  for (const field of fieldsFor(document)) {
    if (["name", "address", "contact", "paymentTermDays", "countryCode"].includes(field.key)) continue;
    const value = field.read(document);
    if (trimmed(value) && !sameText(value, field.profile(customer))) removed.push({ label: field.label, value: displayValue(field.key, value) });
  }
  if (trimmed(document.einvoice?.orderReference)) removed.push({ label: "Bestellnummer", value: trimmed(document.einvoice?.orderReference) });
  const previousName = trimmed(document.recipient.name);
  const einvoice = document.einvoice
    ? { ...document.einvoice, buyer: undefined, buyerReference: undefined, orderReference: undefined, output: undefined }
    : undefined;
  let next: Invoice = {
    ...document,
    customerId: customer.id,
    einvoice,
    recipient: { salutation: undefined, name: "", address: "", contact: "" },
    recipientSource: undefined,
  };
  if (document.einvoice?.output) notices.push({ kind: "output", previous: document.einvoice.output });
  // The previous profile's payment term goes with it; the new profile's (or the default) applies to a draft.
  if (options.draft && !isQuote(document)) {
    const previousTerm = document.recipientSource?.values.paymentTermDays;
    if (previousTerm && FIELD_BY_KEY.get("paymentTermDays")!.read(document) === previousTerm) next = { ...next, dueDate: defaultDueDate(next, options) };
  }
  const keys = fieldsFor(next, customer).map((field) => field.key);
  next = applyProfileFields(next, customer, keys, { ...options, now });
  const target = customer.reverseCharge === true;
  if (!!next.reverseCharge !== target) {
    next = switchReverseCharge(next, target, options.defaultTaxRate, options.products);
    notices.push({ kind: "reverseCharge", on: target });
  }
  if (target) next = { ...next, recipientSource: { ...next.recipientSource!, values: { ...next.recipientSource!.values, reverseCharge: "1" } } };
  if (previousName || removed.length) notices.unshift({ kind: "replaced", previousName, removed });
  return { document: next, notices };
}

/** The picker's takeover as before 1.5.1 (`withCustomer`): the document only. */
export function withCustomer(document: Invoice, customer: Customer, defaultTaxRate: number | undefined, products: readonly Product[] = [], options: Omit<TakeOverOptions, "defaultTaxRate" | "products"> = {}): Invoice {
  return takeOverCustomer(document, customer, { ...options, defaultTaxRate, products }).document;
}

/** „Angaben behalten“: the link goes, the values stay as a copy (still known as the customer's, see `foreignValues`). */
export function unlinkKeepingCopy(document: Invoice): Invoice {
  return { ...document, customerId: undefined };
}

/** „Anderen Empfänger eingeben“: the recipient and everything that belonged to them is cleared. */
export function clearRecipient(document: Invoice, options: TakeOverOptions = {}): { document: Invoice; notices: RecipientNotice[] } {
  const notices: RecipientNotice[] = [];
  let next: Invoice = {
    ...document,
    customerId: undefined,
    recipientSource: undefined,
    recipient: { salutation: undefined, name: "", address: "", contact: "" },
    einvoice: document.einvoice ? { ...document.einvoice, buyer: undefined, buyerReference: undefined, orderReference: undefined, output: undefined } : undefined,
  };
  if (document.einvoice?.output) notices.push({ kind: "output", previous: document.einvoice.output });
  if (options.draft && !isQuote(document)) {
    const previousTerm = document.recipientSource?.values.paymentTermDays;
    if (previousTerm && FIELD_BY_KEY.get("paymentTermDays")!.read(document) === previousTerm) next = { ...next, dueDate: defaultDueDate(next, options) };
  }
  if (document.reverseCharge) {
    next = switchReverseCharge(next, false, options.defaultTaxRate, options.products);
    notices.push({ kind: "reverseCharge", on: false });
  }
  return { document: next, notices };
}

/** Key in `recipientSource.values` (strings by contract) for a name the user confirmed for the linked customer. */
const CONFIRMED_NAME = "confirmedName";

export type ForeignValue = { key: ProfileFieldKey | "reverseCharge"; label: string; value: string };

/**
 * After „Angaben behalten“ and a new name: the values still standing from the previous customer's profile, which do
 * not belong to the new recipient unless the user says so (VAT ID, Leitweg-ID, e-invoice address, salutation, § 13b).
 * The same holds while the customer is still linked and another name is typed over the one taken from its profile
 * (without „Verknüpfung lösen“): the document then names someone else with that profile's values.
 */
export function foreignValues(document: Invoice): { from: string; values: ForeignValue[] } | null {
  const source = document.recipientSource;
  if (!source || (document.customerId && source.customerId !== document.customerId)) return null;
  const takenName = source.values.name ?? source.customerName;
  if (sameName(document.recipient.name, takenName) || !trimmed(document.recipient.name)) return null;
  if (document.customerId && sameName(document.recipient.name, source.values[CONFIRMED_NAME])) return null;
  const values: ForeignValue[] = [];
  for (const key of ["salutation", "email", "electronicAddress", "vatId", "buyerReference", "countryCode"] as const) {
    const field = FIELD_BY_KEY.get(key)!;
    if (field.invoiceOnly && isQuote(document)) continue;
    const value = field.read(document);
    if (trimmed(value) && source.values[key] !== undefined && sameText(value, source.values[key])) values.push({ key, label: field.label, value: displayValue(key, value) });
  }
  if (document.reverseCharge && profileReverseCharge(document)) values.push({ key: "reverseCharge", label: "§ 13b UStG", value: "ohne Umsatzsteuer" });
  return values.length ? { from: source.customerName || takenName || "dem vorherigen Kunden", values } : null;
}

/**
 * Removes the previous customer's values named by `foreignValues` (and its § 13b decision). A document still linked
 * to that customer is unlinked as well: it names another recipient now.
 */
export function dropForeignValues(document: Invoice, options: TakeOverOptions = {}): Invoice {
  const found = foreignValues(document);
  if (!found) return document;
  let next: Invoice = document;
  for (const entry of found.values) {
    if (entry.key === "reverseCharge") next = switchReverseCharge(next, false, options.defaultTaxRate, options.products);
    else next = FIELD_BY_KEY.get(entry.key)!.write(next, "");
  }
  return { ...next, customerId: undefined, recipientSource: undefined };
}

/**
 * Keeps the values named by `foreignValues` as the user's own decision for this recipient. A linked document stays
 * linked and remembers the confirmed name, so the question is not asked again; the name itself still differs from
 * the profile and is offered in „Abgleichen“ as before.
 */
export function acceptForeignValues(document: Invoice): Invoice {
  const source = document.recipientSource;
  if (document.customerId && source) return { ...document, recipientSource: { ...source, values: { ...source.values, [CONFIRMED_NAME]: trimmed(document.recipient.name) } } };
  return { ...document, recipientSource: undefined };
}

/** The message for the notices of a takeover, in the mask's words. */
export function noticeText(notices: readonly RecipientNotice[], document: Pick<Invoice, "documentKind">): string[] {
  const quote = isQuote(document);
  return notices.map((notice) => {
    switch (notice.kind) {
      case "replaced":
        return notice.removed.length
          ? `Empfänger ersetzt. Nicht übernommen von ${notice.previousName || "vorher"}: ${notice.removed.map((entry) => `${entry.label} ${entry.value}`).join(", ")}.`
          : `Empfänger ersetzt${notice.previousName ? ` (vorher ${notice.previousName})` : ""}.`;
      case "reverseCharge":
        return notice.on
          ? `${quote ? "Das Angebot" : "Die Rechnung"} ist jetzt ohne Umsatzsteuer (§ 13b UStG), wie im Kundenprofil vorgemerkt.`
          : `§ 13b UStG ist ausgeschaltet: Der neue Empfänger ist dafür nicht vorgemerkt. Die vorherigen Steuersätze gelten wieder.`;
      case "output":
        return `Die gewählte Ausgabe (${notice.previous === "pdf" ? "Nur PDF" : notice.previous === "xrechnung" ? "XRechnung" : "ZUGFeRD-PDF"}) galt dem vorherigen Empfänger; jetzt gilt wieder der Vorschlag.`;
      case "filled":
        return `Aus dem Kundenprofil ergänzt: ${notice.labels.join(", ")}.`;
    }
  });
}
