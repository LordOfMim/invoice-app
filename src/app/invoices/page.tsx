"use client";

import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button, LinkButton } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/Input";
import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { DataTable, Pagination, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterChips, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { DashedBadge, KindBadge, StatusPill } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { t } from "@/lib/i18n";
import { createInvoiceDirectory, type InvoiceDirectoryRow as Row } from "@/lib/invoiceDirectory";
import { dateToLocalISO, todayLocalISO } from "@/lib/date";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { createInvoice, deleteInvoice, duplicateInvoiceById, togglePaid } from "@/lib/storage/store";
import type { Language } from "@/lib/domain";

/*
 * Rechnungen — find an invoice and act on it. One status filter with counts (what is open, what is overdue), search,
 * period and order in one row; every row is the invoice (whole row opens it), the customer leads, amount and status
 * sit right, the rest is behind „…“. The sum of what is shown stands below the list. „Neue Rechnung“ lives in the
 * header bar; the overview links here with `?status=…`.
 */

type SortKey = "date" | "number" | "total";
type FilterKey = "all" | "unpaid" | "overdue" | "paid" | "draft" | "cancelled";
type PeriodKey = "all" | "thisMonth" | "lastMonth" | "thisQuarter" | "thisYear" | "lastYear";
const PAGE_SIZE = 50;
const FILTER_KEYS: readonly FilterKey[] = ["all", "unpaid", "overdue", "paid", "draft", "cancelled"];

/** Inclusive date range [from, to] of a period around today (YYYY-MM-DD), or null for all time. */
function periodRange(period: PeriodKey, today: string): [string, string] | null {
  if (period === "all") return null;
  const [year, month] = today.split("-").map(Number);
  const day = (y: number, m: number, d: number) => dateToLocalISO(new Date(y, m, d));
  switch (period) {
    case "thisMonth": return [day(year, month - 1, 1), day(year, month, 0)];
    case "lastMonth": return [day(year, month - 2, 1), day(year, month - 1, 0)];
    case "thisQuarter": {
      const first = Math.floor((month - 1) / 3) * 3;
      return [day(year, first, 1), day(year, first + 3, 0)];
    }
    case "thisYear": return [day(year, 0, 1), day(year, 11, 31)];
    case "lastYear": return [day(year - 1, 0, 1), day(year - 1, 11, 31)];
  }
}

/** Amounts per currency, joined („1.200,00 € + 80,00 USD“); invoices in other currencies are never added up. */
function sumByCurrency(entries: { amount: number; currency: string }[], locale: string, fallback: string) {
  const sums = new Map<string, number>();
  for (const entry of entries) sums.set(entry.currency, (sums.get(entry.currency) ?? 0) + entry.amount);
  if (sums.size === 0) return formatMoney(0, fallback, locale);
  return [...sums].map(([code, amount]) => formatMoney(amount, code, locale)).join(" + ");
}

function matchesStatus(row: Row, key: FilterKey) {
  if (key === "paid") return row.status.key === "paid";
  if (key === "draft") return row.status.key === "draft";
  if (key === "unpaid") return row.status.key !== "draft" && row.status.key !== "cancelled" && !row.balance.isFullyPaid;
  // Same rule as the overview's „Überfällig“ figure, which links here: partly paid invoices past their due date count.
  if (key === "overdue") return row.status.key !== "draft" && row.status.key !== "cancelled" && row.balance.isOverdue;
  if (key === "cancelled") return row.status.key === "cancelled";
  return true;
}

const plural = (de: boolean, count: number) => (de ? (count === 1 ? "Rechnung" : "Rechnungen") : (count === 1 ? "invoice" : "invoices"));

function InvoicesLoading({ language }: { language: Language }) {
  return (
    <Page>
      <PageHeader title={t(language, "invoices.title")} />
      <LoadingState label={t(language, "common.loading")} rows={6} />
    </Page>
  );
}

export default function InvoicesPage() {
  // The status filter comes from the address (`?status=overdue` from the start page), which is only known in the browser.
  return (
    <Suspense fallback={<InvoicesLoading language="de" />}>
      <InvoicesDirectory />
    </Suspense>
  );
}

function InvoicesDirectory() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";

  const searchParams = useSearchParams();
  const statusParam = searchParams.get("status");
  const filterKey: FilterKey = FILTER_KEYS.includes(statusParam as FilterKey) ? statusParam as FilterKey : "all";
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [period, setPeriod] = useState<PeriodKey>("all");
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  // The status filter lives in the address, so „Zurück“ from an invoice returns to the same filtered list.
  const setFilterKey = (key: FilterKey) => {
    const params = new URLSearchParams(searchParams.toString());
    if (key === "all") params.delete("status");
    else params.set("status", key);
    const search = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
    setPage(1);
  };

  const directory = useMemo(() => createInvoiceDirectory(), []);
  const today = todayLocalISO();
  const rows = useMemo(() => directory.rows(data?.invoices ?? [], data?.creditNotes ?? [], locale, language, today), [directory, data?.invoices, data?.creditNotes, locale, language, today]);

  // Search and period first; the status counts show what each choice holds within them.
  const scoped = useMemo(() => {
    const range = periodRange(period, today);
    const normalizedQuery = deferredQuery.trim().toLocaleLowerCase(locale);
    return rows.filter(({ invoice, searchText }) => {
      if (range && !(invoice.invoiceDate >= range[0] && invoice.invoiceDate <= range[1])) return false;
      return !normalizedQuery || searchText.includes(normalizedQuery);
    });
  }, [rows, period, today, deferredQuery, locale]);

  const counts = useMemo(() => Object.fromEntries(FILTER_KEYS.map((key) => [key, scoped.filter((row) => matchesStatus(row, key)).length])) as Record<FilterKey, number>, [scoped]);

  const invoices = useMemo(() => scoped.filter((row) => matchesStatus(row, filterKey)).sort((a, b) => {
    if (sortKey === "number") return (a.invoice.invoiceNumber || "").localeCompare(b.invoice.invoiceNumber || "");
    if (sortKey === "total") return b.balance.effectiveTotal - a.balance.effectiveTotal;
    return (b.invoice.invoiceDate || "").localeCompare(a.invoice.invoiceDate || "");
  }), [scoped, filterKey, sortKey]);

  const pageCount = Math.max(1, Math.ceil(invoices.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleInvoices = invoices.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const filtersActive = query !== "" || filterKey !== "all" || period !== "all";

  const createNew = () => {
    if (!adapter) return;
    const created = createInvoice(adapter);
    window.location.assign(`/invoices/${created.id}`);
  };

  const numberOf = (row: Row) => row.invoice.invoiceNumber || (de ? "Noch ohne Nummer" : "No number yet");
  const nameOf = (row: Row) => row.invoice.recipient.name || (de ? "Noch kein Empfänger" : "No recipient yet");
  const labelOf = (row: Row) => `${numberOf(row)}, ${nameOf(row)}`;
  const amountOf = (amount: number, row: Row) => formatMoney(amount, row.invoice.currency ?? currency, locale);

  const statusOf = (row: Row) => (
    <>
      <StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>
      {(row.status.key === "open" || row.status.key === "overdue" || row.status.key === "partial") && (
        <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">{de ? "fällig" : "due"} {row.dueLabel}</span>
      )}
    </>
  );
  const amountCell = (row: Row) => (
    <>
      <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amountOf(row.balance.effectiveTotal, row)}</span>
      {row.balance.isPartiallyPaid && <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">{amountOf(row.balance.remainingAmount, row)} {de ? "offen" : "open"}</span>}
    </>
  );

  const columns: DataTableColumn<Row>[] = [
    {
      key: "invoice",
      header: de ? "Rechnung" : "Invoice",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.invoice.recipient.name ? undefined : "text-ink-muted"}>{nameOf(row)}</span>}
            href={`/invoices/${row.invoice.id}`}
            sub={[numberOf(row), row.invoice.projectReference?.trim()].filter(Boolean).join(", ")}
            aside={(
              <>
                {row.invoice.invoiceKind === "advance" && <KindBadge>{de ? "Abschlag" : "Advance"}</KindBadge>}
                {row.invoice.invoiceKind === "final" && <KindBadge>{de ? "Schlussrechnung" : "Final invoice"}</KindBadge>}
                {(data?.settings.defaultInvoiceId ?? null) === row.invoice.id && <DashedBadge title={de ? "Vorlage für neue Rechnungen" : "Default for new invoices"}>{de ? "Standard" : "Default"}</DashedBadge>}
              </>
            )}
          />
          {/* Phones: date, status and amount in one line under the name instead of three labelled lines. */}
          <span className="mt-2.5 flex items-start justify-between gap-3 md:hidden">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{statusOf(row)}</span>
            <span className="flex flex-col items-end">{amountCell(row)}</span>
          </span>
        </>
      ),
    },
    { key: "date", header: de ? "Datum" : "Date", width: "7.5rem", mobile: "hide", render: (row) => <span className="whitespace-nowrap tabular-nums">{row.dateLabel}</span> },
    {
      key: "status",
      header: "Status",
      width: "10.5rem",
      mobile: "hide",
      render: (row) => <span className="flex flex-col items-start gap-1">{statusOf(row)}</span>,
    },
    {
      key: "total",
      header: de ? "Betrag" : "Amount",
      numeric: true,
      width: "9.5rem",
      mobile: "hide",
      render: (row) => <span className="flex flex-col items-end">{amountCell(row)}</span>,
    },
    {
      key: "actions",
      header: de ? "Aktionen" : "Actions",
      hideHeader: true,
      // The whole row opens the invoice (drafts too), so only the „…“ menu remains here.
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (row) => {
        const label = labelOf(row);
        const isDraft = row.status.key === "draft";
        return (
          <span className="flex items-center justify-end">
            <OverflowMenu
              label={`${de ? "Weitere Aktionen für" : "More actions for"} ${label}`}
              items={[
                { kind: "link", label: de ? "Öffnen" : "Open", href: `/invoices/${row.invoice.id}` },
                !isDraft && !row.balance.isFullyPaid && { label: t(language, "actions.markPaid"), onSelect: () => adapter && togglePaid(adapter, row.invoice.id) },
                {
                  label: t(language, "actions.duplicate"),
                  onSelect: () => {
                    if (!adapter) return;
                    const dup = duplicateInvoiceById(adapter, row.invoice.id);
                    if (dup) window.location.assign(`/invoices/${dup.id}`);
                  },
                },
                !isDraft && !!row.invoice.invoiceNumber.trim() && row.balance.isOverdue && { kind: "link", label: de ? "Zahlungserinnerung schreiben" : "Write payment reminder", href: `/invoices/${row.invoice.id}/reminder` },
                !isDraft && row.balance.isFullyPaid && (row.invoice.paid || (row.invoice.payments ?? []).some((payment) => payment.method === "manual_paid")) && { label: t(language, "actions.markUnpaid"), onSelect: () => adapter && togglePaid(adapter, row.invoice.id) },
                { kind: "separator" },
                { label: de ? "Rechnung löschen …" : "Delete invoice …", tone: "danger", onSelect: () => setDeleteConfirm(row.invoice.id) },
              ]}
            />
          </span>
        );
      },
    },
  ];

  const openRows = invoices.filter((row) => row.status.key !== "draft" && !row.balance.isFullyPaid);
  const footer = {
    invoice: <span className="font-sans text-lg font-medium text-ink">{de ? "Summe" : "Total"} <span className="font-normal text-ink-muted">{invoices.length} {plural(de, invoices.length)}</span></span>,
    total: (
      <span className="flex flex-col items-end">
        <span className="font-sans text-xl font-semibold text-ink">{sumByCurrency(invoices.map((row) => ({ amount: row.balance.effectiveTotal, currency: row.invoice.currency ?? currency })), locale, currency)}</span>
        {openRows.length > 0 && <span className="font-sans text-base font-normal whitespace-nowrap text-ink-muted">{sumByCurrency(openRows.map((row) => ({ amount: row.balance.remainingAmount, currency: row.invoice.currency ?? currency })), locale, currency)} {de ? "offen" : "open"}</span>}
      </span>
    ),
  };

  if (!data) return <InvoicesLoading language={language} />;

  const total = data.invoices.length;
  return (
    <Page>
      <PageHeader
        title={t(language, "invoices.title")}
        description={de ? "Alle Rechnungen. Öffnen Sie eine, um sie zu bearbeiten, als PDF zu speichern oder zu versenden." : "All invoices. Open one to edit it, save it as PDF or send it."}
        // The rare task that belongs to this list: the invoices of a period for the tax advisor (also under Verwaltung).
        actions={total > 0 ? <LinkButton href="/export">{de ? "Export für die Steuer" : "Tax export"}</LinkButton> : undefined}
      />

      {total === 0 ? (
        <EmptyState
          title={t(language, "invoices.empty")}
          description={de ? "Legen Sie Ihre erste Rechnung an. Absender und Standardwerte kommen aus den Einstellungen." : "Create your first invoice. Sender and defaults come from the settings."}
          action={<Button onClick={createNew}>{t(language, "actions.newInvoice")}</Button>}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label={de ? "Verzeichnis" : "Directory"}>
          <div className="flex flex-col gap-4">
            <FilterChips
              label={de ? "Zahlungsstatus" : "Payment status"}
              value={filterKey}
              onChange={setFilterKey}
              options={[
                { key: "all", label: de ? "Alle" : "All", count: counts.all },
                { key: "unpaid", label: de ? "Offen" : "Open", count: counts.unpaid },
                { key: "overdue", label: de ? "Überfällig" : "Overdue", count: counts.overdue },
                { key: "paid", label: de ? "Bezahlt" : "Paid", count: counts.paid },
                { key: "draft", label: de ? "Entwürfe" : "Drafts", count: counts.draft },
                // Cancelled or credited without payment; only offered when there is one (or the filter is active).
                ...(counts.cancelled > 0 || filterKey === "cancelled" ? [{ key: "cancelled" as const, label: de ? "Storniert" : "Cancelled", count: counts.cancelled }] : []),
              ]}
            />
            <FilterBar
              label={de ? "Rechnungen filtern" : "Filter invoices"}
              reset={{ active: filtersActive, label: de ? "Zurücksetzen" : "Reset", onReset: () => { setQuery(""); setPeriod("all"); setFilterKey("all"); } }}
            >
              {/* A little narrower at the least, so search, both selects and „Zurücksetzen“ share one row at 1024px. */}
              <FilterControl width="grow" className="min-w-44">
                <Field label={de ? "Suchen" : "Search"} hideLabel>
                  <SearchInput value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder={de ? "Kunde, Nummer oder Bauvorhaben" : "Customer, number or project"} />
                </Field>
              </FilterControl>
              <FilterControl width="sm">
                <Field label={de ? "Zeitraum" : "Period"} hideLabel>
                  <Select value={period} onChange={(event) => { setPeriod(event.target.value as PeriodKey); setPage(1); }}>
                    <option value="all">{de ? "Alle Zeiträume" : "All time"}</option>
                    <option value="thisMonth">{de ? "Dieser Monat" : "This month"}</option>
                    <option value="lastMonth">{de ? "Letzter Monat" : "Last month"}</option>
                    <option value="thisQuarter">{de ? "Dieses Quartal" : "This quarter"}</option>
                    <option value="thisYear">{de ? "Dieses Jahr" : "This year"}</option>
                    <option value="lastYear">{de ? "Letztes Jahr" : "Last year"}</option>
                  </Select>
                </Field>
              </FilterControl>
              <FilterControl width="sm">
                <Field label={de ? "Sortieren" : "Sort"} hideLabel>
                  <Select value={sortKey} onChange={(event) => { setSortKey(event.target.value as SortKey); setPage(1); }}>
                    <option value="date">{de ? "Neueste zuerst" : "Newest first"}</option>
                    <option value="number">{de ? "Nach Nummer" : "By number"}</option>
                    <option value="total">{de ? "Höchster Betrag zuerst" : "Highest amount first"}</option>
                  </Select>
                </Field>
              </FilterControl>
            </FilterBar>
            <p role="status" className="sr-only">{invoices.length} {plural(de, invoices.length)}</p>
          </div>

          <DataTable
            caption={de ? "Rechnungen" : "Invoices"}
            columns={columns}
            rows={visibleInvoices}
            rowKey={(row) => row.invoice.id}
            rowHref={(row) => `/invoices/${row.invoice.id}`}
            footer={footer}
            empty={de ? "Keine passende Rechnung. Ändern Sie die Suche, den Zeitraum oder den Status." : "No matching invoice. Change the search, period or status."}
          />

          <Pagination
            total={invoices.length}
            page={currentPage}
            pageSize={PAGE_SIZE}
            unit={plural(de, invoices.length)}
            onPageChange={setPage}
            labels={{ nav: de ? "Rechnungsseiten" : "Invoice pages", page: (p, pages) => (de ? `Seite ${p} von ${pages}` : `Page ${p} of ${pages}`), previous: de ? "Zurück" : "Previous", next: de ? "Weiter" : "Next" }}
          />
        </section>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (adapter && deleteConfirm) deleteInvoice(adapter, deleteConfirm); }}
        title={t(language, "invoice.deleteTitle")}
        description={t(language, "invoice.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
