"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { Field } from "@/components/ui/Field";
import { FilterBar, FilterControl } from "@/components/ui/FormLayout";
import { SearchInput } from "@/components/ui/Input";
import { EmptyState, LoadingState, Page, PageHeader, TextLink } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { formatDay } from "@/components/invoiceStatus";
import { loadDeclarationDefaults } from "@/lib/declarationDefaults";
import { createDeclaration, senderLine } from "@/lib/documents";
import type { ContractorDeclaration } from "@/lib/domain";
import { addDeclaration, deleteDeclaration } from "@/lib/storage/store";
import { usePersistedData } from "@/lib/storage/useStore";

/*
 * All saved contractor declarations, newest first; each belongs to one construction project (Bauvorhaben), which
 * names the row. Recipient below, the invoice it was written for beside it. „Für weiteres Bauvorhaben kopieren“ keeps
 * parties and wording and starts with an empty project.
 */
export default function DeclarationsPage() {
  const { adapter, data } = usePersistedData();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const all = data?.contractorDeclarations;
  const rows = useMemo(() => {
    const wanted = deferredQuery.trim().toLocaleLowerCase("de-DE");
    return [...(all ?? [])]
      .filter((entry) => !wanted || `${entry.kommission} ${entry.recipientName} ${entry.date} ${formatDay(entry.date, "de-DE")}`.toLocaleLowerCase("de-DE").includes(wanted))
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }, [all, deferredQuery]);

  if (!adapter || !data) {
    return (
      <Page>
        <PageHeader title={"Fachunternehmer\u00ADerklärungen"} />
        <LoadingState label="Erklärungen werden geladen …" rows={4} />
      </Page>
    );
  }

  const invoiceNumbers = new Map(data.invoices.map((invoice) => [invoice.id, invoice.invoiceNumber]));

  const open = (declaration: ContractorDeclaration) => window.location.assign(`/fachunternehmer/${declaration.id}`);
  const createNew = () => {
    const defaults = loadDeclarationDefaults(adapter);
    // Without stored standard values the sender comes from the settings, so the first declaration is not blank.
    const senderAddress = defaults.senderAddress || senderLine({ name: data.settings.defaultSender.name, address: data.settings.defaultSender.address });
    open(addDeclaration(adapter, createDeclaration({ ...defaults, senderAddress, signatureName: defaults.signatureName || data.settings.defaultSender.name })));
  };
  const duplicate = (source: ContractorDeclaration) => {
    // "For another project": same parties and wording, the project itself is new.
    const copy = createDeclaration({ ...source, kommission: "" });
    open(addDeclaration(adapter, { ...copy, bodyText: source.bodyText, customerId: source.customerId }));
  };

  const recipientOf = (row: ContractorDeclaration) => row.recipientName.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  const titleOf = (row: ContractorDeclaration) => row.kommission.trim() || "Ohne Bauvorhaben";
  const columns: DataTableColumn<ContractorDeclaration>[] = [
    {
      key: "project",
      header: "Bauvorhaben",
      render: (row) => (
        <>
          <PrimaryCell
            title={<span className={row.kommission.trim() ? undefined : "text-ink-muted"}>{titleOf(row)}</span>}
            href={`/fachunternehmer/${row.id}`}
            sub={recipientOf(row) || "Noch kein Empfänger"}
          />
          {/* Phones: the date under the recipient instead of a labelled line. */}
          <span className="mt-1 block font-sans text-base text-ink-muted tabular-nums md:hidden">{formatDay(row.date, "de-DE")}</span>
        </>
      ),
    },
    {
      key: "invoice",
      header: "Zur Rechnung",
      width: "10rem",
      render: (row) => row.invoiceId && invoiceNumbers.has(row.invoiceId)
        ? <TextLink href={`/invoices/${row.invoiceId}`} className="whitespace-nowrap tabular-nums">{invoiceNumbers.get(row.invoiceId) || "ohne Nummer"}</TextLink>
        : <span className="text-ink-muted">–</span>,
    },
    { key: "date", header: "Datum", width: "7.5rem", mobile: "hide", render: (row) => <span className="whitespace-nowrap tabular-nums">{formatDay(row.date, "de-DE")}</span> },
    {
      key: "actions",
      header: "Aktionen",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (row) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`Weitere Aktionen für ${row.kommission || "Erklärung ohne Bauvorhaben"}`}
            items={[
              { kind: "link", label: "Öffnen", href: `/fachunternehmer/${row.id}` },
              { label: "Für weiteres Bauvorhaben kopieren", onSelect: () => duplicate(row) },
              { kind: "separator" },
              { label: "Erklärung löschen …", tone: "danger", onSelect: () => setDeleteConfirm(row.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  const total = data.contractorDeclarations?.length ?? 0;
  return (
    <Page>
      <PageHeader
        title={"Fachunternehmer\u00ADerklärungen"}
        description="Übereinstimmungs- und Fachunternehmererklärungen je Bauvorhaben. Aus einer Rechnung heraus erstellt, sind Empfänger und Bauvorhaben schon ausgefüllt."
        actions={<Button variant="primary" onClick={createNew}>Neue Erklärung</Button>}
      />

      {total === 0 ? (
        <EmptyState
          title="Noch keine gespeicherten Erklärungen"
          description="Legen Sie eine Erklärung an. Absender, Unterschrift und Text übernehmen spätere Erklärungen als Standard. Tipp: In einer Rechnung finden Sie unter „Weitere Aktionen“ den Punkt „Fachunternehmererklärung erstellen“."
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label="Verzeichnis">
          <FilterBar label="Erklärungen filtern" aside={<span>{rows.length} {rows.length === 1 ? "Erklärung" : "Erklärungen"}</span>}>
            <FilterControl width="grow">
              <Field label="Suchen" hideLabel>
                <SearchInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Bauvorhaben, Empfänger oder Datum" />
              </Field>
            </FilterControl>
            {query !== "" && <Button variant="quiet" onClick={() => setQuery("")}>Zurücksetzen</Button>}
          </FilterBar>
          <DataTable
            caption="Fachunternehmererklärungen"
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
            rowHref={(row) => `/fachunternehmer/${row.id}`}
            empty="Keine passende Erklärung. Ändern Sie die Suche."
          />
        </section>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (deleteConfirm) deleteDeclaration(adapter, deleteConfirm); }}
        returnFocusSelector="#inhalt"
        title="Erklärung löschen?"
        description="Die gespeicherte Erklärung wird endgültig entfernt."
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        warningLabel="Das lässt sich nicht rückgängig machen."
        variant="danger"
      />
    </Page>
  );
}
