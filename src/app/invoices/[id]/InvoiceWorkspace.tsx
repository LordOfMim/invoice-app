"use client";

import Link from "next/link";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@/components/platform/icon";
import { cn } from "@/components/platform/lib/cn";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/platform/dialog";
import { Button, LinkButton } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Facts, Page, PageHeader, StatusNote, initialsOf } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { DashedBadge, StatusPill } from "@/components/ui/Status";
import { DocumentPreview } from "@/components/pdf-preview/DocumentPreview";
import { InvoicePreview } from "@/components/templates/InvoicePreview";
import { PrintStyles } from "@/components/PrintStyles";
import { usePageCrumb } from "@/components/shell/AppShell";
import { formatDay, invoiceStatus, quoteStatus } from "@/components/invoiceStatus";
import { isDraftInvoice } from "@/lib/calc";
import { todayLocalISO } from "@/lib/date";
import { declarationFromInvoice, lacksSellerDefaults, reminderActionLabel, reminderTitle, withSellerDefaults } from "@/lib/documents";
import { loadDeclarationDefaults } from "@/lib/declarationDefaults";
import { hasSellerTaxNumber, openByArea, OUTPUT_LABEL, type FormArea, type OpenItem, type OutputChoice } from "@/lib/einvoice/readiness";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { logoUrl } from "@/lib/storage/files";
import {
  addDeclaration,
  convertQuoteToInvoice,
  createCreditNote,
  deleteInvoice,
  deleteQuote,
  duplicateInvoiceById,
  duplicateQuoteById,
  togglePaid,
  updateSettings,
  upsertCustomer,
} from "@/lib/storage/store";
import { ExtrasTab } from "./ExtrasTab";
import { fieldId, JUMP_MARGIN, PREVIEW_HASH } from "./fields";
import { DetailsArea, FinishArea, ItemsArea, OpenList, PaymentArea, RecipientArea, SenderArea } from "./form/blocks";
import { useInvoiceOutput } from "./form/output";
import { focusControl, InvoiceFormProvider, useBalance, type InvoiceFormState } from "./form/state";
import { applyIssue, planIssue, type IssuePlan } from "./issue";
import { PAYMENT_AMOUNT_ID, PaymentsTab } from "./PaymentsTab";

/*
 * The invoice workspace (docs/design-reference.md, „Rechnungsarbeitsplatz“), chosen in the concept comparison
 * (evidence/workflow-v2/concepts/entscheidung.md, concept A): ONE form with every area of the document, in the order
 * of the work – Kunde · Leistungen · Zahlung · Fertigstellen – and the real PDF fixed beside it. One bar stays below
 * the top bar while scrolling: the four task anchors with their state as a word (they scroll, they never hide
 * anything; there are no tabs), the readiness for the chosen output, which opens the overview of what is still open,
 * the Eingaben/Vorschau switch in narrow windows and the one main action. Its messages appear at the bar.
 *
 * The e-invoice is not a side task: every detail it needs is entered once at the area it belongs to (customer,
 * positions, payment, your details) and only shown where it applies; the output (ZUGFeRD-PDF, XRechnung or the
 * ordinary PDF) is chosen in „Fertigstellen“ and kept with the invoice. „Rechnung stellen“ shows open details at
 * their fields and focuses the first; a complete invoice is issued after a confirmation (number and date are
 * assigned) and saved in its output in the same step. The pinned validator checks every structured file before it
 * is saved; its findings return to their fields. Every input is saved at once, as before.
 *
 * Quotes (`kind="quote"`) use the same workspace without payments, outputs and corrections, plus the step that
 * turns the quote into an invoice. Old links keep working: #bearbeiten, #zahlungen, #e-rechnung, #gestaltung and
 * #vorschau lead to the matching area.
 */

type TaskId = "kunde" | "leistungen" | "zahlung" | "fertigstellen";
type Target = TaskId | "gestaltung";

const TASKS: readonly { id: TaskId; label: string; quoteLabel?: string; areas: readonly FormArea[] }[] = [
  { id: "kunde", label: "Kunde", areas: ["recipient"] },
  { id: "leistungen", label: "Leistungen", areas: ["details", "items"] },
  { id: "zahlung", label: "Zahlung", quoteLabel: "Hinweistext", areas: ["payment"] },
  { id: "fertigstellen", label: "Fertigstellen", areas: ["finish", "sender", "extras"] },
];

/** Hashes of 747e308 (tabs) and of this workspace → the area they open. */
const HASH_TARGET: Record<string, Target> = {
  bearbeiten: "kunde", zahlungen: "zahlung", "e-rechnung": "fertigstellen", gestaltung: "gestaltung",
  kunde: "kunde", leistungen: "leistungen", zahlung: "zahlung", fertigstellen: "fertigstellen",
};

/** Width of the workspace from which inputs and preview stand side by side (1280px Mac windows and wider). */
const SPLIT_MIN_WIDTH = 880;
/** The filled action in the bar; focus lands here after a dialog that has no other target. */
const PRIMARY_ACTION_ID = "editor-primary-action";
const NOTE_LINK = "rounded-sm text-left align-top underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
const LINK = "rounded-sm text-left align-top font-medium text-link underline-offset-3 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50";
const QUIET = "font-sans text-base tracking-snug text-ink-muted";

const noSubscribe = () => () => {};
/** The desktop app can put the ordinary PDF into a mail (own mailbox or the system's mail program). */
const canMailPdf = () => typeof window !== "undefined" && !!window.electronAPI?.emailInvoiceWithPdf;

function currentHash() {
  return typeof window === "undefined" ? "" : window.location.hash.slice(1);
}

/**
 * Focus the heading (or the first control) of an area once it is rendered and opened. `opening`: the document was just
 * opened at this area (a link with an anchor), so the target is held in place while the page settles.
 */
function focusArea(target: Target, opening = false) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const section = document.getElementById(target);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    if (opening) holdInPlace(section);
    const heading = target === "gestaltung"
      ? section.querySelector<HTMLElement>("button[aria-expanded]")
      : section.querySelector<HTMLElement>("h2[tabindex], h3[tabindex]");
    heading?.focus({ preventScroll: true });
  }));
}

/** Input that means the person moves the page themselves; it ends the hold of a jump target. */
const OWN_INPUT = ["wheel", "touchstart", "pointerdown", "mousedown", "keydown"] as const;
const HOLD_MS = 1000;
let releaseHold: (() => void) | null = null;

/**
 * Keeps the target of the opening jump where the jump put it while the page settles. Right after the mask appears, the
 * browser's compositor may still clamp the scroll position with the page extent of the frame before: a jump to the end
 * of the page (the last area cannot reach the bar) was cut back by 42 px one frame later without any change on the
 * page, and the bar marked the area above. Until the person scrolls, clicks, touches or types, and at most for a
 * second, a target that moved is put back.
 */
function holdInPlace(section: HTMLElement) {
  releaseHold?.();
  let wanted = section.getBoundingClientRect().top;
  const restore = () => {
    if (!section.isConnected) return release();
    if (Math.abs(section.getBoundingClientRect().top - wanted) <= 1) return;
    section.scrollIntoView({ block: "start" });
    wanted = section.getBoundingClientRect().top;
  };
  const resized = new ResizeObserver(restore);
  const release = () => {
    window.clearTimeout(timer);
    window.removeEventListener("scroll", restore);
    resized.disconnect();
    for (const name of OWN_INPUT) window.removeEventListener(name, release, true);
    if (releaseHold === release) releaseHold = null;
  };
  const timer = window.setTimeout(release, HOLD_MS);
  window.addEventListener("scroll", restore, { passive: true });
  resized.observe(document.body);
  for (const name of OWN_INPUT) window.addEventListener(name, release, { capture: true, passive: true });
  releaseHold = release;
}

/**
 * A dialog with its own buttons (issuing, the choice of a correction). Focus returns to the control that opened it,
 * unless the chosen button moved it on (e.g. „Erst ergänzen“ jumps to the missing field).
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

export function InvoiceWorkspace({ id, kind = "invoice" }: { id: string; kind?: "invoice" | "quote" }) {
  const isQuote = kind === "quote";
  const [view, setView] = useState<"form" | "preview">(() => (currentHash() === PREVIEW_HASH ? "preview" : "form"));
  const [extrasOpen, setExtrasOpen] = useState(() => currentHash() === "gestaltung");
  // A jump to a detail first shows the form (narrow windows) and unfolds the area it lives in.
  const showArea = useCallback((area: FormArea) => {
    setView("form");
    if (area === "extras") setExtrasOpen(true);
  }, []);
  return (
    <InvoiceFormProvider
      id={id}
      kind={kind}
      showArea={showArea}
      fallback={<p className="font-sans text-lg tracking-snug text-ink-muted">Wird geladen …</p>}
      missing={(
        <Page>
          <PageHeader title={isQuote ? "Angebot nicht gefunden" : "Rechnung nicht gefunden"} description={isQuote ? "Das Angebot wurde gelöscht oder der Link ist veraltet." : "Die Rechnung wurde gelöscht oder der Link ist veraltet."} />
          <div><Link href={isQuote ? "/quotes" : "/invoices"} className="font-sans text-lg font-medium tracking-snug text-link underline-offset-3 hover:underline">{isQuote ? "Zu allen Angeboten" : "Zu allen Rechnungen"}</Link></div>
        </Page>
      )}
    >
      {(state) => <Workspace state={state} view={view} setView={setView} extrasOpen={extrasOpen} setExtrasOpen={setExtrasOpen} />}
    </InvoiceFormProvider>
  );
}

type Notice = { text: string; tone: "ok" | "error" | "info"; retry?: { label: string; run: () => void } };

function Workspace({ state, view, setView, extrasOpen, setExtrasOpen }: {
  state: InvoiceFormState;
  view: "form" | "preview";
  setView: (view: "form" | "preview") => void;
  extrasOpen: boolean;
  setExtrasOpen: (open: boolean) => void;
}) {
  const { adapter, data, invoice, kind, settings, customers, creditNotes: allCreditNotes, allInvoices, documents, customer, currency, locale, de, save, readiness, format, suggested, revealAll, jumpTo, setCheck, onBlurCapture, setReverseCharge, setSenderOpen } = state;
  const isQuote = kind === "quote";
  const language = settings?.language ?? "de";
  const basePath = isQuote ? "/quotes" : "/invoices";
  const balance = useBalance(state);
  const isDraft = !isQuote && isDraftInvoice(invoice);
  /** Issued: the customer already has this document, so changes and corrections are pointed out. */
  const isIssued = !isQuote && !isDraft;
  const structured = !isQuote && format !== "pdf";
  usePageCrumb(invoice.invoiceNumber || "Ohne Nummer");

  const [notice, setNotice] = useState<Notice | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [issuePlan, setIssuePlan] = useState<IssuePlan | null>(null);
  /** Output that follows issuing, once the invoice carries its number (the PDF prints what the page shows). */
  const [pendingOutput, setPendingOutput] = useState<{ number: string } | null>(null);
  const [pendingDefaults, setPendingDefaults] = useState<"seller" | "sender" | null>(null);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Issued while this page is open: its file may not have left the app yet. */
  const [issuedHere, setIssuedHere] = useState(false);
  /** Sent from the mailbox or handed to the mail program while this page is open. */
  const [mailedHere, setMailedHere] = useState(false);
  const markMailed = useCallback(() => setMailedHere(true), []);
  const [current, setCurrent] = useState<TaskId>("kunde");
  const mailPdfAvailable = useSyncExternalStore(noSubscribe, canMailPdf, () => false);
  /** After the validator found something, the first finding is shown at its field once the readiness has it. */
  const jumpAfterFindings = useRef(false);

  const pdfPattern = isQuote ? "Angebot-{invoiceNumber}.pdf" : settings?.pdfFilenamePattern ?? "Rechnung-{invoiceNumber}.pdf";
  const output = useInvoiceOutput({
    invoice, kind, de, customers, pdfPattern, setCheck,
    onFindings: () => { revealAll(); jumpAfterFindings.current = true; },
    onMailed: markMailed,
  });

  // ── Layout: side by side from SPLIT_MIN_WIDTH, otherwise one pane with the Eingaben/Vorschau switch ──────────
  const workspace = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const previewFrame = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(true);
  const splitRef = useRef<boolean | null>(null);
  /** The field last edited and where the page stood when the narrow window switched to the preview. */
  const lastField = useRef<HTMLElement | null>(null);
  const formPlace = useRef<{ top: number; field: HTMLElement | null; fieldTop: number | null } | null>(null);
  useLayoutEffect(() => {
    const element = workspace.current;
    if (!element) return;
    const updateLayout = (width: number) => {
      const nextSplit = width >= SPLIT_MIN_WIDTH;
      // Only a change between split and narrow counts; height changes must not switch the view back.
      if (nextSplit === splitRef.current) return;
      splitRef.current = nextSplit;
      // A resize never hides the field being edited.
      if (!nextSplit) {
        if (element.querySelector("#invoice-inputs")?.contains(document.activeElement)) setView("form");
        else if (element.querySelector("#invoice-live-preview")?.contains(document.activeElement)) setView("preview");
      } else if (bar.current?.querySelector("#workspace-view-switch")?.contains(document.activeElement)) {
        // The narrow-only switch disappears; keep the keyboard focus in the pane it named.
        const preview = document.activeElement?.getAttribute("aria-controls") === "invoice-live-preview";
        requestAnimationFrame(() => (preview ? previewFrame.current : document.getElementById(PRIMARY_ACTION_ID))?.focus({ preventScroll: true }));
      }
      setSplit(nextSplit);
    };
    updateLayout(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => updateLayout(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [invoice.id, setView]);

  // The bar's own height (without the opened overview) places the preview, the scroll stops and focus below it.
  const nav = useRef<HTMLElement>(null);
  const [navOverflow, setNavOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const root = document.documentElement;
    const measure = () => {
      const overview = element.querySelector<HTMLElement>("#workspace-overview");
      const height = element.offsetHeight - (overview && !overview.hidden ? overview.offsetHeight : 0);
      root.style.setProperty("--task-bar", `${height}px`);
      const list = nav.current;
      setNavOverflow(!!list && list.scrollWidth > list.clientWidth + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (nav.current?.firstElementChild) observer.observe(nav.current.firstElementChild);
    return () => { observer.disconnect(); root.style.removeProperty("--task-bar"); };
  }, []);

  // ── Where the user is: the task whose area reached the bar is marked in it ───────────────────────────────────
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      if (viewRef.current === "preview" && splitRef.current === false) return;
      const line = (bar.current?.getBoundingClientRect().bottom ?? 120) + 32;
      let next: TaskId = "kunde";
      for (const task of TASKS) {
        const top = document.getElementById(task.id)?.getBoundingClientRect().top;
        if (top !== undefined && top <= line) next = task.id;
      }
      const scroller = document.scrollingElement;
      if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + window.innerHeight >= scroller.scrollHeight - 4) next = "fertigstellen";
      setCurrent(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    document.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      document.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // When the anchors scroll sideways, the marked one is kept in sight.
  useEffect(() => {
    if (!navOverflow) return;
    nav.current?.querySelector<HTMLElement>("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, navOverflow]);

  const goTo = useCallback((target: Target, control?: string) => {
    setView("form");
    if (target === "gestaltung") setExtrasOpen(true);
    window.history.replaceState(null, "", `#${target}`);
    if (control) {
      requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: "start" }));
      focusControl(control);
    } else {
      focusArea(target);
    }
  }, [setView, setExtrasOpen]);

  // Old links (#zahlungen from the reminder, #gestaltung, #e-rechnung) and the task anchors open their area and put
  // the focus on its heading, as a click on the anchor does; also when the hash changes on an open document.
  useEffect(() => {
    const openHash = () => {
      const target = HASH_TARGET[currentHash()];
      if (!target) return;
      setView("form");
      if (target === "gestaltung") setExtrasOpen(true);
      focusArea(target);
    };
    window.addEventListener("hashchange", openHash);
    return () => window.removeEventListener("hashchange", openHash);
  }, [setView, setExtrasOpen]);
  useEffect(() => {
    const target = HASH_TARGET[currentHash()];
    if (target && target !== "kunde") focusArea(target, true);
    // A new, empty draft starts where the work starts: choosing the customer.
    else if (!currentHash() && !isQuote && isDraftInvoice(invoice) && !invoice.customerId && !invoice.recipient.name.trim()
      && !invoice.lineItems.some((item) => item.description.trim()) && (document.activeElement === document.body || !document.activeElement)) {
      requestAnimationFrame(() => document.getElementById(customers.length ? fieldId("customer") : fieldId("recipient.name"))?.focus());
    }
    // Only when a document is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice.id]);

  // The output that follows issuing runs once the issued invoice (with its number) is what the page shows.
  useEffect(() => {
    if (!pendingOutput || invoice.invoiceNumber !== pendingOutput.number) return;
    setPendingOutput(null);
    void output.save(format);
  }, [pendingOutput, invoice.invoiceNumber, output, format]);

  // Findings of the validator: open details are shown at their fields; the first one gets the focus.
  useEffect(() => {
    if (!jumpAfterFindings.current) return;
    jumpAfterFindings.current = false;
    if (readiness.open.length) jumpTo(readiness.open[0]);
  }, [readiness, jumpTo]);

  // A message about missing details goes once the number of open details changes (fixed, or a new one). The error of
  // a refused file goes once a detail was fixed (its findings arriving must not remove it).
  const openLength = readiness.open.length;
  const previousOpenLength = useRef(openLength);
  const setOutputMessage = output.setMessage;
  useEffect(() => {
    const fewer = openLength < previousOpenLength.current;
    previousOpenLength.current = openLength;
    setNotice((previous) => (previous?.tone === "error" ? null : previous));
    if (fewer) setOutputMessage((previous) => (previous?.tone === "error" ? null : previous));
  }, [openLength, setOutputMessage]);

  // ── The one next step ─────────────────────────────────────────────────────────────────────────────────────────
  const showOpen = (open: readonly OpenItem[]) => {
    revealAll();
    setOverviewOpen(false);
    jumpTo(open[0]);
    const what = OUTPUT_LABEL[format];
    setNotice({
      tone: "error",
      text: open.length === 1
        ? `Für ${what} fehlt noch: ${open[0].label}. Das Feld ist markiert; Ihre Eingaben bleiben erhalten.`
        : `Für ${what} fehlen noch ${open.length} Angaben. Die erste ist markiert, alle stehen unter „${open.length} offen“.`,
    });
  };
  const runPrimary = () => {
    setNotice(null);
    output.setMessage(null);
    if (nextStep === "convert") { handleConvert(); return; }
    if (nextStep === "mail") { void output.mail(format); return; }
    if (isQuote) { void output.savePdf(); return; }
    // A structured file cannot be made while something it needs is missing; the ordinary PDF can.
    if (structured && readiness.open.length) { showOpen(readiness.open); return; }
    if (isDraft) { setIssuePlan(planIssue(invoice, documents, todayLocalISO())); return; }
    void output.save(format);
  };
  const issue = (andSave: boolean) => {
    if (!issuePlan) return;
    const plan = issuePlan;
    save((previous) => applyIssue(previous, plan, format));
    setIssuePlan(null);
    setIssuedHere(true);
    setNotice({ tone: "ok", text: `Gestellt als ${plan.invoiceNumber}.` });
    if (andSave) setPendingOutput({ number: plan.invoiceNumber });
    requestAnimationFrame(() => document.getElementById(PRIMARY_ACTION_ID)?.focus({ preventScroll: true }));
  };
  const completeFirst = () => {
    setIssuePlan(null);
    revealAll();
    if (readiness.open.length) jumpTo(readiness.open[0]);
  };


  // ── Facts and the second action (at most one, beside „Weitere Aktionen“) ─────────────────────────────────────
  const status = isQuote ? quoteStatus(invoice, todayLocalISO(), language) : invoiceStatus(invoice, balance, language);
  const isDefaultInvoice = !isQuote && (settings?.defaultInvoiceId ?? null) === invoice.id;
  const logoDataUrl = logoUrl(invoice, settings);
  const logoMissing = invoice.layout.showLogo && !logoDataUrl && !!(invoice.logoFile ?? settings?.defaultLogoFile);
  const convertedInvoice = isQuote && invoice.convertedInvoiceId ? allInvoices.find((entry) => entry.id === invoice.convertedInvoiceId) : undefined;
  const sourceQuote = !isQuote && invoice.sourceQuoteId ? data.quotes?.find((quote) => quote.id === invoice.sourceQuoteId) : undefined;
  const ownCreditNotes = isQuote ? [] : allCreditNotes.filter((note) => note.linkedInvoiceId === invoice.id);
  const canRemind = !isQuote && !!invoice.invoiceNumber.trim() && balance.isOverdue && balance.remainingAmount > 0;
  const lastReminder = [...(invoice.reminders ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.level - b.level).at(-1);
  const declarations = isQuote ? [] : (data.contractorDeclarations ?? [])
    .filter((declaration) => declaration.invoiceId === invoice.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const newestDeclaration = declarations[0];
  const reverseChargeMismatch = invoice.reverseCharge === true && !!customer && !customer.reverseCharge;
  const canMail = output.mailAvailable || mailPdfAvailable || (structured && typeof window !== "undefined" && !!window.electronAPI);
  /**
   * The filled action in the task bar is the one next step of the document's state: issue a draft; send what was
   * just issued here (the issue dialog already saved the file); write the reminder when payment is overdue; turn an
   * accepted quote into an invoice. Otherwise it saves the file. Saving then sits beside it or in the menu.
   */
  const nextStep: "issue" | "save" | "mail" | "remind" | "convert" = isQuote
    ? (invoice.quoteStatus === "accepted" && !convertedInvoice ? "convert" : "save")
    : isDraft ? "issue"
      : issuedHere && !mailedHere && canMail ? "mail"
        : canRemind ? "remind"
          : "save";
  // At most one second action beside „Weitere Aktionen“: what the state needs after the next step.
  const secondCandidates: ("remind" | "payment" | "mail")[] = [];
  if (canRemind) secondCandidates.push("remind");
  if (!balance.isFullyPaid) secondCandidates.push("payment");
  if (canMail) secondCandidates.push("mail");
  const secondAction: "remind" | "payment" | "mail" | "save" | null = !isIssued ? null
    : secondCandidates.find((action) => action !== nextStep) ?? (nextStep !== "save" ? "save" : null);
  /** The file can be saved from the menu when neither the bar nor the header offers it. */
  const saveInMenu = isIssued && nextStep !== "save" && secondAction !== "save";
  const saving = output.busy !== null && output.busy !== "mail";
  const busyLabel = output.busy === "pdf" ? "PDF wird erstellt …" : saving ? "Wird geprüft …" : null;
  const primaryLabel = (nextStep === "issue" || nextStep === "save" || nextStep === "mail") && busyLabel ? busyLabel
    : nextStep === "issue" ? "Rechnung stellen"
      : nextStep === "mail" ? output.mailLabel
        : nextStep === "remind" ? reminderActionLabel(invoice)
          : nextStep === "convert" ? "In Rechnung umwandeln"
            : isQuote ? "PDF speichern" : output.saveLabel(format);
  const primaryBusy = nextStep === "mail" ? output.busy !== null : nextStep === "issue" || nextStep === "save" ? saving : false;

  // Details from the settings: at once on a draft, after a confirmation on an issued invoice.
  const taxInSettings = !!settings?.defaultEInvoice?.seller?.taxId?.trim() || !!settings?.defaultEInvoice?.seller?.vatId?.trim();
  const senderInSettings = !!settings?.defaultSender.name.trim() && !!settings.defaultSender.address.trim();
  const taxMissing = !isQuote && !hasSellerTaxNumber(invoice);
  const senderMissing = !invoice.sender.name.trim() || !invoice.sender.address.trim();
  const applyNow = (which: "seller" | "sender") => {
    if (which === "seller") save((previous) => withSellerDefaults(previous, settings));
    else if (settings) save((previous) => ({ ...previous, sender: { ...settings.defaultSender } }));
  };
  const applyDefaults = (which: "seller" | "sender") => (isIssued ? setPendingDefaults(which) : applyNow(which));
  const senderActions = (taxMissing && taxInSettings) || (senderMissing && senderInSettings) ? <>
    {taxMissing && taxInSettings && <Button size="sm" onClick={() => applyDefaults("seller")}>Steuernummer aus den Einstellungen übernehmen{isIssued ? " …" : ""}</Button>}
    {senderMissing && senderInSettings && <Button size="sm" onClick={() => applyDefaults("sender")}>Absender aus den Einstellungen übernehmen{isIssued ? " …" : ""}</Button>}
  </> : undefined;

  const handleCreateCreditNote = (type: "storno" | "gutschrift") => {
    const creditNote = createCreditNote(adapter, invoice.id, type);
    if (creditNote) window.location.assign(`/credit-notes/${creditNote.id}`);
  };
  const handleConvert = () => {
    if (convertedInvoice) { window.location.assign(`/invoices/${convertedInvoice.id}`); return; }
    const created = convertQuoteToInvoice(adapter, invoice.id);
    if (created) window.location.assign(`/invoices/${created.id}`);
  };
  const handleCreateDeclaration = () => {
    const declaration = addDeclaration(adapter, declarationFromInvoice(invoice, loadDeclarationDefaults(adapter)));
    window.location.assign(`/fachunternehmer/${declaration.id}`);
  };
  const mailLabel = output.mailLabel;
  // Both ways stay reachable: the mailbox („Per E-Mail senden“) and the computer's mail program (the way of 1.4).
  const mailFormat: OutputChoice = isQuote || isDraft ? "pdf" : format;
  const mailWhat = mailFormat === "pdf" ? "PDF" : OUTPUT_LABEL[mailFormat];

  const title = `${invoice.texts.documentTitle || (isQuote ? "Angebot" : "Rechnung")} ${invoice.invoiceNumber || "ohne Nummer"}`;
  const description = <Facts items={[
    invoice.recipient.name || "Noch kein Empfänger",
    <span key="total" className="tabular-nums">{formatMoney(balance.effectiveTotal, currency, locale)}</span>,
    invoice.projectReference?.trim() || null,
    invoice.dueDate ? `${isQuote ? "gültig bis" : "fällig am"} ${formatDay(invoice.dueDate, locale)}` : null,
    !isQuote && lastReminder ? `${reminderTitle(lastReminder.level)} am ${formatDay(lastReminder.date, locale)}` : null,
    sourceQuote ? (
      <Link key="quote" href={`/quotes/${sourceQuote.id}`} className="rounded-sm underline underline-offset-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50">
        aus Angebot {sourceQuote.invoiceNumber || "ohne Nummer"}
      </Link>
    ) : null,
  ].filter(Boolean)} />;

  const byArea = openByArea(readiness);
  const openIn = (task: (typeof TASKS)[number]) => task.areas.reduce((sum, area) => sum + byArea[area].length, 0);
  const openCount = readiness.open.length;
  /** An issued invoice kept as an ordinary PDF: what is missing is named, but nothing urges changing it. */
  const quietOpen = isIssued && format === "pdf";
  // On an issued invoice a missing detail is missing from what the customer has: it is named as missing, not as a
  // task still open (O1: a paid invoice of 2025 without the seller's tax number).
  const missingWord = (count: number, long: boolean) => quietOpen
    ? (long ? `${count === 1 ? "1 Angabe fehlt" : `${count} Angaben fehlen`}` : `${count} ${count === 1 ? "fehlt" : "fehlen"}`)
    : (long ? `${count === 1 ? "1 Angabe" : `${count} Angaben`} offen` : `${count} offen`);
  const readyText = format === "pdf" || isQuote ? "Bereit als PDF" : `Bereit für ${OUTPUT_LABEL[format]}`;
  const message = [notice, output.message].filter((entry): entry is Notice => !!entry);
  /** The field being edited, also when the pointer is already on the switch (a click moves the focus to it). */
  const noteField = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches("input, select, textarea") && active.closest("#invoice-inputs")) lastField.current = active;
  };
  const showNarrow = (next: "form" | "preview") => {
    if (next === "preview") {
      // The way back from the preview returns to the same place: the field last edited where it stood on screen (or
      // the scroll position without one), and the focus in it when it was in sight.
      noteField();
      const field = lastField.current?.isConnected ? lastField.current : null;
      const fieldTop = field ? field.getBoundingClientRect().top : null;
      formPlace.current = { top: document.scrollingElement?.scrollTop ?? 0, field: fieldTop !== null && fieldTop >= 0 && fieldTop < window.innerHeight ? field : null, fieldTop };
    }
    setView(next);
    window.history.replaceState(null, "", `#${next === "preview" ? PREVIEW_HASH : current}`);
    const place = next === "form" ? formPlace.current : null;
    if (place) {
      const restore = () => {
        const scroller = document.scrollingElement;
        if (!scroller) return;
        if (place.field?.isConnected && place.fieldTop !== null) scroller.scrollTop += place.field.getBoundingClientRect().top - place.fieldTop;
        else scroller.scrollTop = place.top;
      };
      requestAnimationFrame(() => {
        restore();
        if (place.field?.isConnected) place.field.focus({ preventScroll: true });
        // Text areas take their height again once shown; correct a few times more until the user scrolls or types.
        let touched = false;
        const touch = () => { touched = true; };
        const inputs = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
        inputs.forEach((name) => window.addEventListener(name, touch, { passive: true }));
        [120, 300, 600].forEach((delay, index, all) => window.setTimeout(() => {
          if (!touched) restore();
          if (index === all.length - 1) inputs.forEach((name) => window.removeEventListener(name, touch));
        }, delay));
      });
    }
  };
  const onBarKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !overviewOpen) return;
    event.stopPropagation();
    setOverviewOpen(false);
    document.getElementById("workspace-overview-toggle")?.focus();
  };
  const jumpFromOverview = (item: OpenItem) => { setOverviewOpen(false); revealAll(); jumpTo(item); };
  const toOutputChoice = () => {
    setOverviewOpen(false);
    goTo("fertigstellen");
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[name="output-format"]:checked')?.focus({ preventScroll: true })));
  };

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
            {isDefaultInvoice && <DashedBadge title="Vorlage für neue Rechnungen">Standard</DashedBadge>}
          </span>
        )}
        description={description}
        meta={split ? ["Änderungen werden automatisch lokal gespeichert."] : undefined}
        compact
        actions={(
          <>
            {secondAction === "remind" && <LinkButton href={`/invoices/${invoice.id}/reminder`}>{reminderActionLabel(invoice)}</LinkButton>}
            {secondAction === "payment" && <Button onClick={() => goTo("zahlung", PAYMENT_AMOUNT_ID)}>Zahlung erfassen</Button>}
            {secondAction === "mail" && <Button loading={output.busy === "mail"} onClick={() => { void output.mail(format); }}>{mailLabel}</Button>}
            {secondAction === "save" && <Button loading={saving} onClick={() => { void output.save(format); }}>{output.saveLabel(format)}</Button>}
            {isQuote && nextStep === "convert" && <Button loading={output.busy === "pdf"} onClick={() => { void output.savePdf(); }}>PDF speichern</Button>}
            {isQuote && nextStep !== "convert" && <Button onClick={handleConvert}>{convertedInvoice ? "Rechnung öffnen" : "In Rechnung umwandeln"}</Button>}
            <OverflowMenu
              label="Weitere Aktionen"
              trigger="Weitere Aktionen"
              items={isQuote ? [
                { label: output.mailAvailable ? "PDF per E-Mail senden" : "PDF im Mailprogramm öffnen", onSelect: () => { void output.mail("pdf"); } },
                output.mailAvailable && output.programAvailable && { label: "PDF im Mailprogramm öffnen", onSelect: () => { void output.mail("pdf", "program"); } },
                { label: t(language, "actions.duplicate"), onSelect: () => { const copy = duplicateQuoteById(adapter, invoice.id); if (copy) window.location.assign(`/quotes/${copy.id}`); } },
                !convertedInvoice && { kind: "separator" },
                !convertedInvoice && { kind: "label", label: "Antwort des Kunden" },
                !convertedInvoice && invoice.quoteStatus !== "accepted" && { label: "Als angenommen markieren", onSelect: () => save({ ...invoice, quoteStatus: "accepted" }) },
                !convertedInvoice && invoice.quoteStatus !== "declined" && { label: "Als abgelehnt markieren", onSelect: () => save({ ...invoice, quoteStatus: "declined" }) },
                !convertedInvoice && (invoice.quoteStatus === "accepted" || invoice.quoteStatus === "declined") && { label: "Wieder als offen markieren", onSelect: () => save({ ...invoice, quoteStatus: "open" }) },
                { kind: "separator" },
                { label: "Angebot löschen …", tone: "danger", onSelect: () => setConfirmDelete(true) },
              ] : [
                isDraft && { label: output.busy === "pdf" ? "PDF wird erstellt …" : "Entwurf als PDF speichern", onSelect: () => { void output.savePdf(); } },
                saveInMenu && { label: output.saveLabel(format), onSelect: () => { void output.save(format); } },
                isIssued && format !== "pdf" && { label: "Als normale PDF speichern", onSelect: () => { void output.savePdf(); } },
                secondAction !== "mail" && nextStep !== "mail" && { label: output.mailAvailable ? `${mailWhat} per E-Mail senden` : `${mailWhat} im Mailprogramm öffnen`, onSelect: () => { void output.mail(mailFormat); } },
                output.mailAvailable && output.programAvailable && { label: `${mailWhat} im Mailprogramm öffnen`, onSelect: () => { void output.mail(mailFormat, "program"); } },
                isIssued && format !== "pdf" && { label: output.mailAvailable ? "Normale PDF per E-Mail senden" : "Normale PDF im Mailprogramm öffnen", onSelect: () => { void output.mail("pdf"); } },
                secondAction !== "payment" && !balance.isFullyPaid && { label: "Zahlung erfassen", onSelect: () => goTo("zahlung", PAYMENT_AMOUNT_ID) },
                { label: t(language, "actions.duplicate"), onSelect: () => { const copy = duplicateInvoiceById(adapter, invoice.id); if (copy) window.location.assign(`/invoices/${copy.id}`); } },
                !isDefaultInvoice && { label: t(language, "actions.setDefaultInvoice"), onSelect: () => updateSettings(adapter, (previous) => ({ ...previous, defaultInvoiceId: invoice.id })) },
                newestDeclaration
                  ? { kind: "link", label: "Fachunternehmererklärung öffnen", href: `/fachunternehmer/${newestDeclaration.id}` }
                  : { label: "Fachunternehmererklärung erstellen", onSelect: handleCreateDeclaration },
                !!newestDeclaration && { label: "Weitere Erklärung erstellen", onSelect: handleCreateDeclaration },
                { kind: "separator" },
                { kind: "label", label: "Korrektur erstellen" },
                { label: t(language, "creditNotes.storno"), onSelect: () => handleCreateCreditNote("storno") },
                { label: t(language, "creditNotes.gutschrift"), onSelect: () => handleCreateCreditNote("gutschrift") },
                { kind: "separator" },
                { label: "Rechnung löschen …", tone: "danger", onSelect: () => setConfirmDelete(true) },
              ]}
            />
          </>
        )}
      />

      {/* The task bar: anchors with their state, the readiness (opens the overview), the view switch in narrow
          windows and the one main action. It stays below the top bar; its messages stay with it. */}
      <div ref={bar} onKeyDown={onBarKey} className="invoice-task-bar no-print @container/bar sticky top-(--shell-header) z-20 -mx-(--page-inline) mt-4 border-b border-line bg-surface px-(--page-inline)">
        <div className="flex min-h-13 items-center gap-3 py-1.5">
          {/* Anchors scroll sideways when the bar is short of room; the fading edge says there is more. */}
          <nav
            ref={nav}
            aria-label={isQuote ? "Abschnitte des Angebots" : "Abschnitte der Rechnung"}
            className={cn("-my-1 min-w-0 flex-1 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", navOverflow && "[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]")}
          >
            <ul className="flex items-center gap-0.5 whitespace-nowrap">
              {TASKS.map((task) => {
                const open = openIn(task);
                const here = current === task.id && (split || view === "form");
                return (
                  <li key={task.id}>
                    <a
                      href={`#${task.id}`}
                      aria-current={here ? "location" : undefined}
                      onClick={(event) => { event.preventDefault(); goTo(task.id); }}
                      className={cn("flex min-h-9 shrink-0 items-center gap-1.5 rounded-sm px-2 font-sans text-base tracking-snug outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 @4xl/bar:px-2.5", here ? "font-semibold text-ink" : "font-medium text-ink-body")}
                    >
                      {isQuote && task.quoteLabel ? task.quoteLabel : task.label}
                      {/* Wide bar: „1 offen“ at the task. Short bar: a dot (the count is in the status next to the action). */}
                      {open > 0 && (
                        <>
                          <span aria-hidden className={cn("size-2 rounded-full @4xl/bar:hidden", quietOpen ? "bg-ink-muted" : "bg-warn")} />
                          <span className={cn("sr-only @4xl/bar:not-sr-only @4xl/bar:rounded-pill @4xl/bar:px-1.5 @4xl/bar:text-sm @4xl/bar:font-medium", quietOpen ? "@4xl/bar:bg-neutral-tint @4xl/bar:text-ink-secondary" : "@4xl/bar:bg-warn-tint @4xl/bar:text-warn-ink")}>{missingWord(open, false)}</span>
                        </>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <button
              id="workspace-overview-toggle"
              type="button"
              aria-expanded={overviewOpen}
              aria-controls="workspace-overview"
              aria-label={`${openCount ? missingWord(openCount, true) : readyText}. Überblick`}
              onClick={() => setOverviewOpen(!overviewOpen)}
              className="inline-flex min-h-9 items-center gap-1 rounded-sm px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <StatusPill tone={openCount ? (quietOpen ? "muted" : "attention") : "success"}>
                <span className="@4xl/bar:hidden">{openCount ? missingWord(openCount, false) : "Bereit"}</span>
                <span className="hidden @4xl/bar:inline">{openCount ? missingWord(openCount, true) : readyText}</span>
              </StatusPill>
              <HugeiconsIcon icon={ArrowDown01Icon} size={15} className={cn("shrink-0 text-ink-muted transition-transform duration-150 ease-out motion-reduce:transition-none", !overviewOpen && "-rotate-90")} />
            </button>
            {!split && (
              <button
                id="workspace-view-switch"
                type="button"
                aria-pressed={view === "preview"}
                aria-controls={view === "form" ? "invoice-live-preview" : "invoice-inputs"}
                onPointerDown={view === "form" ? noteField : undefined}
                onClick={() => showNarrow(view === "form" ? "preview" : "form")}
                className="min-h-9 shrink-0 rounded-sm bg-surface-muted px-3 font-sans text-base font-medium text-ink outline-none hover:text-ink-body focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {view === "form" ? "Vorschau" : "Eingaben"}
              </button>
            )}
            {nextStep === "remind"
              ? <LinkButton id={PRIMARY_ACTION_ID} variant="primary" size="sm" href={`/invoices/${invoice.id}/reminder`}>{primaryLabel}</LinkButton>
              : <Button id={PRIMARY_ACTION_ID} variant="primary" size="sm" loading={primaryBusy} onClick={runPrimary}>{primaryLabel}</Button>}
          </div>
        </div>
        <div id="workspace-overview" hidden={!overviewOpen} className="flex max-h-[45dvh] flex-col gap-2 overflow-y-auto border-t border-line py-3">
          {!isQuote && (
            <p className="font-sans text-lg tracking-snug text-ink-body">
              Ausgabe: <span className="font-medium text-ink">{OUTPUT_LABEL[format]}</span>
              {format === suggested && <span className="text-ink-muted"> – {customer?.preferredOutput === format ? "wie im Kundenprofil gewünscht" : "passend zu diesem Empfänger"}</span>}{" · "}
              <button type="button" className={LINK} onClick={toOutputChoice}>ändern</button>
            </p>
          )}
          {quietOpen && openCount > 0 && (
            <p className={QUIET}>Die Rechnung ist gestellt. {openCount === 1 ? "Diese Angabe fehlt" : "Diese Angaben fehlen"} auch in dem Dokument, das Ihr Kunde hat; eine Änderung hier ändert diese Rechnung.</p>
          )}
          {openCount > 0
            ? <OpenList items={readiness.open} onJump={jumpFromOverview} />
            : <p className="font-sans text-lg tracking-snug text-ink-body">Alle nötigen Angaben sind da.</p>}
          {readiness.later.map((item) => <p key={item.control} className={QUIET}>{item.label}: wird beim Stellen vergeben.</p>)}
          {readiness.advice.map((item) => (
            <p key={item.control} className={QUIET}>Empfohlen: <button type="button" className={LINK} onClick={() => jumpFromOverview(item)}>{item.label}</button>, falls nicht schon im Text.</p>
          ))}
          {structured && <p className={QUIET}>Die Datei wird vor dem Speichern mit dem amtlichen Prüfprogramm geprüft.</p>}
          {!isQuote && format === "pdf" && openCount > 0 && <p className={QUIET}>Speichern als PDF ist trotzdem möglich.</p>}
        </div>
        <div role="status" aria-live="polite" className="empty:hidden">
          {message.length > 0 && (
            <div className="flex flex-col gap-0.5 border-t border-line py-2">
              {message.map((entry) => (
                <p key={entry.text} className={cn("font-sans text-base tracking-snug", entry.tone === "error" ? "text-danger-ink" : "text-ink-body")}>
                  {entry.text}
                  {entry.retry && <>{" "}<button type="button" className={LINK} onClick={entry.retry.run}>{entry.retry.label}</button></>}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>

      <div ref={workspace} className={cn("invoice-workspace mt-6 grid min-w-0 items-start gap-8", split && "grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] min-[1360px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]")}>
        <div id="invoice-inputs" className={cn("invoice-input-pane no-print min-w-0", !split && view !== "form" && "screen-hidden")} onBlurCapture={onBlurCapture} onFocusCapture={(event) => { if (event.target instanceof HTMLElement && event.target.matches("input, select, textarea")) lastField.current = event.target; }}>
          {/* Notes about the whole document sit above its areas. */}
          <div className="mb-8 flex flex-col gap-3 empty:hidden">
            {isIssued && (
              <StatusNote tone="info">
                Gestellt am {formatDay(invoice.invoiceDate, locale)}. {issuedHere ? "Hat Ihr Kunde die Rechnung schon, nehmen Sie für Korrekturen" : "Änderungen ändern das Dokument, das Ihr Kunde schon hat. Für Korrekturen:"}{" "}
                <button type="button" onClick={() => setCorrectionOpen(true)} className={NOTE_LINK}>Storno oder Gutschrift</button>.
              </StatusNote>
            )}
            {logoMissing && (
              <StatusNote tone="attention" title="Die Logo-Datei ist nicht mehr vorhanden.">
                Das Dokument wird ohne Logo gedruckt. Bitte das Logo neu wählen oder eine Sicherung mit Anhängen wiederherstellen.
              </StatusNote>
            )}
            {convertedInvoice && (
              <StatusNote tone="ok" title="Aus diesem Angebot ist eine Rechnung entstanden.">
                <Link href={`/invoices/${convertedInvoice.id}`} className={NOTE_LINK}>Rechnung {convertedInvoice.invoiceNumber || "ohne Nummer"} öffnen</Link>
              </StatusNote>
            )}
            {declarations.length > 0 && (
              <StatusNote tone="info" title={declarations.length === 1 ? "Fachunternehmererklärung zu dieser Rechnung" : `Fachunternehmererklärungen zu dieser Rechnung (${declarations.length})`}>
                <ul className="flex flex-col gap-0.5">
                  {declarations.map((declaration) => (
                    <li key={declaration.id}><Link href={`/fachunternehmer/${declaration.id}`} className={NOTE_LINK}>{declaration.kommission || "Ohne Bauvorhaben"}, {formatDay(declaration.date, locale)}</Link></li>
                  ))}
                </ul>
              </StatusNote>
            )}
            {reverseChargeMismatch && customer && (
              <StatusNote
                tone="attention"
                title={`${isQuote ? "Dieses Angebot wird ohne Umsatzsteuer erstellt" : "Diese Rechnung wird ohne Umsatzsteuer gestellt"} (§ 13b UStG), der gewählte Kunde ist dafür nicht vorgemerkt.`}
                action={<>
                  <Button size="sm" onClick={() => setReverseCharge(false)}>Umsatzsteuer wieder berechnen</Button>
                  <Button size="sm" variant="ghost" onClick={() => upsertCustomer(adapter, { ...customer, reverseCharge: true })}>Kunde für § 13b vormerken</Button>
                </>}
              >
                „Umsatzsteuer wieder berechnen“ setzt die Positionen auf ihre vorherigen Steuersätze zurück und entfernt den Hinweis auf § 13b. Trifft § 13b bei {customer.name || "diesem Kunden"} zu, merken Sie den Kunden dafür vor.
              </StatusNote>
            )}
            {!isQuote && invoice.layout.showFooter && lacksSellerDefaults(invoice, settings) && !(taxMissing && taxInSettings) && (
              <StatusNote
                tone="info"
                title="Steuernummer oder Bankverbindung aus den Einstellungen fehlen auf dieser Rechnung."
                action={<Button size="sm" onClick={() => applyDefaults("seller")}>{isIssued ? "Aus den Einstellungen übernehmen …" : "Aus den Einstellungen übernehmen"}</Button>}
              >
                Sie werden in der Fußzeile gedruckt und für die E-Rechnung verwendet.
              </StatusNote>
            )}
            {ownCreditNotes.length > 0 && (
              <StatusNote tone="attention" title={`${t(language, "invoice.linkedCreditNotes")} (${ownCreditNotes.length})`}>
                <ul className="flex flex-col gap-0.5">
                  {ownCreditNotes.map((note) => (
                    <li key={note.id}><Link href={`/credit-notes/${note.id}`} className={NOTE_LINK}>{note.creditNoteNumber || "Ohne Nummer"}, {t(language, `creditNotes.${note.type}`)}, {formatMoney(note.amount, currency, locale)}</Link></li>
                  ))}
                </ul>
              </StatusNote>
            )}
          </div>

          {/* One form, in the order of the work. Anchors scroll here; nothing is hidden behind tabs. */}
          <div className="flex flex-col gap-14">
            <section id="kunde" aria-labelledby="area-recipient-title" className={JUMP_MARGIN}>
              <RecipientArea title="Kunde" />
            </section>

            <section id="leistungen" aria-labelledby="leistungen-title" className={cn("flex flex-col gap-8", JUMP_MARGIN)}>
              <h2 id="leistungen-title" tabIndex={-1} className="font-sans text-title font-semibold tracking-title text-ink outline-none">Leistungen</h2>
              <DetailsArea headingLevel={3} />
              <ItemsArea headingLevel={3} />
            </section>

            {/* The same element before and after issuing, so the payment area keeps what is open in it. */}
            <section id="zahlung" aria-labelledby={isIssued ? "zahlung-title" : undefined} className={cn("flex flex-col gap-8", JUMP_MARGIN)}>
              {isIssued && <h2 id="zahlung-title" tabIndex={-1} className="font-sans text-title font-semibold tracking-title text-ink outline-none">Zahlung</h2>}
              {isIssued && (
                <PaymentsTab
                  key={invoice.id}
                  invoice={invoice}
                  balance={balance}
                  status={status}
                  creditNotes={ownCreditNotes}
                  currency={currency}
                  locale={locale}
                  language={language}
                  canRemind={canRemind}
                  headingLevel={3}
                  save={save}
                  onTogglePaid={() => togglePaid(adapter, invoice.id)}
                  onCreateCreditNote={handleCreateCreditNote}
                />
              )}
              <PaymentArea headingLevel={isIssued ? 3 : 2} title={isIssued ? "Zahlungsweg und Hinweistext" : undefined} sectionId="zahlungsweg" />
            </section>

            <FinishArea primary={null} />

            <SenderArea actions={senderActions} />

            <Disclosure
              id="gestaltung"
              className={JUMP_MARGIN}
              as="h2"
              title="Gestaltung und Texte"
              open={extrasOpen}
              onOpenChange={setExtrasOpen}
              summary="Vorlage, Logo, Fußzeile, gedruckte Bezeichnungen, Währung, Schlagworte und Anhänge."
            >
              <ExtrasTab
                invoice={invoice}
                templateVariants={data.templateVariants ?? []}
                tags={data.tags ?? []}
                kind={kind}
                language={language}
                locale={locale}
                errors={state.errorMap}
                headingLevel={3}
                save={save}
              />
            </Disclosure>
          </div>
        </div>

        <Preview state={state} immediate={output.previewImmediate} frameRef={previewFrame} logoDataUrl={logoDataUrl} active={split || view === "preview"} className={cn(split && "sticky top-[calc(var(--shell-header,3.5rem)+var(--task-bar,3.5rem)+1.25rem)]", !split && view !== "preview" && "screen-hidden")} />
      </div>

      <EditorDialog
        open={!!issuePlan}
        onClose={() => setIssuePlan(null)}
        title="Rechnung jetzt stellen?"
        description={issuePlan ? issueDescription(issuePlan, invoice.invoiceDate, locale) : ""}
        footer={openCount > 0 ? <>
          <Button onClick={completeFirst}>Erst ergänzen</Button>
          <Button variant="primary" onClick={() => issue(false)}>Trotzdem stellen</Button>
        </> : <>
          <Button variant="ghost" onClick={() => setIssuePlan(null)}>{t(language, "common.cancel")}</Button>
          <Button onClick={() => issue(false)}>Nur stellen</Button>
          <Button variant="primary" onClick={() => issue(true)}>Stellen und {format === "pdf" ? "PDF" : OUTPUT_LABEL[format]} speichern</Button>
        </>}
      >
        {openCount > 0 ? (
          <StatusNote tone="attention" title={openCount === 1 ? "Eine Angabe fehlt noch:" : `${openCount} Angaben fehlen noch:`}>
            <ul className="mt-1 flex flex-col gap-0.5">{readiness.open.map((item, index) => <li key={`${item.control}-${index}`}>{item.label}</li>)}</ul>
            <p className="mt-2">Ergänzen Sie sie am besten jetzt. Später geändert, weicht die Rechnung von dem Dokument ab, das Ihr Kunde schon hat.</p>
          </StatusNote>
        ) : (
          <p className={QUIET}>{structured ? `Die ${OUTPUT_LABEL[format]} wird vor dem Speichern mit dem amtlichen Prüfprogramm geprüft.` : "Die PDF zeigt dasselbe wie die Vorschau."}</p>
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
        onConfirm={() => { if (pendingDefaults) { applyNow(pendingDefaults); if (pendingDefaults === "sender") setSenderOpen(true); } }}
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
      {output.dialog}
    </Page>
  );
}

function issueDescription(plan: IssuePlan, previousDate: string, locale: string) {
  const day = (iso: string) => formatDay(iso, locale);
  return plan.movedDays
    ? `Sie bekommt die Nummer ${plan.invoiceNumber} und das heutige Datum ${day(plan.invoiceDate)} (bisher ${day(previousDate)}).${plan.dueDate ? ` Fällig am ${day(plan.dueDate)}, mit dem gleichen Zahlungsziel.` : ""}`
    : `Sie bekommt die Nummer ${plan.invoiceNumber} und das Datum ${day(plan.invoiceDate)}.${plan.dueDate ? ` Fällig am ${day(plan.dueDate)}.` : ""}`;
}

/** The one printed document of the page: the real PDF in the desktop app, the sheet in the browser. */
function Preview({ state, immediate, frameRef, logoDataUrl, active, className }: {
  state: InvoiceFormState;
  immediate: boolean;
  frameRef: RefObject<HTMLDivElement | null>;
  logoDataUrl: string | undefined;
  active: boolean;
  className?: string;
}) {
  const { invoice, currency, kind } = state;
  const deferred = useDeferredValue(invoice);
  return (
    <DocumentPreview id="invoice-live-preview" frameRef={frameRef as RefObject<HTMLDivElement>} documentLabel={kind === "quote" ? "Angebot" : "Rechnung"} active={active} className={cn("invoice-preview-pane", className)}>
      {({ scale, hidden }) => (
        <div id="invoice-preview" style={{ zoom: scale }} className={cn("print-area invoice-paper mx-auto w-[210mm] min-h-[297mm] bg-white p-[12mm]", hidden && "screen-hidden")}>
          <InvoicePreview invoice={immediate ? invoice : (deferred ?? invoice)} currency={currency} logoDataUrl={logoDataUrl} />
        </div>
      )}
    </DocumentPreview>
  );
}
