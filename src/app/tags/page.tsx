"use client";

import { useDeferredValue, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input, SearchInput } from "@/components/ui/Input";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { SidePanel } from "@/components/ui/Sheet";
import { cn } from "@/components/platform/lib/cn";
import { t } from "@/lib/i18n";
import type { Tag } from "@/lib/domain";
import { usePersistedData } from "@/lib/storage/useStore";
import { createTag, deleteTag, upsertTag } from "@/lib/storage/store";

/*
 * Schlagwörter: one row per tag, flush on hairlines: its colour as a dot, the name, where it is used. Name and colour
 * are changed in a side panel (click the name or „Bearbeiten …“ in the row menu); the colour there is a radio group
 * of the stored preset colours (one tab stop, arrow keys move). Every change is saved at once, as before. A new tag
 * opens the panel with the cursor in its name. Deleting sits in the row's „…“ menu and removes the tag from every
 * invoice and quote that carries it.
 */

/* Stored tag colours (user data); not UI tokens. Kept exactly as before. */
const PRESET_COLORS: Array<[string, string]> = [
  ["#ef4444", "Rot"], ["#f97316", "Orange"], ["#f59e0b", "Bernstein"], ["#84cc16", "Limette"], ["#22c55e", "Grün"],
  ["#14b8a6", "Petrol"], ["#06b6d4", "Cyan"], ["#3b82f6", "Blau"], ["#6366f1", "Indigo"], ["#8b5cf6", "Violett"],
  ["#a855f7", "Lila"], ["#d946ef", "Fuchsia"], ["#ec4899", "Pink"], ["#f43f5e", "Rosé"],
];

type Usage = { invoices: number; quotes: number };

function usageParts(usage: Usage, de: boolean): string[] {
  const parts: string[] = [];
  if (usage.invoices > 0) parts.push(`${usage.invoices} ${de ? (usage.invoices === 1 ? "Rechnung" : "Rechnungen") : (usage.invoices === 1 ? "invoice" : "invoices")}`);
  if (usage.quotes > 0) parts.push(`${usage.quotes} ${de ? (usage.quotes === 1 ? "Angebot" : "Angebote") : (usage.quotes === 1 ? "quote" : "quotes")}`);
  return parts;
}

/** The same, as a dative object for the delete question („aus 3 Rechnungen und 2 Angeboten“). */
function usageObject(usage: Usage, de: boolean): string {
  const parts: string[] = [];
  if (usage.invoices > 0) parts.push(`${usage.invoices} ${de ? (usage.invoices === 1 ? "Rechnung" : "Rechnungen") : (usage.invoices === 1 ? "invoice" : "invoices")}`);
  if (usage.quotes > 0) parts.push(`${usage.quotes} ${de ? (usage.quotes === 1 ? "Angebot" : "Angeboten") : (usage.quotes === 1 ? "quote" : "quotes")}`);
  return parts.join(de ? " und " : " and ");
}

/**
 * Colour choice as a real radio group: only the chosen colour is a tab stop, arrow keys move and choose. A colour that
 * is not one of the presets (older data) stays visible and chosen as „Bisherige Farbe“ in front of them.
 */
function ColorChoice({ value, label, onChange }: { value: string; label: string; onChange: (color: string) => void }) {
  const group = useRef<HTMLDivElement>(null);
  // Remembered from the first render, so the swatch stays (and can be chosen again) after picking a preset.
  const [legacy] = useState(() => (!value || PRESET_COLORS.some(([color]) => color === value) ? null : value));
  const options: Array<[string, string]> = legacy ? [[legacy, "Bisherige Farbe"], ...PRESET_COLORS] : PRESET_COLORS;
  const selected = options.findIndex(([color]) => color === value);
  const focusable = selected >= 0 ? selected : 0;
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : step ? (index + step + options.length) % options.length : -1;
    if (target < 0) return;
    event.preventDefault();
    onChange(options[target][0]);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[target]?.focus();
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map(([color, name], index) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={name}
          title={name}
          tabIndex={index === focusable ? 0 : -1}
          onClick={() => onChange(color)}
          onKeyDown={(event) => move(event, index)}
          className={cn("size-7 rounded-pill border-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50", value === color ? "border-ink" : "border-surface")}
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

export default function TagsPage() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; usage: Usage } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const tags = useMemo(() => {
    const all = data?.tags ?? [];
    const q = deferredSearch.trim().toLocaleLowerCase(locale);
    if (!q) return all;
    return all.filter((tag) => tag.name.toLocaleLowerCase(locale).includes(q));
  }, [data?.tags, deferredSearch, locale]);

  // Where each tag is used; deleting it removes it from invoices and quotes alike.
  const usage = useMemo(() => {
    const counts = new Map<string, Usage>();
    const add = (tagIds: string[] | undefined, kind: keyof Usage) => {
      for (const tagId of tagIds ?? []) {
        const entry = counts.get(tagId) ?? { invoices: 0, quotes: 0 };
        entry[kind] += 1;
        counts.set(tagId, entry);
      }
    };
    for (const invoice of data?.invoices ?? []) add(invoice.tagIds, "invoices");
    for (const quote of data?.quotes ?? []) add(quote.tagIds, "quotes");
    return counts;
  }, [data?.invoices, data?.quotes]);

  const save = (tag: Tag) => adapter && upsertTag(adapter, tag);
  // Back on the tag's row after the panel closed, not on the opener (for „Neues Schlagwort“ the new row is where work
  // continues): wait until the panel is gone, then one task more, so this comes after SidePanel's own focus return.
  const closePanel = () => {
    const id = editing;
    setEditing(null);
    if (!id) return;
    const started = performance.now();
    const attempt = () => {
      if (document.querySelector('[data-slot="sheet-content"]') && performance.now() - started < 1500) {
        requestAnimationFrame(attempt);
        return;
      }
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-tag-edit="${id}"]`)?.focus(), 0);
    };
    requestAnimationFrame(attempt);
  };
  const handleCreate = () => {
    if (!adapter) return;
    setSearch("");
    setEditing(createTag(adapter).id);
  };
  const nameOf = (tag: Tag) => tag.name || t(language, "common.unnamed");

  const columns: DataTableColumn<Tag>[] = [
    {
      key: "tag",
      header: de ? "Schlagwort" : "Tag",
      render: (tag) => (
        <span className="flex min-w-0 items-center gap-3">
          <span aria-hidden className="size-3.5 shrink-0 rounded-pill" style={{ backgroundColor: tag.color }} />
          <button
            type="button"
            data-tag-edit={tag.id}
            onClick={() => setEditing(tag.id)}
            aria-label={`${nameOf(tag)}, ${de ? "bearbeiten" : "edit"}`}
            className={cn(
              "min-w-0 cursor-pointer rounded-sm text-left font-sans text-2xl/6 font-medium wrap-anywhere outline-none hover:underline hover:decoration-line-strong hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring/50",
              tag.name ? "text-ink" : "text-ink-muted",
            )}
          >
            {nameOf(tag)}
          </button>
        </span>
      ),
    },
    {
      key: "usage",
      header: de ? "Verwendet in" : "Used in",
      numeric: true,
      width: "11rem",
      render: (tag) => {
        const parts = usageParts(usage.get(tag.id) ?? { invoices: 0, quotes: 0 }, de);
        // One kind per line, never broken inside „1 Angebot“.
        return parts.length > 0
          ? <span className="inline-flex flex-col items-end gap-0.5 tabular-nums max-md:flex-row max-md:flex-wrap max-md:justify-end max-md:gap-x-1">{parts.map((part, index) => <span key={part} className="whitespace-nowrap">{part}{index < parts.length - 1 && <span className="md:hidden">,</span>}</span>)}</span>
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
      render: (tag) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${nameOf(tag)}`}
            items={[
              { label: de ? "Bearbeiten …" : "Edit …", onSelect: () => setEditing(tag.id) },
              { kind: "separator" },
              { label: de ? "Schlagwort löschen …" : "Delete tag …", tone: "danger", onSelect: () => setDeleteConfirm({ id: tag.id, usage: usage.get(tag.id) ?? { invoices: 0, quotes: 0 } }) },
            ]}
          />
        </span>
      ),
    },
  ];

  const title = de ? "Schlagwörter" : t(language, "tags.title");
  if (!data) {
    return (
      <Page>
        <PageHeader title={title} />
        <LoadingState label={de ? "Schlagwörter werden geladen …" : t(language, "common.loading")} rows={3} />
      </Page>
    );
  }

  const total = data.tags.length;
  const editedTag = editing ? data.tags.find((tag) => tag.id === editing) ?? null : null;
  const deleteUsage = deleteConfirm ? usageObject(deleteConfirm.usage, de) : "";
  return (
    <Page>
      <PageHeader
        title={title}
        description={de ? "Ordnen Sie Rechnungen mit farbigen Schlagwörtern. Zuweisen können Sie sie in der Rechnung unter „Gestaltung und mehr“." : "Organise invoices with coloured tags. Assign them in an invoice under “Layout and more”."}
        actions={<Button variant="primary" onClick={handleCreate}>{de ? "Neues Schlagwort" : t(language, "tags.new")}</Button>}
      />

      {total === 0 ? (
        <EmptyState
          title={de ? "Noch keine Schlagwörter" : t(language, "tags.empty")}
          description={de ? "Mit Schlagwörtern kennzeichnen Sie Rechnungen nach Kunde, Projekt oder Zeitraum. Legen Sie das erste oben rechts an." : t(language, "common.createTags")}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label={de ? "Verzeichnis" : "Directory"}>
          <FilterBar label={de ? "Schlagwörter filtern" : "Filter tags"} reset={{ active: search !== "", label: de ? "Zurücksetzen" : "Reset", onReset: () => setSearch("") }} aside={<span>{tags.length} {de ? (tags.length === 1 ? "Schlagwort" : "Schlagwörter") : (tags.length === 1 ? "tag" : "tags")}</span>}>
            <FilterControl width="grow">
              <Field label={de ? "Suchen" : "Search"} hideLabel>
                <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Name des Schlagworts" : "Tag name"} />
              </Field>
            </FilterControl>
          </FilterBar>
          <DataTable
            caption={title}
            columns={columns}
            rows={tags}
            rowKey={(tag) => tag.id}
            empty={de ? "Kein passendes Schlagwort. Ändern Sie die Suche." : t(language, "common.noResults")}
          />
        </section>
      )}

      <SidePanel
        open={editedTag !== null}
        onClose={closePanel}
        title={de ? "Schlagwort bearbeiten" : "Edit tag"}
        description={de ? "Änderungen werden sofort gespeichert und gelten für alle Rechnungen und Angebote mit diesem Schlagwort." : "Changes are saved at once and apply to every invoice and quote with this tag."}
        closeLabel={de ? "Schließen" : "Close"}
        footer={<Button variant="primary" className="ml-auto" onClick={closePanel}>{de ? "Fertig" : "Done"}</Button>}
      >
        {editedTag && (
          <>
            <Field label={de ? "Name" : "Name"}>
              <Input
                value={editedTag.name}
                onChange={(e) => save({ ...editedTag, name: e.target.value })}
                placeholder={de ? "Name des Schlagworts" : t(language, "tags.namePlaceholder")}
              />
            </Field>
            <Field label={de ? "Farbe" : "Colour"}>
              <ColorChoice key={editedTag.id} value={editedTag.color} label={`${de ? "Farbe für" : "Colour for"} ${nameOf(editedTag)}`} onChange={(color) => save({ ...editedTag, color })} />
            </Field>
          </>
        )}
      </SidePanel>

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (adapter && deleteConfirm) deleteTag(adapter, deleteConfirm.id); }}
        returnFocusSelector="#inhalt"
        title={de ? "Schlagwort löschen?" : t(language, "tags.deleteTitle")}
        description={de
          ? deleteUsage ? `Das Schlagwort wird aus ${deleteUsage} entfernt. Sonst ändert sich an diesen Dokumenten nichts.` : "Das Schlagwort wird noch nirgends verwendet."
          : deleteUsage ? `The tag is removed from ${deleteUsage}. Nothing else changes in these documents.` : t(language, "tags.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
