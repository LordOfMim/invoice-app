"use client";

import { use, useMemo, useState } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Choice, Field } from "@/components/ui/Field";
import { FormPage, FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { ListRow, ListRows } from "@/components/ui/List";
import { Card, CardZone, EmptyState, KeyFigures, LoadingState, Page, PageHeader, RecordStamp, Section, TextLink, initialsOf } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { StatusPill } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { usePageCrumb } from "@/components/shell/AppShell";
import { formatDay } from "@/components/invoiceStatus";
import { t } from "@/lib/i18n";
import { computeLineTotal } from "@/lib/calc";
import { todayLocalISO } from "@/lib/date";
import { formatMoney, roundMoney } from "@/lib/money";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { usePersistedData } from "@/lib/storage/useStore";
import { deleteRecurringInvoice, generateInvoiceFromRecurring, listCustomers, upsertRecurringInvoice } from "@/lib/storage/store";
import { createDefaultLineItem } from "@/lib/defaults";
import type { RecurringInvoice, RecurringFrequency } from "@/lib/domain";
import { frequencyLabel, netPerRun, nextRunInWords, scheduleState } from "../schedule";

/*
 * One recurring invoice: the schedule at a glance (next invoice, rhythm, net per invoice), then what each invoice
 * contains, then the invoices created so far. „Rechnung jetzt erstellen“ creates the next run at once.
 */

const CREATED_SHOWN = 6;

export default function RecurringEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const [showDelete, setShowDelete] = useState(false);
  const recurring = useMemo(() => data?.recurringInvoices.find((ri) => ri.id === id) ?? null, [data?.recurringInvoices, id]);
  usePageCrumb(recurring ? recurring.name || t(language, "common.unnamed") : null);
  const customers = adapter ? listCustomers(adapter) : [];
  const today = todayLocalISO();
  const directory = useMemo(() => createInvoiceDirectory(), []);
  const created = useMemo(() => directory
    .rows((data?.invoices ?? []).filter((invoice) => invoice.recurringInvoiceId === id), data?.creditNotes ?? [], locale, language, today)
    .sort((a, b) => (b.invoice.invoiceDate || "").localeCompare(a.invoice.invoiceDate || "")),
  [directory, data?.invoices, data?.creditNotes, id, locale, language, today]);

  if (!adapter || !data) {
    return (
      <Page>
        <LoadingState label={t(language, "common.loading")} rows={5} />
      </Page>
    );
  }

  if (!recurring) {
    return (
      <Page>
        <EmptyState
          title={t(language, "recurring.notFound").replace(/\.$/, "")}
          description={de ? "Vielleicht wurde sie gelöscht. Die übrigen finden Sie in der Übersicht." : "It may have been deleted. The others are in the list."}
          action={<LinkButton href="/recurring">{t(language, "recurring.back")}</LinkButton>}
        />
      </Page>
    );
  }

  const save = (next: RecurringInvoice) => upsertRecurringInvoice(adapter, next);
  const updateLine = (lineId: string, patch: Partial<RecurringInvoice["lineItems"][number]>) =>
    save({ ...recurring, lineItems: recurring.lineItems.map((x) => (x.id === lineId ? { ...x, ...patch } : x)) });

  const handleGenerate = () => {
    const invoice = generateInvoiceFromRecurring(adapter, id, recurring.nextRunDate);
    if (invoice) window.location.assign(`/invoices/${invoice.id}`);
  };

  // A linked customer is read from the profile at every run (`writeRecurringRun`); the copy kept here only matters
  // once the link is removed, so it is refreshed then and the series goes on with the last known recipient.
  const linkedCustomer = recurring.customerId ? customers.find((c) => c.id === recurring.customerId) : undefined;
  const handleSelectCustomer = (customerId: string) => {
    const customer = customers.find((c) => c.id === (customerId || recurring.customerId));
    if (!customerId) {
      save({ ...recurring, customerId: undefined, recipient: customer ? { salutation: customer.salutation, name: customer.name, address: customer.address, contact: customer.contact } : recurring.recipient });
      return;
    }
    if (!customer) return;
    save({ ...recurring, customerId, recipient: { salutation: customer.salutation, name: customer.name, address: customer.address, contact: customer.contact } });
  };

  const state = scheduleState(recurring, today, language);
  const money = (amount: number) => formatMoney(amount, recurring.currency || currency, locale);
  const name = recurring.name || t(language, "common.unnamed");
  const positions = `${recurring.lineItems.length} ${de ? (recurring.lineItems.length === 1 ? "Position" : "Positionen") : (recurring.lineItems.length === 1 ? "item" : "items")}`;

  return (
    <Page>
      <PageHeader
        variant="entity"
        title={recurring.name || t(language, "recurring.new")}
        initials={initialsOf(recurring.name) || "WR"}
        status={<StatusPill tone={state.tone}>{state.label}</StatusPill>}
        description={recurring.active
          ? (de ? `Nächste Rechnung am ${formatDay(recurring.nextRunDate, locale)}, ${nextRunInWords(recurring.nextRunDate, today, language)}.` : `Next invoice on ${formatDay(recurring.nextRunDate, locale)}, ${nextRunInWords(recurring.nextRunDate, today, language)}.`)
          : (de ? "Pausiert. Es entsteht keine Rechnung und keine Erinnerung, bis Sie „Aktiv“ wieder anhaken." : "Paused. No invoice and no reminder until you tick „Active“ again.")}
        actions={<>
          <Button variant="primary" onClick={handleGenerate}>{de ? "Rechnung jetzt erstellen" : "Create invoice now"}</Button>
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${name}`}
            items={[
              { label: recurring.active ? (de ? "Pausieren" : "Pause") : (de ? "Fortsetzen" : "Resume"), onSelect: () => save({ ...recurring, active: !recurring.active }) },
              { kind: "separator" },
              { label: de ? "Löschen …" : "Delete …", tone: "danger", onSelect: () => setShowDelete(true) },
            ]}
          />
        </>}
      />

      <KeyFigures
        items={[
          { label: de ? "Nächste Rechnung" : "Next invoice", value: formatDay(recurring.nextRunDate, locale), tone: state.key === "due" ? "attention" : "neutral", hint: recurring.active ? nextRunInWords(recurring.nextRunDate, today, language) : t(language, "recurring.paused") },
          { label: t(language, "recurring.frequency"), value: frequencyLabel(recurring.frequency, language), hint: recurring.autoGenerate ? t(language, "recurring.autoOn") : t(language, "recurring.autoOff") },
          { label: de ? "Netto je Rechnung" : "Net per invoice", value: money(netPerRun(recurring)), hint: positions },
          { label: de ? "Bisher erstellt" : "Created so far", value: String(created.length), hint: recurring.lastRunDate ? `${de ? "zuletzt am" : "last on"} ${formatDay(recurring.lastRunDate, locale)}` : (de ? "noch keine Rechnung" : "no invoice yet") },
        ]}
      />

      <FormPage>
        <FormSection title={t(language, "recurring.settings")} description={de ? "Wann und wie oft eine neue Rechnung entsteht. Änderungen werden automatisch gespeichert." : "When and how often a new invoice is created. Changes are saved automatically."}>
          <Field label={t(language, "recurring.name")}>
            <Input value={recurring.name} onChange={(e) => save({ ...recurring, name: e.target.value })} placeholder={de ? "z. B. Monatliche Wartung, Kunde A" : "e.g. Monthly retainer, client A"} />
          </Field>
          <Field label={t(language, "recurring.frequency")}>
            <Select value={recurring.frequency} onChange={(e) => save({ ...recurring, frequency: e.target.value as RecurringFrequency })}>
              <option value="monthly">{t(language, "recurring.monthly")}</option>
              <option value="quarterly">{t(language, "recurring.quarterly")}</option>
              <option value="yearly">{t(language, "recurring.yearly")}</option>
            </Select>
          </Field>
          <Field label={t(language, "recurring.nextRun")}>
            <Input type="date" value={recurring.nextRunDate} onChange={(e) => save({ ...recurring, nextRunDate: e.target.value, anchorDay: undefined /* a date chosen by hand becomes the new day of the month */ })} />
          </Field>
          <Field label={t(language, "recurring.reminder")} hint={t(language, "recurring.daysBeforeNextRun")}>
            <Input type="number" min="0" value={String(recurring.reminderDays)} onChange={(e) => save({ ...recurring, reminderDays: parseInt(e.target.value) || 0 })} />
          </Field>
          <div className="flex flex-col gap-1 @md:col-span-2">
            <Choice label={t(language, "recurring.active")} checked={recurring.active} onChange={(e) => save({ ...recurring, active: e.target.checked })} />
            <Choice label={t(language, "recurring.autoGenerate")} hint={t(language, "recurring.autoGenerateHint")} checked={recurring.autoGenerate} onChange={(e) => save({ ...recurring, autoGenerate: e.target.checked })} />
          </div>
        </FormSection>

        <FormSection title={recurring.texts.recipientHeading || (de ? "Empfänger" : "Recipient")}>
          {customers.length > 0 && (
            <Field label={de ? "Aus Kundenliste übernehmen" : "Fill from customer list"} className="@md:col-span-2">
              <Select value={recurring.customerId || ""} onChange={(e) => handleSelectCustomer(e.target.value)}>
                <option value="">{linkedCustomer ? (de ? "Ohne Kundenprofil, Empfänger hier eingeben" : "Without customer profile, enter here") : `${t(language, "actions.selectCustomer")} …`}</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
          )}
          {linkedCustomer ? (
            <div className="flex min-w-0 flex-col gap-2 @md:col-span-2">
              <div className="flex min-w-0 flex-col gap-0.5 font-sans text-lg text-ink-body">
                <p className="font-medium text-ink">{linkedCustomer.name || t(language, "common.unnamed")}</p>
                {linkedCustomer.address.trim() && <p className="whitespace-pre-line">{linkedCustomer.address.trim()}</p>}
                {linkedCustomer.contact.trim() && <p className="whitespace-pre-line">{linkedCustomer.contact.trim()}</p>}
              </div>
              <p className="font-sans text-base tracking-snug text-ink-muted">
                {de ? "Jede Rechnung dieser Serie übernimmt den Empfänger beim Erstellen aus dem Kundenprofil, auch Leitweg-ID, USt-IdNr., Ausgabe und Zahlungsziel. " : "Every invoice of this series takes the recipient from the customer profile when it is created. "}
                <TextLink href={`/customers/${linkedCustomer.id}`}>{de ? "Im Kundenprofil ändern" : "Change in customer profile"}</TextLink>
              </p>
            </div>
          ) : (
            <>
              <Field label={t(language, "common.name")} className="@md:col-span-2">
                <Input value={recurring.recipient.name} onChange={(e) => save({ ...recurring, recipient: { ...recurring.recipient, name: e.target.value } })} />
              </Field>
              <Field label={t(language, "customers.address")}>
                <Textarea rows={3} value={recurring.recipient.address} onChange={(e) => save({ ...recurring, recipient: { ...recurring.recipient, address: e.target.value } })} />
              </Field>
              <Field label={t(language, "customers.contact")}>
                <Textarea rows={3} value={recurring.recipient.contact} onChange={(e) => save({ ...recurring, recipient: { ...recurring.recipient, contact: e.target.value } })} />
              </Field>
            </>
          )}
        </FormSection>

        <FormSection title={de ? "Positionen" : "Line items"} description={de ? "Mengen und Preise mit Komma eingeben, z. B. 12,50." : "Enter quantities and prices with a comma or dot."} columns={1}>
          <Card>
            {recurring.lineItems.length === 0 && (
              <CardZone><p className="font-sans text-lg text-ink-muted">{de ? "Noch keine Positionen." : "No line items yet."}</p></CardZone>
            )}
            {recurring.lineItems.map((li, idx) => (
              <CardZone key={li.id} className="@container">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="w-7 shrink-0 pt-9 font-mono text-sm font-medium text-ink-muted tabular-nums">{String(idx + 1).padStart(2, "0")}</span>
                  <div className="grid min-w-0 flex-1 gap-3 @xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
                    <Field label={de ? "Beschreibung" : "Description"}>
                      <Textarea rows={2} value={li.description} onChange={(e) => updateLine(li.id, { description: e.target.value })} />
                    </Field>
                    <Field label={de ? "Menge" : "Quantity"}>
                      <DecimalInput value={li.quantity} onValueChange={(quantity) => updateLine(li.id, { quantity: quantity ?? 0 })} />
                    </Field>
                    <Field label={de ? "Einzelpreis" : "Unit price"} hint={`${de ? "Netto" : "Net"} ${money(computeLineTotal(li).net)}`}>
                      <DecimalInput value={li.unitPrice} onValueChange={(unitPrice) => updateLine(li.id, { unitPrice: unitPrice ?? 0 })} />
                    </Field>
                    <Field label={de ? "MwSt. %" : "Tax %"}>
                      <DecimalInput allowEmpty value={li.taxRate === undefined ? undefined : roundMoney(li.taxRate * 100)} onValueChange={(percent) => updateLine(li.id, { taxRate: percent === undefined ? undefined : percent / 100 })} />
                    </Field>
                  </div>
                  <div className="shrink-0 pt-7">
                    <Button size="sm" variant="ghost" className="text-danger-ink hover:bg-danger-tint" aria-label={de ? `Position ${idx + 1} entfernen` : `Remove line ${idx + 1}`} onClick={() => save({ ...recurring, lineItems: recurring.lineItems.filter((x) => x.id !== li.id) })}>
                      {t(language, "actions.remove")}
                    </Button>
                  </div>
                </div>
              </CardZone>
            ))}
          </Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button onClick={() => save({ ...recurring, lineItems: [...recurring.lineItems, createDefaultLineItem(data.settings.defaultTaxRate)] })}>{de ? "Position hinzufügen" : "Add line item"}</Button>
            {recurring.lineItems.length > 0 && (
              <span className="font-sans text-lg text-ink-muted">
                {de ? "Netto je Rechnung" : "Net per invoice"} <span className="font-medium text-ink tabular-nums">{money(netPerRun(recurring))}</span>
              </span>
            )}
          </div>
        </FormSection>

        <FormSection title={recurring.texts.footerHeading || (de ? "Fußtext" : "Footer text")} description={de ? "Steht auf jeder Rechnung, die hier entsteht." : "Printed on every invoice created here."} columns={1}>
          <Field label={recurring.texts.footerHeading || (de ? "Fußtext" : "Footer text")} hideLabel>
            <Textarea rows={4} value={recurring.footerText} onChange={(e) => save({ ...recurring, footerText: e.target.value })} />
          </Field>
        </FormSection>

        <RecordStamp>
          {t(language, "common.created")} {new Date(recurring.createdAt).toLocaleString(locale)}, {t(language, "common.updated").toLocaleLowerCase(locale)} {new Date(recurring.updatedAt).toLocaleString(locale)}
        </RecordStamp>
      </FormPage>

      {created.length > 0 && (
        <Section
          title={de ? "Erstellte Rechnungen" : "Created invoices"}
          headingId="erstellt"
          summary={created.length > CREATED_SHOWN ? (de ? `Die letzten ${CREATED_SHOWN} von ${created.length}.` : `The latest ${CREATED_SHOWN} of ${created.length}.`) : undefined}
        >
          <ListRows label={de ? `Aus ${name} erstellte Rechnungen` : `Invoices created from ${name}`}>
            {created.slice(0, CREATED_SHOWN).map((row) => (
              <ListRow
                key={row.invoice.id}
                title={<span className={row.invoice.invoiceNumber ? undefined : "text-ink-muted"}>{row.invoice.invoiceNumber || (de ? "Noch ohne Nummer" : "No number yet")}</span>}
                href={`/invoices/${row.invoice.id}`}
                sub={row.dateLabel}
                value={formatMoney(row.balance.effectiveTotal, row.invoice.currency ?? currency, locale)}
                status={<StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>}
              />
            ))}
          </ListRows>
        </Section>
      )}

      <ConfirmDialog
        open={showDelete}
        onClose={() => setShowDelete(false)}
        onConfirm={() => { deleteRecurringInvoice(adapter, id); window.location.assign("/recurring"); }}
        title={t(language, "recurring.deleteTitle")}
        description={t(language, "recurring.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
