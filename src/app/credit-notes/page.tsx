"use client";

import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LinkButton } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SearchInput } from "@/components/ui/Input";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterChips, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader, TextLink } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { KindBadge } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { formatDay } from "@/components/invoiceStatus";
import type { CreditNote, Language } from "@/lib/domain";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { deleteCreditNote } from "@/lib/storage/store";

/*
 * Gutschriften und Stornos: corrections to issued invoices. They are created in the invoice, so this list has no
 * „Neu“ action; it finds a correction and leads to it and to its invoice. The customer names the row like in the
 * invoice list, number and reason below, the kind as a word beside it. Kind filter in the address (`?art=`).
 */

type KindKey = "all" | "gutschrift" | "storno";
const KIND_KEYS: readonly KindKey[] = ["all", "gutschrift", "storno"];

function CreditNotesLoading({ language }: { language: Language }) {
  const de = language === "de";
  return (
    <Page>
      <PageHeader title={de ? "Gutschriften und Stornos" : t(language, "creditNotes.title")} />
      <LoadingState label={t(language, "common.loading")} rows={4} />
    </Page>
  );
}

export default function CreditNotesPage() {
  // The kind filter comes from the address, which is only known in the browser.
  return (
    <Suspense fallback={<CreditNotesLoading language="de" />}>
      <CreditNotesDirectory />
    </Suspense>
  );
}

function CreditNotesDirectory() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const searchParams = useSearchParams();
  const kindParam = searchParams.get("art");
  const kindKey: KindKey = KIND_KEYS.includes(kindParam as KindKey) ? kindParam as KindKey : "all";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const setKindKey = (key: KindKey) => {
    const params = new URLSearchParams(searchParams.toString());
    if (key === "all") params.delete("art");
    else params.set("art", key);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  };

  // Search first; the counts show what each kind holds within it.
  const searched = useMemo(() => {
    const all = [...(data?.creditNotes ?? [])].sort((a, b) => (b.creditNoteDate || "").localeCompare(a.creditNoteDate || "") || (b.createdAt || "").localeCompare(a.createdAt || ""));
    const q = deferredSearch.trim().toLocaleLowerCase(locale);
    if (!q) return all;
    return all.filter((cn) =>
      cn.creditNoteNumber.toLocaleLowerCase(locale).includes(q) ||
      cn.linkedInvoiceNumber.toLocaleLowerCase(locale).includes(q) ||
      cn.recipient.name.toLocaleLowerCase(locale).includes(q) ||
      cn.reason.toLocaleLowerCase(locale).includes(q));
  }, [data?.creditNotes, deferredSearch, locale]);
  const counts = useMemo(() => ({
    all: searched.length,
    gutschrift: searched.filter((cn) => cn.type !== "storno").length,
    storno: searched.filter((cn) => cn.type === "storno").length,
  }), [searched]);
  const creditNotes = useMemo(() => (kindKey === "all" ? searched : searched.filter((cn) => (kindKey === "storno" ? cn.type === "storno" : cn.type !== "storno"))), [searched, kindKey]);

  const kindOf = (cn: CreditNote) => (cn.type === "storno" ? t(language, "creditNotes.storno") : t(language, "creditNotes.gutschrift"));
  const numberOf = (cn: CreditNote) => cn.creditNoteNumber || t(language, "common.noNumber");
  const amountOf = (cn: CreditNote) => `− ${formatMoney(cn.amount, currency, locale)}`;
  const invoiceLink = (cn: CreditNote) => (
    <TextLink href={`/invoices/${cn.linkedInvoiceId}`} className="whitespace-nowrap tabular-nums">
      {cn.linkedInvoiceNumber || t(language, "common.unknown")}
    </TextLink>
  );

  const columns: DataTableColumn<CreditNote>[] = [
    {
      key: "document",
      header: de ? "Dokument" : "Document",
      render: (cn) => (
        <>
          <PrimaryCell
            title={<span className={cn.recipient.name ? undefined : "text-ink-muted"}>{cn.recipient.name || (de ? "Ohne Empfänger" : "No recipient")}</span>}
            href={`/credit-notes/${cn.id}`}
            sub={[numberOf(cn), cn.reason.trim()].filter(Boolean).join(", ")}
            aside={<KindBadge>{kindOf(cn)}</KindBadge>}
          />
          {/* Phones: date and amount in one line under the name. */}
          <span className="mt-2.5 flex items-baseline justify-between gap-3 md:hidden">
            <span className="font-sans text-base text-ink-muted tabular-nums">{formatDay(cn.creditNoteDate, locale)}</span>
            <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amountOf(cn)}</span>
          </span>
        </>
      ),
    },
    { key: "invoice", header: de ? "Zur Rechnung" : "Invoice", width: "10rem", render: invoiceLink },
    { key: "date", header: de ? "Datum" : "Date", width: "7.5rem", mobile: "hide", render: (cn) => <span className="whitespace-nowrap tabular-nums">{formatDay(cn.creditNoteDate, locale)}</span> },
    { key: "amount", header: de ? "Betrag" : "Amount", numeric: true, width: "9.5rem", mobile: "hide", render: (cn) => <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{amountOf(cn)}</span> },
    {
      key: "actions",
      header: de ? "Aktionen" : "Actions",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (cn) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${numberOf(cn)}`}
            items={[
              { kind: "link", label: t(language, "actions.edit"), href: `/credit-notes/${cn.id}` },
              { kind: "link", label: t(language, "actions.viewInvoice"), href: `/invoices/${cn.linkedInvoiceId}` },
              { kind: "separator" },
              { label: de ? `${kindOf(cn)} löschen …` : "Delete …", tone: "danger", onSelect: () => setDeleteId(cn.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  if (!data) return <CreditNotesLoading language={language} />;

  const footer = {
    document: <span className="font-sans text-lg font-medium text-ink">{de ? "Summe" : "Total"} <span className="font-normal text-ink-muted">{creditNotes.length} {de ? (creditNotes.length === 1 ? "Dokument" : "Dokumente") : "documents"}</span></span>,
    amount: <span className="font-sans text-xl font-semibold whitespace-nowrap text-ink">− {formatMoney(creditNotes.reduce((sum, cn) => sum + cn.amount, 0), currency, locale)}</span>,
  };

  const total = data.creditNotes.length;
  return (
    <Page>
      <PageHeader
        title={de ? "Gutschriften und Stornos" : t(language, "creditNotes.title")}
        description={de ? "Korrekturen zu gestellten Rechnungen. Sie entstehen in der gestellten Rechnung über „Weitere Aktionen“ oder im Abschnitt „Zahlung“." : "Corrections to issued invoices. Create them in an issued invoice under “More actions” or in its Payment section."}
      />
      {total === 0 ? (
        <EmptyState
          title={t(language, "creditNotes.empty").replace(/\.$/, "")}
          description={t(language, "creditNotes.createdFromInvoiceEditor")}
          action={<LinkButton href="/invoices">{de ? "Zu den Rechnungen" : "Go to invoices"}</LinkButton>}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label={de ? "Verzeichnis" : "Directory"}>
          <div className="flex flex-col gap-4">
            {counts.gutschrift + counts.storno > 0 && (
              <FilterChips
                label={de ? "Art" : "Kind"}
                value={kindKey}
                onChange={setKindKey}
                options={[
                  { key: "all", label: de ? "Alle" : "All", count: counts.all },
                  { key: "gutschrift", label: de ? "Gutschriften" : "Credit notes", count: counts.gutschrift },
                  { key: "storno", label: de ? "Stornos" : "Cancellations", count: counts.storno },
                ]}
              />
            )}
            <FilterBar label={de ? "Gutschriften filtern" : "Filter credit notes"} reset={{ active: Boolean(search) || kindKey !== "all", label: de ? "Zurücksetzen" : "Reset", onReset: () => { setSearch(""); setKindKey("all"); } }}>
              <FilterControl width="grow">
                <Field label={de ? "Suchen" : "Search"} hideLabel>
                  <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Nummer, Rechnung, Kunde oder Grund" : "Number, invoice, customer or reason"} />
                </Field>
              </FilterControl>
            </FilterBar>
            <p role="status" className="sr-only">{creditNotes.length} {de ? "Dokumente" : "documents"}</p>
          </div>
          <DataTable
            caption={de ? "Gutschriften und Stornos" : "Credit notes"}
            columns={columns}
            rows={creditNotes}
            rowKey={(cn) => cn.id}
            rowHref={(cn) => `/credit-notes/${cn.id}`}
            footer={footer}
            empty={de ? "Kein passendes Dokument. Ändern Sie die Suche oder die Art." : t(language, "common.noResults")}
          />
        </section>
      )}

      <ConfirmDialog
        open={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={() => { if (adapter && deleteId) { deleteCreditNote(adapter, deleteId); setDeleteId(null); } }}
        returnFocusSelector="#inhalt"
        title={t(language, "creditNotes.deleteTitle")}
        description={t(language, "creditNotes.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
