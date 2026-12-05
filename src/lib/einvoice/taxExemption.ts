/**
 * Why an invoice line carries 0 % VAT: per E-Rechnung tax category (BT-118) the suggested sentence for BT-120, the
 * exemption reason code (BT-121, VATEX code list) and what EN 16931 additionally requires for that category.
 * The invoice stores the chosen category in `einvoice.taxCategory` and the (editable) sentence in
 * `einvoice.taxExemptionReason`; nothing here is written into an invoice.
 */
export type TaxCategory = "S" | "Z" | "E" | "AE" | "K" | "G" | "O";

export type TaxExemption = {
  /** Suggested sentence for the invoice and BT-120; empty means no sentence (plain 0 % rate). */
  text: string;
  /** VATEX exemption reason code (BT-121); empty when the standard has no single code for the category. */
  code: string;
  /** The recipient's VAT ID is mandatory (BR-AE-02, BR-IC-02). */
  buyerNeedsVatId: boolean;
  /** The seller's own VAT ID is mandatory, a tax number alone is not enough (BR-IC-02, BR-G-02). */
  sellerNeedsVatId: boolean;
};

export const TAX_EXEMPTIONS: Readonly<Record<Exclude<TaxCategory, "S">, TaxExemption>> = {
  AE: { text: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG).", code: "VATEX-EU-AE", buyerNeedsVatId: true, sellerNeedsVatId: false },
  Z: { text: "", code: "", buyerNeedsVatId: false, sellerNeedsVatId: false },
  E: { text: "Steuerfreie Leistung nach § 4 UStG.", code: "", buyerNeedsVatId: false, sellerNeedsVatId: false },
  K: { text: "Steuerfreie innergemeinschaftliche Lieferung.", code: "VATEX-EU-IC", buyerNeedsVatId: true, sellerNeedsVatId: true },
  G: { text: "Steuerfreie Ausfuhrlieferung.", code: "VATEX-EU-G", buyerNeedsVatId: false, sellerNeedsVatId: true },
  O: { text: "Nicht im Inland steuerbare Leistung.", code: "VATEX-EU-O", buyerNeedsVatId: false, sellerNeedsVatId: false },
};

/** The rules for a 0 % category, or undefined for the standard rate, an unknown value or no category. */
export function taxExemptionFor(category: string | undefined | null): TaxExemption | undefined {
  return category && category !== "S" && Object.prototype.hasOwnProperty.call(TAX_EXEMPTIONS, category) ? TAX_EXEMPTIONS[category as Exclude<TaxCategory, "S">] : undefined;
}

/** Suggested sentence for the exemption reason field (a placeholder in the form; never stored by itself). */
export function suggestedExemptionReason(category: string | undefined | null): string {
  return taxExemptionFor(category)?.text ?? "";
}
