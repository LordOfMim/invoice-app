import type { PersistedDataV1 } from "@/lib/domain";

/*
 * How many documents (invoices, quotes, recurring invoices) contain a position taken from each product. Deleting a
 * product keeps these positions and only drops their link to the product (`deleteProduct`).
 */
export function productUsage(data: Pick<PersistedDataV1, "invoices" | "quotes" | "recurringInvoices"> | null | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  const documents = [...(data?.invoices ?? []), ...(data?.quotes ?? []), ...(data?.recurringInvoices ?? [])];
  for (const document of documents) {
    const products = new Set<string>();
    for (const item of document.lineItems ?? []) if (item.productId) products.add(item.productId);
    for (const id of products) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export function usageInWords(count: number, de: boolean): string {
  return de ? `${count} ${count === 1 ? "Dokument" : "Dokumenten"}` : `${count} ${count === 1 ? "document" : "documents"}`;
}

/** „85,50 € pro Stunde“, „45,00 € pauschal“; the unit only when there is one. */
export function perUnit(price: string, unit: string | undefined, de: boolean): string {
  const trimmed = unit?.trim();
  if (!trimmed) return price;
  return /^(pausch|flat|lump)/i.test(trimmed) ? `${price} ${trimmed}` : `${price} ${de ? "pro" : "per"} ${trimmed}`;
}

/** The unit line under a price: „pro Stunde“, „pauschal“. */
export function unitLine(unit: string | undefined, de: boolean): string {
  const trimmed = unit?.trim();
  if (!trimmed) return "";
  return /^(pausch|flat|lump)/i.test(trimmed) ? trimmed : `${de ? "pro" : "per"} ${trimmed}`;
}

/** „19 %“, or „keine MwSt.“ when the product has no rate. */
export function taxInWords(rate: number | undefined, de: boolean, none: string): string {
  if (rate === undefined) return none;
  return `${(Math.round(rate * 10000) / 100).toLocaleString(de ? "de-DE" : "en-US")} %`;
}
