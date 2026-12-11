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
import { KindBadge } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { t } from "@/lib/i18n";
import type { TemplateVariant } from "@/lib/domain";
import { usePersistedData } from "@/lib/storage/useStore";
import { createTemplateVariant, deleteTemplateVariant } from "@/lib/storage/store";

/*
 * Vorlagen: your own variants first (name, base, what differs, where it is used), then the three base templates
 * each variant starts from. A variant only changes spacing, type size and columns; the printed templates themselves
 * stay as they are.
 */

const BASE_NAMES: Record<string, string> = { classic: "Classic", modern: "Modern", minimal: "Minimal" };

export default function TemplatesPage() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const templates = useMemo(() => {
    const all = [...(data?.templateVariants ?? [])].sort((a, b) => (a.name || "￿").localeCompare(b.name || "￿", locale, { sensitivity: "base" }));
    const q = deferredSearch.trim().toLocaleLowerCase(locale);
    if (!q) return all;
    return all.filter((variant) => variant.name.toLocaleLowerCase(locale).includes(q));
  }, [data?.templateVariants, deferredSearch, locale]);

  // Where each variant is chosen: invoices, quotes and recurring invoices.
  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const doc of [...(data?.invoices ?? []), ...(data?.quotes ?? []), ...(data?.recurringInvoices ?? [])]) {
      const variantId = doc.layout?.templateVariantId;
      if (variantId) counts.set(variantId, (counts.get(variantId) ?? 0) + 1);
    }
    return counts;
  }, [data?.invoices, data?.quotes, data?.recurringInvoices]);

  const handleCreate = (baseTemplateId?: string) => {
    if (!adapter) return;
    const variant = createTemplateVariant(adapter, baseTemplateId);
    window.location.assign(`/templates/${variant.id}`);
  };

  const baseTemplates = [
    { id: "classic", name: "Classic", description: de ? "Klassisches Rechnungslayout" : "Traditional invoice layout" },
    { id: "modern", name: "Modern", description: de ? "Sauberes, zeitgemäßes Design" : "Clean, contemporary design" },
    { id: "minimal", name: "Minimal", description: de ? "Schlicht und minimal" : "Simple and minimal" },
  ];

  const paddingLabel = (padding: string) => t(language, padding === "compact" ? "templates.compact" : padding === "spacious" ? "templates.spacious" : "templates.normal");
  const nameOf = (variant: TemplateVariant) => variant.name || t(language, "common.unnamed");
  const columns: DataTableColumn<TemplateVariant>[] = [
    {
      key: "name",
      header: de ? "Variante" : "Variant",
      render: (variant) => (
        <PrimaryCell
          title={<span className={variant.name ? undefined : "text-ink-muted"}>{nameOf(variant)}</span>}
          href={`/templates/${variant.id}`}
          aside={<KindBadge>{BASE_NAMES[variant.baseTemplateId] ?? variant.baseTemplateId}</KindBadge>}
          sub={[
            `${t(language, "templates.fontSizeScale")} ${(variant.customization.fontSizeScale * 100).toFixed(0)} %`,
            `${t(language, "templates.lineSpacing")} ${variant.customization.lineSpacing.toLocaleString(locale)}`,
            `${t(language, "templates.tablePadding")} ${paddingLabel(variant.customization.tablePadding).toLocaleLowerCase(locale)}`,
          ].join(", ")}
        />
      ),
    },
    {
      key: "usage",
      header: de ? "Verwendet in" : "Used in",
      numeric: true,
      width: "10rem",
      render: (variant) => {
        const count = usage.get(variant.id) ?? 0;
        return count > 0
          ? <span className="whitespace-nowrap tabular-nums">{count} {de ? (count === 1 ? "Dokument" : "Dokumenten") : (count === 1 ? "document" : "documents")}</span>
          : <span className="whitespace-nowrap text-ink-muted">{de ? "Noch nicht" : "Not yet"}</span>;
      },
    },
    {
      key: "actions",
      header: de ? "Aktionen" : "Actions",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      className: "text-right",
      render: (variant) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${nameOf(variant)}`}
            items={[
              { kind: "link", label: t(language, "actions.edit"), href: `/templates/${variant.id}` },
              { kind: "separator" },
              { label: de ? "Variante löschen …" : "Delete variant …", tone: "danger", onSelect: () => setDeleteId(variant.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  if (!data) {
    return (
      <Page>
        <PageHeader title={t(language, "templates.title")} />
        <LoadingState label={t(language, "common.loading")} rows={3} />
      </Page>
    );
  }

  const deleteUsage = deleteId ? usage.get(deleteId) ?? 0 : 0;
  return (
    <Page>
      <PageHeader
        title={t(language, "templates.title")}
        description={de ? "Abstände, Schriftgröße und Spalten Ihrer Rechnungen anpassen, ohne die Vorlage selbst zu ändern." : t(language, "templates.description")}
        actions={<Button variant="primary" onClick={() => handleCreate()}>{t(language, "templates.new")}</Button>}
      />

      <Section title={de ? "Eigene Varianten" : t(language, "templates.customVariants")} headingId="varianten">
        {data.templateVariants.length === 0 ? (
          <EmptyState
            title={de ? "Noch keine eigene Variante" : t(language, "templates.empty")}
            description={de ? "Erstellen Sie eine aus einer der Basis-Vorlagen unten. In einer Rechnung wählen Sie sie dann bei der Gestaltung aus." : t(language, "templates.createDescription")}
          />
        ) : (
          <>
            <FilterBar label={de ? "Varianten filtern" : "Filter variants"} aside={<span>{templates.length} {de ? (templates.length === 1 ? "Variante" : "Varianten") : "variants"}</span>} reset={{ active: Boolean(search), label: de ? "Zurücksetzen" : "Reset", onReset: () => setSearch("") }}>
              <FilterControl width="grow">
                <Field label={de ? "Suchen" : "Search"} hideLabel>
                  <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Name der Variante" : "Variant name"} />
                </Field>
              </FilterControl>
            </FilterBar>
            <DataTable
              caption={de ? "Eigene Varianten" : t(language, "templates.customVariants")}
              columns={columns}
              rows={templates}
              rowKey={(variant) => variant.id}
              rowHref={(variant) => `/templates/${variant.id}`}
              empty={de ? "Keine passende Variante. Ändern Sie die Suche." : t(language, "common.noResults")}
            />
          </>
        )}
      </Section>

      <Section title={t(language, "templates.baseTemplates")} headingId="basis" summary={de ? "Jede Variante baut auf einer dieser drei Grundvorlagen auf. Die Grundvorlagen selbst bleiben unverändert." : "Every variant builds on one of these three base templates. The base templates themselves stay unchanged."}>
        <ListRows label={t(language, "templates.baseTemplates")}>
          {baseTemplates.map((template) => (
            <ListRow
              key={template.id}
              title={template.name}
              sub={template.description}
              action={<Button size="sm" variant="ghost" aria-label={`${t(language, "actions.createVariant")}: ${template.name}`} onClick={() => handleCreate(template.id)}>{t(language, "actions.createVariant")}</Button>}
            />
          ))}
        </ListRows>
      </Section>

      <ConfirmDialog
        open={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={() => { if (adapter && deleteId) { deleteTemplateVariant(adapter, deleteId); setDeleteId(null); } }}
        returnFocusSelector="#inhalt"
        title={t(language, "templates.deleteTitle")}
        description={de
          ? `Die Variante verschwindet aus der Auswahl.${deleteUsage === 1 ? " Das Dokument, das sie verwendet, behält seine Einstellungen." : deleteUsage > 1 ? ` Die ${deleteUsage} Dokumente, die sie verwenden, behalten ihre Einstellungen.` : ""}`
          : t(language, "templates.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
