"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SearchInput } from "@/components/ui/Input";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterControl } from "@/components/ui/FormLayout";
import { ListRow, ListRows } from "@/components/ui/List";
import { EmptyState, LoadingState, Page, PageHeader, Section } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { StatusPill } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { t } from "@/lib/i18n";
import { todayLocalISO } from "@/lib/date";
import { formatDay } from "@/components/invoiceStatus";
import type { RecurringInvoice } from "@/lib/domain";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { createRecurringInvoice, deleteRecurringInvoice, generateInvoiceFromRecurring } from "@/lib/storage/store";
import { frequencyLabel, netPerRun, nextRunInWords, scheduleState } from "./schedule";

/*
 * Wiederkehrende Rechnungen: when is the next invoice due. Due schedules stand on top with „Rechnung erstellen“
 * beside them; below, every schedule sorted by its next run (paused ones last): the date, how far away it is, and
 * whether Helferlein creates the draft itself or reminds you.
 */

export default function RecurringPage() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const today = todayLocalISO();

  const schedules = useMemo(() => [...(data?.recurringInvoices ?? [])]
    .map((ri) => ({ ri, state: scheduleState(ri, today, language) }))
    .sort((a, b) => Number(!a.ri.active) - Number(!b.ri.active) || (a.ri.nextRunDate || "").localeCompare(b.ri.nextRunDate || "")),
  [data?.recurringInvoices, today, language]);
  type Row = (typeof schedules)[number];
  const visible = useMemo(() => {
    const q = deferredSearch.trim().toLocaleLowerCase(locale);
    if (!q) return schedules;
    return schedules.filter(({ ri }) => ri.name.toLocaleLowerCase(locale).includes(q) || ri.recipient.name.toLocaleLowerCase(locale).includes(q));
  }, [schedules, deferredSearch, locale]);
  const due = schedules.filter(({ state }) => state.key === "due");

  const handleCreate = () => {
    if (!adapter) return;
    const recurring = createRecurringInvoice(adapter);
    window.location.assign(`/recurring/${recurring.id}`);
  };
  const handleGenerate = (id: string, expectedNextRunDate: string) => {
    if (!adapter) return;
    const invoice = generateInvoiceFromRecurring(adapter, id, expectedNextRunDate);
    if (invoice) window.location.assign(`/invoices/${invoice.id}`);
  };
  const nameOf = (ri: RecurringInvoice) => ri.name || t(language, "common.unnamed");
  const positions = (ri: RecurringInvoice) => `${ri.lineItems.length} ${de ? (ri.lineItems.length === 1 ? "Position" : "Positionen") : (ri.lineItems.length === 1 ? "item" : "items")}`;
  const nextRun = ({ ri, state }: Row) => (
    <>
      <span className="font-sans text-lg whitespace-nowrap text-ink tabular-nums">{formatDay(ri.nextRunDate, locale)}</span>
      {state.key !== "paused" && (
        <span className={state.key === "due" ? "font-sans text-base whitespace-nowrap text-warn-ink" : "font-sans text-base whitespace-nowrap text-ink-muted"}>{nextRunInWords(ri.nextRunDate, today, language)}</span>
      )}
      {ri.lastRunDate && <span className="font-sans text-base whitespace-nowrap text-ink-muted">{de ? "zuletzt" : "last"} {formatDay(ri.lastRunDate, locale)}</span>}
    </>
  );
  const statusOf = ({ ri, state }: Row) => (
    <>
      <StatusPill tone={state.tone}>{state.label}</StatusPill>
      {ri.active && <span className="font-sans text-base text-ink-muted">{t(language, ri.autoGenerate ? "recurring.autoOn" : "recurring.autoOff")}</span>}
    </>
  );

  const columns: DataTableColumn<Row>[] = [
    {
      key: "name",
      header: de ? "Wiederkehrende Rechnung" : "Recurring invoice",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.ri.name ? undefined : "text-ink-muted"}>{nameOf(row.ri)}</span>}
            href={`/recurring/${row.ri.id}`}
            sub={[row.ri.recipient.name || t(language, "recurring.noRecipient"), frequencyLabel(row.ri.frequency, language)].join(", ")}
          />
          {/* Phones: next run and status in one line under the name. */}
          <span className="mt-2.5 flex items-start justify-between gap-3 md:hidden">
            <span className="flex flex-col items-start gap-1">{statusOf(row)}</span>
            <span className="flex flex-col items-end text-right">{nextRun(row)}</span>
          </span>
        </>
      ),
    },
    { key: "next", header: de ? "Nächste" : "Next", width: "8.5rem", mobile: "hide", render: (row) => <span className="flex flex-col items-start gap-0.5">{nextRun(row)}</span> },
    { key: "status", header: "Status", width: "10.5rem", mobile: "hide", render: (row) => <span className="flex flex-col items-start gap-1">{statusOf(row)}</span> },
    {
      key: "net",
      header: de ? "Netto" : "Net",
      numeric: true,
      width: "8rem",
      render: ({ ri }) => (
        <span className="flex flex-col items-end max-md:items-start">
          <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{formatMoney(netPerRun(ri), ri.currency || currency, locale)}</span>
          <span className="font-sans text-base whitespace-nowrap text-ink-muted">{positions(ri)}</span>
        </span>
      ),
    },
    {
      key: "actions",
      header: de ? "Aktionen" : "Actions",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: ({ ri, state }) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${nameOf(ri)}`}
            items={[
              state.key === "due" && { label: de ? "Rechnung erstellen" : "Create invoice", onSelect: () => handleGenerate(ri.id, ri.nextRunDate) },
              { kind: "link", label: t(language, "actions.edit"), href: `/recurring/${ri.id}` },
              { kind: "separator" },
              { label: de ? "Löschen …" : "Delete …", tone: "danger", onSelect: () => setDeleteId(ri.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  if (!data) {
    return (
      <Page>
        <PageHeader title={de ? "Wiederkehrende Rechnungen" : t(language, "recurring.title")} />
        <LoadingState label={t(language, "common.loading")} rows={3} />
      </Page>
    );
  }

  const total = data.recurringInvoices.length;
  return (
    <Page>
      <PageHeader
        title={de ? "Wiederkehrende Rechnungen" : t(language, "recurring.title")}
        description={t(language, "recurring.description")}
        actions={<Button variant="primary" onClick={handleCreate}>{t(language, "recurring.new")}</Button>}
      />
      {total === 0 ? (
        <EmptyState title={t(language, "recurring.empty").replace(/\.$/, "")} description={de ? "Legen Sie eine an, etwa für eine monatliche Wartung. Helferlein erinnert Sie, wenn die nächste Rechnung fällig ist." : "Create one, for example for a monthly service. Helferlein reminds you when the next invoice is due."} />
      ) : (
        <>
          {due.length > 0 && (
            <Section
              title={de ? "Jetzt fällig" : "Due now"}
              headingId="faellig"
              summary={de ? "Erstellen Sie die Rechnung. Sie öffnet sich als Entwurf, die Nummer vergeben Sie dort." : "Create the invoice. It opens as a draft, where you assign the number."}
            >
              <ListRows label={de ? "Fällige wiederkehrende Rechnungen" : "Due recurring invoices"}>
                {due.map(({ ri }) => (
                  <ListRow
                    key={ri.id}
                    title={nameOf(ri)}
                    href={`/recurring/${ri.id}`}
                    sub={[ri.recipient.name || t(language, "recurring.noRecipient"), `${de ? "fällig am" : "due on"} ${formatDay(ri.nextRunDate, locale)}`].join(", ")}
                    value={formatMoney(netPerRun(ri), ri.currency || currency, locale)}
                    status={<span className="font-sans text-base text-ink-muted">{de ? "netto" : "net"}</span>}
                    action={<Button size="sm" onClick={() => handleGenerate(ri.id, ri.nextRunDate)} aria-label={`${de ? "Rechnung erstellen" : "Create invoice"}: ${nameOf(ri)}`}>{de ? "Rechnung erstellen" : "Create invoice"}</Button>}
                  />
                ))}
              </ListRows>
            </Section>
          )}
          <Section title={due.length > 0 ? (de ? "Alle" : "All") : undefined} headingId="alle" aria-label={de ? "Verzeichnis" : "Directory"}>
            <FilterBar label={de ? "Wiederkehrende Rechnungen filtern" : "Filter recurring invoices"} aside={<span>{visible.length} {de ? "Einträge" : "entries"}</span>} reset={{ active: Boolean(search), label: de ? "Zurücksetzen" : "Reset", onReset: () => setSearch("") }}>
              <FilterControl width="grow">
                <Field label={de ? "Suchen" : "Search"} hideLabel>
                  <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Name oder Kunde" : "Name or customer"} />
                </Field>
              </FilterControl>
            </FilterBar>
            <DataTable
              caption={de ? "Wiederkehrende Rechnungen" : "Recurring invoices"}
              columns={columns}
              rows={visible}
              rowKey={(row) => row.ri.id}
              rowHref={(row) => `/recurring/${row.ri.id}`}
              empty={de ? "Keine passende Serie. Ändern Sie die Suche." : t(language, "common.noResults")}
            />
          </Section>
        </>
      )}

      <ConfirmDialog
        open={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={() => { if (adapter && deleteId) { deleteRecurringInvoice(adapter, deleteId); setDeleteId(null); } }}
        returnFocusSelector="#inhalt"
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
