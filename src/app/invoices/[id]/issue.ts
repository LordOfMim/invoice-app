import { addDays, daysBetweenDateOnly, isDateOnly } from "@/lib/date";
import type { Invoice } from "@/lib/domain";
import { suggestNextNumber, type NumberedDocument } from "@/lib/invoiceNumber";

/** What „Rechnung stellen“ will write, shown in the confirmation before anything changes. */
export type IssuePlan = {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  /** Days the invoice date moves forward (0: it stays). The due date moves by the same days. */
  movedDays: number;
};

/**
 * Issuing a draft: it gets the next number of the series (as „Nächste Nummer übernehmen“ suggests it). A draft
 * started on an earlier day is issued today, and its due date keeps the same distance, so a freshly issued invoice
 * is never overdue at once. A date in the future (chosen on purpose) stays. Amounts are never touched.
 */
export function planIssue(invoice: Pick<Invoice, "id" | "invoiceDate" | "dueDate">, documents: readonly NumberedDocument[], today: string): IssuePlan {
  const invoiceNumber = suggestNextNumber(documents.filter((document) => document.id !== invoice.id), today);
  const movedDays = isDateOnly(invoice.invoiceDate) && isDateOnly(today) && invoice.invoiceDate < today
    ? daysBetweenDateOnly(invoice.invoiceDate, today)
    : 0;
  return {
    invoiceNumber,
    invoiceDate: movedDays ? today : invoice.invoiceDate,
    dueDate: movedDays && isDateOnly(invoice.dueDate) ? addDays(invoice.dueDate, movedDays) : invoice.dueDate,
    movedDays,
  };
}

/**
 * Applies a confirmed plan. The output the invoice is issued in (ordinary PDF, ZUGFeRD, XRechnung) is kept with it
 * (an optional, additive field), so reopening it later never decides anew from changed customer data. An invoice
 * that got a number in the meantime stays as it is.
 */
export function applyIssue(invoice: Invoice, plan: IssuePlan, output?: NonNullable<Invoice["einvoice"]>["output"]): Invoice {
  if (invoice.invoiceNumber.trim()) return invoice;
  const issued = { ...invoice, invoiceNumber: plan.invoiceNumber, invoiceDate: plan.invoiceDate, dueDate: plan.dueDate };
  return output && invoice.einvoice?.output !== output ? { ...issued, einvoice: { ...(invoice.einvoice ?? {}), output } } : issued;
}
