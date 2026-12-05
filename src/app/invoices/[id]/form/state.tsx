"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import type { AppSettings, CreditNote, Customer, Invoice, InvoiceLineItem, Product } from "@/lib/domain";
import type { StorageAdapter } from "@/lib/storage/types";
import { computeInvoiceBalance, isDraftInvoice } from "@/lib/calc";
import { switchReverseCharge, withCustomer } from "@/lib/documents";
import { liveEInvoiceErrors, type EInvoiceCheck } from "@/lib/einvoice/live";
import { messageAt, readinessFor, suggestedFormat, type FormArea, type OpenItem, type OutputChoice, type Readiness } from "@/lib/einvoice/readiness";
import { updateInvoice, upsertInvoice } from "@/lib/storage/store";
import { usePersistedData } from "@/lib/storage/useStore";
import { fieldId } from "../fields";

/*
 * State of the invoice input mask, shared by its areas (recipient, details, items, payment, sender, finish). Every
 * input is saved at once, as before. The readiness for the chosen output (ZUGFeRD, XRechnung or the ordinary PDF) is
 * recomputed for every change; a message appears at its field once the user left that field, jumped to it from the
 * list of open details, or tried to finish. How an area is brought into view (scrolling, opening a stage, selecting a
 * part of the document) belongs to the layout around the areas, which passes `showArea`.
 */

export type InvoiceFormState = {
  adapter: StorageAdapter;
  /** Everything else the document refers to (tags, template variants, declarations, quotes). */
  data: NonNullable<ReturnType<typeof usePersistedData>["data"]>;
  invoice: Invoice;
  kind: "invoice" | "quote";
  settings: AppSettings | undefined;
  customers: readonly Customer[];
  products: Product[];
  documents: readonly Invoice[];
  allInvoices: readonly Invoice[];
  creditNotes: readonly CreditNote[];
  customer: Customer | undefined;
  previousDocument: Invoice | undefined;
  currency: string;
  locale: string;
  de: boolean;
  save: (next: Invoice | ((prev: Invoice) => Invoice)) => void;
  updateLineItem: (lineItemId: string, updater: (item: InvoiceLineItem) => InvoiceLineItem) => void;
  removeLineItem: (lineItemId: string) => void;
  moveLineItem: (lineItemId: string, offset: -1 | 1) => void;
  selectCustomer: (customerId: string) => void;
  setReverseCharge: (enabled: boolean) => void;
  format: OutputChoice;
  suggested: OutputChoice;
  setFormat: (format: OutputChoice) => void;
  readiness: Readiness;
  /** The last check of a structured export: the validator's findings stay at their fields until their value changes. */
  check: EInvoiceCheck | undefined;
  setCheck: (check: EInvoiceCheck | undefined) => void;
  /** Message at a control, when it is to be shown there (left, jumped to, or after an attempt to finish). */
  errorAt: (control: string) => string | undefined;
  /** Field-keyed messages for the older sub-editors (`lineItems.2.quantity` → message). */
  errorMap: Record<string, string>;
  /** Show every open message at its field (after „Rechnung stellen“ / an export with open details). */
  revealAll: () => void;
  /** The sender area is folded while it is complete. */
  senderOpen: boolean;
  setSenderOpen: (open: boolean) => void;
  /** Brings the control of an open detail into view and focuses it; the layout decides how its area is shown. */
  jumpTo: (item: Pick<OpenItem, "area" | "control">) => void;
  /** Focus-out handler for the input column: marks a left field as touched. */
  onBlurCapture: (event: FocusEvent<HTMLElement>) => void;
};

const FormContext = createContext<InvoiceFormState | null>(null);

export function useInvoiceForm(): InvoiceFormState {
  const value = useContext(FormContext);
  if (!value) throw new Error("useInvoiceForm outside InvoiceFormProvider");
  return value;
}

/** Targets that are a whole area, not one field (a finding without its own field lands at „Fertigstellen“). */
const AREA_TARGET: Record<string, string> = { finish: "fertigstellen" };

/**
 * Focus a control once its area is rendered (two frames: the area may have just been opened). A target that is an
 * area (`positionen`, `rechnungsdaten`, `finish`) gets the focus on its heading, never on the unfocusable section.
 */
export function focusControl(control: string) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const area = AREA_TARGET[control] ?? control;
    const found = document.getElementById(fieldId(control)) ?? document.getElementById(`${area}-title`) ?? document.getElementById(area);
    const element = found && found.tabIndex < 0 && !found.matches("input, select, textarea, button, a[href]")
      ? found.querySelector<HTMLElement>("h2[tabindex], h3[tabindex], input, select, textarea, button") ?? found
      : found;
    if (!element) return;
    element.scrollIntoView({ block: "center" });
    if (element instanceof HTMLElement) element.focus({ preventScroll: true });
    // A section that was just unfolded is still growing; bring the control into view once more when it has.
    window.setTimeout(() => {
      const rect = element.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) element.scrollIntoView({ block: "center" });
    }, 260);
  }));
}

export function InvoiceFormProvider({ id, kind = "invoice", showArea, children, fallback, missing }: {
  id: string;
  kind?: "invoice" | "quote";
  /** Makes an area visible (scroll, stage, selected part); called before the control is focused. */
  showArea: (area: FormArea) => void;
  children: (state: InvoiceFormState) => ReactNode;
  /** While the data loads. */
  fallback: ReactNode;
  /** The data is loaded and holds no document with this id (deleted, or an outdated link). */
  missing?: ReactNode;
}) {
  const { adapter, data } = usePersistedData();
  const collection = kind === "quote" ? "quotes" : "invoices";
  const documents = data?.[collection];
  const invoice = useMemo(() => documents?.find((entry) => entry.id === id) ?? null, [documents, id]);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [allRevealed, setAllRevealed] = useState(false);
  const [senderOpenState, setSenderOpen] = useState<boolean | null>(null);
  const [check, setCheck] = useState<EInvoiceCheck | undefined>(undefined);
  const showAreaRef = useRef(showArea);
  showAreaRef.current = showArea;

  const settings = data?.settings;
  const customers = useMemo(() => data?.customers ?? [], [data?.customers]);
  const products = useMemo(() => data?.products ?? [], [data?.products]);
  const allInvoices = useMemo(() => data?.invoices ?? [], [data?.invoices]);
  const allQuotes = data?.quotes;
  const creditNotes = useMemo(() => data?.creditNotes ?? [], [data?.creditNotes]);
  const customer = invoice?.customerId ? customers.find((entry) => entry.id === invoice.customerId) : undefined;
  const suggested: OutputChoice = invoice ? suggestedFormat(invoice, customer) : "zugferd";
  // An invoice issued before the output was kept with it stays an ordinary PDF unless its structured form is already
  // complete: the mask never urges changes to what the customer already has. Decided once per opened invoice.
  const issuedOutput = useMemo<OutputChoice | undefined>(() => {
    if (!invoice || kind !== "invoice" || invoice.einvoice?.output || isDraftInvoice(invoice)) return undefined;
    return readinessFor(invoice, suggested, [], kind).ready ? suggested : "pdf";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id, kind]);
  // The output chosen for this invoice is kept with it (an XRechnung stays an XRechnung after reopening).
  const format: OutputChoice = (kind === "invoice" && invoice?.einvoice?.output) || issuedOutput || suggested;
  // The validator's findings of the last structured export count while their format is the chosen one.
  const readiness = useMemo(() => {
    if (!invoice) return null;
    const extra = kind === "invoice" && check && format !== "pdf" && check.format === format ? liveEInvoiceErrors(invoice, check) : [];
    return readinessFor(invoice, format, extra, kind);
  }, [invoice, format, check, kind]);

  const previousDocument = useMemo(() => {
    if (!invoice) return undefined;
    const name = invoice.recipient.name.trim().toLocaleLowerCase("de-DE");
    if (!invoice.customerId && !name) return undefined;
    const sameCustomer = (other: Invoice) => other.id !== invoice.id && other.lineItems.some((item) => item.type === "item" && item.description.trim())
      && (invoice.customerId ? other.customerId === invoice.customerId : other.recipient.name.trim().toLocaleLowerCase("de-DE") === name);
    const pool = [...allInvoices, ...(kind === "quote" ? allQuotes ?? [] : [])].filter(sameCustomer);
    return pool.sort((a, b) => `${b.invoiceDate}|${b.createdAt}`.localeCompare(`${a.invoiceDate}|${a.createdAt}`))[0];
    // Only identity and customer decide; typing into this document must not re-sort the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allInvoices, allQuotes, kind, invoice?.id, invoice?.customerId, invoice?.recipient.name]);

  const save = useCallback((next: Invoice | ((prev: Invoice) => Invoice)) => {
    if (!adapter) return;
    if (typeof next === "function") updateInvoice(adapter, id, next, collection);
    else upsertInvoice(adapter, next, collection);
  }, [adapter, id, collection]);
  const updateLineItem = useCallback((lineItemId: string, updater: (item: InvoiceLineItem) => InvoiceLineItem) => {
    save((prev) => ({ ...prev, lineItems: prev.lineItems.map((item) => (item.id === lineItemId ? updater(item) : item)) }));
  }, [save]);
  const removeLineItem = useCallback((lineItemId: string) => {
    save((prev) => ({ ...prev, lineItems: prev.lineItems.filter((item) => item.id !== lineItemId) }));
  }, [save]);
  const moveLineItem = useCallback((lineItemId: string, offset: -1 | 1) => {
    save((prev) => {
      const index = prev.lineItems.findIndex((item) => item.id === lineItemId);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= prev.lineItems.length) return prev;
      const lineItems = [...prev.lineItems];
      [lineItems[index], lineItems[target]] = [lineItems[target], lineItems[index]];
      return { ...prev, lineItems };
    });
  }, [save]);

  const onBlurCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.id.startsWith("f-")) return;
    const domId = target.id;
    setTouched((previous) => (previous.has(domId) ? previous : new Set([...previous, domId])));
  }, []);

  const sender = invoice?.sender;
  const senderComplete = !!sender?.name.trim() && !!sender?.address.trim() && !(readiness?.open.some((item) => item.area === "sender"));
  const senderOpen = senderOpenState ?? !senderComplete;

  const jumpTo = useCallback((item: Pick<OpenItem, "area" | "control">) => {
    if (item.area === "sender") setSenderOpen(true);
    setTouched((previous) => new Set([...previous, fieldId(item.control)]));
    showAreaRef.current(item.area);
    focusControl(item.control);
  }, []);

  if (!adapter || !data) return <>{fallback}</>;
  if (!invoice || !readiness) return <>{missing ?? fallback}</>;

  const errorAt = (control: string) => {
    const message = messageAt(readiness, control);
    if (!message) return undefined;
    return allRevealed || touched.has(fieldId(control)) ? message : undefined;
  };
  const errorMap: Record<string, string> = {};
  for (const item of readiness.open) {
    if (!(item.field in errorMap) && (allRevealed || touched.has(fieldId(item.control)))) errorMap[item.field] = item.message;
  }

  const state: InvoiceFormState = {
    adapter,
    data,
    invoice,
    kind,
    settings,
    customers,
    products,
    documents: documents ?? [],
    allInvoices,
    creditNotes,
    customer,
    previousDocument,
    currency: invoice.currency || settings?.currency || "EUR",
    locale: (settings?.language ?? "de") === "de" ? "de-DE" : "en-US",
    de: (settings?.language ?? "de") === "de",
    save,
    updateLineItem,
    removeLineItem,
    moveLineItem,
    selectCustomer: (customerId: string) => {
      if (!customerId) { save({ ...invoice, customerId: undefined }); return; }
      const chosen = customers.find((entry) => entry.id === customerId);
      if (chosen) save(withCustomer(invoice, chosen, settings?.defaultTaxRate, products));
    },
    setReverseCharge: (enabled: boolean) => save((prev) => switchReverseCharge(prev, enabled, settings?.defaultTaxRate, products)),
    format,
    suggested,
    setFormat: (output: OutputChoice) => save((prev) => ({ ...prev, einvoice: { ...(prev.einvoice ?? {}), output } })),
    readiness,
    check,
    setCheck,
    errorAt,
    errorMap,
    revealAll: () => setAllRevealed(true),
    senderOpen,
    setSenderOpen,
    jumpTo,
    onBlurCapture,
  };
  return <FormContext.Provider value={state}>{children(state)}</FormContext.Provider>;
}

/** Balance of the invoice for the header (amount, status). */
export function useBalance(state: InvoiceFormState) {
  const { invoice, creditNotes } = state;
  const own = useMemo(() => creditNotes.filter((note) => note.linkedInvoiceId === invoice.id), [creditNotes, invoice.id]);
  return useMemo(() => computeInvoiceBalance(invoice, own), [invoice, own]);
}
