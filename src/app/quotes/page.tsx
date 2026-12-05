"use client";

import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/Input";
import { Field } from "@/components/ui/Field";
import { DataTable, Pagination, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterChips, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader, TextLink } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { StatusPill } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { formatDay, quoteStatus } from "@/components/invoiceStatus";
import { computeInvoiceTotals } from "@/lib/calc";
import { todayLocalISO } from "@/lib/date";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { convertQuoteToInvoice, createQuote, deleteQuote, duplicateQuoteById } from "@/lib/storage/store";

/*
 * Angebote: quotes and cost estimates, the same documents as invoices, kept apart until the customer accepts. Like
 * the invoice list: the customer names the row (number and Bauvorhaben below), the whole row opens the quote, status
 * as a word with „gültig bis“, the amount right. An accepted quote that is not an invoice yet shows its next step
 * „In Rechnung umwandeln“ as a small button under its status word; for every other quote it is the first entry of the
 * row menu.
 * A converted quote links its invoice under the status. „Offen“ holds only quotes the customer can still accept;
 * expired ones have their own segment. The sum leaves declined quotes out (unless only those are shown). Status
 * filter in the address (`?status=`).
 */

type FilterKey = "all" | "open" | "expired" | "accepted" | "declined";
const FILTER_KEYS: readonly FilterKey[] = ["all", "open", "expired", "accepted", "declined"];
const PAGE_SIZE = 50;

function matchesFilter(status: ReturnType<typeof quoteStatus>["key"], key: FilterKey) {
  if (key === "open") return status === "open";
  if (key === "expired") return status === "expired";
  if (key === "accepted") return status === "accepted" || status === "converted";
  if (key === "declined") return status === "declined";
  return true;
}

const plural = (count: number) => (count === 1 ? "Angebot" : "Angebote");

function QuotesLoading() {
  return (
    <Page>
      <PageHeader title="Angebote" />
      <LoadingState label="Angebote werden geladen …" rows={6} />
    </Page>
  );
}

export default function QuotesPage() {
  // The status filter comes from the address, which is only known in the browser.
  return (
    <Suspense fallback={<QuotesLoading />}>
      <QuotesDirectory />
    </Suspense>
  );
}

function sumByCurrency(entries: readonly { amount: number; currency: string }[], locale: string, fallback: string) {
  const sums = new Map<string, number>();
  for (const entry of entries) sums.set(entry.currency, (sums.get(entry.currency) ?? 0) + entry.amount);
  if (sums.size === 0) return formatMoney(0, fallback, locale);
  return [...sums].map(([code, amount]) => formatMoney(amount, code, locale)).join(" + ");
}

function QuotesDirectory() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const locale = language === "de" ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";

  const searchParams = useSearchParams();
  const statusParam = searchParams.get("status");
  const filterKey: FilterKey = FILTER_KEYS.includes(statusParam as FilterKey) ? statusParam as FilterKey : "all";
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [page, setPage] = useState(1);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const today = todayLocalISO();

  const setFilterKey = (key: FilterKey) => {
    const params = new URLSearchParams(searchParams.toString());
    if (key === "all") params.delete("status");
    else params.set("status", key);
    const search = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
    setPage(1);
  };

  const invoiceNumbers = useMemo(() => new Map((data?.invoices ?? []).map((invoice) => [invoice.id, invoice.invoiceNumber])), [data?.invoices]);
  const rows = useMemo(() => (data?.quotes ?? []).map((quote) => ({
    quote,
    status: quoteStatus(quote, today, language),
    total: computeInvoiceTotals(quote).total,
    searchText: `${quote.invoiceNumber} ${quote.recipient.name} ${quote.projectReference ?? ""} ${quote.invoiceDate} ${formatDay(quote.invoiceDate, locale)}`.toLocaleLowerCase(locale),
  })), [data?.quotes, today, language, locale]);
  type Row = (typeof rows)[number];

  // Search first; the counts show what each status holds within it.
  const searched = useMemo(() => {
    const normalizedQuery = deferredQuery.trim().toLocaleLowerCase(locale);
    return normalizedQuery ? rows.filter(({ searchText }) => searchText.includes(normalizedQuery)) : rows;
  }, [rows, deferredQuery, locale]);
  const counts = useMemo(() => Object.fromEntries(FILTER_KEYS.map((key) => [key, searched.filter((row) => matchesFilter(row.status.key, key)).length])) as Record<FilterKey, number>, [searched]);
  const quotes = useMemo(
    () => searched
      .filter((row) => matchesFilter(row.status.key, filterKey))
      .sort((a, b) => (b.quote.invoiceDate || "").localeCompare(a.quote.invoiceDate || "") || b.quote.createdAt.localeCompare(a.quote.createdAt)),
    [searched, filterKey],
  );

  const pageCount = Math.max(1, Math.ceil(quotes.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = quotes.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const filtersActive = query !== "" || filterKey !== "all";

  const createNew = () => {
    if (!adapter) return;
    window.location.assign(`/quotes/${createQuote(adapter).id}`);
  };
  const convert = (id: string) => {
    if (!adapter) return;
    const invoice = convertQuoteToInvoice(adapter, id);
    if (invoice) window.location.assign(`/invoices/${invoice.id}`);
  };
  const numberOf = (row: Row) => row.quote.invoiceNumber || "Ohne Angebotsnummer";
  const nameOf = (row: Row) => row.quote.recipient.name || "Noch kein Empfänger";
  const amountOf = (row: Row) => formatMoney(row.total, row.quote.currency ?? currency, locale);

  // The one small action of a row: only an accepted quote that is not an invoice yet has a next step worth a button.
  // It stands under the status word (next to it on phones), so no column has to make room for it; below 1280 px the
  // visible word is short so the name column keeps its width, the accessible name always says the whole action.
  const convertButton = (row: Row) => (
    <Button size="sm" onClick={() => convert(row.quote.id)} aria-label={`In Rechnung umwandeln: ${numberOf(row)}, ${nameOf(row)}`}>
      <span className="max-xl:hidden">In Rechnung umwandeln</span>
      <span className="xl:hidden">Umwandeln</span>
    </Button>
  );

  const statusOf = (row: Row) => (
    <>
      <StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>
      {(row.status.key === "open" || row.status.key === "expired") && row.quote.dueDate && (
        <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">gültig bis {formatDay(row.quote.dueDate, locale)}</span>
      )}
      {row.status.key === "accepted" && convertButton(row)}
      {row.status.key === "converted" && row.quote.convertedInvoiceId && (
        <TextLink href={`/invoices/${row.quote.convertedInvoiceId}`} className="font-sans text-base whitespace-nowrap">
          {invoiceNumbers.get(row.quote.convertedInvoiceId) ? `Rechnung ${invoiceNumbers.get(row.quote.convertedInvoiceId)}` : "Rechnung öffnen"}
        </TextLink>
      )}
    </>
  );

  const columns: DataTableColumn<Row>[] = [
    {
      key: "quote",
      header: "Angebot",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.quote.recipient.name ? undefined : "text-ink-muted"}>{nameOf(row)}</span>}
            href={`/quotes/${row.quote.id}`}
            sub={[numberOf(row), row.quote.projectReference?.trim()].filter(Boolean).join(", ")}
          />
          {/* Phones: status and amount in one line under the name instead of labelled lines. */}
          <span className="mt-2.5 flex items-start justify-between gap-3 md:hidden">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{statusOf(row)}</span>
            <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amountOf(row)}</span>
          </span>
        </>
      ),
    },
    { key: "date", header: "Datum", width: "7.5rem", mobile: "hide", render: (row) => <span className="whitespace-nowrap tabular-nums">{formatDay(row.quote.invoiceDate, locale)}</span> },
    { key: "status", header: "Status", width: "10.5rem", mobile: "hide", render: (row) => <span className="flex flex-col items-start gap-1">{statusOf(row)}</span> },
    { key: "total", header: "Betrag", numeric: true, width: "8.5rem", mobile: "hide", render: (row) => <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amountOf(row)}</span> },
    {
      key: "actions",
      header: "Aktionen",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (row) => {
        const converted = row.status.key === "converted";
        return (
          <span className="flex items-center justify-end">
            <OverflowMenu
              label={`Weitere Aktionen für ${numberOf(row)}, ${nameOf(row)}`}
              items={[
                converted
                  ? { kind: "link", label: "Rechnung öffnen", href: `/invoices/${row.quote.convertedInvoiceId}` }
                  : { label: "In Rechnung umwandeln", onSelect: () => convert(row.quote.id) },
                { kind: "link", label: "Öffnen", href: `/quotes/${row.quote.id}` },
                {
                  label: "Duplizieren",
                  onSelect: () => {
                    if (!adapter) return;
                    const copy = duplicateQuoteById(adapter, row.quote.id);
                    if (copy) window.location.assign(`/quotes/${copy.id}`);
                  },
                },
                { kind: "separator" },
                { label: "Angebot löschen …", tone: "danger", onSelect: () => setDeleteConfirm(row.quote.id) },
              ]}
            />
          </span>
        );
      },
    },
  ];

  if (!data) return <QuotesLoading />;

  // Declined quotes are no business any more: the sum leaves them out, unless the list shows only those.
  const declined = filterKey === "declined" ? [] : quotes.filter((row) => row.status.key === "declined");
  const counted = declined.length > 0 ? quotes.filter((row) => row.status.key !== "declined") : quotes;
  const openRows = quotes.filter((row) => row.status.key === "open");
  const footer = {
    quote: (
      <span className="font-sans text-lg font-medium text-ink">
        Summe <span className="font-normal text-ink-muted">{counted.length} {plural(counted.length)}{declined.length > 0 && `, ohne ${declined.length} ${declined.length === 1 ? "abgelehntes" : "abgelehnte"}`}</span>
      </span>
    ),
    total: (
      <span className="flex flex-col items-end">
        <span className="font-sans text-xl font-semibold whitespace-nowrap text-ink">{sumByCurrency(counted.map((row) => ({ amount: row.total, currency: row.quote.currency ?? currency })), locale, currency)}</span>
        {openRows.length > 0 && openRows.length < counted.length && (
          <span className="font-sans text-base font-normal whitespace-nowrap text-ink-muted">{sumByCurrency(openRows.map((row) => ({ amount: row.total, currency: row.quote.currency ?? currency })), locale, currency)} offen</span>
        )}
      </span>
    ),
  };

  const total = data.quotes?.length ?? 0;
  return (
    <Page>
      <PageHeader
        title="Angebote"
        description="Angebote und Kostenvoranschläge. Nimmt der Kunde an, wird aus dem Angebot mit einem Klick eine Rechnung mit denselben Positionen."
        actions={<Button variant="primary" onClick={createNew}>Neues Angebot</Button>}
      />

      {total === 0 ? (
        <EmptyState title="Noch keine Angebote" description="Legen Sie Ihr erstes Angebot an. Absender und Standardwerte kommen aus den Einstellungen." />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label="Verzeichnis">
          <div className="flex flex-col gap-4">
            <FilterChips
              label="Status"
              value={filterKey}
              onChange={setFilterKey}
              options={[
                { key: "all", label: "Alle", count: counts.all },
                { key: "open", label: "Offen", count: counts.open },
                { key: "expired", label: "Abgelaufen", count: counts.expired },
                { key: "accepted", label: "Angenommen", count: counts.accepted },
                { key: "declined", label: "Abgelehnt", count: counts.declined },
              ]}
            />
            <FilterBar label="Angebote filtern" reset={{ active: filtersActive, label: "Zurücksetzen", onReset: () => { setQuery(""); setFilterKey("all"); } }}>
              <FilterControl width="grow">
                <Field label="Suchen" hideLabel>
                  <SearchInput value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Nummer, Kunde, Bauvorhaben oder Datum" />
                </Field>
              </FilterControl>
            </FilterBar>
            <p role="status" className="sr-only">{quotes.length} {plural(quotes.length)}</p>
          </div>

          <DataTable
            caption="Angebote"
            columns={columns}
            rows={visible}
            rowKey={(row) => row.quote.id}
            rowHref={(row) => `/quotes/${row.quote.id}`}
            footer={footer}
            empty="Kein passendes Angebot. Ändern Sie die Suche oder den Status."
          />

          <Pagination
            total={quotes.length}
            page={currentPage}
            pageSize={PAGE_SIZE}
            unit={plural(quotes.length)}
            onPageChange={setPage}
            labels={{ nav: "Angebotsseiten", page: (p, pages) => `Seite ${p} von ${pages}`, previous: "Zurück", next: "Weiter" }}
          />
        </section>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (adapter && deleteConfirm) deleteQuote(adapter, deleteConfirm); }}
        returnFocusSelector="#inhalt"
        title="Angebot löschen?"
        description="Das Angebot wird endgültig entfernt. Eine daraus erstellte Rechnung bleibt erhalten."
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        warningLabel="Das lässt sich nicht rückgängig machen."
        variant="danger"
      />
    </Page>
  );
}
