import { shiftDueDate } from "@/lib/date";
import type { Invoice } from "@/lib/domain";

export type DocumentDates = Pick<Invoice, "invoiceDate" | "dueDate">;

/** An edit of the document date in progress: the dates it started from and the dates it wrote last. */
export type DateEdit = { base: DocumentDates; produced: DocumentDates };

/**
 * A new document date: the due date (for quotes „Gültig bis“) keeps the distance it had in `base`, so the payment term
 * stays as it was and a draft dated later is not overdue at once (audit item 5a).
 */
export function withDocumentDate(base: DocumentDates, invoiceDate: string): DocumentDates {
  return { invoiceDate, dueDate: shiftDueDate(base.invoiceDate, invoiceDate, base.dueDate) };
}

/**
 * One change of the document date field. The distance is measured from where the edit began, not from the previous
 * change: a typed year passes through 0002, 0020 and 0202 before 2027. Those are no calendar dates, so measured from
 * the previous step the term would be lost and the due date stay a year behind. The edit continues while the dates are
 * still the ones it wrote; any other change of them (the due date typed by hand, „Rechnung stellen“) starts a new
 * edit. No focus events needed.
 */
export function editDocumentDate(current: DocumentDates, edit: DateEdit | null, invoiceDate: string): { dates: DocumentDates; edit: DateEdit } {
  const continues = !!edit && edit.produced.invoiceDate === current.invoiceDate && edit.produced.dueDate === current.dueDate;
  const base = continues ? edit.base : { invoiceDate: current.invoiceDate, dueDate: current.dueDate };
  const dates = withDocumentDate(base, invoiceDate);
  return { dates, edit: { base, produced: dates } };
}
