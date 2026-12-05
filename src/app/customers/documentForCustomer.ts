import { switchReverseCharge } from "@/lib/documents";
import type { Customer, Invoice } from "@/lib/domain";
import { createInvoice, createQuote, loadData, upsertInvoice } from "@/lib/storage/store";
import type { StorageAdapter } from "@/lib/storage/types";

/*
 * „Rechnung schreiben“ / „Angebot schreiben“ from a customer: a new document exactly as the header's „Neue Rechnung“
 * (or „Neues Angebot“) creates it, with this customer chosen as in the editor's customer picker
 * (`handleSelectCustomer` in src/app/invoices/[id]/InvoiceEditorClient.tsx): recipient, the customer's E-Rechnung
 * details (VAT ID, e-mail, Leitweg-ID) and § 13b for customers marked for it. Keep both in step; the shared rule
 * belongs in src/lib once the editor and this page can move together.
 */

function withCustomer(document: Invoice, customer: Customer, defaultTaxRate: number | undefined, products: Parameters<typeof switchReverseCharge>[3]): Invoice {
  const taxId = customer.taxId?.replace(/\s+/g, "").toUpperCase() ?? "";
  const customerVatId = /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(taxId) ? taxId : undefined;
  const buyer = { vatId: customerVatId, email: customer.email?.trim() || undefined };
  const hasBuyer = !!(buyer.vatId || buyer.email);
  const buyerReference = customer.buyerReference?.trim() || undefined;
  const next: Invoice = {
    ...document,
    customerId: customer.id,
    einvoice: document.einvoice || hasBuyer || buyerReference
      ? { ...(document.einvoice ?? {}), buyer: hasBuyer ? buyer : undefined, buyerReference }
      : undefined,
    recipient: { salutation: customer.salutation, name: customer.name, address: customer.address, contact: customer.contact },
  };
  return customer.reverseCharge && !document.reverseCharge ? switchReverseCharge(next, true, defaultTaxRate, products) : next;
}

/** Creates the document, stores it with the customer filled in and returns its address. */
export function createDocumentForCustomer(adapter: StorageAdapter, customer: Customer, kind: "invoice" | "quote"): string {
  const created = kind === "quote" ? createQuote(adapter) : createInvoice(adapter);
  const data = loadData(adapter);
  const filled = withCustomer(created, customer, data.settings.defaultTaxRate, data.products);
  upsertInvoice(adapter, filled, kind === "quote" ? "quotes" : "invoices");
  return kind === "quote" ? `/quotes/${filled.id}` : `/invoices/${filled.id}`;
}
