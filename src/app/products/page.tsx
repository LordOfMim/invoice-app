"use client";

import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SearchInput } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { DataTable, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { FilterBar, FilterControl } from "@/components/ui/FormLayout";
import { EmptyState, LoadingState, Page, PageHeader } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { KindBadge } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import type { Language, Product } from "@/lib/domain";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { createProduct, deleteProduct } from "@/lib/storage/store";
import { perUnit, productUsage, taxInWords, unitLine, usageInWords } from "./usage";

/*
 * Produkte und Leistungen: the catalogue an invoice takes positions from. Sorted by name; the row names the product
 * with its description below and the category beside it, the price per unit and the tax rate right, and how many
 * documents already use it. Category filter in the address (`?kategorie=`), so „Zurück“ returns to the same list.
 */

function ProductsLoading({ language }: { language: Language }) {
  return (
    <Page>
      <PageHeader title={language === "de" ? "Produkte und Leistungen" : "Products and services"} />
      <LoadingState label={t(language, "common.loading")} rows={6} />
    </Page>
  );
}

export default function ProductsPage() {
  // The category filter comes from the address, which is only known in the browser.
  return (
    <Suspense fallback={<ProductsLoading language="de" />}>
      <ProductsDirectory />
    </Suspense>
  );
}

function ProductsDirectory() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const searchParams = useSearchParams();
  const category = searchParams.get("kategorie") ?? "";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const setCategory = (next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next) params.set("kategorie", next);
    else params.delete("kategorie");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  };

  const categories = useMemo(() => {
    const names = new Set<string>();
    for (const product of data?.products ?? []) if (product.category?.trim()) names.add(product.category.trim());
    return [...names].sort((a, b) => a.localeCompare(b, locale, { sensitivity: "base" }));
  }, [data?.products, locale]);
  // A category from an old link that no longer exists shows the whole list instead of an empty one.
  const activeCategory = categories.includes(category) ? category : "";

  const products = useMemo(() => {
    const q = deferredSearch.trim().toLocaleLowerCase(locale);
    return [...(data?.products ?? [])]
      .filter((p) => !activeCategory || p.category?.trim() === activeCategory)
      .filter((p) => !q || `${p.name} ${p.description} ${p.category ?? ""}`.toLocaleLowerCase(locale).includes(q))
      .sort((a, b) => (a.name.trim() || "￿").localeCompare(b.name.trim() || "￿", locale, { sensitivity: "base" }));
  }, [data?.products, deferredSearch, activeCategory, locale]);

  const usage = useMemo(() => productUsage(data), [data]);

  const handleCreate = () => {
    if (!adapter) return;
    const product = createProduct(adapter, data?.settings.defaultTaxRate);
    window.location.assign(`/products/${product.id}`);
  };
  const nameOf = (product: Product) => product.name || t(language, "common.unnamed");
  const price = (product: Product) => formatMoney(product.unitPrice, currency, locale);

  const columns: DataTableColumn<Product>[] = [
    {
      key: "name",
      header: de ? "Produkt oder Leistung" : "Product or service",
      render: (product) => (
        <>
          <PrimaryCell
            title={<span className={product.name ? undefined : "text-ink-muted"}>{nameOf(product)}</span>}
            href={`/products/${product.id}`}
            sub={product.description.trim() || undefined}
            // Lokale Lösung: KindBadge hat keine Höchstbreite; lange Kategorien würden die Tabelle verbreitern (gemeldet).
            aside={product.category?.trim() ? <KindBadge className="max-w-40" title={product.category.trim()}><span className="truncate">{product.category.trim()}</span></KindBadge> : undefined}
          />
          {/* Phones: price per unit and tax rate in one line under the name. */}
          <span className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 md:hidden">
            <span className="font-sans text-xl font-medium text-ink tabular-nums">{perUnit(price(product), product.unit, de)}</span>
            <span className="font-sans text-base text-ink-muted tabular-nums">{product.taxRate === undefined ? t(language, "products.noTax") : `${taxInWords(product.taxRate, de, "")} ${de ? "MwSt." : "tax"}`}</span>
          </span>
        </>
      ),
    },
    {
      key: "price",
      header: de ? "Preis" : "Price",
      numeric: true,
      width: "9.5rem",
      mobile: "hide",
      render: (product) => (
        <span className="flex flex-col items-end">
          <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{price(product)}</span>
          {unitLine(product.unit, de) && <span className="font-sans text-base text-ink-muted">{unitLine(product.unit, de)}</span>}
        </span>
      ),
    },
    {
      key: "tax",
      header: de ? "MwSt." : "Tax",
      numeric: true,
      width: "5.5rem",
      mobile: "hide",
      render: (product) => <span className={product.taxRate === undefined ? "text-ink-muted" : "whitespace-nowrap"}>{taxInWords(product.taxRate, de, t(language, "products.noTax"))}</span>,
    },
    {
      key: "usage",
      header: de ? "Verwendet in" : "Used in",
      numeric: true,
      width: "8.5rem",
      render: (product) => {
        const count = usage.get(product.id) ?? 0;
        return count > 0
          ? <span className="whitespace-nowrap tabular-nums">{usageInWords(count, de)}</span>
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
      render: (product) => (
        <span className="flex items-center justify-end">
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${nameOf(product)}`}
            items={[
              { kind: "link", label: t(language, "actions.edit"), href: `/products/${product.id}` },
              { kind: "separator" },
              { label: de ? "Produkt löschen …" : "Delete product …", tone: "danger", onSelect: () => setDeleteConfirm(product.id) },
            ]}
          />
        </span>
      ),
    },
  ];

  const title = de ? "Produkte und Leistungen" : "Products and services";
  if (!data) return <ProductsLoading language={language} />;

  const total = data.products.length;
  const filtered = search !== "" || activeCategory !== "";
  const deleteUsage = deleteConfirm ? usage.get(deleteConfirm) ?? 0 : 0;
  return (
    <Page>
      <PageHeader
        title={title}
        description={de ? "Wiederkehrende Positionen mit Preis und Steuersatz. In der Rechnung übernehmen Sie sie unter „Positionen“." : "Reusable line items with price and tax rate. Add them to an invoice under “Line items”."}
        actions={<Button variant="primary" onClick={handleCreate}>{t(language, "products.new")}</Button>}
      />
      {total === 0 ? (
        <EmptyState
          title={de ? "Noch keine Produkte" : t(language, "products.empty")}
          description={de ? "Legen Sie Leistungen an, die Sie oft berechnen, etwa eine Arbeitsstunde oder eine Anfahrt. In der Rechnung setzen Sie sie dann mit einem Klick ein." : t(language, "common.addFirstProduct")}
        />
      ) : (
        <section className="flex min-w-0 flex-col gap-5" aria-label={de ? "Verzeichnis" : "Directory"}>
          <FilterBar label={de ? "Produkte filtern" : "Filter products"} aside={<span>{products.length} {de ? (products.length === 1 ? "Eintrag" : "Einträge") : (products.length === 1 ? "entry" : "entries")}</span>} reset={{ active: Boolean(filtered), label: de ? "Zurücksetzen" : "Reset", onReset: () => { setSearch(""); setCategory(""); } }}>
            <FilterControl width="grow">
              <Field label={de ? "Suchen" : "Search"} hideLabel>
                <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={de ? "Name, Beschreibung oder Kategorie" : "Name, description or category"} />
              </Field>
            </FilterControl>
            {categories.length > 0 && (
              <FilterControl width="md">
                <Field label={de ? "Kategorie" : "Category"} hideLabel>
                  <Select value={activeCategory} onChange={(e) => setCategory(e.target.value)}>
                    <option value="">{de ? "Alle Kategorien" : "All categories"}</option>
                    {categories.map((name) => <option key={name} value={name}>{name}</option>)}
                  </Select>
                </Field>
              </FilterControl>
            )}
          </FilterBar>
          <DataTable
            caption={title}
            columns={columns}
            rows={products}
            rowKey={(product) => product.id}
            rowHref={(product) => `/products/${product.id}`}
            empty={de ? "Kein passendes Produkt. Ändern Sie die Suche oder die Kategorie." : t(language, "common.tryDifferentSearch")}
          />
        </section>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => { if (adapter && deleteConfirm) deleteProduct(adapter, deleteConfirm); }}
        returnFocusSelector="#inhalt"
        title={de ? "Produkt löschen?" : t(language, "products.deleteTitle")}
        description={de
          ? deleteUsage > 0
            ? `Das Produkt verschwindet aus der Auswahl. Die Positionen in ${usageInWords(deleteUsage, de)} bleiben, wie sie sind.`
            : "Das Produkt verschwindet aus der Auswahl für neue Positionen."
          : t(language, "products.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
