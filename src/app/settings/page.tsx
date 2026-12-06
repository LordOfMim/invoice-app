"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/platform/lib/cn";
import { Button } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Choice, Field } from "@/components/ui/Field";
import { FormPage, FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { LoadingState, Page, PageHeader, StatusNote } from "@/components/ui/Layout";
import { Select } from "@/components/ui/Select";
import { StatusPill } from "@/components/ui/Status";
import { Textarea } from "@/components/ui/Textarea";
import type { AppAppearance, AppSettings, EInvoiceDetails, EInvoiceParty, InvoiceTemplateId, Language, UiScale } from "@/lib/domain";
import { formatIban } from "@/lib/documents";
import { ibanChecksumValid, splitPostalAddress } from "@/lib/einvoice";
import { createDefaultTextsDe } from "@/lib/defaults";
import { t } from "@/lib/i18n";
import { roundMoney } from "@/lib/money";
import { imageUrl, keepFile } from "@/lib/storage/files";
import { usePersistedData } from "@/lib/storage/useStore";
import { updateSettings } from "@/lib/storage/store";
import type { StorageAdapter } from "@/lib/storage/types";

/*
 * Einstellungen — enter the business once, then set what new invoices start with. Grouped from the sender outwards:
 * who sends (Absender, tax numbers, bank), what a new invoice starts with, how it looks, how the app itself reads.
 * Rarely touched parts stay closed: the bank details (a summary with the end of the IBAN, opened by themselves while
 * empty or wrong) and the separate address for e-invoices (read from the sender address). Every change is saved at
 * once. Wide windows get a quiet list of the groups beside the form to jump to one; it marks the group being read
 * (`aria-current="location"`), the one whose title last passed the line just below the header.
 */

type SectionLink = { id: string; label: string; open?: () => void };

/** Darstellung of the app (platform-theme.css): „Standard“ is the design as it ships, „Ruhig“ an optional quiet page. */
const APPEARANCES: readonly { value: AppAppearance; de: string; en: string; hintDe: string; hintEn: string }[] = [
  { value: "standard", de: "Standard", en: "Standard", hintDe: "Weiße Seiten, wie Helferlein ausgeliefert wird.", hintEn: "White pages, as Helferlein ships." },
  { value: "calm", de: "Ruhig", en: "Calm", hintDe: "Ein leicht getönter, ruhiger Hintergrund; Eingabefelder, Karten und PDF bleiben weiß und heben sich ab.", hintEn: "A quiet tinted background; fields, cards and the PDF stay white and stand out." },
];

/**
 * The group being read: the last one whose top has passed a line a little below the sticky header; at the very
 * bottom of the page the last group, which can never scroll up that far.
 */
function useCurrentSection(ids: readonly string[]) {
  const [current, setCurrent] = useState<string>(ids[0] ?? "");
  const key = ids.join(" ");
  useEffect(() => {
    const list = key.split(" ");
    let frame = 0;
    const measure = () => {
      frame = 0;
      const header = document.querySelector("[data-shell-header]")?.getBoundingClientRect().height ?? 56;
      // A jump from the list puts the title 112px below the header (scroll margin); the line sits just under that.
      const line = header + 128;
      let found = list[0];
      for (const id of list) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= line) found = id;
      }
      const scroller = document.scrollingElement ?? document.documentElement;
      if (scroller.scrollTop > 0 && scroller.scrollTop + window.innerHeight >= scroller.scrollHeight - 2) found = list[list.length - 1];
      setCurrent(found);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [key]);
  return current;
}

/** IBAN problem for the hint under the field: incomplete shape first, then a wrong check digit. */
function ibanProblem(compact: string, de: boolean): string | undefined {
  if (!compact) return undefined;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return de ? "Diese IBAN sieht unvollständig aus. Bitte prüfen." : "This IBAN looks incomplete. Please check it.";
  if (!ibanChecksumValid(compact)) return de ? "Die Prüfziffer der IBAN stimmt nicht. Bitte vergleichen Sie die IBAN mit Ihrem Kontoauszug." : "The IBAN check digits do not match. Please compare it with your bank statement.";
  return undefined;
}

export default function SettingsPage() {
  const { adapter, data } = usePersistedData();
  const settings = data?.settings;
  const language = settings?.language ?? "de";

  if (!adapter || !settings) {
    return (
      <Page>
        <PageHeader title={t(language, "settings.title")} />
        <LoadingState label={t(language, "common.loading")} rows={5} />
      </Page>
    );
  }
  return <SettingsForm adapter={adapter} settings={settings} />;
}

/** The form itself, mounted once the data is there, so which groups start open follows the saved settings. */
function SettingsForm({ adapter, settings }: { adapter: StorageAdapter; settings: AppSettings }) {
  const language = settings.language ?? "de";
  const de = language === "de";
  const [textsReset, setTextsReset] = useState(false);
  const [confirmTexts, setConfirmTexts] = useState(false);
  // The IBAN is judged when the field is left, not on every keystroke while it is typed.
  const [ibanEditing, setIbanEditing] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  // Groups that are usually done once start closed; they open by themselves while something is missing or wrong.
  const [addressOpen, setAddressOpen] = useState(() => {
    const parts = splitPostalAddress(settings.defaultSender.address);
    const own = settings.defaultEInvoice?.seller ?? {};
    return !(own.street || parts.street) || !(own.postalCode || parts.postalCode) || !(own.city || parts.city);
  });
  const [bankOpen, setBankOpen] = useState(() => {
    const iban = (settings.defaultEInvoice?.iban ?? "").replace(/\s+/g, "").toUpperCase();
    return !iban || !!ibanProblem(iban, true);
  });

  const layout = settings.defaultLayout;
  const defaultLogo = imageUrl(settings.defaultLogoFile, settings.defaultLogoDataUrl);
  const hasLogo = !!(settings.defaultLogoDataUrl || settings.defaultLogoFile);
  const details = settings.defaultEInvoice ?? {};
  const setDetails = (patch: Partial<EInvoiceDetails>) => updateSettings(adapter, (prev) => ({ ...prev, defaultEInvoice: { ...(prev.defaultEInvoice ?? {}), ...patch } }));
  const setSeller = (patch: Partial<EInvoiceParty>) => updateSettings(adapter, (prev) => ({ ...prev, defaultEInvoice: { ...(prev.defaultEInvoice ?? {}), seller: { ...(prev.defaultEInvoice?.seller ?? {}), ...patch } } }));
  const setLayout = (next: Partial<typeof layout>) => updateSettings(adapter, (prev) => ({ ...prev, defaultLayout: { ...prev.defaultLayout, ...next } }));

  const senderAddressParts = splitPostalAddress(settings.defaultSender.address);
  const seller = details.seller ?? {};
  const addressKeys = ["street", "postalCode", "city", "countryCode"] as const;
  const effectiveAddress = Object.fromEntries(addressKeys.map((key) => [key, seller[key] || senderAddressParts[key] || ""])) as Record<(typeof addressKeys)[number], string>;
  const addressOverridden = addressKeys.some((key) => !!seller[key]);
  const addressIncomplete = !effectiveAddress.street || !effectiveAddress.postalCode || !effectiveAddress.city;
  const addressSummary = addressIncomplete
    ? (de ? "Straße, Postleitzahl oder Ort fehlen. Bitte hier ergänzen." : "Street, postcode or city are missing. Please add them here.")
    : `${addressOverridden ? (de ? "Eigene Angabe" : "Own entry") : (de ? "Aus der Adresse gelesen" : "Read from the address")}: ${effectiveAddress.street}, ${effectiveAddress.postalCode} ${effectiveAddress.city}${effectiveAddress.countryCode ? `, ${effectiveAddress.countryCode}` : ""}`;

  const ibanCompact = (details.iban ?? "").replace(/\s+/g, "").toUpperCase();
  const ibanIssue = ibanProblem(ibanCompact, de);
  const bankSummary = ibanCompact
    ? `IBAN ${de ? "endet auf" : "ending in"} ${ibanCompact.slice(-4)}${details.bic ? `, BIC ${details.bic}` : ""}`
    : (de ? "Noch keine IBAN eingetragen. Ohne Bankverbindung fehlt auf Rechnungen, wohin Kunden überweisen." : "No IBAN yet. Without bank details invoices do not say where to pay.");

  const chooseLogo = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") return;
      // The desktop app keeps the image as a file and the settings refer to it; the browser embeds it.
      void keepFile(result).then((kept) => updateSettings(adapter, (prev) => ({ ...prev, defaultLogoFile: kept.file, defaultLogoDataUrl: kept.dataUrl })));
    };
    reader.readAsDataURL(file);
  };

  const sections: SectionLink[] = [
    { id: "absender", label: de ? "Absender" : "Sender" },
    { id: "e-anschrift", label: de ? "Anschrift für die E-Rechnung" : "Address for e-invoices", open: () => setAddressOpen(true) },
    { id: "steuer", label: de ? "Steuernummern" : "Tax numbers" },
    { id: "bank", label: de ? "Bankverbindung" : "Bank details", open: () => setBankOpen(true) },
    { id: "vorgaben", label: de ? "Neue Rechnungen" : "New invoices" },
    { id: "aussehen", label: de ? "Aussehen" : "Layout" },
    { id: "logo", label: de ? "Logo" : "Logo" },
    { id: "fusszeile", label: de ? "Fußzeile" : "Footer" },
    { id: "texte", label: de ? "Rechnungstexte" : "Invoice texts" },
    { id: "app", label: de ? "Darstellung und Sprache" : "Appearance and language" },
  ];
  const currentSection = useCurrentSection(sections.map((section) => section.id));

  return (
    <Page>
      <PageHeader
        title={t(language, "settings.title")}
        description={de ? "Ihre Angaben als Absender und die Vorgaben für neue Rechnungen. Jede Änderung wird sofort gespeichert." : "Your sender details and the defaults for new invoices. Every change is saved at once."}
      />

      {/* Local layout (no building block yet): the form column, and in wide windows a sticky list of its groups. */}
      <div className="@container">
        <div className="grid min-w-0 gap-10 @min-[69rem]:grid-cols-[minmax(0,55rem)_minmax(0,1fr)]">
          <FormPage>
            <FormSection id="absender" title={de ? "Absender" : "Sender"} description={de ? "So steht Ihr Betrieb oben auf neuen Rechnungen, Angeboten und Briefen." : "How your business appears at the top of new invoices, quotes and letters."}>
              <Field label={de ? "Name des Betriebs" : t(language, "common.name")} className="@md:col-span-2">
                <Input value={settings.defaultSender.name} autoComplete="organization" onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultSender: { ...prev.defaultSender, name: e.target.value } }))} />
              </Field>
              <Field label={t(language, "customers.address")} hint={de ? "Straße und Hausnummer, darunter Postleitzahl und Ort." : "Street and number, below it postcode and city."}>
                <Textarea rows={3} value={settings.defaultSender.address} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultSender: { ...prev.defaultSender, address: e.target.value } }))} />
              </Field>
              <Field label={t(language, "customers.contact")} hint={de ? "Telefon, E-Mail, Internetseite." : "Phone, e-mail, website."}>
                <Textarea rows={3} value={settings.defaultSender.contact} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultSender: { ...prev.defaultSender, contact: e.target.value } }))} />
              </Field>
            </FormSection>

            <Disclosure
              id="e-anschrift"
              as="h2"
              title={de ? "Anschrift für die E-Rechnung" : "Address for e-invoices"}
              summary={addressSummary}
              status={addressIncomplete ? <StatusPill tone="attention">{de ? "Ergänzen" : "Complete"}</StatusPill> : undefined}
              open={addressOpen}
              onOpenChange={setAddressOpen}
            >
              <p className="max-w-reading font-sans text-lg text-ink-muted">
                {de ? "Die E-Rechnung braucht Straße, Postleitzahl und Ort einzeln. Sie werden aus der Adresse oben gelesen; tragen Sie hier nur etwas ein, wenn das nicht passt." : "An e-invoice needs street, postcode and city separately. They are read from the address above; only enter something here if that does not fit."}
              </p>
              <div className="@container">
                <div className="grid min-w-0 gap-x-5 gap-y-4 @md:grid-cols-2">
                  {([
                    ["street", de ? "Straße und Hausnummer" : "Street and number", "@md:col-span-2"],
                    ["postalCode", de ? "Postleitzahl" : "Postcode", ""],
                    ["city", de ? "Ort" : "City", ""],
                    ["countryCode", de ? "Ländercode" : "Country code", ""],
                  ] as const).map(([key, label, className]) => (
                    <Field key={key} label={label} className={className} hint={key === "countryCode" ? (de ? "Zweistellig, für Deutschland: DE" : "Two letters, for Germany: DE") : undefined}>
                      <Input
                        value={seller[key] ?? ""}
                        placeholder={senderAddressParts[key]}
                        onChange={(e) => setSeller({ [key]: (key === "countryCode" ? e.target.value.trim().toUpperCase() : e.target.value) || undefined })}
                      />
                    </Field>
                  ))}
                </div>
              </div>
            </Disclosure>

            <FormSection
              id="steuer"
              title={de ? "Steuernummern" : "Tax numbers"}
              description={de ? "Pflichtangabe auf jeder Rechnung. Eine der beiden Nummern genügt; neue Rechnungen drucken sie in der Fußzeile und übernehmen sie in die E-Rechnung." : "Required on every invoice. One of the two numbers is enough; new invoices print it in the footer and use it for e-invoices."}
            >
              <Field label={de ? "Steuernummer" : "Tax number"} hint={de ? "Vom Finanzamt, z. B. 12/345/67890." : "From the tax office, e.g. 12/345/67890."}>
                <Input value={seller.taxId ?? ""} onChange={(e) => setSeller({ taxId: e.target.value || undefined })} />
              </Field>
              <Field label={de ? "USt-IdNr. (falls vorhanden)" : "VAT ID (if any)"} hint={de ? "z. B. DE123456789" : "e.g. DE123456789"}>
                <Input value={seller.vatId ?? ""} spellCheck={false} onChange={(e) => setSeller({ vatId: e.target.value.trim().toUpperCase() || undefined })} />
              </Field>
            </FormSection>

            <Disclosure
              id="bank"
              as="h2"
              title={de ? "Bankverbindung" : "Bank details"}
              summary={bankSummary}
              status={ibanIssue && !ibanEditing ? <StatusPill tone="attention">{de ? "Bitte prüfen" : "Please check"}</StatusPill> : undefined}
              open={bankOpen}
              onOpenChange={setBankOpen}
            >
              <p className="max-w-reading font-sans text-lg text-ink-muted">
                {de ? "Das Konto, auf das Kunden überweisen. Neue Rechnungen drucken es in der Fußzeile und übernehmen es in die E-Rechnung." : "The account customers pay into. New invoices print it in the footer and use it for e-invoices."}
              </p>
              <div className="@container">
                <div className="grid min-w-0 gap-x-5 gap-y-4 @md:grid-cols-2">
                  <Field
                    label="IBAN"
                    className="@md:col-span-2"
                    error={!ibanEditing ? ibanIssue : undefined}
                    hint={ibanCompact ? `${de ? "Wird gedruckt als" : "Printed as"} ${formatIban(ibanCompact)}` : undefined}
                  >
                    <Input
                      value={details.iban ?? ""}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      onFocus={() => setIbanEditing(true)}
                      onBlur={() => setIbanEditing(false)}
                      onChange={(e) => setDetails({ iban: e.target.value.toUpperCase() || undefined })}
                    />
                  </Field>
                  <Field label={de ? "BIC (optional)" : "BIC (optional)"}>
                    <Input value={details.bic ?? ""} autoComplete="off" spellCheck={false} className="font-mono" onChange={(e) => setDetails({ bic: e.target.value.trim().toUpperCase() || undefined })} />
                  </Field>
                  <Field label={de ? "Kontoinhaber (optional)" : "Account holder (optional)"} hint={de ? "Nur nötig, wenn er vom Absender abweicht." : "Only needed if it differs from the sender."}>
                    <Input value={details.accountName ?? ""} onChange={(e) => setDetails({ accountName: e.target.value || undefined })} />
                  </Field>
                </div>
              </div>
            </Disclosure>

            <FormSection id="vorgaben" title={de ? "Neue Rechnungen" : "New invoices"} description={de ? "Werte, mit denen neue Rechnungen und Positionen beginnen. In jeder Rechnung lassen sie sich ändern." : "Values new invoices and line items start with. Each invoice can change them."}>
              <Field label={`${t(language, "settings.defaultTaxRate")} %`} hint={de ? "z. B. 19. Leer lassen für ohne Steuer." : "e.g. 19. Leave empty for no tax."}>
                <DecimalInput
                  allowEmpty
                  value={settings.defaultTaxRate === undefined ? undefined : roundMoney(settings.defaultTaxRate * 100)}
                  onValueChange={(percent) => updateSettings(adapter, (prev) => ({ ...prev, defaultTaxRate: percent === undefined ? undefined : percent / 100 }))}
                />
              </Field>
              <Field label={de ? "Zahlungsziel in Tagen" : "Payment term in days"} hint={de ? "Fällig so viele Tage nach dem Rechnungsdatum. Leer oder 0: sofort fällig." : "Due this many days after the invoice date. Empty or 0: due at once."}>
                <DecimalInput
                  allowEmpty
                  value={settings.defaultPaymentTermDays}
                  onValueChange={(days) => updateSettings(adapter, (prev) => ({ ...prev, defaultPaymentTermDays: days === undefined || days <= 0 ? undefined : Math.min(365, Math.round(days)) }))}
                />
              </Field>
              <Field label={t(language, "settings.currency")} hint={de ? "Dreistelliger Code, z. B. EUR" : "Three-letter code, e.g. EUR"}>
                <Input value={settings.currency} spellCheck={false} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, currency: e.target.value.toUpperCase() }))} />
              </Field>
              <Field label={t(language, "settings.pdfFilenamePattern")} hint={de ? "{invoiceNumber} wird durch die Rechnungsnummer ersetzt." : "{invoiceNumber} is replaced by the invoice number."}>
                <Input value={settings.pdfFilenamePattern} spellCheck={false} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, pdfFilenamePattern: e.target.value }))} />
              </Field>
            </FormSection>

            <FormSection id="aussehen" title={de ? "Aussehen neuer Rechnungen" : "Layout of new invoices"} description={de ? "Vorlage und Anordnung von Logo, Absender und Empfänger auf dem Blatt." : "Template and placement of logo, sender and recipient on the page."}>
              <Field label={t(language, "settings.defaultTemplate")} className="@md:col-span-2">
                <Select value={settings.defaultTemplateId} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultTemplateId: e.target.value as InvoiceTemplateId }))}>
                  <option value="classic">Classic</option>
                  <option value="modern">Modern</option>
                  <option value="minimal">Minimal</option>
                </Select>
              </Field>
              <Field label={t(language, "settings.logoPosition")}>
                <Select value={layout.logoPosition} onChange={(e) => setLayout({ logoPosition: e.target.value as typeof layout.logoPosition })}>
                  <option value="left">{t(language, "settings.topLeft")}</option>
                  <option value="center">{t(language, "settings.topCenter")}</option>
                  <option value="right">{t(language, "settings.topRight")}</option>
                </Select>
              </Field>
              <Field label={t(language, "settings.logoSize")}>
                <Select value={layout.logoSize ?? "medium"} onChange={(e) => setLayout({ logoSize: e.target.value as "small" | "medium" | "large" })}>
                  <option value="small">{t(language, "settings.small")}</option>
                  <option value="medium">{t(language, "settings.medium")}</option>
                  <option value="large">{t(language, "settings.large")}</option>
                </Select>
              </Field>
              <Field label={t(language, "settings.senderPosition")}>
                <Select value={layout.senderPosition} onChange={(e) => setLayout({ senderPosition: e.target.value as typeof layout.senderPosition })}>
                  <option value="left">{t(language, "settings.left")}</option>
                  <option value="right">{t(language, "settings.right")}</option>
                </Select>
              </Field>
              <Field label={t(language, "settings.recipientPosition")}>
                <Select value={layout.recipientPosition} onChange={(e) => setLayout({ recipientPosition: e.target.value as typeof layout.recipientPosition })}>
                  <option value="left">{t(language, "settings.left")}</option>
                  <option value="right">{t(language, "settings.right")}</option>
                </Select>
              </Field>
              <div className="flex flex-col @md:col-span-2">
                <Choice label={t(language, "settings.showLogo")} checked={layout.showLogo} onChange={(e) => setLayout({ showLogo: e.target.checked })} />
                <Choice label={t(language, "settings.showFooter")} checked={layout.showFooter} onChange={(e) => setLayout({ showFooter: e.target.checked })} />
              </div>
            </FormSection>

            <FormSection id="logo" title={de ? "Logo" : "Logo"} description={de ? "Wird auf allen Rechnungen ohne eigenes Logo gedruckt." : "Printed on every invoice without its own logo."} columns={1}>
              {/* The file input stays in the page (and in the accessibility tree via its label) but is driven by the button. */}
              <input
                ref={logoInput}
                type="file"
                accept="image/*"
                className="sr-only"
                tabIndex={-1}
                aria-label={de ? "Bilddatei für das Logo wählen" : "Choose image file for the logo"}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ""; // allow choosing the same file again after removing it
                  chooseLogo(file);
                }}
              />
              {hasLogo ? (
                <div className="flex flex-wrap items-center gap-5">
                  {defaultLogo
                    ? <Image src={defaultLogo} alt={t(language, "settings.logoPreview")} width={160} height={80} unoptimized className="h-20 w-auto max-w-60 rounded-md bg-surface object-contain p-2 shadow-low" />
                    : <StatusNote tone="attention">{de ? "Die Logo-Datei ist nicht mehr vorhanden. Bitte das Logo neu wählen oder eine Sicherung mit Anhängen wiederherstellen." : "The logo file is no longer available. Choose the logo again or restore a backup with attachments."}</StatusNote>}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button onClick={() => logoInput.current?.click()}>{de ? "Anderes Logo wählen …" : "Choose another logo …"}</Button>
                    <Button variant="quiet" onClick={() => updateSettings(adapter, (prev) => ({ ...prev, defaultLogoFile: undefined, defaultLogoDataUrl: undefined }))}>
                      {t(language, "settings.removeLogo")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-4">
                  <Button onClick={() => logoInput.current?.click()}>{de ? "Logo wählen …" : "Choose logo …"}</Button>
                  <span className="font-sans text-base text-ink-muted">{de ? "PNG, JPG oder SVG. Noch kein Logo gewählt." : "PNG, JPG or SVG. No logo chosen yet."}</span>
                </div>
              )}
            </FormSection>

            <FormSection id="fusszeile" title={de ? "Fußzeile" : "Footer"} description={de ? "Steht mittig am Seitenende neuer Rechnungen, solange links und rechts nichts eingetragen ist. Steuernummer und Bankverbindung müssen hier nicht wiederholt werden." : "Centred at the bottom of new invoices while left and right are empty. Tax number and bank details need not be repeated here."}>
              <Field label={de ? "Mittig" : "Centred"} className="@md:col-span-2">
                <Textarea rows={3} value={settings.defaultFooterText} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultFooterText: e.target.value }))} />
              </Field>
              <Field label={de ? "Links (statt mittig)" : "Left (instead of centred)"} hint={de ? "Zum Beispiel Geschäftsführung und Handelsregister." : "For example management and register."}>
                <Textarea rows={4} value={settings.defaultFooterLeftText ?? ""} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultFooterLeftText: e.target.value || undefined }))} />
              </Field>
              <Field label={de ? "Rechts (statt mittig)" : "Right (instead of centred)"} hint={de ? "Zum Beispiel Telefon und Internetseite." : "For example phone and website."}>
                <Textarea rows={4} value={settings.defaultFooterRightText ?? ""} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, defaultFooterRightText: e.target.value || undefined }))} />
              </Field>
            </FormSection>

            <FormSection id="texte" title={de ? "Rechnungstexte" : "Invoice texts"} description={t(language, "settings.invoiceTextDefaultsDescription")} columns={1}>
              <div className="flex flex-col items-start gap-3">
                <Button onClick={() => setConfirmTexts(true)}>{de ? "Deutsche Standardtexte wiederherstellen …" : `${t(language, "settings.resetGermanDefaults")} …`}</Button>
                {textsReset && <StatusNote tone="ok" role="status">{de ? "Die deutschen Standardtexte gelten jetzt für neue Rechnungen." : "German default texts now apply to new invoices."}</StatusNote>}
              </div>
            </FormSection>

            <FormSection id="app" title={de ? "Darstellung und Sprache" : "Appearance and language"} description={de ? "Für die App selbst. Rechnungen und PDFs bleiben unverändert." : "For the app itself. Invoices and PDFs stay unchanged."}>
              <fieldset className="flex flex-col gap-1 @md:col-span-2">
                <legend className="mb-1.5 font-sans text-base font-medium tracking-snug text-ink-secondary">{t(language, "settings.appearance")}</legend>
                {APPEARANCES.map((choice) => (
                  <label key={choice.value} className="flex min-h-10 cursor-pointer items-start gap-2.5 py-1.5 font-sans text-lg tracking-snug text-ink">
                    <input
                      type="radio"
                      name="appearance"
                      value={choice.value}
                      checked={(settings.appearance ?? "standard") === choice.value}
                      onChange={() => updateSettings(adapter, (prev) => ({ ...prev, appearance: choice.value === "standard" ? undefined : choice.value }))}
                      className="mt-1 size-4 shrink-0 cursor-pointer accent-ink"
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-medium">{de ? choice.de : choice.en}</span>
                      <span className="font-sans text-base tracking-snug text-ink-muted">{de ? choice.hintDe : choice.hintEn}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Field label={de ? "Schriftgröße der App" : "App text size"} hint={de ? "Größere Schrift für Menüs, Listen und Eingabefelder." : "Larger text for menus, lists and fields."}>
                <Select value={settings.uiScale ?? "normal"} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, uiScale: e.target.value === "normal" ? undefined : e.target.value as UiScale }))}>
                  <option value="normal">Normal</option>
                  <option value="large">{de ? "Groß" : "Large"}</option>
                  <option value="xlarge">{de ? "Sehr groß" : "Very large"}</option>
                </Select>
              </Field>
              <Field label={t(language, "settings.language")}>
                <Select value={settings.language} onChange={(e) => updateSettings(adapter, (prev) => ({ ...prev, language: e.target.value as Language }))}>
                  <option value="de">Deutsch</option>
                  <option value="en">English</option>
                </Select>
              </Field>
            </FormSection>
          </FormPage>

          <nav aria-label={de ? "Abschnitte der Einstellungen" : "Settings sections"} className="hidden @min-[69rem]:block">
            <ul className="sticky top-[calc(var(--shell-header)+2rem)] flex flex-col border-l border-line">
              {sections.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    onClick={section.open}
                    aria-current={currentSection === section.id ? "location" : undefined}
                    className={cn(
                      "-ml-px flex min-h-9 items-center border-l pl-4 font-sans text-base outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50",
                      currentSection === section.id
                        ? "border-ink font-medium text-ink"
                        : "border-transparent text-ink-muted hover:border-line-strong hover:text-ink",
                    )}
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>

      <ConfirmDialog
        open={confirmTexts}
        onClose={() => setConfirmTexts(false)}
        onConfirm={() => { updateSettings(adapter, (prev) => ({ ...prev, defaultTexts: createDefaultTextsDe() })); setTextsReset(true); }}
        title={de ? "Deutsche Standardtexte wiederherstellen?" : "Restore German default texts?"}
        description={de ? "Ihre Vorgabetexte für neue Rechnungen werden durch die deutschen Standardtexte ersetzt. Bestehende Rechnungen bleiben unverändert." : "Your default texts for new invoices are replaced by the German defaults. Existing invoices stay unchanged."}
        confirmLabel={de ? "Wiederherstellen" : "Restore"}
        cancelLabel={de ? "Abbrechen" : "Cancel"}
      />
    </Page>
  );
}
