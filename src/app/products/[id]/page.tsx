"use client";

import { use, useMemo, useState } from "react";
import { LinkButton } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Field } from "@/components/ui/Field";
import { FormPage, FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { EmptyState, LoadingState, Page, PageHeader, RecordStamp, initialsOf } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { usePageCrumb } from "@/components/shell/AppShell";
import { t } from "@/lib/i18n";
import { formatMoney, roundMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { deleteProduct, upsertProduct } from "@/lib/storage/store";
import type { Product } from "@/lib/domain";
import { perUnit, productUsage, taxInWords, usageInWords } from "../usage";

/*
 * One product: name and description as they go into an invoice position, then unit, price and tax rate. Saved while
 * typing. The header repeats price per unit, tax rate and where the product is used.
 */
export default function ProductEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const [showDelete, setShowDelete] = useState(false);
  const product = useMemo(() => data?.products.find((p) => p.id === id) ?? null, [data?.products, id]);
  const usage = useMemo(() => productUsage(data).get(id) ?? 0, [data, id]);
  usePageCrumb(product ? product.name || t(language, "common.unnamed") : null);

  if (!adapter || !data) {
    return (
      <Page>
        <LoadingState label={t(language, "common.loading")} rows={4} />
      </Page>
    );
  }

  if (!product) {
    return (
      <Page>
        <EmptyState
          title={t(language, "products.notFound").replace(/\.$/, "")}
          description={de ? "Vielleicht wurde es gelöscht. In der Liste finden Sie alle übrigen Produkte und Leistungen." : "It may have been deleted. The list shows all other products and services."}
          action={<LinkButton href="/products">{t(language, "products.back")}</LinkButton>}
        />
      </Page>
    );
  }

  const save = (next: Product) => upsertProduct(adapter, next);
  const name = product.name || t(language, "common.unnamed");

  return (
    <Page>
      <PageHeader
        variant="entity"
        title={product.name || (de ? "Neues Produkt" : t(language, "products.new"))}
        initials={initialsOf(product.name) || "P"}
        description={de ? "Wird in der Rechnung als Position eingesetzt. Änderungen werden automatisch gespeichert." : "Filled into an invoice as a line item. Changes are saved automatically."}
        meta={[
          perUnit(formatMoney(product.unitPrice, currency, locale), product.unit, de),
          product.taxRate === undefined ? t(language, "products.noTax") : `${taxInWords(product.taxRate, de, "")} ${de ? "MwSt." : "tax"}`,
          usage > 0 ? `${de ? "Verwendet in" : "Used in"} ${usageInWords(usage, de)}` : (de ? "Noch nicht verwendet" : "Not used yet"),
        ]}
        actions={
          <OverflowMenu
            label={`${de ? "Weitere Aktionen für" : "More actions for"} ${name}`}
            items={[
              { kind: "link", label: de ? "Alle Produkte" : "All products", href: "/products" },
              { kind: "separator" },
              { label: de ? "Produkt löschen …" : "Delete product …", tone: "danger", onSelect: () => setShowDelete(true) },
            ]}
          />
        }
      />

      <FormPage>
        <FormSection title={de ? "Bezeichnung" : t(language, "products.basicInfo")} description={de ? "So erscheint das Produkt in der Auswahl und in der Rechnungsposition." : undefined}>
          <Field label={t(language, "products.name")}>
            <Input value={product.name} onChange={(e) => save({ ...product, name: e.target.value })} placeholder={de ? "Produkt- oder Leistungsname" : "Product or service name"} />
          </Field>
          <Field label={`${t(language, "products.category")} ${de ? "(optional)" : "(optional)"}`}>
            <Input value={product.category || ""} onChange={(e) => save({ ...product, category: e.target.value })} placeholder={de ? "z. B. Montage, Material" : "e.g. Consulting, Development"} />
          </Field>
          <Field
            label={t(language, "products.description")}
            hint={de ? "Steht so in der Rechnungsposition. Leer gelassen steht dort der Name." : "Appears like this in the line item. If empty, the name is used."}
            className="@md:col-span-2"
          >
            <Textarea rows={3} value={product.description} onChange={(e) => save({ ...product, description: e.target.value })} />
          </Field>
        </FormSection>

        <FormSection title={de ? "Preis und Steuer" : t(language, "products.pricing")} columns={3}>
          <Field label={t(language, "products.unit")}>
            <Input value={product.unit || ""} onChange={(e) => save({ ...product, unit: e.target.value })} placeholder={de ? "z. B. Stunde, Stück" : "e.g. hour, unit"} />
          </Field>
          <Field label={t(language, "products.unitPrice")} hint={de ? "Mit Komma, z. B. 85,50" : "e.g. 85.50"}>
            <DecimalInput value={product.unitPrice} onValueChange={(unitPrice) => save({ ...product, unitPrice: unitPrice ?? 0 })} />
          </Field>
          <Field label={`${t(language, "products.taxRate")} %`} hint={de ? "z. B. 19. Leer lassen für ohne Steuer." : "e.g. 19. Leave empty for no tax."}>
            <DecimalInput allowEmpty value={product.taxRate === undefined ? undefined : roundMoney(product.taxRate * 100)} onValueChange={(percent) => save({ ...product, taxRate: percent === undefined ? undefined : percent / 100 })} />
          </Field>
        </FormSection>

        <RecordStamp>
          {t(language, "common.created")} {new Date(product.createdAt).toLocaleString(locale)}, {t(language, "common.updated").toLocaleLowerCase(locale)} {new Date(product.updatedAt).toLocaleString(locale)}
        </RecordStamp>
      </FormPage>

      <ConfirmDialog
        open={showDelete}
        onClose={() => setShowDelete(false)}
        onConfirm={() => { deleteProduct(adapter, id); window.location.assign("/products"); }}
        title={de ? "Produkt löschen?" : t(language, "products.deleteTitle")}
        description={de
          ? usage > 0
            ? `Das Produkt verschwindet aus der Auswahl. Die Positionen in ${usageInWords(usage, de)} bleiben, wie sie sind.`
            : "Das Produkt verschwindet aus der Auswahl für neue Positionen."
          : t(language, "products.deleteDescriptionLong")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
    </Page>
  );
}
