import type { EInvoiceParty, Invoice, PartyDetails } from "../domain";

/*
 * What the E-Rechnung can take from what the invoice already says, so nothing has to be typed twice: the structured
 * address from the address lines, the e-mail and telephone from the contact lines. A value entered in the E-Rechnung
 * tab always wins; the derived one only fills a gap and follows later changes of the address or contact.
 */

type AddressParts = Pick<EInvoiceParty, "street" | "postalCode" | "city" | "countryCode" | "addressLine2" | "addressLine3">;

const COUNTRY_NAMES: Record<string, string> = {
  deutschland: "DE", germany: "DE", österreich: "AT", oesterreich: "AT", austria: "AT", schweiz: "CH", switzerland: "CH",
  niederlande: "NL", netherlands: "NL", belgien: "BE", belgium: "BE", luxemburg: "LU", luxembourg: "LU", frankreich: "FR",
  france: "FR", dänemark: "DK", denmark: "DK", polen: "PL", poland: "PL", tschechien: "CZ", italien: "IT", italy: "IT",
};
// Country prefixes as people write them in front of a postal code, e.g. "D-10115" or "A-1010".
const PREFIX_COUNTRY: Record<string, string> = { D: "DE", DE: "DE", A: "AT", AT: "AT", CH: "CH", NL: "NL", B: "BE", BE: "BE", L: "LU", LU: "LU", F: "FR", FR: "FR", DK: "DK", PL: "PL", CZ: "CZ", I: "IT", IT: "IT" };

/** A line that ends in a house number („Genossenschaftsring 1–5“, „Am Mühlbach 3a“, „Hauptstr. 12 / 14“). */
const HOUSE_NUMBER_AT_END = /\p{L}.*\s\d+\s*[a-z]?(?:\s*[-–/]\s*\d+\s*[a-z]?)?$/iu;

/**
 * Street, further address lines, postal code, city and country from a free-text address such as
 * "Hauptstraße 5\n10115 Berlin". The postal code line is the last line that starts with 4 or 5 digits (optionally
 * "D-" or "DE "). Of the lines above it, the first one that ends in a house number is the street (BT-50), otherwise
 * the first line; the other lines follow in their order as address lines 2 and 3 (BT-51, BT-163), so nothing written
 * in the address is lost („Haus C, 3. Obergeschoss“). A trailing country line („Österreich“) or a prefix sets the
 * country; otherwise a 5-digit code means Germany, which the mask shows („In der E-Rechnung: …, DE“) and a country
 * stated in the customer profile replaces. Returns only what it recognises with confidence.
 */
export function splitPostalAddress(text: string | undefined): AddressParts {
  const lines = (text ?? "").split(/\r?\n|,(?=\s*(?:[A-Z]{1,2}[-\s])?\d{4,5}\s)/).map((line) => line.trim()).filter(Boolean);
  let country: string | undefined;
  const last = lines.at(-1)?.toLowerCase().replace(/\.$/, "");
  if (last && COUNTRY_NAMES[last]) { country = COUNTRY_NAMES[last]; lines.pop(); }
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^(?:([A-Z]{1,2})[-\s])?(\d{4,5})\s+(.+)$/.exec(lines[index]);
    if (!match) continue;
    const [, prefix, postalCode, city] = match;
    const countryCode = country ?? (prefix ? PREFIX_COUNTRY[prefix] : undefined) ?? (postalCode.length === 5 ? "DE" : undefined);
    const above = lines.slice(0, index);
    const streetIndex = Math.max(0, above.findIndex((line) => HOUSE_NUMBER_AT_END.test(line)));
    const street = above[streetIndex];
    const others = above.filter((_, position) => position !== streetIndex);
    const addressLine2 = others[0];
    const addressLine3 = others.length > 1 ? others.slice(1).join(", ") : undefined;
    return {
      ...(street ? { street } : {}),
      ...(addressLine2 ? { addressLine2 } : {}),
      ...(addressLine3 ? { addressLine3 } : {}),
      postalCode, city: city.trim(), ...(countryCode ? { countryCode } : {}),
    };
  }
  return country ? { countryCode: country } : {};
}

/** The structured address in one line, as the mask and the customer profile show it („In der E-Rechnung: …“). */
export function postalAddressLine(parts: AddressParts): string {
  return [parts.street, parts.addressLine2, parts.addressLine3, [parts.postalCode, parts.city].filter(Boolean).join(" "), parts.countryCode].filter(Boolean).join(", ");
}

export function firstEmail(text: string | undefined): string | undefined {
  return /[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]+/.exec(text ?? "")?.[0];
}

export function firstPhone(text: string | undefined): string | undefined {
  for (const line of (text ?? "").split(/\r?\n/)) {
    if (line.includes("@")) continue;
    const match = /(\+?\d[\d\s/()-]{5,}\d)/.exec(line);
    if (match) return match[1].trim();
  }
  return undefined;
}

const filled = (value: string | undefined) => (value ?? "").trim();

const sameEmail = (a: string | undefined, b: string | undefined) => !!filled(a) && filled(a).toLowerCase() === filled(b).toLowerCase();

/**
 * The recipient's e-mail is entered once, in the contact lines the invoice prints; the e-invoice reads it from there
 * (`effectiveParty`). A customer profile's e-mail is kept as a value of its own only where it is not already the
 * first e-mail of those lines, e.g. an address for invoices that the printed contact does not show.
 */
export function profileEInvoiceEmail(customer: { email?: string; contact?: string }): string | undefined {
  const email = filled(customer.email);
  return email && !sameEmail(email, firstEmail(customer.contact)) ? email : undefined;
}

/**
 * Where the e-mail the e-invoice goes to comes from, as the recipient area shows it: the contact lines (also an
 * e-invoice value that is the same address, e.g. a copy kept by 1.4/1.5 – it follows the lines, see `withContact`),
 * the customer profile, or a value of its own that differs from both. Only `own` (and `none`) needs an input of its
 * own; the others are one line, so the same address never stands in two fields.
 */
export function buyerEmailSource(invoice: Pick<Invoice, "recipient" | "einvoice">, profileEmail?: string): { email?: string; source: "lines" | "profile" | "own" | "none" } {
  const explicit = filled(invoice.einvoice?.buyer?.email);
  const lines = firstEmail(invoice.recipient.contact);
  if (!explicit) return lines ? { email: lines, source: "lines" } : { source: "none" };
  if (sameEmail(explicit, lines)) return { email: explicit, source: "lines" };
  if (sameEmail(explicit, profileEmail)) return { email: explicit, source: "profile" };
  return { email: explicit, source: "own" };
}

/**
 * The address a document's mail goes to and where it comes from, in the words the send dialog shows below „An“, so
 * a takeover or an old profile address is noticed before sending. An e-invoice goes to the „E-Rechnung an“ address
 * when that is an e-mail address, else (and an ordinary PDF or a letter always) to the recipient's e-mail on the
 * document; the e-mail of the linked customer profile only fills in when the document names none.
 */
export function mailRecipient(
  invoice: Pick<Invoice, "sender" | "recipient" | "einvoice">,
  options: { structured: boolean; customer?: { name?: string; email?: string; einvoiceAddress?: string } },
): { to: string; source: string } {
  const buyer = effectiveParty(invoice, "buyer").party;
  const customer = options.customer;
  const profile = filled(customer?.name) ? ` „${filled(customer?.name)}“` : "";
  const routing = filled(invoice.einvoice?.buyer?.electronicAddress);
  if (options.structured && buyer.electronicAddressScheme === "EM" && filled(buyer.electronicAddress)) {
    const to = filled(buyer.electronicAddress);
    // Only an address entered for the e-invoice is named as such; a copy of the e-mail is reported by its origin below.
    if (routing && !sameEmail(routing, buyer.email)) {
      return { to, source: sameEmail(routing, customer?.einvoiceAddress) ? `„E-Rechnung an“ aus dem Kundenprofil${profile}.` : "„E-Rechnung an“ beim Empfänger dieses Dokuments." };
    }
  }
  if (filled(buyer.email)) {
    const { source } = buyerEmailSource(invoice, customer?.email);
    const to = filled(buyer.email);
    if (source === "profile") return { to, source: `E-Mail für die E-Rechnung aus dem Kundenprofil${profile}.` };
    if (source === "own") return { to, source: "E-Mail für die E-Rechnung beim Empfänger dieses Dokuments." };
    return { to, source: "Aus den Kontaktzeilen des Empfängers." };
  }
  if (filled(customer?.email)) return { to: filled(customer?.email), source: `Aus dem Kundenprofil${profile}; das Dokument selbst nennt keine E-Mail.` };
  return { to: "", source: "Beim Empfänger ist keine E-Mail-Adresse hinterlegt." };
}

/**
 * New contact lines for one side. Invoices from 1.4 and 1.5 often carry the e-mail of those lines a second time as an
 * e-invoice value of its own (taken over from the customer profile or the company settings). Such a copy follows when
 * the e-mail is changed in the lines, so PDF and e-invoice show the same address. An e-mail or electronic address
 * entered as a deviation (different from the lines, or with no e-mail in them) stays as it is.
 */
export function withContact<T extends Pick<Invoice, "sender" | "recipient" | "einvoice">>(invoice: T, side: "seller" | "buyer", contact: string): T {
  const lines = side === "seller" ? "sender" : "recipient";
  const next: T = { ...invoice, [lines]: { ...invoice[lines], contact } };
  const explicit = invoice.einvoice?.[side];
  const before = firstEmail(invoice[lines].contact);
  if (!explicit || !before || sameEmail(before, firstEmail(contact))) return next;
  const party: EInvoiceParty = { ...explicit };
  const copiedEmail = sameEmail(party.email, before);
  const copiedAddress = sameEmail(party.electronicAddress, before) && (!filled(party.electronicAddressScheme) || party.electronicAddressScheme === "EM");
  if (!copiedEmail && !copiedAddress) return next;
  if (copiedEmail) delete party.email;
  if (copiedAddress) { delete party.electronicAddress; delete party.electronicAddressScheme; }
  return { ...next, einvoice: { ...invoice.einvoice, [side]: party } };
}

const ADDRESS_KEYS = ["street", "addressLine2", "addressLine3", "postalCode", "city", "countryCode"] as const;

const sameText = (a: string | undefined, b: string | undefined) => !!filled(a) && filled(a).replace(/\s+/g, " ").toLowerCase() === filled(b).replace(/\s+/g, " ").toLowerCase();

/**
 * New address lines for one side. Invoices from 1.4 and 1.5 (and their duplicates) often carry the structured address
 * a second time as e-invoice values of their own: the street, postal code and city read from the address lines when
 * the former E-Rechnung tab was filled. Such a copy follows when the address lines change – by hand or when the
 * address is taken over from the customer profile – so PDF and e-invoice show the same address. A structured address
 * entered as a deviation (a part that differs from what the previous lines say) stays as it is, as a whole; so does a
 * country the lines did not state (e.g. from the customer profile).
 */
export function withAddress<T extends Pick<Invoice, "sender" | "recipient" | "einvoice">>(invoice: T, side: "seller" | "buyer", address: string): T {
  const lines = side === "seller" ? "sender" : "recipient";
  const next: T = { ...invoice, [lines]: { ...invoice[lines], address } };
  const explicit = invoice.einvoice?.[side];
  if (!explicit) return next;
  const before = splitPostalAddress(invoice[lines].address);
  const after = splitPostalAddress(address);
  if (ADDRESS_KEYS.every((key) => filled(before[key]) === filled(after[key]))) return next;
  // A copied country only gives way to one the new lines state; without it the e-invoice would lose its country.
  const copied = ADDRESS_KEYS.filter((key) => sameText(explicit[key], before[key]) && (key !== "countryCode" || filled(after.countryCode)));
  const own = ADDRESS_KEYS.filter((key) => key !== "countryCode" && filled(explicit[key]) && !copied.includes(key));
  if (!copied.length || own.length) return next;
  const party: EInvoiceParty = { ...explicit };
  for (const key of copied) delete party[key];
  return { ...next, einvoice: { ...invoice.einvoice, [side]: party } };
}

/**
 * The details of one side as the E-Rechnung uses them: an explicit E-Rechnung value (older documents: the former
 * E-Rechnung tab) wins, the rest is completed from the invoice's own address and contact lines. `derived` lists the
 * keys that came from those lines.
 */
export function effectiveParty(invoice: Pick<Invoice, "sender" | "recipient" | "einvoice">, side: "seller" | "buyer"): { party: EInvoiceParty; derived: Set<keyof EInvoiceParty> } {
  const explicit: EInvoiceParty = invoice.einvoice?.[side] ?? {};
  const details: PartyDetails = side === "seller" ? invoice.sender : invoice.recipient;
  const suggestions: EInvoiceParty = { ...splitPostalAddress(details.address) };
  const email = filled(explicit.email) || firstEmail(details.contact);
  if (!filled(explicit.email) && email) suggestions.email = email;
  if (email) { suggestions.electronicAddress = email; suggestions.electronicAddressScheme = "EM"; }
  if (side === "seller") {
    const name = filled(details.name);
    if (name) suggestions.contactName = name;
    const phone = firstPhone(details.contact);
    if (phone) suggestions.contactPhone = phone;
  }
  // Further address lines belong to the street they were read with: a street entered of its own gets none of them.
  if (filled(explicit.street)) { delete suggestions.addressLine2; delete suggestions.addressLine3; }
  const party: EInvoiceParty = { ...explicit };
  const derived = new Set<keyof EInvoiceParty>();
  for (const [key, value] of Object.entries(suggestions) as [keyof EInvoiceParty, string | undefined][]) {
    if (!value || filled(explicit[key])) continue;
    // An electronic address entered by hand keeps its own scheme.
    if (key === "electronicAddressScheme" && filled(explicit.electronicAddress)) continue;
    party[key] = value;
    derived.add(key);
  }
  return { party, derived };
}

/** Units as craftsmen write them, mapped to UN/ECE Recommendation 20 codes. */
const UNIT_CODES: Record<string, string> = {
  stück: "C62", stk: "C62", st: "C62", stck: "C62", piece: "C62", pcs: "C62", pc: "C62", "x": "C62",
  stunde: "HUR", stunden: "HUR", std: "HUR", h: "HUR", hour: "HUR", hours: "HUR", hrs: "HUR",
  minute: "MIN", minuten: "MIN", min: "MIN",
  tag: "DAY", tage: "DAY", day: "DAY", days: "DAY", tg: "DAY",
  woche: "WEE", wochen: "WEE",
  monat: "MON", monate: "MON", month: "MON", mon: "MON",
  jahr: "ANN", jahre: "ANN", year: "ANN",
  kg: "KGM", kilogramm: "KGM", g: "GRM", gramm: "GRM", t: "TNE", tonne: "TNE", tonnen: "TNE",
  m: "MTR", meter: "MTR", lfm: "MTR", lfdm: "MTR", "lfd.m": "MTR", lm: "MTR", laufmeter: "MTR", "lfd. m": "MTR",
  m2: "MTK", "m²": "MTK", qm: "MTK", quadratmeter: "MTK",
  m3: "MTQ", "m³": "MTQ", cbm: "MTQ", kubikmeter: "MTQ",
  km: "KMT", liter: "LTR", l: "LTR", ltr: "LTR",
  pauschal: "C62", pauschale: "C62", psch: "C62", pschl: "C62", pausch: "C62", pa: "C62", ps: "C62",
  satz: "SET", set: "SET",
};

/** UN/ECE code for a unit written on a position, or undefined when it is not recognised. */
export function unitCodeFor(unit: string | undefined): string | undefined {
  const key = (unit ?? "").trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  if (!key) return "C62";
  return UNIT_CODES[key] ?? UNIT_CODES[key.replace(/\./g, "")] ?? UNIT_CODES[key.replace(/[\s.]/g, "")];
}

/**
 * Payment terms for the E-Rechnung when none were entered: they follow from the due date. When the notes already
 * state payment terms, the E-Rechnung carries those notes and gets no second, differently worded line.
 */
export function derivedPaymentTerms(invoice: Pick<Invoice, "dueDate" | "invoiceDate" | "notesText">): string | undefined {
  if (/zahlbar|zahlungsziel|zahlung bis|payable/i.test(invoice.notesText ?? "")) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoice.dueDate ?? "")) return undefined;
  const day = `${invoice.dueDate.slice(8, 10)}.${invoice.dueDate.slice(5, 7)}.${invoice.dueDate.slice(0, 4)}`;
  return invoice.dueDate === invoice.invoiceDate ? "Zahlbar sofort ohne Abzug." : `Zahlbar ohne Abzug bis ${day}.`;
}

/**
 * The calendar days a payment-terms sentence names: "Zahlbar innerhalb von 30 Tagen." → 30. With several periods
 * (cash discount) the longest counts; "sofort" without any period is 0. Undefined when the sentence names no period
 * or counts business days, which cannot be compared with a due date.
 */
export function paymentTermDaysIn(sentence: string | undefined): number | undefined {
  const value = filled(sentence);
  if (/(?:werk|arbeits|bank)t[aä]g|business\s*days?/i.test(value)) return undefined;
  const days = [...value.matchAll(/(?<!\d)(\d{1,3})\s*-?\s*(?:Kalender)?t[aä]g|(?<!\d)(\d{1,3})\s*(?:calendar\s*)?days?\b/gi)].map((match) => Number(match[1] ?? match[2]));
  if (days.length) return Math.max(...days);
  return /\bsofort\b|\bimmediately\b/i.test(value) ? 0 : undefined;
}

function calendarDay(value: string | undefined): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) return undefined;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(time).toISOString().slice(0, 10) === value ? time / 86_400_000 : undefined;
}

/**
 * Entered payment terms (BT-20) that contradict the due date (BT-9): the sentence names a period that differs from
 * the days between invoice date and due date, e.g. a remembered "14 Tage" after the payment term became 30 days.
 */
export function paymentTermsConflict(invoice: Pick<Invoice, "dueDate" | "invoiceDate" | "einvoice">): { stated: number; actual: number } | undefined {
  const stated = paymentTermDaysIn(invoice.einvoice?.paymentTerms);
  const from = calendarDay(invoice.invoiceDate), to = calendarDay(invoice.dueDate);
  if (stated === undefined || from === undefined || to === undefined || to < from) return undefined;
  const actual = to - from;
  return stated === actual ? undefined : { stated, actual };
}

/**
 * Payment terms as the E-Rechnung carries them: the entered sentence while it agrees with the due date, otherwise
 * the sentence that follows from the due date. The stored sentence itself is never changed.
 */
export function effectivePaymentTerms(invoice: Pick<Invoice, "dueDate" | "invoiceDate" | "notesText" | "einvoice">): string {
  const entered = filled(invoice.einvoice?.paymentTerms);
  if (entered && !paymentTermsConflict(invoice)) return entered;
  return derivedPaymentTerms(invoice) ?? "";
}
