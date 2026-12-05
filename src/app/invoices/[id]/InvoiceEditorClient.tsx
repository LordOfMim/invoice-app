"use client";

import Link from "next/link";
import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { UnderlineTabs } from "@/components/platform/underline-tabs";
import { useDocumentMail } from "@/components/mail/useDocumentMail";
import { cn } from "@/components/platform/lib/cn";
import { Button, LinkButton } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/platform/dialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Field } from "@/components/ui/Field";
import { FormPage, FormSection } from "@/components/ui/FormLayout";
import { Input } from "@/components/ui/Input";
import { Facts, Page, PageHeader, StatusNote, initialsOf } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { Select } from "@/components/ui/Select";
import { DashedBadge, StatusPill } from "@/components/ui/Status";
import { Textarea } from "@/components/ui/Textarea";
import { InvoicePreview } from "@/components/templates/InvoicePreview";
import { DocumentPreview } from "@/components/pdf-preview/DocumentPreview";
import { EInvoicePanel } from "@/components/EInvoicePanel";
import { PrintStyles } from "@/components/PrintStyles";
import { usePageCrumb } from "@/components/shell/AppShell";
import { formatDay, invoiceStatus, quoteStatus } from "@/components/invoiceStatus";
import type { Invoice, InvoiceLineItem } from "@/lib/domain";
import { liveEInvoiceErrors, type EInvoiceCheck } from "@/lib/einvoice/live";
import { waitForInvoicePrintReady, withPrintLock } from "@/lib/printing";
import { downloadPdf, printDocumentPdf } from "@/lib/pdf";
import { buildPdfFilename } from "@/lib/filename";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { computeInvoiceBalance, isDraftInvoice } from "@/lib/calc";
import { todayLocalISO } from "@/lib/date";
import { declarationFromInvoice, lacksSellerDefaults, nextReminderLevel, reminderTitle, withSellerDefaults } from "@/lib/documents";
import { loadDeclarationDefaults } from "@/lib/declarationDefaults";
import { logoUrl } from "@/lib/storage/files";
import { usePersistedData } from "@/lib/storage/useStore";
import {
  addDeclaration,
  convertQuoteToInvoice,
  createCreditNote,
  deleteInvoice,
  deleteQuote,
  duplicateInvoiceById,
  duplicateQuoteById,
  togglePaid,
  updateInvoice,
  updateSettings,
  upsertCustomer,
  upsertInvoice,
} from "@/lib/storage/store";
import { PREVIEW_HASH, errorTarget, fieldId, tabHash, type EditorTab } from "./fields";
import { applyIssue, planIssue, type IssuePlan } from "./issue";
import { DocumentDetails } from "./DocumentDetails";
import { ExtrasTab } from "./ExtrasTab";
import { LineItemsEditor } from "./LineItems";
import { PAYMENT_AMOUNT_ID, PaymentsTab } from "./PaymentsTab";
import { switchReverseCharge } from "./reverseCharge";

const INVOICE_TABS: EditorTab[] = ["edit", "payments", "einvoice", "extras"];
/** Quotes are neither paid nor sent as E-Rechnung. */
const QUOTE_TABS: EditorTab[] = ["edit", "extras"];

/** Width of the workspace from which inputs and preview stand side by side (1280px Mac windows and wider). */
const SPLIT_MIN_WIDTH = 880;
/** A tax number the sender typed into the footer or the sender block by hand is on the paper as well. */
const TAX_NUMBER_IN_TEXT = /steuer[-\s]?n(?:umme)?r|st\.?[-\s]?nr|ust\.?[-\s]?id|umsatzsteuer[-\s]?id|vat[-\s]?(?:id|no)/i;
// `align-top`: a wrapped link keeps its list bullet on the first line.
const NOTE_LINK = "rounded-sm text-left align-top underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
/** The filled action of the header; focus lands here after „Rechnung stellen“ replaced the button. */
const PRIMARY_ACTION_ID = "editor-primary-action";

const noSubscribe = () => () => {};
/** The desktop app can put the ordinary PDF into a mail (own mailbox or the system's mail program). */
const canMailPdf = () => typeof window !== "undefined" && !!window.electronAPI?.emailInvoiceWithPdf;

function initialTab(allowed: readonly EditorTab[]): EditorTab {
  if (typeof window === "undefined") return "edit";
  const hash = window.location.hash.slice(1);
  const found = Object.entries(tabHash).find(([, value]) => value === hash)?.[0] as EditorTab | undefined;
  return found && allowed.includes(found) ? found : "edit";
}

function initialNarrowView(): "form" | "preview" {
  return typeof window !== "undefined" && window.location.hash.slice(1) === PREVIEW_HASH ? "preview" : "form";
}

/** Focus a control once its tab and group are rendered. */
function focusLater(id: string) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const element = document.getElementById(id);
    element?.focus();
    element?.scrollIntoView({ block: "center" });
  }));
}

/**
 * A dialog with its own buttons (the issue step and the choice of a correction). Focus returns to the control that
 * opened it, unless the chosen button moved it on (e.g. „Erst ergänzen“ jumps to the missing field).
 */
function EditorDialog({ open, onClose, title, description, children, footer }: { open: boolean; onClose: () => void; title: string; description: ReactNode; children?: ReactNode; footer: ReactNode }) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        closeLabel="Schließen"
        onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const active = document.activeElement;
          // A button that already placed the focus elsewhere wins; otherwise back to the opener (or the main action).
          if (active && active !== document.body) return;
          (opener.current?.isConnected ? opener.current : document.getElementById(PRIMARY_ACTION_ID))?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="pr-14">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-xl">{description}</DialogDescription>
        </DialogHeader>
        {children && <DialogBody className="pb-2">{children}</DialogBody>}
        <DialogFooter className="flex-row flex-wrap justify-end pt-4 max-sm:[&>button]:flex-1">{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The invoice workspace (docs/design-reference.md, „Rechnungsarbeitsplatz“): identity with status and one main
 * action per state on top (a draft is issued with „Rechnung stellen“; an issued invoice is saved as PDF or sent),
 * then inputs and the live PDF preview side by side. The input column carries the notes about the document and its
 * areas as UnderlineTabs (Bearbeiten · Zahlungen · E-Rechnung · Gestaltung und mehr); the preview column sticks below
 * the top bar, scrolls by itself and shows the real PDF in the desktop app (DocumentPreview). When the workspace is
 * narrower than SPLIT_MIN_WIDTH, an Eingaben/Vorschau switch shows one of the two columns over the same document.
 * Every input is saved immediately (no save/discard buttons). There is exactly one printed document in the DOM; the
 * PDF export, the preview and the mail print it.
 *
 * Quotes (`kind="quote"`) are the same document in their own collection: the same editor without payments,
 * E-Rechnung and corrections, plus the step that turns the quote into an invoice.
 */
export function InvoiceEditorClient({ id, kind = "invoice" }: { id: string; kind?: "invoice" | "quote" }) {
  const isQuote = kind === "quote";
  const collection = isQuote ? "quotes" : "invoices";
  const basePath = isQuote ? "/quotes" : "/invoices";
  const TAB_ORDER = isQuote ? QUOTE_TABS : INVOICE_TABS;
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const defaultCurrency = data?.settings.currency ?? "EUR";

  const [pdfBusy, setPdfBusy] = useState(false);
  const pdfInFlight = useRef(false);
  const documentMail = useDocumentMail(({ warning, to }) => {
    setPdfError(false);
    setPdfMessage(warning || `Die E-Mail an ${to} wurde gesendet.`);
  });
  const [pdfMessage, setPdfMessage] = useState("");
  const [pdfError, setPdfError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [previewImmediate, setPreviewImmediate] = useState(false);
  const [tab, setTab] = useState<EditorTab>(() => initialTab(isQuote ? QUOTE_TABS : INVOICE_TABS));
  /** The last E-Rechnung check; its errors are recomputed for every change instead of being cleared. */
  const [einvoiceCheck, setEinvoiceCheck] = useState<EInvoiceCheck | undefined>(undefined);
  const [issuePlan, setIssuePlan] = useState<IssuePlan | null>(null);
  /** Taking details from the settings into an issued invoice waits for a confirmation. */
  const [pendingDefaults, setPendingDefaults] = useState<"seller" | "sender" | null>(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const mailPdfAvailable = useSyncExternalStore(noSubscribe, canMailPdf, () => false);
  const [senderOpen, setSenderOpen] = useState<boolean | null>(null);
  const previewFrame = useRef<HTMLDivElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const narrowSwitch = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(true);
  const splitRef = useRef<boolean | null>(null);
  const [narrowView, setNarrowView] = useState<"form" | "preview">(initialNarrowView);

  const documents = data?.[collection];
  const invoice = useMemo(() => documents?.find((inv) => inv.id === id) ?? null, [documents, id]);
  const deferredInvoice = useDeferredValue(invoice);
  // Fixing one field removes its message; the others stay until they are fixed (pre-check of the checked format plus
  // the validator's findings whose field is unchanged). Inputs are never lost: every change is saved as before.
  const einvoiceErrors = useMemo(
    () => (deferredInvoice && einvoiceCheck ? liveEInvoiceErrors(deferredInvoice, einvoiceCheck) : []),
    [deferredInvoice, einvoiceCheck],
  );
  usePageCrumb(invoice ? invoice.invoiceNumber || (de ? "Ohne Nummer" : "No number") : null);

  // Resolve the initial layout before painting, then observe later resizes.
  // Only classes change; no inputs or preview remount.
  useLayoutEffect(() => {
    const element = workspace.current;
    if (!element) return;
    const updateLayout = (width: number) => {
      const nextSplit = width >= SPLIT_MIN_WIDTH;
      // Only a change between split and narrow layout counts. The observer also fires when the content height
      // changes (e.g. after switching to "Vorschau"); that must not switch the view back.
      if (nextSplit === splitRef.current) return;
      splitRef.current = nextSplit;
      // A resize must never hide the field the user is editing or move its focus.
      if (!nextSplit) {
        if (element.querySelector("#invoice-inputs")?.contains(document.activeElement)) setNarrowView("form");
        else if (element.querySelector("#invoice-live-preview")?.contains(document.activeElement)) setNarrowView("preview");
      } else if (narrowSwitch.current?.contains(document.activeElement)) {
        // The narrow-only switch disappears on expansion. Keep keyboard focus
        // in the pane named by that control, without scrolling or touching drafts.
        const preview = document.activeElement?.getAttribute("aria-controls") === "invoice-live-preview";
        requestAnimationFrame(() => {
          const target = preview
            ? previewFrame.current
            : element.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
          target?.focus({ preventScroll: true });
        });
      }
      setSplit(nextSplit);
    };
    updateLayout(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => updateLayout(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [invoice?.id]);

  const settings = data?.settings;
  const customers = data?.customers ?? [];
  const products = data?.products ?? [];
  const tags = data?.tags ?? [];
  const templateVariants = data?.templateVariants ?? [];
  const creditNotes = useMemo(() => (isQuote ? [] : (data?.creditNotes ?? []).filter((cn) => cn.linkedInvoiceId === id)), [data?.creditNotes, id, isQuote]);
  const allInvoices = data?.invoices;
  const allQuotes = data?.quotes;
  // The customer's most recent other document offers its positions for reuse.
  const previousDocument = useMemo(() => {
    if (!invoice) return undefined;
    const name = invoice.recipient.name.trim().toLocaleLowerCase("de-DE");
    if (!invoice.customerId && !name) return undefined;
    const sameCustomer = (other: Invoice) => other.id !== invoice.id && other.lineItems.some((item) => item.type === "item" && item.description.trim())
      && (invoice.customerId ? other.customerId === invoice.customerId : other.recipient.name.trim().toLocaleLowerCase("de-DE") === name);
    const pool = [...(allInvoices ?? []), ...(isQuote ? allQuotes ?? [] : [])].filter(sameCustomer);
    return pool.sort((a, b) => `${b.invoiceDate}|${b.createdAt}`.localeCompare(`${a.invoiceDate}|${a.createdAt}`))[0];
    // Only identity and customer decide; typing into this document must not re-sort the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allInvoices, allQuotes, isQuote, invoice?.id, invoice?.customerId, invoice?.recipient.name]);
  const balance = useMemo(() => (invoice ? computeInvoiceBalance(invoice, creditNotes) : null), [creditNotes, invoice]);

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

  const selectTab = useCallback((next: EditorTab, focus?: string) => {
    setTab(next);
    setNarrowView("form");
    window.history.replaceState(null, "", `#${tabHash[next]}`);
    if (focus) focusLater(focus);
  }, []);

  const jumpTo = useCallback((field: string) => {
    const target = errorTarget(field);
    if (target.sender) setSenderOpen(true);
    selectTab(target.tab, target.id);
  }, [selectTab]);

  const errorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const error of einvoiceErrors) if (error.field && !(error.field in map)) map[error.field] = error.message;
    return map;
  }, [einvoiceErrors]);

  if (!adapter) {
    return <p className="font-sans text-lg tracking-snug text-ink-muted">{t(language, "common.loading")}</p>;
  }

  if (!invoice || !balance) {
    return (
      <Page>
        <PageHeader title={isQuote ? "Angebot nicht gefunden" : t(language, "invoice.notFound")} description={isQuote ? "Das Angebot wurde gelöscht oder der Link ist veraltet." : de ? "Die Rechnung wurde gelöscht oder der Link ist veraltet." : "The invoice was deleted or the link is outdated."} />
        <div><Link href={basePath} className="font-sans text-lg font-medium tracking-snug text-link underline-offset-3 hover:underline">{isQuote ? "Zu allen Angeboten" : de ? "Zu allen Rechnungen" : "All invoices"}</Link></div>
      </Page>
    );
  }

  const currency = invoice.currency || defaultCurrency;
  // The logo as a data URL for the preview, the PDF and the e-invoice, whether it is a stored file or older data.
  const logoDataUrl = logoUrl(invoice, settings);
  const logoMissing = invoice.layout.showLogo && !logoDataUrl && !!(invoice.logoFile ?? settings?.defaultLogoFile);
  const isDefaultInvoice = !isQuote && (settings?.defaultInvoiceId ?? null) === invoice.id;
  const status = isQuote ? quoteStatus(invoice, todayLocalISO(), language) : invoiceStatus(invoice, balance, language);
  const convertedInvoice = isQuote && invoice.convertedInvoiceId ? allInvoices?.find((inv) => inv.id === invoice.convertedInvoiceId) : undefined;
  const sourceQuote = !isQuote && invoice.sourceQuoteId ? allQuotes?.find((quote) => quote.id === invoice.sourceQuoteId) : undefined;
  const pdfPattern = isQuote ? "Angebot-{invoiceNumber}.pdf" : settings?.pdfFilenamePattern ?? "Rechnung-{invoiceNumber}.pdf";
  const showNarrow = (view: "form" | "preview") => {
    setNarrowView(view);
    window.history.replaceState(null, "", `#${view === "preview" ? PREVIEW_HASH : tabHash[tab]}`);
  };
  const title = `${invoice.texts.documentTitle || (isQuote ? "Angebot" : de ? "Rechnung" : "Invoice")} ${invoice.invoiceNumber || (de ? "ohne Nummer" : "without number")}`;
  const editTabLabel = de ? "Bearbeiten" : "Edit";

  /** A reminder needs an issued invoice that is past its due date with something left to pay (as in the invoice list). */
  const canRemind = !isQuote && !!invoice.invoiceNumber.trim() && balance.isOverdue && balance.remainingAmount > 0;
  /** The letter a reminder would be now („Zahlungserinnerung“, „1. Mahnung“, „2. Mahnung“). */
  const nextReminderName = reminderTitle(nextReminderLevel(invoice));
  const lastReminder = [...(invoice.reminders ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.level - b.level).at(-1);
  const isDraft = !isQuote && isDraftInvoice(invoice);
  /** Issued: the customer already has this document, so changes and corrections are pointed out. */
  const isIssued = !isQuote && !isDraft;
  /** Declarations written for this invoice, newest first. */
  const declarations = isQuote ? [] : (data?.contractorDeclarations ?? [])
    .filter((declaration) => declaration.invoiceId === invoice.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const newestDeclaration = declarations[0];

  // Reverse charge (§ 13b): never switched off silently. When the chosen customer is not marked for it, a note offers the way back.
  const selectedCustomer = invoice.customerId ? customers.find((customer) => customer.id === invoice.customerId) : undefined;
  const reverseChargeMismatch = invoice.reverseCharge === true && !!selectedCustomer && !selectedCustomer.reverseCharge;
  const setReverseCharge = (enabled: boolean) => save((prev) => switchReverseCharge(prev, enabled, settings?.defaultTaxRate, products));

  // Mandatory details of an invoice (§ 14 UStG). They live where the E-Rechnung check reads them (`prepareEInvoice`):
  // tax number and VAT ID in `einvoice.seller`, the service date in `einvoice.serviceDate`. A hint only; nothing is blocked.
  const hasStarted = !!invoice.recipient.name.trim() || invoice.lineItems.some((item) => (item.type ?? "item") === "item" && item.unitPrice !== 0);
  const taxNumberInSettings = !!settings?.defaultEInvoice?.seller?.taxId?.trim() || !!settings?.defaultEInvoice?.seller?.vatId?.trim();
  const hasTaxNumber = !!invoice.einvoice?.seller?.taxId?.trim() || !!invoice.einvoice?.seller?.vatId?.trim()
    || TAX_NUMBER_IN_TEXT.test([invoice.footerText, invoice.footerLeftText, invoice.footerRightText, invoice.sender.address, invoice.sender.contact].join(" "));
  const openSender = (field: "name" | "address") => { setSenderOpen(true); selectTab("edit", fieldId(`sender.${field}`)); };
  const missingDetails = isQuote || !hasStarted ? [] : [
    !invoice.invoiceNumber.trim() && { key: "number", label: "Rechnungsnummer", onJump: () => selectTab("edit", fieldId("invoiceNumber")) },
    !invoice.einvoice?.serviceDate && { key: "serviceDate", label: "Leistungsdatum oder Leistungszeitraum", onJump: () => selectTab("edit", fieldId("einvoice.serviceDate.edit")) },
    (!invoice.recipient.name.trim() || !invoice.recipient.address.trim()) && { key: "recipient", label: "Name und Anschrift des Empfängers", onJump: () => selectTab("edit", fieldId(invoice.recipient.name.trim() ? "recipient.address" : "recipient.name")) },
    (!invoice.sender.name.trim() || !invoice.sender.address.trim()) && { key: "sender", label: "Name und Anschrift des Absenders", onJump: () => openSender(invoice.sender.name.trim() ? "address" : "name") },
    !hasTaxNumber && { key: "tax", label: "Steuernummer oder USt-IdNr. des Absenders (§ 14 UStG)", onJump: undefined },
  ].filter((entry): entry is { key: string; label: string; onJump: (() => void) | undefined } => !!entry);
  const taxNumberMissing = missingDetails.some((entry) => entry.key === "tax");
  const senderInSettings = !!settings?.defaultSender.name.trim() && !!settings.defaultSender.address.trim();

  const editErrors = einvoiceErrors.filter((error) => error.field && errorTarget(error.field).tab === "edit");

  const onPrint = async () => {
    if (pdfInFlight.current) return;
    pdfInFlight.current = true;
    setPdfBusy(true);
    setPdfMessage("");
    setPdfError(false);
    setPreviewImmediate(true);
    const filename = buildPdfFilename(pdfPattern, invoice);
    const api = window.electronAPI;
    try {
      if (api?.printToPDF) {
        // The same function and options as the live PDF preview: what the preview shows is what is saved.
        const bytes = await withPrintLock(printDocumentPdf);
        if (!bytes) throw new Error("Die PDF konnte nicht erstellt werden.");
        if (api.saveDocument) {
          const result = await api.saveDocument({ filename, bytes });
          if (!result.ok && !result.canceled) throw new Error(result.error || "Speichern fehlgeschlagen.");
          if (result.ok) setPdfMessage("PDF gespeichert.");
        } else {
          downloadPdf(bytes, filename);
        }
      } else {
        await waitForInvoicePrintReady();
        const original = document.title;
        document.title = filename.replace(/\.pdf$/i, "");
        try { window.print(); } finally { document.title = original; }
      }
    } catch (error) {
      setPdfError(true);
      setPdfMessage(error instanceof Error ? error.message : "PDF-Erstellung fehlgeschlagen.");
    } finally {
      pdfInFlight.current = false;
      setPdfBusy(false);
      setPreviewImmediate(false);
    }
  };

  const handleSelectCustomer = (customerId: string) => {
    if (!customerId) { save({ ...invoice, customerId: undefined }); return; }
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return;
    const taxId = customer.taxId?.replace(/\s+/g, "").toUpperCase() ?? "";
    const customerVatId = /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(taxId) ? taxId : undefined;
    // Choosing the same customer again only refreshes the address; what was entered for the E-Rechnung stays.
    // A different customer brings his own E-Rechnung details: VAT ID (needed for § 13b), e-mail and Leitweg-ID.
    // Street, postal code and city come from the address itself (see einvoice/derived.ts).
    const sameCustomer = customerId === invoice.customerId;
    const buyer = { vatId: customerVatId, email: customer.email?.trim() || undefined };
    const hasBuyer = !!(buyer.vatId || buyer.email);
    const buyerReference = customer.buyerReference?.trim() || undefined;
    const next: Invoice = {
      ...invoice,
      customerId,
      einvoice: sameCustomer
        ? invoice.einvoice
        : invoice.einvoice || hasBuyer || buyerReference
          ? { ...(invoice.einvoice ?? {}), buyer: hasBuyer ? buyer : undefined, buyerReference }
          : undefined,
      recipient: { salutation: customer.salutation, name: customer.name, address: customer.address, contact: customer.contact },
    };
    // A customer marked for § 13b switches the document to reverse charge; it is never switched off silently.
    // Choosing a customer without the mark afterwards keeps it on and shows the note above the workspace instead.
    save(customer.reverseCharge && !invoice.reverseCharge ? switchReverseCharge(next, true, settings?.defaultTaxRate, products) : next);
  };

  const handleCreateCreditNote = (type: "storno" | "gutschrift") => {
    const creditNote = createCreditNote(adapter, invoice.id, type);
    if (creditNote) window.location.assign(`/credit-notes/${creditNote.id}`);
  };

  const handleEmailInvoice = async () => {
    if (pdfInFlight.current) return;
    pdfInFlight.current = true;
    const customerEmail = invoice.customerId ? customers.find((c) => c.id === invoice.customerId)?.email : undefined;
    const to = customerEmail ?? "";
    const subjectText = `${invoice.texts.documentTitle} ${invoice.invoiceNumber}`.trim();
    const bodyText =
      `${de ? "Sehr geehrte Damen und Herren" : "Dear Sir or Madam"},\n\n` +
      `${de ? "anbei erhalten Sie" : "Please find attached"} ${invoice.texts.documentTitle} ${invoice.invoiceNumber}.\n\n` +
      `${de ? "Mit freundlichen Grüßen" : "Best regards"},\n${invoice.sender.name}`;
    const filename = buildPdfFilename(pdfPattern, invoice);

    setPdfBusy(true);
    setPdfMessage("");
    setPdfError(false);
    setPreviewImmediate(true);
    try {
      // This is explicitly the ordinary PDF; validated E-invoice attachments
      // are prepared separately from the E-Rechnung area. Both ways print this window, so they wait for the preview.
      if (documentMail.available) {
        await withPrintLock(async () => {
          await waitForInvoicePrintReady();
          await documentMail.composeWithPrint({ to, subject: subjectText, text: bodyText }, filename);
        });
        return;
      }
      const emailInvoiceWithPdf = window.electronAPI?.emailInvoiceWithPdf;
      if (!emailInvoiceWithPdf) {
        throw new Error("Ein E-Mailentwurf mit normaler PDF ist in der installierten Desktop-App verfügbar.");
      }
      const result = await withPrintLock(async () => {
        await waitForInvoicePrintReady();
        return emailInvoiceWithPdf({ to, subject: subjectText, body: bodyText, filename });
      });
      if (!result?.ok) throw new Error(result?.error || "Der E-Mailentwurf mit normaler PDF konnte nicht vorbereitet werden.");
      setPdfMessage("E-Mailentwurf mit normaler PDF vorbereitet. Bitte im E-Mailprogramm prüfen und selbst senden.");
    } catch (error) {
      setPdfError(true);
      setPdfMessage(error instanceof Error ? error.message : "Die E-Mail mit PDF konnte nicht vorbereitet werden.");
    } finally {
      pdfInFlight.current = false;
      setPdfBusy(false);
      setPreviewImmediate(false);
    }
  };

  const tabs = [
    { value: "edit" as const, label: editTabLabel },
    { value: "payments" as const, label: de ? "Zahlungen" : "Payments", count: (invoice.payments ?? []).length || undefined },
    { value: "einvoice" as const, label: de ? "E-Rechnung" : "E-invoice", count: einvoiceErrors.length ? (de ? `${einvoiceErrors.length} offen` : `${einvoiceErrors.length} open`) : undefined },
    { value: "extras" as const, label: de ? "Gestaltung und mehr" : "Layout and more" },
  ].filter((item) => TAB_ORDER.includes(item.value));

  const handleConvert = () => {
    const created = convertQuoteToInvoice(adapter, invoice.id);
    if (created) window.location.assign(`/invoices/${created.id}`);
  };

  const handleCreateDeclaration = () => {
    const declaration = addDeclaration(adapter, declarationFromInvoice(invoice, loadDeclarationDefaults(adapter)));
    window.location.assign(`/fachunternehmer/${declaration.id}`);
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TAB_ORDER.indexOf(tab);
    const next = event.key === "ArrowRight" ? TAB_ORDER[(index + 1) % TAB_ORDER.length]
      : event.key === "ArrowLeft" ? TAB_ORDER[(index - 1 + TAB_ORDER.length) % TAB_ORDER.length]
        : event.key === "Home" ? TAB_ORDER[0]
          : event.key === "End" ? TAB_ORDER[TAB_ORDER.length - 1]
            : null;
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus());
  };

  // One main action per state: a draft is issued first; an issued invoice is saved as PDF. Beside it at most one
  // second action, the invoice's next task: the next reminder letter when it is overdue, recording a payment while
  // it is open, otherwise sending it. Everything else stays under „Weitere Aktionen“. Quotes keep „PDF speichern“
  // with the step into an invoice beside it.
  const secondAction: "remind" | "payment" | "mail" | null = !isIssued ? null
    : canRemind ? "remind"
      : !balance.isFullyPaid ? "payment"
        : documentMail.available || mailPdfAvailable ? "mail" : null;
  const mailInHeader = secondAction === "mail";
  const mailMenuLabel = documentMail.available ? (de ? "PDF per E-Mail senden" : "Send PDF by email") : de ? "PDF per E-Mail vorbereiten" : "Prepare email with PDF";
  const openIssue = () => setIssuePlan(planIssue(invoice, documents ?? [], todayLocalISO()));
  const issueDescription = (() => {
    if (!issuePlan) return "";
    const day = (iso: string) => formatDay(iso, locale);
    const dates = issuePlan.movedDays
      ? `Sie bekommt die Nummer ${issuePlan.invoiceNumber} und das heutige Datum ${day(issuePlan.invoiceDate)} (bisher ${day(invoice.invoiceDate)}).${issuePlan.dueDate ? ` Fällig am ${day(issuePlan.dueDate)}, mit dem gleichen Zahlungsziel.` : ""}`
      : `Sie bekommt die Nummer ${issuePlan.invoiceNumber} und das Datum ${day(issuePlan.invoiceDate)}.${issuePlan.dueDate ? ` Fällig am ${day(issuePlan.dueDate)}.` : ""}`;
    return dates;
  })();
  /** Mandatory details still missing when the invoice is issued (its number comes with the step itself). */
  const issueMissing = missingDetails.filter((entry) => entry.key !== "number");
  /** „Erst ergänzen“: to the first missing detail that has a field; the tax number lives in the E-Rechnung area. */
  const completeFirst = () => {
    setIssuePlan(null);
    const target = issueMissing.find((entry) => entry.onJump);
    if (target?.onJump) target.onJump();
    else if (issueMissing.some((entry) => entry.key === "tax")) selectTab("einvoice");
  };
  /** Details from the settings: applied at once on a draft, after a confirmation on an issued invoice. */
  const applyDefaults = (kind: "seller" | "sender") => {
    if (isIssued) { setPendingDefaults(kind); return; }
    if (kind === "seller") save((prev) => withSellerDefaults(prev, settings));
    else if (settings) save((prev) => ({ ...prev, sender: { ...settings.defaultSender } }));
  };
  const confirmDefaults = () => {
    if (pendingDefaults === "seller") save((prev) => withSellerDefaults(prev, settings));
    else if (pendingDefaults === "sender" && settings) save((prev) => ({ ...prev, sender: { ...settings.defaultSender } }));
  };
  const senderMissing = missingDetails.some((entry) => entry.key === "sender");
  const offerTax = taxNumberMissing && taxNumberInSettings;
  const offerSender = senderMissing && senderInSettings;
  const missingActions = offerTax || offerSender ? <>
    {offerTax && <Button size="sm" onClick={() => applyDefaults("seller")}>Steuernummer aus den Einstellungen übernehmen{isIssued ? " …" : ""}</Button>}
    {offerSender && <Button size="sm" onClick={() => applyDefaults("sender")}>Absender aus den Einstellungen übernehmen{isIssued ? " …" : ""}</Button>}
  </> : undefined;
  /** The missing details as one line of links (issued invoices, narrow layout). */
  const missingLinks = issueMissing.map((entry, index) => (
    <span key={entry.key}>
      {index > 0 && ", "}
      <button type="button" onClick={entry.onJump ?? (() => selectTab("einvoice"))} className={NOTE_LINK}>{entry.label}</button>
    </span>
  ));

  const description = <Facts items={[
    invoice.recipient.name || (de ? "Noch kein Empfänger" : "No recipient yet"),
    <span key="total" className="tabular-nums">{formatMoney(balance.effectiveTotal, currency, locale)}</span>,
    invoice.projectReference?.trim() || null,
    invoice.dueDate ? `${isQuote ? "gültig bis" : de ? "fällig am" : "due"} ${formatDay(invoice.dueDate, locale)}` : null,
    // What was sent last, so the next letter is the right one.
    !isQuote && lastReminder ? `${reminderTitle(lastReminder.level)} am ${formatDay(lastReminder.date, locale)}` : null,
    sourceQuote ? (
      <Link key="quote" href={`/quotes/${sourceQuote.id}`} className="rounded-sm underline underline-offset-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50">
        aus Angebot {sourceQuote.invoiceNumber || "ohne Nummer"}
      </Link>
    ) : null,
  ].filter(Boolean)} />;

  return (
    <Page className="invoice-editor gap-0">
      <PrintStyles />

      <PageHeader
        variant="entity"
        className="no-print"
        title={title}
        initials={initialsOf(invoice.recipient.name) || "R"}
        status={(
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
            {isDefaultInvoice && <DashedBadge title={de ? "Vorlage für neue Rechnungen" : "Default for new invoices"}>{de ? "Standard" : "Default"}</DashedBadge>}
          </span>
        )}
        description={description}
        // The bottom bar says „Lokal gespeichert“ as well; in the narrow layout the line gives way to the inputs.
        meta={split ? [de ? "Änderungen werden automatisch lokal gespeichert." : "Changes are saved locally automatically."] : undefined}
        compact
        actions={(
          <>
            {isDraft
              ? <Button id={PRIMARY_ACTION_ID} variant="primary" onClick={openIssue}>Rechnung stellen</Button>
              : <Button id={PRIMARY_ACTION_ID} variant="primary" loading={pdfBusy} onClick={onPrint}>{pdfBusy ? (de ? "PDF wird erstellt …" : "Creating PDF …") : (de ? "PDF speichern" : "Save PDF")}</Button>}
            {secondAction === "remind" && <LinkButton href={`/invoices/${invoice.id}/reminder`}>{nextReminderName} schreiben</LinkButton>}
            {secondAction === "payment" && <Button onClick={() => selectTab("payments", PAYMENT_AMOUNT_ID)}>{de ? "Zahlung erfassen" : "Record payment"}</Button>}
            {mailInHeader && <Button onClick={() => { void handleEmailInvoice(); }}>{documentMail.available ? "Per E-Mail senden" : "E-Mail vorbereiten"}</Button>}
            {isQuote && <Button onClick={handleConvert}>{convertedInvoice ? "Rechnung öffnen" : "In Rechnung umwandeln"}</Button>}
            <OverflowMenu
              label={de ? "Weitere Aktionen" : "More actions"}
              trigger={de ? "Weitere Aktionen" : "More actions"}
              items={isQuote ? [
                { label: documentMail.available ? "PDF per E-Mail senden" : "PDF per E-Mail vorbereiten", onSelect: () => { void handleEmailInvoice(); } },
                {
                  label: t(language, "actions.duplicate"),
                  onSelect: () => {
                    const dup = duplicateQuoteById(adapter, invoice.id);
                    if (dup) window.location.assign(`/quotes/${dup.id}`);
                  },
                },
                !convertedInvoice && { kind: "separator" },
                !convertedInvoice && { kind: "label", label: "Antwort des Kunden" },
                !convertedInvoice && invoice.quoteStatus !== "accepted" && { label: "Als angenommen markieren", onSelect: () => save({ ...invoice, quoteStatus: "accepted" }) },
                !convertedInvoice && invoice.quoteStatus !== "declined" && { label: "Als abgelehnt markieren", onSelect: () => save({ ...invoice, quoteStatus: "declined" }) },
                !convertedInvoice && (invoice.quoteStatus === "accepted" || invoice.quoteStatus === "declined") && { label: "Wieder als offen markieren", onSelect: () => save({ ...invoice, quoteStatus: "open" }) },
                { kind: "separator" },
                { label: "Angebot löschen …", tone: "danger", onSelect: () => setConfirmDelete(true) },
              ] : [
                isDraft && { label: pdfBusy ? "PDF wird erstellt …" : "Entwurf als PDF speichern", onSelect: () => { void onPrint(); } },
                !mailInHeader && { label: mailMenuLabel, onSelect: () => { void handleEmailInvoice(); } },
                secondAction !== "payment" && !balance.isFullyPaid && { label: de ? "Zahlung erfassen" : "Record payment", onSelect: () => selectTab("payments", PAYMENT_AMOUNT_ID) },
                {
                  label: t(language, "actions.duplicate"),
                  onSelect: () => {
                    const dup = duplicateInvoiceById(adapter, invoice.id);
                    if (dup) window.location.assign(`/invoices/${dup.id}`);
                  },
                },
                !isDefaultInvoice && { label: t(language, "actions.setDefaultInvoice"), onSelect: () => updateSettings(adapter, (prev) => ({ ...prev, defaultInvoiceId: invoice.id })) },
                newestDeclaration
                  ? { kind: "link", label: "Fachunternehmererklärung öffnen", href: `/fachunternehmer/${newestDeclaration.id}` }
                  : { label: "Fachunternehmererklärung erstellen", onSelect: handleCreateDeclaration },
                !!newestDeclaration && { label: "Weitere Erklärung erstellen", onSelect: handleCreateDeclaration },
                { kind: "separator" },
                { kind: "label", label: de ? "Korrektur erstellen" : "Create correction" },
                { label: t(language, "creditNotes.storno"), onSelect: () => handleCreateCreditNote("storno") },
                { label: t(language, "creditNotes.gutschrift"), onSelect: () => handleCreateCreditNote("gutschrift") },
                { kind: "separator" },
                { label: de ? "Rechnung löschen …" : "Delete invoice …", tone: "danger", onSelect: () => setConfirmDelete(true) },
              ]}
            />
          </>
        )}
      />

      {pdfMessage && <StatusNote className="no-print mt-4" tone={pdfError ? "error" : "ok"} role={pdfError ? "alert" : "status"}>{pdfMessage}</StatusNote>}

      {!split && (
        // The switch stays under the header while scrolling, so the preview is one click away from any field.
        <div className="invoice-narrow-switch no-print sticky top-(--shell-header) z-20 -mx-(--page-inline) mt-4 flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-(--page-inline) py-2">
          <div ref={narrowSwitch} role="group" aria-label={de ? "Ansicht des Rechnungsarbeitsplatzes" : "Invoice workspace view"} className="inline-flex gap-0.5 rounded-md bg-surface-muted p-0.5">
            {(["form", "preview"] as const).map((view) => (
              <button key={view} type="button" aria-pressed={narrowView === view} aria-controls={view === "form" ? "invoice-inputs" : "invoice-live-preview"} onClick={() => showNarrow(view)} className={cn("min-h-9 rounded-sm px-4 font-sans text-lg font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring/50", narrowView === view ? "bg-surface shadow-low" : "text-ink-body hover:text-ink")}>
                {view === "form" ? (de ? "Eingaben" : "Inputs") : (de ? "Vorschau" : "Preview")}
              </button>
            ))}
          </div>
          {/* The split workspace already shows the preview, so the hint only accompanies the toggle. */}
          <span className="font-sans text-base tracking-snug text-ink-body">{de ? "Die Vorschau folgt Ihren Eingaben." : "The preview follows your input."}</span>
        </div>
      )}

      {/* Wider windows give the preview more room, so „Einpassen“ reads at about 85 % at 1440px while the inputs keep
          two field columns. From 1800px both halves are wide enough and share evenly. */}
      <div ref={workspace} className={cn("invoice-workspace mt-6 grid min-w-0 items-start gap-8", split && "grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] min-[1360px]:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] min-[1800px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]", !split && "mt-4")}>
        <div id="invoice-inputs" className={cn("invoice-input-pane no-print min-w-0", !split && narrowView !== "form" && "screen-hidden")}>
          {/* Notes about the whole document sit above its areas, next to the preview instead of above both. */}
          <div className="mb-6 flex flex-col gap-3 empty:hidden">
            {/* Issued invoices stay editable (a lock would be a product decision), but the change is named. */}
            {/* Missing mandatory details of an issued invoice join this one quiet note instead of an amber box. */}
            {isIssued && (
              <StatusNote tone="info" action={missingActions}>
                <p>
                  Gestellt am {formatDay(invoice.invoiceDate, locale)}. Änderungen ändern das Dokument, das Ihr Kunde schon hat. Für Korrekturen:{" "}
                  <button type="button" onClick={() => setCorrectionOpen(true)} className={NOTE_LINK}>Storno oder Gutschrift</button>.
                </p>
                {missingDetails.length > 0 && <p className="mt-1">Auf dieser Rechnung fehlt noch: {missingLinks}</p>}
              </StatusNote>
            )}
            {logoMissing && (
              <StatusNote tone="attention" title={de ? "Die Logo-Datei ist nicht mehr vorhanden." : "The logo file is no longer available."}>
                {de ? "Das Dokument wird ohne Logo gedruckt. Bitte das Logo neu wählen oder eine Sicherung mit Anhängen wiederherstellen." : "The document prints without a logo. Choose the logo again or restore a backup with attachments."}
              </StatusNote>
            )}
            {convertedInvoice && (
              <StatusNote tone="ok" title="Aus diesem Angebot ist eine Rechnung entstanden.">
                <Link href={`/invoices/${convertedInvoice.id}`} className="underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  Rechnung {convertedInvoice.invoiceNumber || "ohne Nummer"} öffnen
                </Link>
              </StatusNote>
            )}
            {declarations.length > 0 && (
              <StatusNote tone="info" title={declarations.length === 1 ? "Fachunternehmererklärung zu dieser Rechnung" : `Fachunternehmererklärungen zu dieser Rechnung (${declarations.length})`}>
                <ul className="flex flex-col gap-0.5">
                  {declarations.map((declaration) => (
                    <li key={declaration.id}>
                      <Link href={`/fachunternehmer/${declaration.id}`} className="underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                        {declaration.kommission || "Ohne Bauvorhaben"}, {formatDay(declaration.date, locale)}
                      </Link>
                    </li>
                  ))}
                </ul>
              </StatusNote>
            )}
            {reverseChargeMismatch && selectedCustomer && (
              <StatusNote
                tone="attention"
                title={`${isQuote ? "Dieses Angebot wird ohne Umsatzsteuer erstellt" : "Diese Rechnung wird ohne Umsatzsteuer gestellt"} (§ 13b UStG), der gewählte Kunde ist dafür nicht vorgemerkt.`}
                action={<>
                  <Button size="sm" onClick={() => setReverseCharge(false)}>Umsatzsteuer wieder berechnen</Button>
                  <Button size="sm" variant="ghost" onClick={() => upsertCustomer(adapter, { ...selectedCustomer, reverseCharge: true })}>Kunde für § 13b vormerken</Button>
                </>}
              >
                „Umsatzsteuer wieder berechnen“ setzt die Positionen auf ihre vorherigen Steuersätze zurück und entfernt den Hinweis auf § 13b. Trifft § 13b bei {selectedCustomer.name || "diesem Kunden"} zu, merken Sie den Kunden dafür vor.
              </StatusNote>
            )}
            {/* „Rechnung stellen“ assigns the number, so a draft never lists it as missing. */}
            {!isIssued && issueMissing.length > 0 && (!split ? (
              // Narrow layout: one line with the links, the explanations stay out, so the inputs start sooner.
              <StatusNote tone="attention" action={missingActions}>
                <span className="font-medium">{issueMissing.length === 1 ? "Für eine vollständige Rechnung fehlt noch:" : `Für eine vollständige Rechnung fehlen noch ${issueMissing.length} Angaben:`}</span>{" "}
                {missingLinks}
              </StatusNote>
            ) : (
              <StatusNote
                tone="attention"
                title="Für eine vollständige Rechnung fehlt noch:"
                action={missingActions}
              >
                <ul className="mt-1 flex flex-col gap-1">
                  {issueMissing.map((entry) => (
                    <li key={entry.key}>
                      {entry.key === "sender"
                        ? senderInSettings
                          ? <button type="button" onClick={entry.onJump} className={NOTE_LINK}>{entry.label}</button>
                          : <>{entry.label}: einmal in den <Link href="/settings" className={NOTE_LINK}>Einstellungen unter „Standard-Absender“</Link> eintragen, dann steht er auf jeder neuen Rechnung, oder <button type="button" onClick={entry.onJump} className={NOTE_LINK}>nur für diese Rechnung</button>.</>
                        : entry.onJump
                          ? <button type="button" onClick={entry.onJump} className={NOTE_LINK}>{entry.label}</button>
                          : <>
                            {entry.label}
                            {!taxNumberInSettings && <>: einmal in den <Link href="/settings" className={NOTE_LINK}>Einstellungen unter „Steuer und Bankverbindung“</Link> eintragen oder nur für diese Rechnung im Bereich <button type="button" onClick={() => selectTab("einvoice")} className={NOTE_LINK}>E-Rechnung</button> unter „Ihre Angaben als Rechnungssteller“.</>}
                          </>}
                    </li>
                  ))}
                </ul>
                <p className="mt-2">Speichern und PDF sind weiterhin möglich.{missingDetails.some((entry) => entry.key === "serviceDate") ? " Steht der Leistungszeitraum bereits im Text der Rechnung, ist das Leistungsdatum nicht zusätzlich nötig." : ""}</p>
              </StatusNote>
            ))}
            {!isQuote && invoice.layout.showFooter && lacksSellerDefaults(invoice, settings) && !(taxNumberMissing && taxNumberInSettings) && (
              <StatusNote
                tone="info"
                title="Steuernummer oder Bankverbindung aus den Einstellungen fehlen auf dieser Rechnung."
                action={<Button size="sm" onClick={() => applyDefaults("seller")}>{isIssued ? "Aus den Einstellungen übernehmen …" : "Aus den Einstellungen übernehmen"}</Button>}
              >
                Sie werden in der Fußzeile gedruckt und für die E-Rechnung verwendet.
              </StatusNote>
            )}
            {creditNotes.length > 0 && (
              <StatusNote tone="attention" title={`${t(language, "invoice.linkedCreditNotes")} (${creditNotes.length})`}>
                <ul className="flex flex-col gap-0.5">
                  {creditNotes.map((cn) => (
                    <li key={cn.id}>
                      <Link href={`/credit-notes/${cn.id}`} className="underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                        {cn.creditNoteNumber || (de ? "Ohne Nummer" : "No number")}, {t(language, `creditNotes.${cn.type}`)}, {formatMoney(cn.amount, currency, locale)}
                      </Link>
                    </li>
                  ))}
                </ul>
              </StatusNote>
            )}
          </div>

          <UnderlineTabs
            role="tablist"
            aria-label={isQuote ? "Bereiche des Angebots" : de ? "Bereiche der Rechnung" : "Invoice areas"}
            size="lg"
            className="gap-x-4"
            items={tabs}
            value={tab}
            renderItem={(item, content) => (
              <button
                type="button"
                role="tab"
                id={`tab-${item.value}`}
                aria-selected={item.value === tab}
                aria-controls={`panel-${item.value}`}
                tabIndex={item.value === tab ? 0 : -1}
                onClick={() => selectTab(item.value)}
                onKeyDown={onTabKey}
                className="min-h-10 rounded-sm pt-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 touch:pt-3"
              >
                {content}
              </button>
            )}
          />

          <div className="pt-6">
            <div role="tabpanel" id="panel-edit" aria-labelledby="tab-edit" hidden={tab !== "edit"}>
              <FormPage>
                {editErrors.length > 0 && (
                  <StatusNote tone="attention" title={de ? "Für die E-Rechnung fehlen hier noch Angaben." : "The e-invoice still needs details here."}>
                    <ul className="mt-1 flex flex-col gap-1">
                      {editErrors.map((error, index) => (
                        <li key={index}>
                          <button type="button" onClick={() => jumpTo(error.field)} className={NOTE_LINK}>{error.message}</button>
                        </li>
                      ))}
                    </ul>
                  </StatusNote>
                )}

                <FormSection id="empfaenger" title={invoice.texts.recipientHeading || (de ? "Empfänger" : "Recipient")} description={isQuote ? "An wen das Angebot geht. Aus der Kundenliste übernehmen oder direkt eintragen." : de ? "An wen die Rechnung geht. Aus der Kundenliste übernehmen oder direkt eintragen." : "Who receives the invoice. Fill from the customer list or type directly."}>
                  {customers.length > 0 && (
                    <Field
                      label={de ? "Aus Kundenliste übernehmen" : "Fill from customer list"}
                      hint={de ? "Ersetzt Anrede, Name, Adresse und Kontakt durch die gespeicherten Kundendaten." : "Replaces salutation, name, address and contact with the saved customer details."}
                      className="@md:col-span-2"
                    >
                      <Select value={invoice.customerId || ""} onChange={(e) => handleSelectCustomer(e.target.value)}>
                        <option value="">{t(language, "actions.selectCustomer")} …</option>
                        {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </Select>
                    </Field>
                  )}
                  <Field label="Anrede">
                    <Input value={invoice.recipient.salutation || ""} placeholder="z. B. Sehr geehrte Damen und Herren" onChange={(e) => save({ ...invoice, recipient: { ...invoice.recipient, salutation: e.target.value } })} />
                  </Field>
                  <Field label="Name" id={fieldId("recipient.name")} error={errorMap.buyer}>
                    <Input value={invoice.recipient.name} onChange={(e) => save({ ...invoice, recipient: { ...invoice.recipient, name: e.target.value } })} />
                  </Field>
                  <Field label="Adresse" id={fieldId("recipient.address")}>
                    <Textarea rows={3} value={invoice.recipient.address} onChange={(e) => save({ ...invoice, recipient: { ...invoice.recipient, address: e.target.value } })} />
                  </Field>
                  <Field label="Kontakt">
                    <Textarea rows={3} value={invoice.recipient.contact} onChange={(e) => save({ ...invoice, recipient: { ...invoice.recipient, contact: e.target.value } })} />
                  </Field>
                </FormSection>

                <DocumentDetails
                  invoice={invoice}
                  kind={kind}
                  documents={documents ?? []}
                  invoices={allInvoices ?? []}
                  creditNotes={data?.creditNotes ?? []}
                  settings={settings}
                  currency={currency}
                  locale={locale}
                  de={de}
                  errors={errorMap}
                  save={save}
                  onReverseCharge={setReverseCharge}
                />

                <FormSection id="positionen" title={de ? "Positionen" : "Line items"} description={de ? `Mengen und Preise mit Komma eingeben, z. B. 12,50. Überschriften gliedern längere ${isQuote ? "Angebote" : "Rechnungen"}.` : "Enter quantities and prices with a comma or dot. Headings structure longer invoices."} columns={1}>
                  <LineItemsEditor
                    invoice={invoice}
                    products={products}
                    defaultTaxRate={settings?.defaultTaxRate}
                    previous={previousDocument}
                    currency={currency}
                    locale={locale}
                    errors={errorMap}
                    save={save}
                    onUpdate={updateLineItem}
                    onRemove={removeLineItem}
                    onMove={moveLineItem}
                  />
                </FormSection>

                <FormSection id="hinweise" title={invoice.texts.notesHeading || (de ? "Hinweistext" : "Notes")} description={isQuote ? "Steht auf dem Angebot unter der Summe, z. B. Ausführungszeitraum oder Zahlungsbedingungen." : de ? "Steht auf der Rechnung unter der Summe, z. B. Zahlungsbedingungen." : "Printed below the totals, e.g. payment terms."} columns={1}>
                  <Textarea aria-label={invoice.texts.notesHeading || "Hinweise"} rows={3} value={invoice.notesText || ""} placeholder={de ? "z. B. Zahlbar innerhalb von 14 Tagen ohne Abzug." : "e.g. Payable within 14 days."} onChange={(e) => save({ ...invoice, notesText: e.target.value })} />
                </FormSection>

                <Disclosure
                  id="absender"
                  as="h2"
                  title={invoice.texts.senderHeading || (de ? "Absender" : "Sender")}
                  open={senderOpen ?? !invoice.sender.name}
                  onOpenChange={setSenderOpen}
                  status={invoice.sender.name
                    ? <span className="font-sans text-base font-normal tracking-snug text-ink-muted">{invoice.sender.name}</span>
                    : <StatusPill tone="attention">{de ? "Bitte ergänzen" : "Please complete"}</StatusPill>}
                  className="@container"
                  summary={de ? `Ihre eigenen Angaben. Neue ${isQuote ? "Angebote" : "Rechnungen"} übernehmen sie aus den Einstellungen.` : "Your own details. New invoices take them from the settings."}
                >
                  <div className="grid gap-4 @md:grid-cols-2">
                    <Field label="Name" id={fieldId("sender.name")} error={errorMap.seller} className="@md:col-span-2">
                      <Input value={invoice.sender.name} onChange={(e) => { setSenderOpen(true); save({ ...invoice, sender: { ...invoice.sender, name: e.target.value } }); }} />
                    </Field>
                    <Field label="Adresse" id={fieldId("sender.address")}>
                      <Textarea rows={3} value={invoice.sender.address} onChange={(e) => save({ ...invoice, sender: { ...invoice.sender, address: e.target.value } })} />
                    </Field>
                    <Field label="Kontakt">
                      <Textarea rows={3} value={invoice.sender.contact} onChange={(e) => save({ ...invoice, sender: { ...invoice.sender, contact: e.target.value } })} />
                    </Field>
                  </div>
                </Disclosure>
              </FormPage>
            </div>

            {!isQuote && <>
            <div role="tabpanel" id="panel-payments" aria-labelledby="tab-payments" hidden={tab !== "payments"} className="no-print">
              <PaymentsTab
                key={invoice.id}
                invoice={invoice}
                balance={balance}
                status={status}
                creditNotes={creditNotes}
                currency={currency}
                locale={locale}
                language={language}
                canRemind={canRemind}
                save={save}
                onTogglePaid={() => togglePaid(adapter, invoice.id)}
                onCreateCreditNote={handleCreateCreditNote}
              />
            </div>

            <div role="tabpanel" id="panel-einvoice" aria-labelledby="tab-einvoice" hidden={tab !== "einvoice"} className="no-print">
              <EInvoicePanel
                key={invoice.id}
                invoice={{ ...invoice, logoDataUrl }}
                onChange={(einvoice) => save((previous) => ({ ...previous, einvoice }))}
                onSaveDefaults={(defaultEInvoice) => updateSettings(adapter, (previous) => ({
                  ...previous,
                  // Reverse charge belongs to this invoice (or its customer), never to every new invoice.
                  defaultEInvoice: invoice.reverseCharge ? { ...defaultEInvoice, taxCategory: undefined, taxExemptionReason: undefined } : defaultEInvoice,
                }))}
                errors={einvoiceErrors}
                onCheck={setEinvoiceCheck}
                onJump={jumpTo}
                fieldId={fieldId}
                editTabLabel={editTabLabel}
              />
            </div>
            </>}

            <div role="tabpanel" id="panel-extras" aria-labelledby="tab-extras" hidden={tab !== "extras"} className="no-print">
              <ExtrasTab
                invoice={invoice}
                templateVariants={templateVariants}
                tags={tags}
                kind={kind}
                language={language}
                locale={locale}
                errors={errorMap}
                save={save}
              />
            </div>
          </div>
        </div>

        <DocumentPreview
          id="invoice-live-preview"
          frameRef={previewFrame}
          documentLabel={isQuote ? "Angebot" : "Rechnung"}
          active={split || narrowView === "preview"}
          className={cn("invoice-preview-pane", split && "sticky top-[calc(var(--shell-header,3.5rem)+1rem)]", !split && narrowView !== "preview" && "screen-hidden")}
        >
          {({ scale, hidden }) => (
            <div id="invoice-preview" style={{ zoom: scale }} className={cn("print-area invoice-paper mx-auto w-[210mm] min-h-[297mm] bg-white p-[12mm]", hidden && "screen-hidden")}>
              <InvoicePreview invoice={previewImmediate ? invoice : (deferredInvoice ?? invoice)} currency={currency} logoDataUrl={logoDataUrl} />
            </div>
          )}
        </DocumentPreview>
      </div>

      <EditorDialog
        open={!!issuePlan}
        onClose={() => setIssuePlan(null)}
        title="Rechnung jetzt stellen?"
        description={issueDescription}
        footer={<>
          {issueMissing.length > 0
            ? <Button onClick={completeFirst}>Erst ergänzen</Button>
            : <Button onClick={() => setIssuePlan(null)}>{t(language, "common.cancel")}</Button>}
          <Button variant="primary" onClick={() => { if (issuePlan) save((prev) => applyIssue(prev, issuePlan)); setIssuePlan(null); }}>Rechnung stellen</Button>
        </>}
      >
        {issueMissing.length > 0 && (
          // Before the customer has the document is the moment to complete it; issuing stays possible.
          <StatusNote tone="attention" title={issueMissing.length === 1 ? "Eine Pflichtangabe fehlt noch (§ 14 UStG):" : `${issueMissing.length} Pflichtangaben fehlen noch (§ 14 UStG):`}>
            <ul className="mt-1 flex flex-col gap-0.5">
              {issueMissing.map((entry) => <li key={entry.key}>{entry.label}</li>)}
            </ul>
            <p className="mt-2">Ergänzen Sie sie am besten jetzt. Später geändert, weicht die Rechnung von dem Dokument ab, das Ihr Kunde schon hat.</p>
          </StatusNote>
        )}
      </EditorDialog>
      <EditorDialog
        open={correctionOpen}
        onClose={() => setCorrectionOpen(false)}
        title="Gestellte Rechnung korrigieren"
        description="Die Rechnung bleibt, wie Ihr Kunde sie hat. Die Korrektur ist ein eigenes Dokument: Ein Storno hebt die Rechnung ganz auf, eine Gutschrift mindert ihren Betrag."
        footer={<>
          <Button variant="ghost" onClick={() => setCorrectionOpen(false)}>{t(language, "common.cancel")}</Button>
          <Button onClick={() => { setCorrectionOpen(false); handleCreateCreditNote("gutschrift"); }}>Gutschrift erstellen</Button>
          <Button onClick={() => { setCorrectionOpen(false); handleCreateCreditNote("storno"); }}>Storno erstellen</Button>
        </>}
      />
      <ConfirmDialog
        open={!!pendingDefaults}
        onClose={() => setPendingDefaults(null)}
        onConfirm={confirmDefaults}
        title="Angaben aus den Einstellungen übernehmen?"
        description={`Die Rechnung ist am ${formatDay(invoice.invoiceDate, locale)} gestellt. ${pendingDefaults === "sender" ? "Name und Anschrift des Absenders" : "Steuernummer und Bankverbindung"} kommen dann aus den heutigen Einstellungen, und die Rechnung weicht von dem Dokument ab, das Ihr Kunde schon hat.`}
        confirmLabel="Übernehmen"
        cancelLabel={t(language, "common.cancel")}
      />
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          if (isQuote) deleteQuote(adapter, invoice.id);
          else deleteInvoice(adapter, invoice.id);
          window.location.assign(basePath);
        }}
        title={isQuote ? "Angebot löschen?" : t(language, "invoice.deleteTitle")}
        description={isQuote ? "Das Angebot wird endgültig entfernt. Eine daraus erstellte Rechnung bleibt erhalten." : t(language, "invoice.deleteDescription")}
        confirmLabel={t(language, "actions.delete")}
        cancelLabel={t(language, "common.cancel")}
        warningLabel={t(language, "common.cannotUndo")}
        variant="danger"
      />
      {documentMail.dialog}
    </Page>
  );
}
