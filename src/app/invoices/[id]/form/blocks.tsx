"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { StatusPill } from "@/components/ui/Status";
import { Textarea } from "@/components/ui/Textarea";
import { cn } from "@/components/platform/lib/cn";
import type { EInvoiceDetails, EInvoiceParty } from "@/lib/domain";
import { updateSettings } from "@/lib/storage/store";
import { buyerEmailSource, derivedPaymentTerms, effectiveParty, paymentTermsConflict, suggestedExemptionReason, unitCodeFor, withContact } from "@/lib/einvoice";
import { AREA_LABEL, OUTPUT_LABEL, type OpenItem, type OutputChoice } from "@/lib/einvoice/readiness";
import { DocumentDetails } from "../DocumentDetails";
import { LineItemsEditor } from "../LineItems";
import { fieldId, JUMP_MARGIN } from "../fields";
import { useInvoiceForm } from "./state";

/*
 * The areas of the invoice input mask, each with every field it needs for the printed invoice AND the e-invoice, so
 * nothing is entered twice and nothing lives in a separate e-invoice area. Fields that only matter in a certain case
 * (Leitweg-ID, the recipient's VAT ID, the reason for 0 % tax, a unit the e-invoice cannot read) appear in that case.
 * The layouts around them decide how the areas are arranged.
 */

const LINK = "rounded-sm text-left align-top font-medium text-link underline-offset-3 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50";
const QUIET = "font-sans text-base tracking-snug text-ink-muted";

/** Same value as the company profile (settings) → say where it came from instead of asking again. */
function fromProfile(value: string | undefined, profile: string | undefined) {
  return !!value?.trim() && value.trim() === profile?.trim();
}

function useEInvoiceChange() {
  const { save } = useInvoiceForm();
  return {
    set: (key: keyof EInvoiceDetails, value: string | undefined) => save((prev) => ({ ...prev, einvoice: { ...(prev.einvoice ?? {}), [key]: value || undefined } })),
    setParty: (side: "seller" | "buyer", key: keyof EInvoiceParty, value: string) => save((prev) => ({
      ...prev,
      einvoice: { ...(prev.einvoice ?? {}), [side]: { ...(prev.einvoice?.[side] ?? {}), [key]: value || undefined } },
    })),
  };
}

/** Who receives the invoice: the customer is taken over from the list; the e-invoice reads address and e-mail from here. */
export function RecipientArea({ headingLevel = 2, title }: { headingLevel?: 2 | 3; title?: string }) {
  const { invoice, customers, customer, selectCustomer, save, errorAt, format, kind } = useInvoiceForm();
  const [ownEmail, setOwnEmail] = useState(false);
  const { set, setParty } = useEInvoiceChange();
  const buyer = effectiveParty(invoice, "buyer");
  const explicitBuyer = invoice.einvoice?.buyer ?? {};
  const taxCategory = invoice.einvoice?.taxCategory;
  const showReference = kind === "invoice" && (format === "xrechnung" || !!invoice.einvoice?.buyerReference?.trim() || !!customer?.buyerReference?.trim() || !!errorAt("einvoice.buyerReference"));
  const showBuyerVat = kind === "invoice" && (invoice.reverseCharge === true || taxCategory === "AE" || taxCategory === "K" || !!explicitBuyer.vatId?.trim() || !!errorAt("einvoice.buyer.vatId"));
  // The e-mail the e-invoice goes to is mostly known already (contact lines or customer profile, also when an older
  // invoice keeps a copy of it): then it is one line with a way to change it, not a second field with the same address.
  const emailSource = buyerEmailSource(invoice, customer?.email);
  const knownEmail = emailSource.email ?? "";
  const emailRelevant = kind === "invoice" && (format === "xrechnung" || !!explicitBuyer.email?.trim() || !!errorAt("einvoice.buyer.email"));
  const showEmail = emailRelevant && (ownEmail || !!errorAt("einvoice.buyer.email") || emailSource.source === "none" || emailSource.source === "own");
  const emailLine = emailRelevant && !showEmail && !!knownEmail;
  const read = [buyer.party.street, [buyer.party.postalCode, buyer.party.city].filter(Boolean).join(" "), buyer.party.countryCode].filter(Boolean).join(", ");
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className="@container flex min-w-0 flex-col gap-4">
      <Heading id="area-recipient-title" tabIndex={-1} className="font-sans text-title font-semibold tracking-title text-ink outline-none">{title ?? (invoice.texts.recipientHeading || "Empfänger")}</Heading>
      {customers.length > 0 && (
        <Field label="Aus der Kundenliste" id={fieldId("customer")} hint={customer ? "Anschrift, E-Mail, USt-IdNr. und Leitweg-ID kommen aus dem Kundenprofil." : "Übernimmt Anschrift und E-Rechnungsangaben aus der Kundenliste."}>
          <Select value={invoice.customerId || ""} onChange={(event) => selectCustomer(event.target.value)}>
            <option value="">{invoice.recipient.name.trim() ? "Nicht aus der Kundenliste" : "Kunde wählen …"}</option>
            {customers.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </Select>
        </Field>
      )}
      <div className="grid gap-x-5 gap-y-4 @md:grid-cols-2">
        <Field label="Name" id={fieldId("recipient.name")} error={errorAt("recipient.name")} className="@md:col-span-2">
          <Input value={invoice.recipient.name} onChange={(event) => save({ ...invoice, recipient: { ...invoice.recipient, name: event.target.value } })} />
        </Field>
        <Field label="Adresse" id={fieldId("recipient.address")} error={errorAt("recipient.address")} hint={read && kind === "invoice" ? `In der E-Rechnung: ${read}` : undefined}>
          <Textarea rows={3} value={invoice.recipient.address} placeholder={"Straße Hausnummer\nPLZ Ort"} onChange={(event) => save({ ...invoice, recipient: { ...invoice.recipient, address: event.target.value } })} />
        </Field>
        <Field label="Kontakt" id={fieldId("recipient.contact")} error={errorAt("recipient.contact")}>
          <Textarea rows={3} value={invoice.recipient.contact} onChange={(event) => save(withContact(invoice, "buyer", event.target.value))} />
        </Field>
        {emailLine && (
          <p className={cn(QUIET, "@md:col-span-2")}>
            Die E-Rechnung geht an {knownEmail} ({emailSource.source === "profile" ? "aus dem Kundenprofil" : "aus den Kontaktzeilen"}).{" "}
            <button type="button" className={LINK} onClick={() => { setOwnEmail(true); requestAnimationFrame(() => document.getElementById(fieldId("einvoice.buyer.email"))?.focus()); }}>Andere Adresse</button>
          </p>
        )}
        {showEmail && (
          <Field label="E-Mail für die E-Rechnung" id={fieldId("einvoice.buyer.email")} error={errorAt("einvoice.buyer.email")} hint={emailSource.source === "profile" ? "Aus dem Kundenprofil." : emailSource.source === "lines" ? "Aus den Kontaktzeilen." : undefined}>
            <Input type="email" value={explicitBuyer.email ?? ""} placeholder={buyer.derived.has("email") ? buyer.party.email : undefined} onChange={(event) => setParty("buyer", "email", event.target.value)} />
          </Field>
        )}
        {showReference && (
          <Field label="Leitweg-ID / Käuferreferenz" id={fieldId("einvoice.buyerReference")} error={errorAt("einvoice.buyerReference")} hint={fromProfile(invoice.einvoice?.buyerReference, customer?.buyerReference) ? "Aus dem Kundenprofil." : "Genau so übernehmen, wie der Empfänger sie mitgeteilt hat."}>
            <Input value={invoice.einvoice?.buyerReference ?? ""} onChange={(event) => set("buyerReference", event.target.value)} />
          </Field>
        )}
        {showBuyerVat && (
          <Field label="USt-IdNr. des Empfängers" id={fieldId("einvoice.buyer.vatId")} error={errorAt("einvoice.buyer.vatId")} hint={invoice.reverseCharge ? "Bei § 13b UStG steht sie auf der Rechnung." : undefined}>
            <Input value={explicitBuyer.vatId ?? ""} onChange={(event) => setParty("buyer", "vatId", event.target.value)} />
          </Field>
        )}
        <Field label="Anrede (optional)" className="@md:col-span-2">
          <Input value={invoice.recipient.salutation || ""} placeholder="z. B. Sehr geehrte Damen und Herren" onChange={(event) => save({ ...invoice, recipient: { ...invoice.recipient, salutation: event.target.value } })} />
        </Field>
      </div>
      <DeviatingParty side="buyer" />
    </div>
  );
}

const PARTY_LABEL: Partial<Record<keyof EInvoiceParty, string>> = {
  street: "Straße und Hausnummer", postalCode: "Postleitzahl", city: "Ort", countryCode: "Ländercode",
  electronicAddress: "Elektronische Adresse", electronicAddressScheme: "Adressschema", contactName: "Kontaktperson",
  contactPhone: "Telefon", email: "E-Mail",
};

/**
 * Structured details the invoice already carries of its own (older invoices, a company profile with a deviating
 * address). They stay editable; nobody is asked to type them for a new invoice, because the e-invoice reads the
 * address and contact lines.
 */
function DeviatingParty({ side }: { side: "seller" | "buyer" }) {
  const { invoice, errorAt } = useInvoiceForm();
  const { setParty } = useEInvoiceChange();
  const explicit = invoice.einvoice?.[side] ?? {};
  const keys = (Object.keys(PARTY_LABEL) as (keyof EInvoiceParty)[]).filter((key) => (side === "buyer" ? key !== "email" && key !== "contactName" && key !== "contactPhone" : key !== "email") && explicit[key]?.trim());
  const withError = keys.some((key) => errorAt(`einvoice.${side}.${key}`));
  const [open, setOpen] = useState(false);
  if (!keys.length) return null;
  const shown = open || withError;
  return (
    <div className="flex flex-col gap-3">
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)} className={cn(LINK, "w-fit font-normal")}>
        {side === "buyer" ? "Eigene Angaben für die E-Rechnung" : "Angaben für die E-Rechnung aus Ihrem Firmenprofil"} ({keys.length})
      </button>
      {shown && (
        <div className="grid gap-x-5 gap-y-4 @md:grid-cols-2">
          {keys.map((key) => (
            <Field key={key} label={PARTY_LABEL[key]} id={fieldId(`einvoice.${side}.${key}`)} error={errorAt(`einvoice.${side}.${key}`)}>
              <Input value={explicit[key] ?? ""} onChange={(event) => setParty(side, key, event.target.value)} />
            </Field>
          ))}
        </div>
      )}
    </div>
  );
}

/** Number, dates, service date, project, kind of invoice and § 13b (the existing details editor). */
export function DetailsArea({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const { invoice, kind, documents, allInvoices, creditNotes, settings, currency, locale, de, errorMap, save, setReverseCharge } = useInvoiceForm();
  return (
    <DocumentDetails
      headingLevel={headingLevel}
      invoice={invoice}
      kind={kind}
      documents={documents}
      invoices={allInvoices}
      creditNotes={creditNotes}
      settings={settings}
      currency={currency}
      locale={locale}
      de={de}
      errors={errorMap}
      save={save}
      onReverseCharge={setReverseCharge}
    />
  );
}

const TAX_CATEGORY_LABEL: Record<string, string> = { S: "Normaler Steuersatz", AE: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b)", L: "Kanarische Inseln", M: "Ceuta und Melilla" };

const UNIT_OPTIONS: [string, string][] = [["C62", "Stück / pauschal"], ["HUR", "Stunde"], ["DAY", "Tag"], ["WEE", "Woche"], ["MON", "Monat"], ["MTR", "Meter / laufender Meter"], ["MTK", "Quadratmeter"], ["MTQ", "Kubikmeter"], ["KGM", "Kilogramm"], ["TNE", "Tonne"], ["LTR", "Liter"], ["KMT", "Kilometer"], ["SET", "Satz"]];

/** Positions, with what the e-invoice needs of them: a readable unit and, for 0 % lines, the reason. */
export function ItemsArea({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const { invoice, products, settings, previousDocument, currency, locale, errorMap, errorAt, save, updateLineItem, removeLineItem, moveLineItem, kind } = useInvoiceForm();
  const { set } = useEInvoiceChange();
  const details = invoice.einvoice ?? {};
  const items = invoice.lineItems.filter((item) => (item.type ?? "item") === "item");
  const unreadable = kind === "invoice" ? items.filter((item) => details.unitCodes?.[item.id] || !unitCodeFor(item.unit)) : [];
  const zeroRate = kind === "invoice" && items.some((item) => (item.taxRate ?? 0) === 0) && !invoice.reverseCharge;
  const category = details.taxCategory;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section id="positionen" aria-labelledby="positionen-title" className={cn("@container flex min-w-0 flex-col gap-4", JUMP_MARGIN)}>
      <div className="flex flex-col gap-1">
        <Heading id="positionen-title" tabIndex={-1} className={cn("font-sans font-semibold text-ink outline-none", headingLevel === 2 ? "text-title tracking-title" : "text-2xl tracking-snug")}>Positionen</Heading>
        <p className="max-w-reading font-sans text-lg text-ink-muted">Mengen und Preise mit Komma eingeben, z. B. 12,50.</p>
      </div>
      <LineItemsEditor
        invoice={invoice}
        products={products}
        defaultTaxRate={settings?.defaultTaxRate}
        previous={previousDocument}
        currency={currency}
        locale={locale}
        errors={errorMap}
        save={save}
        onUpdate={updateLineItem}
        onRemove={removeLineItem}
        onMove={moveLineItem}
      />
      {unreadable.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className={QUIET}>{unreadable.length === 1 ? "Eine Einheit kann die E-Rechnung nicht lesen." : `${unreadable.length} Einheiten kann die E-Rechnung nicht lesen.`} Wählen Sie die passende; gedruckt bleibt Ihr Wort.</p>
          <div className="grid gap-x-5 gap-y-3 @md:grid-cols-2">
            {unreadable.map((item) => {
              const control = `einvoice.unitCodes.${item.id}`;
              const position = items.indexOf(item) + 1;
              return (
                <Field key={item.id} label={`Position ${position}: „${item.unit || "ohne Einheit"}“`} id={fieldId(control)} error={errorAt(control)}>
                  <Select value={details.unitCodes?.[item.id] ?? ""} onChange={(event) => save((prev) => ({ ...prev, einvoice: { ...(prev.einvoice ?? {}), unitCodes: { ...(prev.einvoice?.unitCodes ?? {}), [item.id]: event.target.value || undefined } as Record<string, string> } }))}>
                    <option value="">Bitte wählen</option>
                    {UNIT_OPTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </Select>
                </Field>
              );
            })}
          </div>
        </div>
      )}
      {zeroRate && (
        <div className="grid gap-x-5 gap-y-4 @md:grid-cols-2">
          <Field label="Grund für 0 % Umsatzsteuer" id={fieldId("einvoice.taxCategory")} error={errorAt("einvoice.taxCategory")} hint="Eine Position ist ohne Umsatzsteuer berechnet.">
            <Select value={category ?? ""} onChange={(event) => set("taxCategory", event.target.value)}>
              <option value="">Bitte wählen</option><option value="Z">Nullsteuersatz</option><option value="E">Steuerbefreit</option>
              <option value="K">Innergemeinschaftliche Lieferung</option><option value="G">Ausfuhr</option><option value="O">Nicht steuerbar</option>
              {/* A category stored earlier (e.g. § 13b after switching it off) stays visible instead of reading as empty. */}
              {category && !["Z", "E", "K", "G", "O"].includes(category) && <option value={category}>{TAX_CATEGORY_LABEL[category] ?? category}</option>}
            </Select>
          </Field>
          {category && !["S", "Z"].includes(category) && (
            <Field label="Begründung" id={fieldId("einvoice.taxExemptionReason")} error={errorAt("einvoice.taxExemptionReason")}>
              <Input value={details.taxExemptionReason ?? ""} placeholder={suggestedExemptionReason(category) || undefined} onChange={(event) => set("taxExemptionReason", event.target.value)} />
            </Field>
          )}
        </div>
      )}
    </section>
  );
}

/** How the customer pays: bank details from the company profile, the payment terms from the due date, the closing text. */
export function PaymentArea({ headingLevel = 2, title, sectionId = "zahlung" }: { headingLevel?: 2 | 3; title?: string; sectionId?: string }) {
  const { adapter, invoice, settings, errorAt, save, kind } = useInvoiceForm();
  const [remembered, setRemembered] = useState(false);
  const { set } = useEInvoiceChange();
  const details = invoice.einvoice ?? {};
  const profile = settings?.defaultEInvoice;
  const cash = details.paymentMeansCode === "10";
  const derived = derivedPaymentTerms(invoice);
  const conflict = paymentTermsConflict(invoice);
  const [ownTerms, setOwnTerms] = useState(!!details.paymentTerms?.trim());
  const bankFromProfile = fromProfile(details.iban, profile?.iban);
  const Heading = headingLevel === 2 ? "h2" : "h3";
  // Your details as invoicing party, bank details and tax details for every new invoice (as „Als Vorgabe merken“ in
  // 747e308); the recipient's details are never taken over. Offered when they differ from what is remembered.
  const remember = { seller: details.seller, paymentMeansCode: details.paymentMeansCode, iban: details.iban, bic: details.bic, accountName: details.accountName, paymentTerms: details.paymentTerms, taxCategory: details.taxCategory, taxExemptionReason: details.taxExemptionReason };
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const differs = kind === "invoice" && !!(details.iban?.trim() || details.seller?.taxId?.trim() || details.seller?.vatId?.trim())
    && !(same(remember.seller, profile?.seller) && same(remember.paymentMeansCode, profile?.paymentMeansCode) && same(remember.iban, profile?.iban) && same(remember.bic, profile?.bic) && same(remember.accountName, profile?.accountName) && same(remember.paymentTerms, profile?.paymentTerms));
  const rememberDefaults = () => {
    updateSettings(adapter, (previous) => ({
      ...previous,
      // Reverse charge belongs to this invoice (or its customer), never to every new invoice.
      defaultEInvoice: invoice.reverseCharge ? { ...remember, taxCategory: undefined, taxExemptionReason: undefined } : remember,
    }));
    setRemembered(true);
  };
  return (
    <section id={sectionId} aria-labelledby="area-payment-title" className={cn("@container flex min-w-0 flex-col gap-4", JUMP_MARGIN)}>
      <div className="flex flex-col gap-1">
        <Heading id="area-payment-title" tabIndex={-1} className={cn("font-sans font-semibold text-ink outline-none", headingLevel === 2 ? "text-title tracking-title" : "text-2xl tracking-snug")}>{title ?? (kind === "quote" ? "Hinweistext" : "Zahlung")}</Heading>
        {kind === "invoice" && bankFromProfile && <p className={QUIET}>Bankverbindung aus Ihrem Firmenprofil.</p>}
      </div>
      {kind === "invoice" && (
        <div className="grid gap-x-5 gap-y-4 @md:grid-cols-2">
          <Field label="Zahlungsart" id={fieldId("einvoice.paymentMeansCode")} error={errorAt("einvoice.paymentMeansCode")}>
            <Select value={details.paymentMeansCode ?? "58"} onChange={(event) => set("paymentMeansCode", event.target.value)}>
              <option value="58">SEPA-Überweisung</option><option value="30">Überweisung</option><option value="10">Barzahlung</option>
            </Select>
          </Field>
          {!cash && (
            <Field label="IBAN" id={fieldId("einvoice.iban")} error={errorAt("einvoice.iban")}>
              <Input value={details.iban ?? ""} spellCheck={false} onChange={(event) => set("iban", event.target.value)} />
            </Field>
          )}
          {!cash && (
            <Field label="BIC (optional)" id={fieldId("einvoice.bic")}>
              <Input value={details.bic ?? ""} spellCheck={false} onChange={(event) => set("bic", event.target.value)} />
            </Field>
          )}
          {!cash && (
            <Field label="Kontoinhaber" id={fieldId("einvoice.accountName")}>
              <Input value={details.accountName ?? ""} onChange={(event) => set("accountName", event.target.value)} />
            </Field>
          )}
          <div className="flex flex-col gap-2 @md:col-span-2">
            {ownTerms ? (
              <Field label="Zahlungsbedingung in der E-Rechnung" id={fieldId("einvoice.paymentTerms")} hint={conflict ? `Hier stehen ${conflict.stated} Tage, bis zum Fälligkeitsdatum sind es ${conflict.actual}. Die E-Rechnung nimmt das Fälligkeitsdatum.` : undefined}>
                <Input value={details.paymentTerms ?? ""} placeholder={derived} onChange={(event) => set("paymentTerms", event.target.value)} />
              </Field>
            ) : (
              <p className={QUIET}>
                Zahlungsbedingung: {derived ? `„${derived}“ aus dem Fälligkeitsdatum.` : "steht im Hinweistext."}{" "}
                <button type="button" className={LINK} onClick={() => { setOwnTerms(true); requestAnimationFrame(() => document.getElementById(fieldId("einvoice.paymentTerms"))?.focus()); }}>Eigene Formulierung</button>
              </p>
            )}
          </div>
        </div>
      )}
      <Field label={invoice.texts.notesHeading || "Hinweistext"} id={fieldId("notesText")} hint="Steht unter der Summe.">
        <Textarea rows={3} value={invoice.notesText || ""} placeholder="z. B. Vielen Dank für Ihren Auftrag." onChange={(event) => save({ ...invoice, notesText: event.target.value })} />
      </Field>
      {(differs || remembered) && (
        <p className={QUIET} role="status">
          {remembered
            ? "Gemerkt: Neue Rechnungen übernehmen Ihre Steuernummer, Bankverbindung und Zahlungsart von hier."
            : <>Bankverbindung oder Steuernummer weichen von Ihren Vorgaben ab. <button type="button" className={LINK} onClick={rememberDefaults}>Für neue Rechnungen merken</button></>}
        </p>
      )}
    </section>
  );
}

/** The sender: from the company profile, folded while complete. */
export function SenderArea({ actions }: { actions?: ReactNode }) {
  const { invoice, settings, errorAt, save, senderOpen, setSenderOpen, readiness, kind } = useInvoiceForm();
  const { setParty } = useEInvoiceChange();
  const seller = invoice.einvoice?.seller ?? {};
  const profileSeller = settings?.defaultEInvoice?.seller;
  const open = readiness.open.filter((item) => item.area === "sender");
  const fromSettings = !!settings?.defaultSender.name.trim() && invoice.sender.name.trim() === settings.defaultSender.name.trim();
  const taxLine = [seller.taxId?.trim() && `Steuernummer ${seller.taxId.trim()}`, seller.vatId?.trim() && `USt-IdNr. ${seller.vatId.trim()}`].filter(Boolean).join(", ");
  return (
    <section id="absender" aria-labelledby="area-sender-title" className={cn("@container flex min-w-0 flex-col gap-4", JUMP_MARGIN)}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="area-sender-title" tabIndex={-1} className="font-sans text-title font-semibold tracking-title text-ink outline-none">{invoice.texts.senderHeading || "Ihre Angaben"}</h2>
        <button type="button" aria-expanded={senderOpen} aria-controls="absender-felder" className={LINK} onClick={() => setSenderOpen(!senderOpen)}>{senderOpen ? "Zuklappen" : "Bearbeiten"}</button>
      </div>
      {!senderOpen && (
        <p className="font-sans text-lg tracking-snug text-ink-body">
          {invoice.sender.name || "Noch kein Absender"}{taxLine ? `, ${taxLine}` : ""}
          {fromSettings && <span className="text-ink-muted"> – aus Ihrem Firmenprofil</span>}
          {open.length > 0 && <> <StatusPill tone="attention">{open.length === 1 ? "1 Angabe offen" : `${open.length} Angaben offen`}</StatusPill></>}
        </p>
      )}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      <div id="absender-felder" hidden={!senderOpen} className="flex flex-col gap-4">
        <div className="grid gap-x-5 gap-y-4 @md:grid-cols-2">
          <Field label="Name" id={fieldId("sender.name")} error={errorAt("sender.name")} className="@md:col-span-2">
            <Input value={invoice.sender.name} onChange={(event) => save({ ...invoice, sender: { ...invoice.sender, name: event.target.value } })} />
          </Field>
          <Field label="Adresse" id={fieldId("sender.address")} error={errorAt("sender.address")}>
            <Textarea rows={3} value={invoice.sender.address} onChange={(event) => save({ ...invoice, sender: { ...invoice.sender, address: event.target.value } })} />
          </Field>
          <Field label="Kontakt" id={fieldId("sender.contact")} error={errorAt("sender.contact")}>
            <Textarea rows={3} value={invoice.sender.contact} onChange={(event) => save(withContact(invoice, "seller", event.target.value))} />
          </Field>
          {kind === "invoice" && (
            <Field label="Steuernummer" id={fieldId("einvoice.seller.taxId")} error={errorAt("einvoice.seller.taxId")} hint={fromProfile(seller.taxId, profileSeller?.taxId) ? "Aus Ihrem Firmenprofil." : "Steuernummer oder USt-IdNr. ist Pflicht."}>
              <Input value={seller.taxId ?? ""} onChange={(event) => setParty("seller", "taxId", event.target.value)} />
            </Field>
          )}
          {kind === "invoice" && (
            <Field label="USt-IdNr." id={fieldId("einvoice.seller.vatId")} error={errorAt("einvoice.seller.vatId")} hint={fromProfile(seller.vatId, profileSeller?.vatId) ? "Aus Ihrem Firmenprofil." : undefined}>
              <Input value={seller.vatId ?? ""} onChange={(event) => setParty("seller", "vatId", event.target.value)} />
            </Field>
          )}
        </div>
        {kind === "invoice" && <DeviatingParty side="seller" />}
      </div>
    </section>
  );
}

/** Open details as jump links: area, then what is missing. Done areas are not listed. */
export function OpenList({ items, onJump, className }: { items: readonly OpenItem[]; onJump: (item: OpenItem) => void; className?: string }) {
  if (!items.length) return null;
  return (
    <ul className={cn("flex flex-col gap-1.5", className)}>
      {items.map((item, index) => (
        <li key={`${item.control}-${index}`} className="font-sans text-lg tracking-snug text-ink-body">
          <span className="text-ink-muted">{AREA_LABEL[item.area]}: </span>
          <button type="button" className={LINK} onClick={() => onJump(item)} title={item.message}>{item.label}</button>
        </li>
      ))}
    </ul>
  );
}

const OUTPUT_HINT: Record<OutputChoice, string> = {
  zugferd: "PDF mit eingebetteten Rechnungsdaten, für Firmen und Privatkunden.",
  xrechnung: "XML-Datei für Behörden und Empfänger, die sie verlangen; braucht die Leitweg-ID.",
  pdf: "Ohne strukturierte Rechnungsdaten.",
};

/** Status word of the readiness, for headers and stage marks. */
export function ReadinessWord({ className }: { className?: string }) {
  const { readiness, format } = useInvoiceForm();
  if (readiness.ready) return <StatusPill tone="success" className={className}>{format === "pdf" ? "Bereit als PDF" : `Bereit für ${OUTPUT_LABEL[format]}`}</StatusPill>;
  const count = readiness.open.length;
  return <StatusPill tone="attention" className={className}>{count === 1 ? "1 Angabe offen" : `${count} Angaben offen`}</StatusPill>;
}

/**
 * Finishing: the output (with the suggestion from the data), what is still open, and the one step that comes next.
 * The status says what was checked here; the file itself is checked by the pinned validator before it is saved.
 */
export function FinishArea({ primary, secondary, headingLevel = 2 }: { primary: ReactNode; secondary?: ReactNode; headingLevel?: 2 | 3 }) {
  const { readiness, format, suggested, setFormat, jumpTo, kind } = useInvoiceForm();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section id="fertigstellen" aria-labelledby="area-finish-title" className={cn("@container flex min-w-0 flex-col gap-4", JUMP_MARGIN)}>
      <Heading id="area-finish-title" tabIndex={-1} className="font-sans text-title font-semibold tracking-title text-ink outline-none">Fertigstellen</Heading>
      {kind === "invoice" && (
        <fieldset id="ausgabe" className={cn("flex flex-col gap-1", JUMP_MARGIN)}>
          <legend className="mb-1.5 font-sans text-base font-medium tracking-snug text-ink-secondary">Ausgabe</legend>
          {(["zugferd", "xrechnung", "pdf"] as const).map((choice) => (
            <label key={choice} className="flex min-h-10 cursor-pointer items-start gap-2.5 py-1.5 font-sans text-lg tracking-snug text-ink">
              <input type="radio" name="output-format" value={choice} checked={format === choice} onChange={() => setFormat(choice)} className="mt-1 size-4 shrink-0 cursor-pointer accent-ink" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">{OUTPUT_LABEL[choice]}{choice === suggested && <span className="font-normal text-ink-muted"> – passend zu diesem Empfänger</span>}</span>
                <span className={QUIET}>{OUTPUT_HINT[choice]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="flex flex-col gap-2" id="readiness-summary" tabIndex={-1}>
        <div className="flex flex-wrap items-center gap-2"><ReadinessWord /></div>
        {readiness.open.length > 0 && <OpenList items={readiness.open} onJump={jumpTo} />}
        {readiness.later.map((item) => <p key={item.control} className={QUIET}>{item.label}: wird beim Stellen vergeben.</p>)}
        {readiness.advice.map((item) => (
          <p key={item.control} className={QUIET}>Empfohlen: <button type="button" className={LINK} onClick={() => jumpTo(item)}>{item.label}</button>, falls nicht schon im Text.</p>
        ))}
        {kind === "invoice" && format !== "pdf" && readiness.ready && <p className={QUIET}>Die Datei wird vor dem Speichern mit dem amtlichen Prüfprogramm geprüft.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{primary}{secondary}</div>
    </section>
  );
}
