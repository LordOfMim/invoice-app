"use client";

import { Choice, Field } from "@/components/ui/Field";
import { FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import type { Customer } from "@/lib/domain";
import { postalAddressLine, splitPostalAddress } from "@/lib/einvoice";
import { OUTPUT_LABEL } from "@/lib/einvoice/readiness";

/*
 * „Rechnungsempfang“: how this customer receives invoices, kept once in the profile and taken over into every new
 * invoice (see `src/lib/recipient.ts`). A purchase order number belongs to one purchase and is entered per invoice.
 * Every value is optional; an empty one leaves the decision to the invoice (output suggestion, settings' payment term,
 * the e-mail of the contact lines, the country read from the address).
 */

// The countries a German small business mostly invoices to; a country outside the list stays as it is.
const COUNTRIES = ["DE", "AT", "CH", "NL", "BE", "LU", "FR", "DK", "PL", "CZ", "IT", "ES", "PT", "SE", "FI", "IE", "GR", "HU", "SK", "SI", "HR", "RO", "BG", "EE", "LV", "LT", "MT", "CY", "LI", "NO", "GB", "US"];

let regionNames: Intl.DisplayNames | undefined;
function countryName(code: string): string {
  try {
    regionNames ??= new Intl.DisplayNames(["de"], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Address schemes (EN 16931 code list EAS) a German recipient names for e-invoices. */
const SCHEMES: { code: string; label: string }[] = [
  { code: "EM", label: "E-Mail" },
  { code: "0204", label: "Leitweg-ID (0204)" },
  { code: "9930", label: "USt-IdNr. (9930)" },
  { code: "0088", label: "GLN (0088)" },
];

export function InvoiceReceipt({ customer, save, defaultTermDays }: { customer: Customer; save: (next: Customer) => void; defaultTermDays?: number }) {
  const parts = splitPostalAddress(customer.address);
  const country = customer.countryCode?.trim().toUpperCase() || "";
  const shownAddress = postalAddressLine({ ...parts, ...(country ? { countryCode: country } : {}) });
  const scheme = customer.einvoiceAddressScheme?.trim() || "EM";
  const knownScheme = SCHEMES.some((entry) => entry.code === scheme);
  const term = typeof defaultTermDays === "number" && defaultTermDays > 0 ? `${defaultTermDays} Tage` : "sofort fällig";
  const set = (patch: Partial<Customer>) => save({ ...customer, ...patch });
  return (
    <FormSection
      title="Rechnungsempfang"
      description="Wie dieser Kunde Rechnungen bekommt. Neue Rechnungen übernehmen es; offene Entwürfe bieten einen Abgleich an. Eine Bestellnummer tragen Sie je Rechnung ein."
    >
      <Field label="Bevorzugte Ausgabe" hint={customer.preferredOutput ? "Neue Rechnungen schlagen diese Ausgabe vor." : "Helferlein schlägt die Ausgabe nach den Angaben vor (XRechnung bei Leitweg-ID)."}>
        <Select value={customer.preferredOutput ?? ""} onChange={(event) => set({ preferredOutput: (event.target.value || undefined) as Customer["preferredOutput"] })}>
          <option value="">Vorschlag von Helferlein</option>
          <option value="zugferd">{OUTPUT_LABEL.zugferd}</option>
          <option value="xrechnung">{OUTPUT_LABEL.xrechnung}</option>
          <option value="pdf">{OUTPUT_LABEL.pdf}</option>
        </Select>
      </Field>
      <Field label="Zahlungsziel in Tagen" hint={customer.paymentTermDays === undefined ? `Leer: wie in den Einstellungen (${term}).` : customer.paymentTermDays === 0 ? "Sofort fällig." : undefined}>
        <Input
          type="number" inputMode="numeric" min={0} max={365} step={1}
          value={customer.paymentTermDays ?? ""}
          placeholder={typeof defaultTermDays === "number" ? String(defaultTermDays) : undefined}
          onChange={(event) => {
            const value = event.target.value.trim();
            const days = Number(value);
            set({ paymentTermDays: value === "" || !Number.isFinite(days) ? undefined : Math.min(Math.max(Math.round(days), 0), 365) });
          }}
        />
      </Field>
      <Field label="E-Rechnung an" hint={customer.einvoiceAddress?.trim() ? "Ziel der E-Rechnung (BT-49). Die E-Mail oben bleibt der Kontakt." : "Leer: die E-Mail-Adresse oben."}>
        <Input value={customer.einvoiceAddress ?? ""} placeholder={scheme === "EM" ? "rechnungseingang@beispiel.de" : undefined} onChange={(event) => set({ einvoiceAddress: event.target.value || undefined, einvoiceAddressScheme: event.target.value ? customer.einvoiceAddressScheme : undefined })} />
      </Field>
      <Field label="Art der Adresse">
        <Select value={scheme} disabled={!customer.einvoiceAddress?.trim()} onChange={(event) => set({ einvoiceAddressScheme: event.target.value === "EM" ? undefined : event.target.value })}>
          {SCHEMES.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}
          {!knownScheme && <option value={scheme}>Schema {scheme}</option>}
        </Select>
      </Field>
      <Field label="Leitweg-ID / Käuferreferenz" hint="Behörden: die Leitweg-ID. Andere Kunden: eine Referenz, die auf jeder Rechnung stehen soll (BT-10).">
        <Input value={customer.buyerReference || ""} onChange={(event) => set({ buyerReference: event.target.value || undefined })} placeholder="z. B. 991-01234-56" />
      </Field>
      <Field label="Land" hint={shownAddress ? `In der E-Rechnung: ${shownAddress}` : "Aus der Anschrift nicht erkannt."}>
        <Select value={country} onChange={(event) => set({ countryCode: event.target.value || undefined })}>
          <option value="">{parts.countryCode ? `Aus der Anschrift: ${countryName(parts.countryCode)}` : "Aus der Anschrift (nicht erkannt)"}</option>
          {COUNTRIES.map((code) => <option key={code} value={code}>{countryName(code)}</option>)}
          {country && !COUNTRIES.includes(country) && <option value={country}>{countryName(country)}</option>}
        </Select>
      </Field>
      <div className="@md:col-span-2">
        <Choice
          label="Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)"
          hint="Für Bauunternehmen, denen Sie Bauleistungen ohne Umsatzsteuer berechnen. Rechnungen und Angebote an diesen Kunden starten ohne Umsatzsteuer und mit dem Pflichthinweis."
          checked={customer.reverseCharge === true}
          onChange={(event) => set({ reverseCharge: event.target.checked || undefined })}
        />
      </div>
    </FormSection>
  );
}
