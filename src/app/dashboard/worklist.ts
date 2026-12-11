import { computeInvoiceTotals } from "@/lib/calc";
import { addDays, isDateOnly } from "@/lib/date";
import { checkAdvanceDeductions, isUntouchedDraft } from "@/lib/documents";
import type { Customer, Invoice, Language, PersistedDataV1, RecurringInvoice } from "@/lib/domain";
import { readinessFor, suggestedFormat, type OutputChoice } from "@/lib/einvoice/readiness";
import { createInvoiceDirectory, type InvoiceDirectoryRow } from "@/lib/invoiceDirectory";
import type { Tone } from "@/components/ui/Status";

/*
 * „Was ist als Nächstes dran?“ — the one list behind the start page and the count beside „Start“ in the sidebar
 * (docs/design-reference.md, „Seitenmuster“). A thing has the same rule everywhere; new sources come in here, never in
 * a page. Pure: reads the persisted data and today's date, writes nothing.
 *
 * - drafts: invoices without a number and quotes without a number that are still open (being written). The invoice
 *   marked as the default for new invoices is a template, not unfinished work, and stays out.
 * - steps: overdue invoices (next reminder), final invoices whose deducted advance changed, accepted quotes without an
 *   invoice, recurring invoices that are due, then what waits on the customer (due within 7 days) and recurring
 *   invoices coming up (their reminder days have begun).
 * - openQuotes: quotes the customer can still accept (numbered, open, not expired) — starting points for an invoice.
 * - waiting: what waits for the user's action (drafts, overdue, changed deductions, accepted quotes, due recurring);
 *   due-soon and upcoming rows wait on someone else and are shown but not counted.
 */

export const DUE_SOON_DAYS = 7;

export type DraftEntry = {
  kind: "invoice" | "quote";
  document: Invoice;
  /** Gross amount as the document stands (invoice: after credits; quote: its total). */
  amount: number;
  currency: string;
  /** Last change (ISO timestamp), newest first. */
  editedAt: string;
};

export type Worklist = {
  drafts: DraftEntry[];
  overdue: InvoiceDirectoryRow[];
  deductions: Invoice[];
  acceptedQuotes: Invoice[];
  recurringDue: RecurringInvoice[];
  dueSoon: InvoiceDirectoryRow[];
  recurringUpcoming: RecurringInvoice[];
  openQuotes: Invoice[];
  waiting: number;
};

export type WorklistOptions = {
  today: string;
  locale: string;
  language: Language;
  /** Reuse a directory between calls: rows are cached per invoice object. */
  directory?: ReturnType<typeof createInvoiceDirectory>;
};

const editedAt = (document: Pick<Invoice, "updatedAt" | "createdAt">) => document.updatedAt || document.createdAt || "";
const newestFirst = (a: string, b: string) => b.localeCompare(a);

/** A quote that is still being written: no number yet, open, not turned into an invoice. */
export function isQuoteDraft(quote: Invoice): boolean {
  return !quote.invoiceNumber.trim() && !quote.convertedInvoiceId && (quote.quoteStatus ?? "open") === "open";
}

export function buildWorklist(data: Pick<PersistedDataV1, "invoices" | "creditNotes" | "quotes" | "recurringInvoices" | "settings">, options: WorklistOptions): Worklist {
  const { today, locale, language } = options;
  const directory = options.directory ?? createInvoiceDirectory();
  const rows = directory.rows(data.invoices, data.creditNotes, locale, language, today);
  const quotes = data.quotes ?? [];
  const fallbackCurrency = data.settings.currency || "EUR";
  const defaultInvoiceId = data.settings.defaultInvoiceId;

  const invoiceDrafts: DraftEntry[] = rows
    // A draft nobody has typed into (an accidental „Neue Rechnung“) is no work; it stays in the invoice list.
    .filter((row) => row.status.key === "draft" && row.invoice.id !== defaultInvoiceId && !isUntouchedDraft(row.invoice))
    .map((row) => ({ kind: "invoice", document: row.invoice, amount: row.balance.effectiveTotal, currency: row.invoice.currency || fallbackCurrency, editedAt: editedAt(row.invoice) }));
  const quoteDrafts: DraftEntry[] = quotes
    .filter((quote) => isQuoteDraft(quote) && !isUntouchedDraft(quote))
    .map((quote) => ({ kind: "quote", document: quote, amount: computeInvoiceTotals(quote).total, currency: quote.currency || fallbackCurrency, editedAt: editedAt(quote) }));
  const drafts = [...invoiceDrafts, ...quoteDrafts].sort((a, b) => newestFirst(a.editedAt, b.editedAt));

  // Same rule as the invoice list's „Überfällig“ (`/invoices?status=overdue`), oldest due date first.
  const issued = rows.filter((row) => row.status.key !== "draft" && row.status.key !== "cancelled");
  const overdue = issued.filter((row) => row.balance.isOverdue).sort((a, b) => a.invoice.dueDate.localeCompare(b.invoice.dueDate));
  const dueLimit = isDateOnly(today) ? addDays(today, DUE_SOON_DAYS) : today;
  const dueSoon = issued
    .filter(({ invoice, balance }) => !balance.isFullyPaid && !balance.isOverdue && invoice.dueDate >= today && invoice.dueDate <= dueLimit)
    .sort((a, b) => a.invoice.dueDate.localeCompare(b.invoice.dueDate));

  const deductions = data.invoices.filter((invoice) => checkAdvanceDeductions(invoice, data.invoices, data.creditNotes).length > 0);

  const acceptedQuotes = quotes
    .filter((quote) => quote.quoteStatus === "accepted" && !quote.convertedInvoiceId)
    .sort((a, b) => newestFirst(editedAt(a), editedAt(b)));
  const openQuotes = quotes
    .filter((quote) => quote.invoiceNumber.trim() && !quote.convertedInvoiceId && (quote.quoteStatus ?? "open") === "open" && !(quote.dueDate && quote.dueDate < today))
    .sort((a, b) => newestFirst(a.invoiceDate || "", b.invoiceDate || "") || newestFirst(a.createdAt, b.createdAt));

  // Same rules as getDueRecurringInvoices / getUpcomingReminders in the store.
  const recurringDue = data.recurringInvoices
    .filter((ri) => ri.active && isDateOnly(ri.nextRunDate) && ri.nextRunDate <= today)
    .sort((a, b) => a.nextRunDate.localeCompare(b.nextRunDate));
  const recurringUpcoming = data.recurringInvoices
    .filter((ri) => ri.active && isDateOnly(ri.nextRunDate) && ri.nextRunDate > today && isDateOnly(today) && addDays(ri.nextRunDate, -Math.max(0, ri.reminderDays || 0)) <= today)
    .sort((a, b) => a.nextRunDate.localeCompare(b.nextRunDate));

  return {
    drafts,
    overdue,
    deductions,
    acceptedQuotes,
    recurringDue,
    dueSoon,
    recurringUpcoming,
    openQuotes,
    waiting: drafts.length + overdue.length + deductions.length + acceptedQuotes.length + recurringDue.length,
  };
}

/**
 * Readiness word of a draft on the start page, from the same check as the status in the input mask
 * (`src/lib/einvoice/readiness.ts`): the output chosen for the invoice, otherwise the one suggested from its data;
 * quotes need the basic details only. „Bereit“ (success) or „2 Angaben offen“ (attention). Pure.
 */
export function draftReadiness(entry: DraftEntry, customers: readonly Customer[] = [], language: Language = "de"): { label: string; tone: Tone } {
  const { document, kind } = entry;
  const customer = document.customerId ? customers.find((item) => item.id === document.customerId) : undefined;
  const format: OutputChoice = kind === "quote" ? "pdf" : document.einvoice?.output ?? suggestedFormat(document, customer);
  const open = readinessFor(document, format, [], kind).open.length;
  if (!open) return { label: language === "en" ? "Ready" : "Bereit", tone: "success" };
  const label = language === "en" ? `${open} ${open === 1 ? "detail" : "details"} missing` : `${open} ${open === 1 ? "Angabe" : "Angaben"} offen`;
  return { label, tone: "attention" };
}
