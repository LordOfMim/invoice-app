"use client";

import { use, useMemo, useState, useSyncExternalStore } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { Choice, Field } from "@/components/ui/Field";
import { FormPage, FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { ListRow, ListRows } from "@/components/ui/List";
import { EmptyState, KeyFigures, LoadingState, Page, PageHeader, RecordStamp, Section, initialsOf, type KeyFigure } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { KindBadge, StatusPill } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { usePageCrumb } from "@/components/shell/AppShell";
import { formatDay, quoteStatus } from "@/components/invoiceStatus";
import { t } from "@/lib/i18n";
import { computeInvoiceTotals } from "@/lib/calc";
import { todayLocalISO } from "@/lib/date";
import { formatMoney } from "@/lib/money";
import { createInvoiceDirectory, type InvoiceDirectoryRow } from "@/lib/invoiceDirectory";
import { getMailState, getServerMailState, subscribeMail } from "@/lib/mail";
import { usePersistedData } from "@/lib/storage/useStore";
import { deleteCustomer, upsertCustomer } from "@/lib/storage/store";
import type { Customer } from "@/lib/domain";
import { createDocumentForCustomer } from "../documentForCustomer";
import { sumByCurrency } from "../customerMoney";
import { breakableEmail } from "../breakableEmail";

/*
 * One customer: what is open with them and everything written for them (invoices first, then quotes and the other
 * documents), the master data below. „Rechnung schreiben“ creates an invoice with this customer already chosen. A new
 * customer without documents sees the form first.
 */

const INVOICES_SHOWN = 8;

export default function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const [showDelete, setShowDelete] = useState(false);
  const [showAllInvoices, setShowAllInvoices] = useState(false);
  const mailBox = useSyncExternalStore(subscribeMail, getMailState, getServerMailState);
  const mailReady = mailBox.configured && !mailBox.needsPassword;
  const customer = useMemo(() => data?.customers.find((c) => c.id === id) ?? null, [data?.customers, id]);
  usePageCrumb(customer ? customer.name || t(language, "common.unnamed") : null);

  const today = todayLocalISO();
  const directory = useMemo(() => createInvoiceDirectory(), []);
  const ownInvoices = useMemo(() => (data?.invoices ?? []).filter((invoice) => invoice.customerId === id), [data?.invoices, id]);
  const invoiceRows = useMemo(
    () => directory.rows(ownInvoices, data?.creditNotes ?? [], locale, language, today)
      .sort((a, b) => (b.invoice.invoiceDate || "").localeCompare(a.invoice.invoiceDate || "") || (b.invoice.createdAt || "").localeCompare(a.invoice.createdAt || "")),
    [directory, ownInvoices, data?.creditNotes, locale, language, today],
  );
  const quotes = useMemo(
    () => (data?.quotes ?? []).filter((quote) => quote.customerId === id)
      .sort((a, b) => (b.invoiceDate || "").localeCompare(a.invoiceDate || "") || (b.createdAt || "").localeCompare(a.createdAt || "")),
    [data?.quotes, id],
  );
  const creditNotes = useMemo(() => {
    const own = new Set(ownInvoices.map((invoice) => invoice.id));
    return (data?.creditNotes ?? []).filter((note) => own.has(note.linkedInvoiceId)).sort((a, b) => (b.creditNoteDate || "").localeCompare(a.creditNoteDate || ""));
  }, [data?.creditNotes, ownInvoices]);
  const declarations = useMemo(() => (data?.contractorDeclarations ?? []).filter((declaration) => declaration.customerId === id).sort((a, b) => (b.date || "").localeCompare(a.date || "")), [data?.contractorDeclarations, id]);
  const series = useMemo(() => (data?.recurringInvoices ?? []).filter((item) => item.customerId === id), [data?.recurringInvoices, id]);

  if (!adapter || !data) {
    return (
      <Page>
        <LoadingState label={t(language, "common.loading")} rows={5} />
      </Page>
    );
  }

  if (!customer) {
    return (
      <Page>
        <EmptyState
          title={t(language, "customers.notFound").replace(/\.$/, "")}
          description={de ? "Vielleicht wurde er gelöscht. In der Kundenliste finden Sie alle übrigen." : "It may have been deleted. The customer list shows all others."}
          action={<LinkButton href="/customers">{t(language, "customers.back")}</LinkButton>}
        />
      </Page>
    );
  }

  const save = (next: Customer) => upsertCustomer(adapter, next);
  const writeFor = (kind: "invoice" | "quote") => window.location.assign(createDocumentForCustomer(adapter, customer, kind));
  const email = customer.email?.trim() ?? "";
  const name = customer.name || t(language, "common.unnamed");
  const hasDocuments = invoiceRows.length + quotes.length + creditNotes.length + declarations.length + series.length > 0;

  const money = (row: InvoiceDirectoryRow) => ({ amount: row.balance.remainingAmount, currency: row.invoice.currency ?? currency });
  const openRows = invoiceRows.filter((row) => row.status.key !== "draft" && !row.balance.isFullyPaid);
  const overdueRows = openRows.filter((row) => row.balance.isOverdue);
  const year = today.slice(0, 4);
  const billedThisYear = invoiceRows.filter((row) => row.status.key !== "draft" && row.invoice.invoiceDate?.startsWith(year));
  const lastInvoice = invoiceRows.find((row) => row.status.key !== "draft");
  const countLabel = (count: number) => `${count} ${de ? (count === 1 ? "Rechnung" : "Rechnungen") : (count === 1 ? "invoice" : "invoices")}`;
  const figures: KeyFigure[] = [
    { label: de ? "Offen" : "Open", value: sumByCurrency(openRows.map(money), locale, currency), hint: openRows.length ? countLabel(openRows.length) : (de ? "Alles bezahlt" : "All paid") },
    { label: de ? "Überfällig" : "Overdue", value: sumByCurrency(overdueRows.map(money), locale, currency), tone: overdueRows.length ? "error" : "neutral", hint: overdueRows.length ? countLabel(overdueRows.length) : (de ? "Nichts überfällig" : "Nothing overdue") },
    { label: de ? `Berechnet ${year}` : `Billed ${year}`, value: sumByCurrency(billedThisYear.map((row) => ({ amount: row.balance.effectiveTotal, currency: row.invoice.currency ?? currency })), locale, currency), hint: countLabel(billedThisYear.length) },
    { label: de ? "Letzte Rechnung" : "Last invoice", value: lastInvoice ? lastInvoice.dateLabel : "–", hint: lastInvoice?.invoice.invoiceNumber || undefined },
  ];

  const numberOf = (number: string) => number || (de ? "Noch ohne Nummer" : "No number yet");
  const invoiceColumns: DataTableColumn<InvoiceDirectoryRow>[] = [
    {
      key: "invoice",
      header: de ? "Rechnung" : "Invoice",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.invoice.invoiceNumber ? undefined : "text-ink-muted"}>{numberOf(row.invoice.invoiceNumber)}</span>}
            href={`/invoices/${row.invoice.id}`}
            sub={[row.dateLabel, row.invoice.projectReference?.trim()].filter(Boolean).join(", ")}
            aside={(
              <>
                {row.invoice.invoiceKind === "advance" && <KindBadge>{de ? "Abschlag" : "Advance"}</KindBadge>}
                {row.invoice.invoiceKind === "final" && <KindBadge>{de ? "Schlussrechnung" : "Final invoice"}</KindBadge>}
              </>
            )}
          />
          <span className="mt-2.5 flex items-start justify-between gap-3 md:hidden">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{statusOf(row)}</span>
            <span className="flex flex-col items-end">{amountOf(row)}</span>
          </span>
        </>
      ),
    },
    { key: "status", header: "Status", width: "11rem", mobile: "hide", render: (row) => <span className="flex flex-col items-start gap-1">{statusOf(row)}</span> },
    { key: "total", header: de ? "Betrag" : "Amount", numeric: true, width: "10rem", mobile: "hide", render: (row) => <span className="flex flex-col items-end">{amountOf(row)}</span> },
  ];
  function statusOf(row: InvoiceDirectoryRow) {
    return (
      <>
        <StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>
        {(row.status.key === "open" || row.status.key === "overdue" || row.status.key === "partial") && (
          <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">{de ? "fällig" : "due"} {row.dueLabel}</span>
        )}
      </>
    );
  }
  function amountOf(row: InvoiceDirectoryRow) {
    const code = row.invoice.currency ?? currency;
    return (
      <>
        <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{formatMoney(row.balance.effectiveTotal, code, locale)}</span>
        {row.balance.isPartiallyPaid && <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">{formatMoney(row.balance.remainingAmount, code, locale)} {de ? "offen" : "open"}</span>}
      </>
    );
  }
  const shownInvoices = showAllInvoices ? invoiceRows : invoiceRows.slice(0, INVOICES_SHOWN);

  const otherCount = creditNotes.length + declarations.length + series.length;

  return (
    <Page>
      <PageHeader
        variant="entity"
        title={customer.name || t(language, "customers.new")}
        initials={initialsOf(customer.name) || "K"}
        description={hasDocuments
          ? (de ? "Rechnungen, Angebote und Stammdaten dieses Kunden." : "This customer's invoices, quotes and details.")
          : (de ? "Tragen Sie die Kundendaten ein. Sie werden automatisch gespeichert." : "Enter the customer's details. They are saved automatically.")}
        meta={[email && breakableEmail(email), customer.phone?.trim()].filter(Boolean)}
        actions={<>
          {mailReady && email && <LinkButton href={`/mail?neu=${encodeURIComponent(email)}`}>{de ? "E-Mail schreiben" : "Write email"}</LinkButton>}
          <Button variant="primary" onClick={() => writeFor("invoice")}>{de ? "Rechnung schreiben" : "Write invoice"}</Button>
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${name}`}
            items={[
              { label: de ? "Angebot schreiben" : "Write quote", onSelect: () => writeFor("quote") },
              mailReady && !!email && { kind: "link", label: de ? "E-Mails anzeigen" : "Show emails", href: `/mail?kontakt=${encodeURIComponent(email)}` },
              { kind: "separator" },
              { label: de ? "Kunde löschen …" : "Delete customer …", tone: "danger", onSelect: () => setShowDelete(true) },
            ]}
          />
        </>}
      />

      {invoiceRows.length > 0 && <KeyFigures items={figures} />}

      {invoiceRows.length > 0 && (
        <Section title={de ? "Rechnungen" : "Invoices"} headingId="kunde-rechnungen" summary={invoiceRows.length > INVOICES_SHOWN && !showAllInvoices ? (de ? `Die letzten ${INVOICES_SHOWN} von ${invoiceRows.length}.` : `The latest ${INVOICES_SHOWN} of ${invoiceRows.length}.`) : undefined}>
          <DataTable
            caption={de ? `Rechnungen an ${name}` : `Invoices to ${name}`}
            columns={invoiceColumns}
            rows={shownInvoices}
            rowKey={(row) => row.invoice.id}
            rowHref={(row) => `/invoices/${row.invoice.id}`}
          />
          {invoiceRows.length > INVOICES_SHOWN && (
            <div>
              <Button variant="quiet" onClick={() => setShowAllInvoices((value) => !value)}>
                {showAllInvoices ? (de ? "Weniger zeigen" : "Show fewer") : (de ? `Alle ${invoiceRows.length} Rechnungen zeigen` : `Show all ${invoiceRows.length} invoices`)}
              </Button>
            </div>
          )}
        </Section>
      )}

      {quotes.length > 0 && (
        <Section title={de ? "Angebote" : "Quotes"} headingId="kunde-angebote">
          <ListRows label={de ? `Angebote an ${name}` : `Quotes to ${name}`}>
            {quotes.map((quote) => {
              const status = quoteStatus(quote, today, language);
              return (
                <ListRow
                  key={quote.id}
                  title={<span className={quote.invoiceNumber ? undefined : "text-ink-muted"}>{numberOf(quote.invoiceNumber)}</span>}
                  href={`/quotes/${quote.id}`}
                  sub={[quote.invoiceDate ? formatDay(quote.invoiceDate, locale) : "", quote.projectReference?.trim()].filter(Boolean).join(", ") || undefined}
                  value={formatMoney(computeInvoiceTotals(quote).total, quote.currency ?? currency, locale)}
                  status={<StatusPill tone={status.tone}>{status.label}</StatusPill>}
                />
              );
            })}
          </ListRows>
        </Section>
      )}

      {otherCount > 0 && (
        <Section title={de ? "Weitere Dokumente" : "Other documents"} headingId="kunde-weitere">
          <ListRows label={de ? `Weitere Dokumente zu ${name}` : `Other documents for ${name}`}>
            {creditNotes.map((note) => (
              <ListRow
                key={note.id}
                title={note.creditNoteNumber || (de ? "Noch ohne Nummer" : "No number yet")}
                href={`/credit-notes/${note.id}`}
                sub={[
                  note.type === "storno" ? (de ? "Storno" : "Cancellation") : (de ? "Gutschrift" : "Credit note"),
                  note.linkedInvoiceNumber ? `${de ? "zu" : "for"} ${note.linkedInvoiceNumber}` : "",
                  note.creditNoteDate ? formatDay(note.creditNoteDate, locale) : "",
                ].filter(Boolean).join(", ")}
                value={`− ${formatMoney(note.amount, currency, locale)}`}
              />
            ))}
            {series.map((item) => (
              <ListRow
                key={item.id}
                title={item.name || (de ? "Wiederkehrende Rechnung" : "Recurring invoice")}
                href={`/recurring/${item.id}`}
                sub={de ? `Wiederkehrende Rechnung, nächste am ${formatDay(item.nextRunDate, locale)}` : `Recurring invoice, next on ${formatDay(item.nextRunDate, locale)}`}
                status={item.active ? undefined : <StatusPill tone="muted">{de ? "Pausiert" : "Paused"}</StatusPill>}
              />
            ))}
            {declarations.map((declaration) => (
              <ListRow
                key={declaration.id}
                title={declaration.kommission.trim() || (de ? "Ohne Bauvorhaben" : "No project")}
                href={`/fachunternehmer/${declaration.id}`}
                sub={[de ? "Fachunternehmererklärung" : "Contractor declaration", declaration.date ? formatDay(declaration.date, locale) : ""].filter(Boolean).join(", ")}
              />
            ))}
          </ListRows>
        </Section>
      )}

      <FormPage>
        <FormSection
          title={hasDocuments ? (de ? "Stammdaten" : "Details") : t(language, "customers.basicInfo")}
          description={de ? "Wird in neue Rechnungen an diesen Kunden übernommen. Bestehende Rechnungen bleiben, wie sie sind." : "Filled into new invoices to this customer. Existing invoices stay as they are."}
        >
          <Field label={t(language, "customers.name")}>
            <Input value={customer.name} onChange={(e) => save({ ...customer, name: e.target.value })} placeholder={de ? "Firma oder Personenname" : "Company or person name"} />
          </Field>
          <Field label={t(language, "customers.salutation")}>
            <Input value={customer.salutation || ""} onChange={(e) => save({ ...customer, salutation: e.target.value })} placeholder="z. B. Sehr geehrte Damen und Herren" />
          </Field>
          <Field label={t(language, "customers.email")}>
            <Input type="email" value={customer.email || ""} onChange={(e) => save({ ...customer, email: e.target.value })} placeholder="name@beispiel.de" />
          </Field>
          <Field label={t(language, "customers.phone")}>
            <Input type="tel" value={customer.phone || ""} onChange={(e) => save({ ...customer, phone: e.target.value })} placeholder="+49 30 1234567" />
          </Field>
          <Field label={t(language, "customers.taxId")}>
            <Input value={customer.taxId || ""} onChange={(e) => save({ ...customer, taxId: e.target.value })} placeholder="DE123456789" />
          </Field>
          <Field label="Leitweg-ID (nur für Behörden)" hint="Für die XRechnung an öffentliche Auftraggeber. Wird in jede neue Rechnung an diesen Kunden übernommen.">
            <Input value={customer.buyerReference || ""} onChange={(e) => save({ ...customer, buyerReference: e.target.value || undefined })} placeholder="z. B. 991-01234-56" />
          </Field>
          <div className="@md:col-span-2">
            <Choice
              label="Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)"
              hint="Für Bauunternehmen, denen Sie Bauleistungen ohne Umsatzsteuer berechnen. Rechnungen und Angebote an diesen Kunden starten ohne Umsatzsteuer und mit dem Pflichthinweis."
              checked={customer.reverseCharge === true}
              onChange={(e) => save({ ...customer, reverseCharge: e.target.checked || undefined })}
            />
          </div>
        </FormSection>

        <FormSection title={t(language, "customers.addressContact")}>
          <Field label={t(language, "customers.address")}>
            <Textarea rows={3} value={customer.address} onChange={(e) => save({ ...customer, address: e.target.value })} placeholder={de ? "Straße, PLZ Ort" : "Street, city, country"} />
          </Field>
          <Field label={t(language, "customers.contact")}>
            <Textarea rows={3} value={customer.contact} onChange={(e) => save({ ...customer, contact: e.target.value })} placeholder={de ? "Ansprechpartner, Abteilung usw." : "Contact person, department, etc."} />
          </Field>
        </FormSection>

        <FormSection title={t(language, "customers.notes")} description={de ? "Nur für Sie. Erscheint nicht auf Rechnungen." : "Only for you. Not printed on invoices."} columns={1}>
          <Field label={t(language, "customers.notes")} hideLabel>
            <Textarea rows={3} value={customer.notes || ""} onChange={(e) => save({ ...customer, notes: e.target.value })} placeholder={de ? "Interne Notizen zu diesem Kunden" : "Internal notes about this customer"} />
          </Field>
        </FormSection>

        <RecordStamp>
          {t(language, "common.created")} {new Date(customer.createdAt).toLocaleString(locale)}, {t(language, "common.updated").toLocaleLowerCase(locale)} {new Date(customer.updatedAt).toLocaleString(locale)}
        </RecordStamp>
      </FormPage>

      <ConfirmDialog
        open={showDelete}
        onClose={() => setShowDelete(false)}
        onConfirm={() => { deleteCustomer(adapter, id); window.location.assign("/customers"); }}
        title={t(language, "customers.deleteTitle")}
        description={t(language, "customers.deleteDescriptionLong")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
