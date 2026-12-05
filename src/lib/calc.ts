import type { CreditNote, Invoice, InvoiceLineItem, Payment } from "@/lib/domain";
import { todayLocalISO } from "@/lib/date";
import { roundMoney } from "@/lib/money";

export type InvoiceTotals = {
  subtotal: number;
  taxTotal: number;
  total: number;
};

export type InvoicePaymentStatus = "paid" | "partial" | "overdue" | "unpaid";

export type InvoiceBalance = {
  invoiceTotal: number;
  creditTotal: number;
  effectiveTotal: number;
  ledgerPaidAmount: number;
  paidAmount: number;
  remainingAmount: number;
  status: InvoicePaymentStatus;
  isFullyPaid: boolean;
  isPartiallyPaid: boolean;
  isOverdue: boolean;
  /** Credit notes cover the whole amount this invoice demands (a cancellation or a full credit). */
  isCredited: boolean;
  /** Covered in full and at least one of the credit notes is a cancellation (Storno). */
  isCancelled: boolean;
};

export function computeLineTotal(item: InvoiceLineItem): { net: number; tax: number; gross: number } {
  const net = roundMoney(item.quantity * item.unitPrice);
  const rate = item.taxRate ?? 0;
  const tax = roundMoney(net * rate);
  const gross = roundMoney(net + tax);
  return { net, tax, gross };
}

/**
 * Calculation method of new documents (see `Invoice.calcVersion`). Documents without the field were created before it
 * existed and keep computing their VAT per line, so their amounts and print stay exactly as issued.
 */
export const CURRENT_CALC_VERSION = 2;

/** True when a document computes its VAT per tax rate on the net sum of that rate (EN 16931), false for per line. */
export function taxPerRate(invoice: Pick<Invoice, "calcVersion">): boolean {
  return typeof invoice.calcVersion === "number" && invoice.calcVersion >= 2;
}

/** VAT of one tax rate on its net sum: the same arithmetic the E-Rechnung uses (rate as a percentage, rounded once). */
export function computeTaxForBasis(basis: number, rate: number): number {
  return roundMoney((basis * roundMoney(rate * 100)) / 100);
}

export type TaxGroup = { rate: number; basis: number; amount: number };

/**
 * Net sum and VAT per tax rate, in the order the rates first appear. Per-line documents report the sum of their
 * rounded line taxes per rate (what they have always printed); per-rate documents the VAT on the net sum.
 */
export function computeTaxGroups(invoice: Pick<Invoice, "lineItems" | "calcVersion">): TaxGroup[] {
  const groups = new Map<number, { net: number; lineTax: number }>();
  for (const item of invoice.lineItems) {
    const rate = item.taxRate ?? 0;
    const { net, tax } = computeLineTotal(item);
    const group = groups.get(rate) ?? { net: 0, lineTax: 0 };
    group.net += net;
    group.lineTax += tax;
    groups.set(rate, group);
  }
  const perRate = taxPerRate(invoice);
  return [...groups.entries()].map(([rate, group]) => {
    const basis = roundMoney(group.net);
    return { rate, basis, amount: perRate ? computeTaxForBasis(basis, rate) : roundMoney(group.lineTax) };
  });
}

/** Amount in the last column of a printed position: gross per line (per-line VAT), net per line (VAT per rate). */
export function lineDisplayTotal(item: InvoiceLineItem, invoice: Pick<Invoice, "calcVersion">): number {
  const { net, tax } = computeLineTotal(item);
  // Per-line documents: exactly the expression the templates have always printed.
  return taxPerRate(invoice) ? net : net + tax;
}

export function computeInvoiceTotals(invoice: Invoice): InvoiceTotals {
  if (taxPerRate(invoice)) {
    const subtotal = roundMoney(invoice.lineItems.reduce((sum, item) => sum + computeLineTotal(item).net, 0));
    const taxTotal = roundMoney(computeTaxGroups(invoice).reduce((sum, group) => sum + group.amount, 0));
    return { subtotal, taxTotal, total: roundMoney(subtotal + taxTotal) };
  }
  // Per-line VAT, unchanged since the first release: every document without `calcVersion`.
  const subtotal = roundMoney(
    invoice.lineItems.reduce((sum, item) => sum + computeLineTotal(item).net, 0)
  );
  const taxTotal = roundMoney(
    invoice.lineItems.reduce((sum, item) => sum + computeLineTotal(item).tax, 0)
  );
  const total = roundMoney(subtotal + taxTotal);
  return { subtotal, taxTotal, total };
}

/** Gross amount of the advance invoices a final invoice deducts; other invoice kinds deduct nothing. */
export function computeAdvanceDeductions(invoice: Invoice): { net: number; tax: number; gross: number } {
  if (invoice.invoiceKind !== "final") return { net: 0, tax: 0, gross: 0 };
  const deductions = invoice.advanceDeductions ?? [];
  const net = roundMoney(deductions.reduce((sum, item) => sum + (Number.isFinite(item.net) ? item.net : 0), 0));
  const tax = roundMoney(deductions.reduce((sum, item) => sum + (Number.isFinite(item.tax) ? item.tax : 0), 0));
  return { net, tax, gross: roundMoney(net + tax) };
}

export type InvoicePayable = InvoiceTotals & {
  /** Advance invoices deducted on a final invoice (gross). */
  deducted: number;
  deductedTax: number;
  /** What the recipient still has to pay for this document: total minus deducted advances. */
  payable: number;
  /** VAT contained in the payable amount. */
  payableTax: number;
};

/**
 * The amount this document demands. For every invoice except a final invoice with deductions this equals
 * `computeInvoiceTotals(...).total`, so historical invoices keep their amounts.
 */
export function computeInvoicePayable(invoice: Invoice): InvoicePayable {
  const totals = computeInvoiceTotals(invoice);
  const deductions = computeAdvanceDeductions(invoice);
  return {
    ...totals,
    deducted: deductions.gross,
    deductedTax: deductions.tax,
    payable: roundMoney(totals.total - deductions.gross),
    payableTax: roundMoney(totals.taxTotal - deductions.tax),
  };
}

export function computeCreditTotal(creditNotes: CreditNote[] = []): number {
  return roundMoney(
    creditNotes.reduce((sum, creditNote) => sum + Math.max(0, creditNote.amount || 0), 0)
  );
}

export function computePaymentTotal(payments: Payment[] = []): number {
  return roundMoney(payments.reduce((sum, payment) => sum + (payment.amount || 0), 0));
}

/**
 * An invoice without a number is a draft: it has not been issued, so it is no receivable, cannot be overdue and is
 * not marked as paid from a list. A recorded payment or the "paid" mark makes it count as issued, so older data that
 * was paid without a number keeps its history.
 */
export function isDraftInvoice(invoice: Pick<Invoice, "invoiceNumber" | "payments" | "paid">): boolean {
  return !(invoice.invoiceNumber ?? "").trim() && !invoice.paid && !(invoice.payments ?? []).length;
}

export function computeInvoiceBalance(
  invoice: Invoice,
  creditNotes: CreditNote[] = [],
  today: string = todayLocalISO()
): InvoiceBalance {
  const invoiceTotal = computeInvoicePayable(invoice).payable;
  const creditTotal = computeCreditTotal(creditNotes);
  const effectiveTotal = roundMoney(Math.max(0, invoiceTotal - creditTotal));
  const ledgerPaidAmount = computePaymentTotal(invoice.payments ?? []);
  const paidAmount = roundMoney(
    invoice.paid && ledgerPaidAmount === 0 ? effectiveTotal : ledgerPaidAmount
  );
  const remainingAmount = roundMoney(Math.max(0, effectiveTotal - paidAmount));
  const isFullyPaid = remainingAmount <= 0;
  const isPartiallyPaid = !isFullyPaid && paidAmount > 0;
  const isOverdue = !isFullyPaid && invoice.dueDate < today;
  const isCredited = creditTotal > 0 && creditTotal >= invoiceTotal;
  const isCancelled = isCredited && creditNotes.some((creditNote) => creditNote.type === "storno");
  const status: InvoicePaymentStatus = isFullyPaid
    ? "paid"
    : isPartiallyPaid
      ? "partial"
      : isOverdue
        ? "overdue"
        : "unpaid";

  return {
    invoiceTotal,
    creditTotal,
    effectiveTotal,
    ledgerPaidAmount,
    paidAmount,
    remainingAmount,
    status,
    isFullyPaid,
    isPartiallyPaid,
    isOverdue,
    isCredited,
    isCancelled,
  };
}

/**
 * Credited in full while nothing was received: nothing was paid, so the invoice is not "paid" but cancelled or
 * credited. With a payment (or the manual "paid" mark) it stays paid; the refund is a separate matter.
 */
export function isCreditedWithoutPayment(invoice: Pick<Invoice, "paid">, balance: Pick<InvoiceBalance, "isCredited" | "ledgerPaidAmount">): boolean {
  return balance.isCredited && balance.ledgerPaidAmount === 0 && !invoice.paid;
}

/**
 * Money that went back to the customer for this invoice: what was received beyond the amount left after the credit
 * notes, `max(0, paid − max(0, invoice − credits))`. A credit note on an unpaid invoice refunds nothing.
 */
export function computeRefundedAmount(invoiceTotal: number, creditTotal: number, paidAmount: number): number {
  return roundMoney(Math.max(0, paidAmount - Math.max(0, invoiceTotal - creditTotal)));
}

export function convertInvoiceAmountToCurrency(
  amount: number,
  invoice: Invoice,
  targetCurrency: string
): number {
  const invoiceCurrency = invoice.currency || targetCurrency;
  if (invoiceCurrency === targetCurrency) return roundMoney(amount);
  const exchangeRate = invoice.exchangeRate;
  if (!exchangeRate || exchangeRate <= 0) return roundMoney(amount);
  return roundMoney(amount * exchangeRate);
}

export function parseTaxPercentInput(input: string): number | undefined {
  const value = input.trim();
  if (value === "") return undefined;
  const normalized = value.replace(",", ".");
  const n = Number(normalized);
  return Number.isFinite(n) ? n / 100 : undefined;
}

export function formatTaxPercent(rate?: number): string {
  if (rate === undefined) return "";
  return String(roundMoney(rate * 100));
}
