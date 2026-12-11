import { takeOverCustomer } from "@/lib/recipient";
import type { Customer } from "@/lib/domain";
import { createInvoice, createQuote, loadData, upsertInvoice } from "@/lib/storage/store";
import type { StorageAdapter } from "@/lib/storage/types";

/*
 * „Rechnung schreiben“ / „Angebot schreiben“ from a customer: a new document exactly as the header's „Neue Rechnung“
 * (or „Neues Angebot“) creates it, with this customer taken over as in the editor's customer picker (`takeOverCustomer`).
 */

/** Creates the document, stores it with the customer filled in and returns its address. */
export function createDocumentForCustomer(adapter: StorageAdapter, customer: Customer, kind: "invoice" | "quote"): string {
  const created = kind === "quote" ? createQuote(adapter) : createInvoice(adapter);
  const data = loadData(adapter);
  const filled = takeOverCustomer(created, customer, { draft: true, settings: data.settings, defaultTaxRate: data.settings.defaultTaxRate, products: data.products }).document;
  upsertInvoice(adapter, filled, kind === "quote" ? "quotes" : "invoices");
  return kind === "quote" ? `/quotes/${filled.id}` : `/invoices/${filled.id}`;
}
