import { computeInvoiceTotals } from "@/lib/calc";
import type { Language, PersistedDataV1 } from "@/lib/domain";
import { suggestedFormat } from "@/lib/einvoice/readiness";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { formatMoney } from "@/lib/money";
import { formatDay, quoteStatus } from "@/components/invoiceStatus";
import type { Tone } from "@/components/ui/Status";
import { navGroups, navPages } from "./nav";

/*
 * Quick access (⌘K / Strg+K): one index over actions, pages, documents and customers, ranked by how well a query
 * matches. Pure — the palette builds the index from the data it reads when it opens. docs/design-reference.md,
 * „Rahmen“ (Suche).
 *
 * Matching: every word of the query has to match somewhere (AND). A word scores by how it meets a field — the whole
 * field (a document number typed in full), the start of the field, the start of a word in it, anywhere in it — times
 * the field's weight (name and number before project, keywords and address). Case, umlauts and ß do not matter, and
 * ue/oe/ae equal ü/ö/ä („muller“ and „mueller“ find „Müller“). Amounts are found as written on a bank statement
 * („517,65“, „1.234,50“, „1234.50“) once the query looks like one: with a comma or at least three digits, so that
 * short numbers do not hit every document. Words such as „überfällig“ or „Mahnung“ lead to the filtered invoice
 * list, „XRechnung“, „ZUGFeRD“ and „Leitweg“ to the documents and customers that have it. Ties go to the newer document. Groups appear in the order of their best match (on a tie:
 * actions, customers, documents, pages), so Enter opens the best hit; with an empty query the palette offers the
 * actions, the last edited documents and every page.
 */

export type PaletteAction = "new-invoice" | "new-quote" | "new-customer";

export type SearchEntry = {
  id: string;
  group: "actions" | "documents" | "customers" | "pages";
  title: string;
  sub?: string;
  /** Kind of document or area of a page, shown quietly at the end of the row. */
  meta?: string;
  status?: { label: string; tone: Tone };
  href?: string;
  action?: PaletteAction;
  fields: readonly SearchField[];
  /** ISO timestamp for ties and „Zuletzt bearbeitet“. */
  recency?: string;
};

/**
 * A searchable text. `amount`: money values, only matched by queries that look like an amount. `keyword`: tags such
 * as „XRechnung“, matched at the start of a word only (so „rechnung“ does not hit every XRechnung).
 */
export type SearchField = { text: string; weight: number; kind?: "amount" | "keyword" };

export type SearchIndex = { actions: SearchEntry[]; documents: SearchEntry[]; customers: SearchEntry[]; pages: SearchEntry[] };

export type SearchGroupKey = "actions" | "recent" | "documents" | "customers" | "pages";
export type SearchGroup = { key: SearchGroupKey; label: string; entries: SearchEntry[] };

const RECENT_LIMIT = 5;
export const GROUP_LIMITS: Record<Exclude<SearchGroupKey, "recent">, number> = { actions: 5, documents: 8, customers: 5, pages: 6 };

/** Lower case without diacritics; ß as ss; ue/oe/ae as u/o/a (the spelling without umlauts); runs of space as one. */
export function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00AD/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/([aou])e/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** A query word that reads as an amount: digits with a decimal comma or at least three digits („517,65“, „1.234“). */
function isAmountWord(word: string): boolean {
  if (!/^\d[\d.,]*$/.test(word)) return false;
  return word.includes(",") || word.replace(/\D/g, "").length >= 3;
}

/** The ways an amount is written: „1.234,50“, „1234,50“, „1234.50“, „1,234.50“. Empty for nothing to find. */
export function amountSearchText(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const [whole, cents] = value.toFixed(2).split(".");
  const group = (separator: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return [...new Set([`${group(".")},${cents}`, `${whole},${cents}`, `${whole}.${cents}`, `${group(",")}.${cents}`])].join(" ");
}

const WORD_BREAK = /[\s,.;:()/\\_+&-]+/;

/** Score of one query word against one normalized field: 0 when it does not occur. */
function wordScore(field: string, word: string, kind?: SearchField["kind"]): number {
  if (!field || !word) return 0;
  if (kind === "amount" && !isAmountWord(word)) return 0;
  if (field === word) return 100;
  if (field.startsWith(word)) return 60;
  if (kind === "amount") return field.split(" ").some((part) => part.startsWith(word)) ? 50 : 0;
  if (field.split(WORD_BREAK).some((part) => part.startsWith(word))) return 40;
  if (kind === "keyword") return 0;
  if (field.includes(word)) return 20;
  return 0;
}

type Prepared = { entry: SearchEntry; fields: SearchField[] };
const preparedCache = new WeakMap<SearchEntry, Prepared>();

function prepare(entry: SearchEntry): Prepared {
  let prepared = preparedCache.get(entry);
  if (!prepared) {
    prepared = { entry, fields: entry.fields.filter((field) => field.text).map((field) => ({ text: field.kind === "amount" ? field.text : normalizeSearch(field.text), weight: field.weight, kind: field.kind })) };
    preparedCache.set(entry, prepared);
  }
  return prepared;
}

/** Score of an entry for the query words; 0 when one word does not match. */
export function scoreEntry(entry: SearchEntry, words: readonly string[]): number {
  if (words.length === 0) return 0;
  const { fields } = prepare(entry);
  let total = 0;
  for (const word of words) {
    let best = 0;
    for (const field of fields) best = Math.max(best, wordScore(field.text, word, field.kind) * field.weight);
    if (best === 0) return 0;
    total += best;
  }
  // Several words typed in the order of a name („müller gmbh“) rank above the same words found apart.
  const whole = words.join(" ");
  if (words.length > 1 && fields.some((field) => field.weight >= 1 && !field.kind && field.text.startsWith(whole))) total += 30;
  return total;
}

export function queryWords(query: string): string[] {
  // „517,65 €“ or „€517,65“ as copied from a statement: the currency sign is no word of its own.
  const normalized = normalizeSearch(query.replace(/€/g, " "));
  return normalized ? normalized.split(" ") : [];
}

function rank(entries: readonly SearchEntry[], words: readonly string[], limit: number) {
  const scored: { entry: SearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const score = scoreEntry(entry, words);
    if (score > 0) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.entry.recency ?? "").localeCompare(a.entry.recency ?? ""));
  return { entries: scored.slice(0, limit).map((item) => item.entry), best: scored[0]?.score ?? 0 };
}

export function searchPalette(index: SearchIndex, query: string, language: Language): SearchGroup[] {
  const de = language === "de";
  const labels: Record<SearchGroupKey, string> = {
    actions: de ? "Neu anlegen" : "Create",
    recent: de ? "Zuletzt bearbeitet" : "Recently edited",
    documents: de ? "Belege" : "Documents",
    customers: de ? "Kunden" : "Customers",
    pages: de ? "Seiten" : "Pages",
  };
  const words = queryWords(query);
  if (words.length === 0) {
    const recent = [...index.documents].filter((entry) => entry.recency).sort((a, b) => (b.recency ?? "").localeCompare(a.recency ?? "")).slice(0, RECENT_LIMIT);
    return ([
      { key: "actions", label: labels.actions, entries: index.actions },
      { key: "recent", label: labels.recent, entries: recent },
      { key: "pages", label: labels.pages, entries: index.pages },
    ] satisfies SearchGroup[]).filter((group) => group.entries.length > 0);
  }
  // On equal scores the customer comes before their documents: a name typed in full opens the customer, whose page
  // lists every document of theirs.
  const order: Exclude<SearchGroupKey, "recent">[] = ["actions", "customers", "documents", "pages"];
  return order
    .map((key, position) => ({ key, position, ...rank(index[key], words, GROUP_LIMITS[key]) }))
    .filter((group) => group.entries.length > 0)
    // Best match first; equal scores keep the fixed order.
    .sort((a, b) => b.best - a.best || a.position - b.position)
    .map(({ key, entries }) => ({ key, label: labels[key], entries }));
}

/** First entry of the displayed groups (the one Enter opens). */
export function firstEntry(groups: readonly SearchGroup[]): SearchEntry | undefined {
  return groups.find((group) => group.entries.length > 0)?.entries[0];
}

export type IndexOptions = { language: Language; locale: string; today: string; directory?: ReturnType<typeof createInvoiceDirectory> };

/** The search index over the data and the navigation. */
export function buildSearchIndex(data: Pick<PersistedDataV1, "invoices" | "creditNotes" | "quotes" | "customers" | "recurringInvoices" | "contractorDeclarations"> | null, options: IndexOptions): SearchIndex {
  const { language, locale, today } = options;
  const de = language === "de";
  const day = (iso: string) => (iso ? formatDay(iso, locale) : "");
  const join = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(", ");

  const actions: SearchEntry[] = [
    { id: "action:new-invoice", group: "actions", action: "new-invoice", title: de ? "Neue Rechnung" : "New invoice", fields: [{ text: de ? "Neue Rechnung" : "New invoice", weight: 1 }, { text: de ? "rechnung schreiben erstellen anlegen" : "write create invoice", weight: 0.5 }] },
    { id: "action:new-quote", group: "actions", action: "new-quote", title: de ? "Neues Angebot" : "New quote", fields: [{ text: de ? "Neues Angebot" : "New quote", weight: 1 }, { text: de ? "angebot kostenvoranschlag schreiben erstellen anlegen" : "quote estimate write create", weight: 0.5 }] },
    { id: "action:new-customer", group: "actions", action: "new-customer", title: de ? "Neuer Kunde" : "New customer", fields: [{ text: de ? "Neuer Kunde" : "New customer", weight: 1 }, { text: de ? "kunde kontakt empfänger anlegen erstellen" : "customer contact recipient create", weight: 0.5 }] },
  ];

  const groups = navGroups(language);
  const pages: SearchEntry[] = navPages(groups).map((page) => ({
    id: `page:${page.key}`,
    group: "pages",
    title: page.label,
    sub: page.hint,
    // The area only where it adds something („Belege“ beside „Angebote“, not „Einstellungen“ beside itself).
    meta: page.area !== page.label ? page.area : undefined,
    href: page.href,
    fields: [{ text: page.label, weight: 1 }, { text: page.short ?? "", weight: 0.9 }, { text: page.keywords ?? "", weight: 0.5 }, { text: page.hint, weight: 0.3 }],
  }));
  // Places inside a page that people ask for by name.
  const deep: { key: string; title: string; href: string; area: string; keywords: string }[] = de
    ? [
      { key: "sender", title: "Absender", href: "/settings#absender", area: "Einstellungen", keywords: "betrieb firma name anschrift adresse" },
      { key: "bank", title: "Bankverbindung", href: "/settings#bank", area: "Einstellungen", keywords: "iban bic konto" },
      { key: "logo", title: "Logo", href: "/settings#logo", area: "Einstellungen", keywords: "bild briefkopf" },
      { key: "mail-account", title: "Postfach einrichten", href: "/mail/account", area: "E-Mail", keywords: "konto imap smtp passwort server" },
    ]
    : [
      { key: "sender", title: "Sender", href: "/settings#absender", area: "Settings", keywords: "business name address" },
      { key: "bank", title: "Bank details", href: "/settings#bank", area: "Settings", keywords: "iban bic account" },
      { key: "logo", title: "Logo", href: "/settings#logo", area: "Settings", keywords: "image letterhead" },
      { key: "mail-account", title: "Mailbox account", href: "/mail/account", area: "E-mail", keywords: "imap smtp password server" },
    ];
  for (const place of deep) pages.push({ id: `page:${place.key}`, group: "pages", title: place.title, meta: place.area, href: place.href, fields: [{ text: place.title, weight: 1 }, { text: place.keywords, weight: 0.5 }] });
  // A state asked for by its word opens the invoice list filtered to it, the same lists the start page links to. The
  // first keyword is the everyday word for it and ranks the list above the unfiltered „Rechnungen“.
  const states: { key: string; title: string; keywords: string }[] = de
    ? [
      { key: "overdue", title: "Überfällige Rechnungen", keywords: "überfällig mahnung mahnen zahlungserinnerung säumig" },
      { key: "unpaid", title: "Offene Rechnungen", keywords: "offen unbezahlt ausstehend forderungen" },
      { key: "paid", title: "Bezahlte Rechnungen", keywords: "bezahlt beglichen" },
      { key: "draft", title: "Rechnungsentwürfe", keywords: "entwürfe entwurf nicht gestellt" },
    ]
    : [
      { key: "overdue", title: "Overdue invoices", keywords: "overdue reminder dunning late" },
      { key: "unpaid", title: "Open invoices", keywords: "open unpaid outstanding receivables" },
      { key: "paid", title: "Paid invoices", keywords: "paid settled" },
      { key: "draft", title: "Invoice drafts", keywords: "drafts draft not issued" },
    ];
  for (const state of states) {
    pages.push({ id: `page:invoices-${state.key}`, group: "pages", title: state.title, meta: de ? "Rechnungen" : "Invoices", href: `/invoices?status=${state.key}`, fields: [{ text: state.title, weight: 1 }, { text: state.keywords, weight: 0.6 }] });
  }

  if (!data) return { actions, documents: [], customers: [], pages };

  const noRecipient = de ? "Ohne Empfänger" : "No recipient";
  const money = (value: number, currency: string | undefined) => (value > 0 ? formatMoney(value, currency || "EUR", locale) : "");
  /** E-invoice features as words: the chosen output and a Leitweg-ID or buyer reference with its value. */
  const features = (output: string | undefined, reference: string | undefined) => [
    output === "xrechnung" && "XRechnung",
    output === "zugferd" && "ZUGFeRD",
    reference?.trim() && `Leitweg-ID Käuferreferenz ${reference.trim()}`,
  ].filter(Boolean).join(" ");
  const directory = options.directory ?? createInvoiceDirectory();
  const customerById = new Map(data.customers.map((customer) => [customer.id, customer]));
  const documents: SearchEntry[] = [];
  for (const row of directory.rows(data.invoices, data.creditNotes, locale, language, today)) {
    const invoice = row.invoice;
    const number = invoice.invoiceNumber.trim();
    const total = row.balance.effectiveTotal;
    const open = row.balance.remainingAmount;
    documents.push({
      id: `invoice:${invoice.id}`,
      group: "documents",
      title: invoice.recipient.name || noRecipient,
      sub: join(number ? `${de ? "Rechnung" : "Invoice"} ${number}` : (de ? "Rechnungsentwurf" : "Invoice draft"), money(total, invoice.currency), invoice.projectReference?.trim(), day(invoice.invoiceDate)),
      status: { label: row.status.label, tone: row.status.tone },
      href: `/invoices/${invoice.id}`,
      fields: [
        { text: number, weight: 1 }, { text: invoice.recipient.name, weight: 1 }, { text: invoice.projectReference ?? "", weight: 0.8 }, { text: invoice.recipient.contact, weight: 0.4 },
        // The amount to pay and, when part is paid or credited, what is still open.
        { text: amountSearchText(total), weight: 0.9, kind: "amount" },
        ...(open > 0 && Math.abs(open - total) >= 0.005 ? [{ text: amountSearchText(open), weight: 0.9, kind: "amount" as const }] : []),
        // The output as the mask shows it: chosen, otherwise suggested from the customer (the same rule as there).
        { text: features(invoice.einvoice?.output ?? suggestedFormat(invoice, invoice.customerId ? customerById.get(invoice.customerId) : undefined), invoice.einvoice?.buyerReference), weight: 0.5, kind: "keyword" },
      ],
      recency: invoice.updatedAt || invoice.createdAt,
    });
  }
  for (const quote of data.quotes ?? []) {
    const number = quote.invoiceNumber.trim();
    const status = quoteStatus(quote, today, language);
    const total = computeInvoiceTotals(quote).total;
    documents.push({
      id: `quote:${quote.id}`,
      group: "documents",
      title: quote.recipient.name || noRecipient,
      sub: join(number ? `${de ? "Angebot" : "Quote"} ${number}` : (de ? "Angebotsentwurf" : "Quote draft"), money(total, quote.currency), quote.projectReference?.trim(), day(quote.invoiceDate)),
      status: number ? { label: status.label, tone: status.tone } : { label: de ? "Entwurf" : "Draft", tone: "muted" },
      href: `/quotes/${quote.id}`,
      fields: [
        { text: number, weight: 1 }, { text: quote.recipient.name, weight: 1 }, { text: quote.projectReference ?? "", weight: 0.8 }, { text: quote.recipient.contact, weight: 0.4 },
        { text: amountSearchText(total), weight: 0.9, kind: "amount" },
      ],
      recency: quote.updatedAt || quote.createdAt,
    });
  }
  for (const note of data.creditNotes) {
    const word = note.type === "storno" ? (de ? "Storno" : "Cancellation") : (de ? "Gutschrift" : "Credit note");
    documents.push({
      id: `credit:${note.id}`,
      group: "documents",
      title: note.recipient.name || noRecipient,
      sub: join(`${word} ${note.creditNoteNumber}`.trim(), note.linkedInvoiceNumber && `${de ? "zu" : "for"} ${note.linkedInvoiceNumber}`, day(note.creditNoteDate)),
      href: `/credit-notes/${note.id}`,
      fields: [{ text: note.creditNoteNumber, weight: 1 }, { text: note.recipient.name, weight: 1 }, { text: note.linkedInvoiceNumber, weight: 0.6 }],
      recency: note.updatedAt || note.createdAt,
    });
  }
  for (const recurring of data.recurringInvoices) {
    documents.push({
      id: `recurring:${recurring.id}`,
      group: "documents",
      title: recurring.name || (de ? "Unbenannte Serienrechnung" : "Unnamed recurring invoice"),
      sub: join(de ? "Serienrechnung" : "Recurring invoice", recurring.recipient.name),
      href: `/recurring/${recurring.id}`,
      fields: [{ text: recurring.name, weight: 1 }, { text: recurring.recipient.name, weight: 0.9 }],
    });
  }
  for (const declaration of data.contractorDeclarations ?? []) {
    documents.push({
      id: `declaration:${declaration.id}`,
      group: "documents",
      title: declaration.kommission.trim() || (de ? "Ohne Bauvorhaben" : "No project"),
      sub: join(de ? "Fachunternehmererklärung" : "Contractor declaration", declaration.recipientName, day(declaration.date)),
      href: `/fachunternehmer/${declaration.id}`,
      fields: [{ text: declaration.kommission, weight: 1 }, { text: declaration.recipientName, weight: 0.9 }],
      recency: declaration.updatedAt || declaration.createdAt,
    });
  }

  const customers: SearchEntry[] = data.customers.map((customer) => ({
    id: `customer:${customer.id}`,
    group: "customers",
    title: customer.name || (de ? "Unbenannter Kunde" : "Unnamed customer"),
    sub: join(customer.contact, customer.address.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-1)[0]),
    href: `/customers/${customer.id}`,
    fields: [
      { text: customer.name, weight: 1 }, { text: customer.contact, weight: 0.6 }, { text: customer.email ?? "", weight: 0.5 }, { text: customer.address, weight: 0.3 },
      // A customer with a Leitweg-ID gets XRechnung unless the profile asks for something else (`suggestedFormat`).
      { text: features(customer.preferredOutput ?? (customer.buyerReference?.trim() ? "xrechnung" : undefined), customer.buyerReference), weight: 0.5, kind: "keyword" },
    ],
    recency: customer.updatedAt || customer.createdAt,
  }));

  return { actions, documents, customers, pages };
}
