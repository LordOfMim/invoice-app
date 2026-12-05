import type { EInvoiceParty, Invoice } from "../domain";
import { effectiveParty } from "./derived";
import { prepareEInvoice, type EInvoiceError, type EInvoiceFormat } from "./index";

/*
 * The error list of the E-Rechnung tab after a check: instead of clearing it on every keystroke, the pre-check runs
 * again on the current invoice, and the findings of the pinned validator stay until the value of their field
 * changes. Fixing the first of five errors therefore leaves the other four in place, and fixing a field that only
 * the validator objected to removes its finding at once. Nothing here writes to the invoice.
 */

/** What the last check left behind: its format, the validator's findings and the field values they refer to. */
export type EInvoiceCheck = {
  format: EInvoiceFormat;
  validatorErrors: EInvoiceError[];
  /** Field key → value at the time of the check (see `fieldFingerprint`). */
  fingerprints: Record<string, string>;
};

const stable = (value: unknown) => JSON.stringify(value ?? null);

/**
 * A comparable value for an error's field. Party fields use the effective value (entered or derived from the address
 * and contact lines), so editing the invoice's own address also counts as a change. Findings without a field of their
 * own (general validator messages) depend on everything the E-Rechnung is made of.
 */
export function fieldFingerprint(invoice: Invoice, field: string): string {
  const [head, second, third] = field.split(".");
  if (field === "seller") return stable(invoice.sender?.name);
  if (field === "buyer") return stable(invoice.recipient?.name);
  if (field === "invoiceNumber" || field === "invoiceDate" || field === "dueDate" || field === "currency") return stable(invoice[field]);
  if (head === "lineItems") return stable(invoice.lineItems);
  if (head === "advanceDeductions") return stable([invoice.invoiceKind, invoice.advanceDeductions]);
  if (head === "einvoice" && (second === "seller" || second === "buyer") && third) {
    return stable(effectiveParty(invoice, second).party[third as keyof EInvoiceParty]);
  }
  if (head === "einvoice" && second) {
    let value: unknown = invoice.einvoice;
    for (const key of field.split(".").slice(1)) value = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
    // The tax category and its reason are judged together with the rates of the lines.
    return second === "taxCategory" || second === "taxExemptionReason" ? stable([value, invoice.lineItems.map((item) => item.taxRate ?? 0)]) : stable(value);
  }
  return stable([invoice.sender, invoice.recipient, invoice.einvoice, invoice.lineItems, invoice.invoiceNumber, invoice.invoiceDate, invoice.dueDate, invoice.currency, invoice.notesText, invoice.invoiceKind, invoice.advanceDeductions]);
}

/** Remembers a check: call it with the validator's findings (empty when the pre-check already stopped the export). */
export function recordEInvoiceCheck(invoice: Invoice, format: EInvoiceFormat, validatorErrors: EInvoiceError[] = []): EInvoiceCheck {
  const fingerprints: Record<string, string> = {};
  for (const error of validatorErrors) fingerprints[error.field] ??= fieldFingerprint(invoice, error.field);
  return { format, validatorErrors: [...validatorErrors], fingerprints };
}

/**
 * The errors to show for the current invoice: the pre-check of the checked format, then each validator finding whose
 * field still has the value it had at the check. No check yet → no list (the tab shows errors only after a check).
 */
export function liveEInvoiceErrors(invoice: Invoice, check: EInvoiceCheck | undefined): EInvoiceError[] {
  if (!check) return [];
  const errors = [...prepareEInvoice(invoice, check.format).errors];
  for (const error of check.validatorErrors) {
    if (check.fingerprints[error.field] !== fieldFingerprint(invoice, error.field)) continue;
    if (!errors.some((known) => known.field === error.field && known.message === error.message)) errors.push(error);
  }
  return errors;
}
