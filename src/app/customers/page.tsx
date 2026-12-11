"use client";

import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SearchInput } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterChips, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { t } from "@/lib/i18n";
import type { Customer, Language } from "@/lib/domain";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { todayLocalISO } from "@/lib/date";
import { usePersistedData } from "@/lib/storage/useStore";
import { createCustomer, deleteCustomer } from "@/lib/storage/store";
import { createDocumentForCustomer } from "./documentForCustomer";
import { sumByCurrency, type MoneyAmount } from "./customerMoney";
import { breakableEmail } from "./breakableEmail";

/*
 * Kunden — find a customer and see at once what is open with them. The row is the customer (whole row opens the
 * customer page with all of their documents); how to reach them sits beside it, the open amount right, overdue in
 * red. „Rechnung schreiben“ for this customer is the first entry of the row menu. Status filter in the address
 * (`?status=open|overdue`), so „Zurück“ returns to the same list.
 */

type FilterKey = "all" | "open" | "overdue";
type SortKey = "name" | "open" | "recent";
const FILTER_KEYS: readonly FilterKey[] = ["all", "open", "overdue"];

type Row = {
  customer: Customer;
  invoiceCount: number;
  open: MoneyAmount[];
  openCount: number;
  overdue: MoneyAmount[];
  overdueCount: number;
  openSort: number;
  searchText: string;
};

const firstLine = (text: string | undefined) => (text ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? "";
const lastLine = (text: string | undefined) => (text ?? "").split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? "";

function CustomersLoading({ language }: { language: Language }) {
  return (
    <Page>
      <PageHeader title={t(language, "customers.title")} />
      <LoadingState label={t(language, "common.loading")} rows={6} />
    </Page>
  );
}

export default function CustomersPage() {
  // The status filter comes from the address, which is only known in the browser.
  return (
    <Suspense fallback={<CustomersLoading language="de" />}>
      <CustomersDirectory />
    </Suspense>
  );
}

function CustomersDirectory() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";

  const searchParams = useSearchParams();
  const statusParam = searchParams.get("status");
  const filterKey: FilterKey = FILTER_KEYS.includes(statusParam as FilterKey) ? statusParam as FilterKey : "all";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const setFilterKey = (key: FilterKey) => {
    const params = new URLSearchParams(searchParams.toString());
    if (key === "all") params.delete("status");
    else params.set("status", key);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  };

  const directory = useMemo(() => createInvoiceDirectory(), []);
  const today = todayLocalISO();
  const invoiceRows = useMemo(() => directory.rows(data?.invoices ?? [], data?.creditNotes ?? [], locale, language, today), [directory, data?.invoices, data?.creditNotes, locale, language, today]);

  const rows = useMemo<Row[]>(() => {
    const byCustomer = new Map<string, typeof invoiceRows>();
    for (const row of invoiceRows) {
      const id = row.invoice.customerId;
      if (!id) continue;
      const list = byCustomer.get(id);
      if (list) list.push(row);
      else byCustomer.set(id, [row]);
    }
    return (data?.customers ?? []).map((customer) => {
      const invoices = byCustomer.get(customer.id) ?? [];
      const openRows = invoices.filter((row) => row.status.key !== "draft" && !row.balance.isFullyPaid);
      const overdueRows = openRows.filter((row) => row.balance.isOverdue);
      const money = (row: (typeof invoices)[number]) => ({ amount: row.balance.remainingAmount, currency: row.invoice.currency ?? currency });
      return {
        customer,
        invoiceCount: invoices.length,
        open: openRows.map(money),
        openCount: openRows.length,
        overdue: overdueRows.map(money),
        overdueCount: overdueRows.length,
        openSort: openRows.reduce((sum, row) => sum + row.balance.remainingAmount, 0),
        searchText: [customer.name, customer.address, customer.contact, customer.email, customer.phone].filter(Boolean).join(" ").toLocaleLowerCase(locale),
      };
    });
  }, [invoiceRows, data?.customers, currency, locale]);

  // Search first; the counts show what each status holds within it.
  const scoped = useMemo(() => {
    const wanted = deferredSearch.trim().toLocaleLowerCase(locale);
    return wanted ? rows.filter((row) => row.searchText.includes(wanted)) : rows;
  }, [rows, deferredSearch, locale]);
  const counts = useMemo(() => ({
    all: scoped.length,
    open: scoped.filter((row) => row.openCount > 0).length,
    overdue: scoped.filter((row) => row.overdueCount > 0).length,
  }), [scoped]);
  const customers = useMemo(() => {
    const filtered = scoped.filter((row) => (filterKey === "open" ? row.openCount > 0 : filterKey === "overdue" ? row.overdueCount > 0 : true));
    const byName = (a: Row, b: Row) => (a.customer.name || "￿").localeCompare(b.customer.name || "￿", locale, { sensitivity: "base" });
    return filtered.sort((a, b) => {
      if (sortKey === "open") return b.openSort - a.openSort || byName(a, b);
      if (sortKey === "recent") return (b.customer.createdAt || "").localeCompare(a.customer.createdAt || "");
      return byName(a, b);
    });
  }, [scoped, filterKey, sortKey, locale]);

  const filtersActive = search !== "" || filterKey !== "all";

  const handleCreate = () => {
    if (!adapter) return;
    const customer = createCustomer(adapter);
    window.location.assign(`/customers/${customer.id}`);
  };
  const writeFor = (customer: Customer, kind: "invoice" | "quote") => {
    if (!adapter) return;
    window.location.assign(createDocumentForCustomer(adapter, customer, kind));
  };

  const nameOf = (customer: Customer) => customer.name || t(language, "common.unnamed");
  const openCell = (row: Row, align: "end" | "start") => {
    const amount = row.openCount > 0 ? sumByCurrency(row.open, locale, currency) : null;
    return (
      <span className={align === "end" ? "flex flex-col items-end" : "flex flex-col items-start"}>
        {amount
          ? <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amount}</span>
          : <span className="font-sans text-lg whitespace-nowrap text-ink-muted">{row.invoiceCount > 0 ? (de ? "Nichts offen" : "Nothing open") : (de ? "Noch keine Rechnung" : "No invoice yet")}</span>}
        {row.overdueCount > 0
          ? <span className="font-sans text-base whitespace-nowrap text-danger-ink tabular-nums">{sumByCurrency(row.overdue, locale, currency)} {de ? "überfällig" : "overdue"}</span>
          : row.invoiceCount > 0 && <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">{row.invoiceCount} {de ? (row.invoiceCount === 1 ? "Rechnung" : "Rechnungen") : (row.invoiceCount === 1 ? "invoice" : "invoices")}</span>}
      </span>
    );
  };

  const columns: DataTableColumn<Row>[] = [
    {
      key: "name",
      header: de ? "Kunde" : "Customer",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.customer.name ? undefined : "text-ink-muted"}>{nameOf(row.customer)}</span>}
            href={`/customers/${row.customer.id}`}
            sub={[firstLine(row.customer.contact), lastLine(row.customer.address)].filter(Boolean).join(", ") || undefined}
          />
          {/* Phones: the open amount in a line under the name instead of a labelled block. */}
          <span className="mt-2 flex md:hidden">{openCell(row, "start")}</span>
        </>
      ),
    },
    {
      key: "reach",
      header: de ? "Erreichbar" : "Contact",
      width: "15rem",
      render: (row) => (
        <span className="flex min-w-0 flex-col">
          {row.customer.email && breakableEmail(row.customer.email)}
          {row.customer.phone && <span className="whitespace-nowrap tabular-nums">{row.customer.phone}</span>}
          {!row.customer.email && !row.customer.phone && <span className="text-ink-muted">–</span>}
        </span>
      ),
    },
    { key: "open", header: de ? "Offen" : "Open", numeric: true, width: "11rem", mobile: "hide", render: (row) => openCell(row, "end") },
    {
      key: "actions",
      header: de ? "Aktionen" : "Actions",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (row) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${nameOf(row.customer)}`}
            items={[
              { label: de ? "Rechnung schreiben" : "Write invoice", onSelect: () => writeFor(row.customer, "invoice") },
              { label: de ? "Angebot schreiben" : "Write quote", onSelect: () => writeFor(row.customer, "quote") },
              { kind: "link", label: de ? "Öffnen" : "Open", href: `/customers/${row.customer.id}` },
              { kind: "separator" },
              { label: de ? "Kunde löschen …" : "Delete customer …", tone: "danger", onSelect: () => setDeleteConfirm(row.customer.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  if (!data) return <CustomersLoading language={language} />;

  const openTotal = customers.flatMap((row) => row.open);
  const footer = {
    name: <span className="font-sans text-lg font-medium text-ink">{de ? "Summe" : "Total"} <span className="font-normal text-ink-muted">{customers.length} {de ? "Kunden" : (customers.length === 1 ? "customer" : "customers")}</span></span>,
    open: (
      <span className="flex flex-col items-end">
        <span className="font-sans text-xl font-semibold whitespace-nowrap text-ink">{sumByCurrency(openTotal, locale, currency)}</span>
        <span className="font-sans text-base font-normal whitespace-nowrap text-ink-muted">{de ? "offen" : "open"}</span>
      </span>
    ),
  };

  const total = data.customers.length;
  return (
    <Page>
      <PageHeader
        title={t(language, "customers.title")}
        description={de ? "Wer Ihnen was schuldet und wie Sie ihn erreichen. Öffnen Sie einen Kunden für seine Rechnungen und Angebote." : "Who owes you what and how to reach them. Open a customer for their invoices and quotes."}
        actions={<Button variant="primary" onClick={handleCreate}>{t(language, "customers.new")}</Button>}
      />
      {total === 0 ? (
        <EmptyState
          title={t(language, "customers.empty").replace(/\.$/, "")}
          description={de ? "Legen Sie Ihren ersten Kunden an. In einer Rechnung übernehmen Sie ihn dann mit einem Klick." : "Add your first customer. You can then fill them into an invoice with one click."}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label={de ? "Verzeichnis" : "Directory"}>
          <div className="flex flex-col gap-4">
            <FilterChips
              label={de ? "Offene Beträge" : "Open amounts"}
              value={filterKey}
              onChange={setFilterKey}
              options={[
                { key: "all", label: de ? "Alle" : "All", count: counts.all },
                { key: "open", label: de ? "Mit offenen Beträgen" : "With open amounts", count: counts.open },
                { key: "overdue", label: de ? "Überfällig" : "Overdue", count: counts.overdue },
              ]}
            />
            <FilterBar label={de ? "Kunden filtern" : "Filter customers"} reset={{ active: filtersActive, label: de ? "Zurücksetzen" : "Reset", onReset: () => { setSearch(""); setFilterKey("all"); } }}>
              <FilterControl width="grow">
                <Field label={de ? "Suchen" : "Search"} hideLabel>
                  <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Name, Adresse, E-Mail oder Telefon" : "Name, address, email or phone"} />
                </Field>
              </FilterControl>
              <FilterControl width="md">
                <Field label={de ? "Sortieren" : "Sort"} hideLabel>
                  <Select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
                    <option value="name">{de ? "Nach Name" : "By name"}</option>
                    <option value="open">{de ? "Höchster offener Betrag" : "Highest open amount"}</option>
                    <option value="recent">{de ? "Zuletzt angelegt" : "Recently added"}</option>
                  </Select>
                </Field>
              </FilterControl>
            </FilterBar>
            <p role="status" className="sr-only">{customers.length} {de ? "Kunden" : "customers"}</p>
          </div>
          <DataTable
            caption={t(language, "customers.title")}
            columns={columns}
            rows={customers}
            rowKey={(row) => row.customer.id}
            rowHref={(row) => `/customers/${row.customer.id}`}
            footer={footer}
            empty={de ? "Kein passender Kunde. Ändern Sie die Suche oder den Filter." : "No matching customer. Change the search or filter."}
          />
        </section>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (adapter && deleteConfirm) deleteCustomer(adapter, deleteConfirm); }}
        returnFocusSelector="#inhalt"
        title={t(language, "customers.deleteTitle")}
        description={t(language, "customers.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
