"use client";

import { useMemo, type ReactNode } from "react";
import { ArrowRight02Icon, CheckmarkCircle02Icon, Invoice03Icon, Settings02Icon } from "@hugeicons/core-free-icons";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { convertQuoteToInvoice, createInvoice, createQuote, getDashboardStats } from "@/lib/storage/store";
import { computeInvoiceTotals } from "@/lib/calc";
import { dateToLocalISO, daysBetweenDateOnly, formatDocumentDate, formatMonthKey, todayLocalISO } from "@/lib/date";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { nextReminderLevel, remindersExhausted, reminderTitle } from "@/lib/documents";
import type { Invoice, Language, PaymentReminder } from "@/lib/domain";
import { quoteStatus } from "@/components/invoiceStatus";
import { HugeiconsIcon } from "@/components/platform/icon";
import { EmptyState, KeyFigures, KeyValueList, LoadingState, Page, PageHeader, Section, TextLink } from "@/components/ui/Layout";
import { ListRow, ListRows } from "@/components/ui/List";
import { StatusDot, StatusPill } from "@/components/ui/Status";
import { Button, LinkButton } from "@/components/ui/Button";
import { cn } from "@/components/platform/lib/cn";
import { buildWorklist, draftReadiness, type DraftEntry } from "./worklist";

/*
 * Start — „Was ist als Nächstes dran?“ (docs/design-reference.md, „Seitenmuster“). The page does the looking up and
 * answers in the order of the work:
 * 1. Weiterführen: drafts of invoices and quotes, the last edited first; each row leads straight back into the editor.
 * 2. Zahlungen und nächste Schritte: overdue invoices with the letter that is due next, final invoices whose deducted
 *    advance changed, accepted quotes without an invoice („In Rechnung umwandeln“), recurring invoices that are due —
 *    then, quieter, what waits on others: due within seven days, recurring invoices coming up.
 * 3. Neu beginnen: an invoice from an open quote, a new quote. The new empty invoice is the header's „Neue Rechnung“
 *    and is not repeated here, so the page never shows two of it.
 * 4. Zahlen and Auswertung, quieter and further down.
 * Every row says why it is listed and leads to the place where it gets done. The rules behind the rows live in
 * `worklist.ts` (also the count beside „Start“ in the sidebar). Before the first invoice the page is a way in (sender
 * first, then the first invoice) instead of zeros and „Alles erledigt“.
 */

const LIST_LIMIT = 5;

const dashboardLabels: Record<Language, {
  title: string;
  summary: (parts: { drafts: number; overdue: number; steps: number }) => string;
  summaryDone: string;
  continue: string;
  continueSummary: string;
  noDrafts: string;
  continueCue: string;
  invoiceDraft: string;
  quoteDraft: string;
  editedOn: (date: string) => string;
  showAllInvoiceDrafts: (count: number) => string;
  showAllQuotes: string;
  steps: string;
  stepsSummary: string;
  allDone: string;
  allDoneDescription: string;
  showAllOverdue: (count: number) => string;
  start: string;
  startSummary: string;
  newQuote: string;
  fromQuote: string;
  fromQuoteSummary: string;
  noOpenQuotes: string;
  validUntil: (date: string) => string;
  convert: string;
  convertFor: (number: string, name: string) => string;
  acceptedSub: (number: string) => string;
  figures: string;
  figuresSummary: string;
  taxExport: string;
  analysis: string;
  analysisSummary: string;
  noNumber: string;
  unnamedRecurring: string;
  unnamedCustomer: string;
  noRecipient: string;
  daysOverdue: (days: number) => string;
  overdueSince: (number: string, date: string) => string;
  lastReminder: (title: string, date: string) => string;
  reminderTitle: (level: PaymentReminder["level"]) => string;
  reminderFor: (title: string, number: string, name: string) => string;
  /** The last level was sent already: the letter is written again. */
  reminderAgain: (title: string) => string;
  welcome: string;
  setupTitle: string;
  setupDescription: string;
  setupAction: string;
  firstInvoiceTitle: string;
  firstInvoiceDescription: string;
  firstInvoiceAction: string;
  recurringDue: (date: string) => string;
  recurringDueToday: string;
  recurringSub: (name: string) => string;
  deductionTitle: (number: string) => string;
  deductionSub: string;
  checkDeduction: string;
  dueIn: (days: number) => string;
  dueOn: (number: string, date: string) => string;
  next: (date: string) => string;
  noRevenue: string;
  noRevenueDescription: string;
  noInvoicesDescription: string;
  collectedThisMonth: string;
  issuedThisMonth: string;
  dueNextSevenDays: string;
  collectionRate: string;
  paidOfBilled: string;
  invoicesSuffix: (count: number) => string;
  avgDaysToPay: string;
  days: (count: number) => string;
  noPaidInvoices: string;
  paymentBehaviour: string;
  receivablesAging: string;
  current: string;
  topCustomers: string;
  outstanding: string;
  cashFlow: string;
  openTotal: string;
  overdue: string;
  openNone: string;
  openSummary: (count: number) => string;
  noOverdue: string;
}> = {
  de: {
    title: "Start",
    summary: ({ drafts, overdue, steps }) => [
      drafts > 0 && `${drafts} ${drafts === 1 ? "Entwurf wartet" : "Entwürfe warten"} aufs Fertigstellen`,
      overdue > 0 && `${overdue} ${overdue === 1 ? "Rechnung ist" : "Rechnungen sind"} überfällig`,
      steps > 0 && `${steps} ${steps === 1 ? "weiterer Schritt steht" : "weitere Schritte stehen"} an`,
    ].filter(Boolean).join(", ").replace(/, ([^,]*)$/, " und $1") + ".",
    summaryDone: "Nichts wartet auf Sie. Unten beginnen Sie Neues.",
    continue: "Weiterführen",
    continueSummary: "Angefangene Rechnungen und Angebote; das zuletzt bearbeitete steht oben.",
    noDrafts: "Keine angefangenen Entwürfe.",
    continueCue: "Weiter ausfüllen",
    invoiceDraft: "Rechnungsentwurf",
    quoteDraft: "Angebotsentwurf",
    editedOn: (date) => `zuletzt bearbeitet am ${date}`,
    showAllInvoiceDrafts: (count) => `Alle ${count} Rechnungsentwürfe`,
    showAllQuotes: "Alle offenen Angebote",
    steps: "Zahlungen und nächste Schritte",
    stepsSummary: "Was Sie jetzt tun können steht oben, darunter, was auf Ihre Kunden wartet.",
    allDone: "Alles erledigt",
    allDoneDescription: "Nichts ist überfällig oder bald fällig, und keine Serienrechnung steht an.",
    showAllOverdue: (count) => `Alle ${count} überfälligen Rechnungen`,
    start: "Neu beginnen",
    startSummary: "Eine leere Rechnung beginnen Sie mit „Neue Rechnung“ oben rechts. Aus einem offenen Angebot wird die Rechnung mit einem Klick.",
    newQuote: "Neues Angebot",
    fromQuote: "Rechnung aus Angebot",
    fromQuoteSummary: "Angebote, die Ihre Kunden noch annehmen können.",
    noOpenQuotes: "Keine offenen Angebote.",
    validUntil: (date) => `gültig bis ${date}`,
    convert: "In Rechnung umwandeln",
    convertFor: (number, name) => `In Rechnung umwandeln: ${number}, ${name}`,
    acceptedSub: (number) => `Angebot ${number} angenommen, noch ohne Rechnung`,
    figures: "Zahlen",
    figuresSummary: "Offene Beträge und dieser Monat; offene und überfällige Beträge öffnen ihre Liste.",
    taxExport: "Export für die Steuer",
    analysis: "Auswertung",
    analysisSummary: "Zahlungseingänge, Alter der offenen Beträge und Ihre größten Kunden.",
    noNumber: "Ohne Nummer",
    unnamedRecurring: "Unbenannte Serienrechnung",
    unnamedCustomer: "Unbenannter Kunde",
    noRecipient: "Noch kein Empfänger",
    daysOverdue: (days) => `${days} ${days === 1 ? "Tag" : "Tage"} überfällig`,
    overdueSince: (number, date) => `${number}, fällig seit ${date}`,
    lastReminder: (title, date) => `zuletzt ${title} am ${date}`,
    reminderTitle,
    reminderFor: (title, number, name) => `${title} für ${number}, ${name}`,
    reminderAgain: (title) => `${title} erneut`,
    welcome: "Hier steht, was als Nächstes dran ist, sobald Sie Rechnungen schreiben.",
    setupTitle: "Zuerst Ihren Betrieb eintragen",
    setupDescription: "Name und Anschrift stehen dann als Absender auf jeder neuen Rechnung. Danach schreiben Sie Ihre erste Rechnung.",
    setupAction: "Absender eintragen",
    firstInvoiceTitle: "Noch keine Rechnungen",
    firstInvoiceDescription: "Ihr Absender ist eingetragen. Kunden und Positionen legen Sie direkt in der Rechnung an.",
    firstInvoiceAction: "Erste Rechnung schreiben",
    recurringDue: (date) => `Fällig seit ${date}`,
    recurringDueToday: "Heute fällig",
    recurringSub: (name) => `Serienrechnung, ${name}`,
    deductionTitle: (number) => `Schlussrechnung ${number}`,
    deductionSub: "Eine abgezogene Abschlagsrechnung wurde storniert, geändert oder gelöscht. Der Restbetrag stimmt möglicherweise nicht mehr.",
    checkDeduction: "Abzug prüfen",
    dueIn: (days) => days === 0 ? "Heute fällig" : days === 1 ? "Morgen fällig" : `Fällig in ${days} Tagen`,
    dueOn: (number, date) => `${number}, fällig am ${date}`,
    next: (date) => `Nächste am ${date}`,
    noRevenue: "Noch keine Umsätze",
    noRevenueDescription: "Sobald Zahlungen erfasst werden, erscheinen sie hier.",
    noInvoicesDescription: "Legen Sie Ihre erste Rechnung an, um loszulegen.",
    collectedThisMonth: "Eingegangen diesen Monat",
    issuedThisMonth: "Gestellt diesen Monat",
    dueNextSevenDays: "Fällig in 7 Tagen",
    collectionRate: "Zahlungsquote",
    paidOfBilled: "bezahlt vom Rechnungswert",
    invoicesSuffix: (count) => `${count} Rechnung${count === 1 ? "" : "en"}`,
    avgDaysToPay: "Durchschnittliche Zahlungsdauer",
    days: (count) => `${count} ${count === 1 ? "Tag" : "Tage"}`,
    noPaidInvoices: "Noch keine bezahlten Rechnungen",
    paymentBehaviour: "Zahlungsverhalten",
    receivablesAging: "Alter der offenen Beträge",
    current: "Nicht überfällig",
    topCustomers: "Größte Kunden",
    outstanding: "offen",
    cashFlow: "Zahlungseingänge",
    openTotal: "Offene Forderungen",
    overdue: "Überfällig",
    openNone: "Alle gestellten Rechnungen sind bezahlt.",
    openSummary: (count) => `aus ${count} ${count === 1 ? "Rechnung" : "Rechnungen"}`,
    noOverdue: "Nichts überfällig",
  },
  en: {
    title: "Start",
    summary: ({ drafts, overdue, steps }) => [
      drafts > 0 && `${drafts} ${drafts === 1 ? "draft waits" : "drafts wait"} to be finished`,
      overdue > 0 && `${overdue} ${overdue === 1 ? "invoice is" : "invoices are"} overdue`,
      steps > 0 && `${steps} more ${steps === 1 ? "step is" : "steps are"} waiting`,
    ].filter(Boolean).join(", ").replace(/, ([^,]*)$/, " and $1") + ".",
    summaryDone: "Nothing is waiting for you. Start something new below.",
    continue: "Continue",
    continueSummary: "Invoices and quotes you started; the last edited comes first.",
    noDrafts: "No drafts in progress.",
    continueCue: "Continue editing",
    invoiceDraft: "Invoice draft",
    quoteDraft: "Quote draft",
    editedOn: (date) => `last edited on ${date}`,
    showAllInvoiceDrafts: (count) => `All ${count} invoice drafts`,
    showAllQuotes: "All open quotes",
    steps: "Payments and next steps",
    stepsSummary: "What you can do now comes first, then what waits on your customers.",
    allDone: "All done",
    allDoneDescription: "Nothing is overdue or due soon, and no recurring invoice is coming up.",
    showAllOverdue: (count) => `All ${count} overdue invoices`,
    start: "Start something new",
    startSummary: "Start an empty invoice with “New invoice” at the top right. An open quote becomes an invoice in one click.",
    newQuote: "New quote",
    fromQuote: "Invoice from quote",
    fromQuoteSummary: "Quotes your customers can still accept.",
    noOpenQuotes: "No open quotes.",
    validUntil: (date) => `valid until ${date}`,
    convert: "Convert to invoice",
    convertFor: (number, name) => `Convert to invoice: ${number}, ${name}`,
    acceptedSub: (number) => `Quote ${number} accepted, no invoice yet`,
    figures: "Figures",
    figuresSummary: "Open amounts and this month; open and overdue amounts open their list.",
    taxExport: "Tax export",
    analysis: "Analysis",
    analysisSummary: "Payments received, age of open amounts and your largest customers.",
    noNumber: "No number",
    unnamedRecurring: "Unnamed recurring invoice",
    unnamedCustomer: "Unnamed customer",
    noRecipient: "No recipient",
    daysOverdue: (days) => `${days} ${days === 1 ? "day" : "days"} overdue`,
    overdueSince: (number, date) => `${number}, due since ${date}`,
    lastReminder: (title, date) => `last ${title} on ${date}`,
    reminderTitle: (level) => (level === 1 ? "Payment reminder" : level === 2 ? "1st dunning letter" : "2nd dunning letter"),
    reminderFor: (title, number, name) => `${title} for ${number}, ${name}`,
    reminderAgain: (title) => `${title} again`,
    welcome: "This page shows what is next once you write invoices.",
    setupTitle: "Enter your business first",
    setupDescription: "Name and address then appear as the sender on every new invoice. After that, write your first invoice.",
    setupAction: "Enter sender",
    firstInvoiceTitle: "No invoices yet",
    firstInvoiceDescription: "Your sender is set. Customers and line items are entered right in the invoice.",
    firstInvoiceAction: "Write first invoice",
    recurringDue: (date) => `Due since ${date}`,
    recurringDueToday: "Due today",
    recurringSub: (name) => `Recurring invoice, ${name}`,
    deductionTitle: (number) => `Final invoice ${number}`,
    deductionSub: "A deducted advance invoice was cancelled, changed or deleted. The amount due may be wrong.",
    checkDeduction: "Check deduction",
    dueIn: (days) => days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due in ${days} days`,
    dueOn: (number, date) => `${number}, due on ${date}`,
    next: (date) => `Next on ${date}`,
    noRevenue: "No revenue yet",
    noRevenueDescription: "Payments will appear here once they are recorded.",
    noInvoicesDescription: "Create your first invoice to get started.",
    collectedThisMonth: "Collected this month",
    issuedThisMonth: "Issued this month",
    dueNextSevenDays: "Due in 7 days",
    collectionRate: "Collection rate",
    paidOfBilled: "paid from billed value",
    invoicesSuffix: (count) => `${count} invoice${count === 1 ? "" : "s"}`,
    avgDaysToPay: "Average days to pay",
    days: (count) => `${count} ${count === 1 ? "day" : "days"}`,
    noPaidInvoices: "No paid invoices yet",
    paymentBehaviour: "Payment behaviour",
    receivablesAging: "Age of open amounts",
    current: "Not overdue",
    topCustomers: "Largest customers",
    outstanding: "outstanding",
    cashFlow: "Payments received",
    openTotal: "Outstanding",
    overdue: "Overdue",
    openNone: "All issued invoices are paid.",
    openSummary: (count) => `from ${count} invoice${count === 1 ? "" : "s"}`,
    noOverdue: "Nothing overdue",
  },
};

/** The last letter sent for an invoice: the highest level, and of that the latest date. */
function lastReminderOf(invoice: Pick<Invoice, "reminders">): PaymentReminder | undefined {
  return (invoice.reminders ?? []).reduce<PaymentReminder | undefined>(
    (last, reminder) => (!last || reminder.level > last.level || (reminder.level === last.level && reminder.date > last.date) ? reminder : last),
    undefined,
  );
}

/** Horizontal bar: muted track, flat fill, no gradients or animation. */
function Bar({ share, tone = "ink" }: { share: number; tone?: "ink" | "warn" | "danger" }) {
  return (
    <div className="h-2 overflow-hidden rounded-pill bg-surface-muted" aria-hidden>
      <div
        className={cn("h-full rounded-pill", { ink: "bg-ink", warn: "bg-warn", danger: "bg-danger" }[tone])}
        style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, minWidth: share > 0 ? "4px" : "0" }}
      />
    </div>
  );
}

/** Bar rows on hairlines: label, bar, figure (with an optional quiet line below the figure). */
function BarRows({ label, rows }: { label: string; rows: { key: string; label: string; share: number; tone?: "ink" | "warn" | "danger"; value: string; sub?: string }[] }) {
  return (
    <ul aria-label={label} className="flex flex-col border-t border-line">
      {rows.map((row) => (
        <li key={row.key} className="grid min-h-13 grid-cols-[minmax(6rem,8rem)_minmax(0,1fr)_minmax(7rem,auto)] items-center gap-4 border-b border-line py-2.5">
          <span className="font-sans text-lg text-ink-body">{row.label}</span>
          <Bar share={row.share} tone={row.tone} />
          <span className="text-right font-sans tabular-nums">
            <span className="block text-lg font-medium text-ink">{row.value}</span>
            {row.sub && <span className="block text-base text-ink-muted">{row.sub}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** „Weiter ausfüllen →“ at the end of a draft row: says where the row leads (the row itself is the link). */
function Cue({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <HugeiconsIcon icon={ArrowRight02Icon} size={12} />
    </>
  );
}

export default function DashboardPage() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const currency = data?.settings.currency ?? "EUR";
  const labels = dashboardLabels[language];
  const today = todayLocalISO();
  const money = (amount: number, code = currency) => formatMoney(amount, code, locale);

  const stats = useMemo(() => {
    if (!adapter) return null;
    return getDashboardStats(adapter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, data]);

  // Rows and rules shared with the sidebar count (worklist.ts); one row per invoice as in the invoice list.
  const directory = useMemo(() => createInvoiceDirectory(), []);
  const list = useMemo(
    () => (data ? buildWorklist(data, { today, locale, language, directory }) : null),
    [data, today, locale, language, directory],
  );

  if (!stats || !data || !list) {
    return (
      <Page>
        <PageHeader title={labels.title} />
        <LoadingState label={t(language, "common.loading")} />
      </Page>
    );
  }

  // Date-only values stay as they are; timestamps (createdAt, updatedAt) are shown as the local calendar day.
  const dateOf = (iso: string | undefined) => {
    if (!iso) return "";
    const day = iso.length > 10 ? dateToLocalISO(new Date(iso)) : iso;
    // Same spelling as every list (02.06.2026), not the short form (2.6.2026).
    return formatDocumentDate(day, locale);
  };
  const open = (href: string) => window.location.assign(href);
  const createNewQuote = () => { if (adapter) open(`/quotes/${createQuote(adapter).id}`); };
  const convert = (quote: Invoice) => {
    if (!adapter) return;
    const invoice = convertQuoteToInvoice(adapter, quote.id);
    if (invoice) open(`/invoices/${invoice.id}`);
  };

  const stepCount = list.deductions.length + list.acceptedQuotes.length + list.recurringDue.length;
  const summary = list.waiting > 0 ? labels.summary({ drafts: list.drafts.length, overdue: list.overdue.length, steps: stepCount }) : labels.summaryDone;
  const invoiceDraftCount = list.drafts.filter((entry) => entry.kind === "invoice").length;

  const draftRow = (entry: DraftEntry) => {
    const { document } = entry;
    const readiness = draftReadiness(entry, data?.customers, language);
    return (
      <ListRow
        key={`draft-${entry.kind}-${document.id}`}
        lead={<StatusDot tone={readiness.tone} />}
        href={`/${entry.kind === "quote" ? "quotes" : "invoices"}/${document.id}`}
        title={document.recipient.name || labels.noRecipient}
        sub={[entry.kind === "quote" ? labels.quoteDraft : labels.invoiceDraft, document.projectReference?.trim(), labels.editedOn(dateOf(entry.editedAt))].filter(Boolean).join(", ")}
        value={money(entry.amount, entry.currency)}
        // The one place for the readiness word of a draft (worklist.ts, draftReadiness), as in the input mask.
        status={<StatusPill tone={readiness.tone}>{readiness.label}</StatusPill>}
        cue={<Cue>{labels.continueCue}</Cue>}
      />
    );
  };

  // First start: no invoice yet. Zeros and „Alles erledigt“ would say nothing; the page shows the way in instead —
  // the sender first (it goes on every invoice), then the first invoice. Drafts and due recurring work stay.
  if (data.invoices.length === 0) {
    const sender = data.settings.defaultSender;
    const senderReady = !!(sender?.name.trim() && sender.address.trim());
    const createFirst = () => { if (adapter) open(`/invoices/${createInvoice(adapter).id}`); };
    return (
      <Page>
        <PageHeader title={labels.title} description={list.waiting > 0 ? summary : labels.welcome} />
        {senderReady
          ? (
            <EmptyState
              icon={Invoice03Icon}
              title={labels.firstInvoiceTitle}
              description={labels.firstInvoiceDescription}
              action={<Button variant="primary" onClick={createFirst}>{labels.firstInvoiceAction}</Button>}
            />
          )
          : (
            <EmptyState
              icon={Settings02Icon}
              title={labels.setupTitle}
              description={labels.setupDescription}
              action={<LinkButton variant="primary" href="/settings#absender">{labels.setupAction}</LinkButton>}
            />
          )}
        {list.drafts.length > 0 && (
          <Section title={labels.continue} headingId="weiterfuehren">
            <ListRows label={labels.continue}>{list.drafts.slice(0, LIST_LIMIT).map(draftRow)}</ListRows>
          </Section>
        )}
        {list.recurringDue.length > 0 && (
          <Section title={labels.steps} headingId="naechste-schritte">
            <ListRows label={labels.steps}>
              {list.recurringDue.map((recurring) => (
                <ListRow
                  key={`recurring-${recurring.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/recurring/${recurring.id}`}
                  title={recurring.name || labels.unnamedRecurring}
                  sub={labels.recurringSub(recurring.recipient.name || labels.unnamedCustomer)}
                  status={<StatusPill tone="attention">{recurring.nextRunDate >= today ? labels.recurringDueToday : labels.recurringDue(dateOf(recurring.nextRunDate))}</StatusPill>}
                />
              ))}
            </ListRows>
          </Section>
        )}
      </Page>
    );
  }

  const stepRows = list.overdue.length + list.deductions.length + list.acceptedQuotes.length + list.recurringDue.length + list.dueSoon.length + list.recurringUpcoming.length;

  return (
    <Page>
      <PageHeader title={labels.title} description={summary} />

      <Section title={labels.continue} summary={list.drafts.length > 0 ? labels.continueSummary : undefined} headingId="weiterfuehren">
        {list.drafts.length === 0
          ? <p className="font-sans text-lg text-ink-muted">{labels.noDrafts}</p>
          : (
            <>
              <ListRows label={labels.continue}>{list.drafts.slice(0, LIST_LIMIT).map(draftRow)}</ListRows>
              {list.drafts.length > LIST_LIMIT && invoiceDraftCount > 0 && (
                <div><TextLink arrow href="/invoices?status=draft">{labels.showAllInvoiceDrafts(invoiceDraftCount)}</TextLink></div>
              )}
            </>
          )}
      </Section>

      <Section title={labels.steps} summary={stepRows > 0 ? labels.stepsSummary : undefined} headingId="naechste-schritte">
        {stepRows === 0 ? (
          <EmptyState icon={CheckmarkCircle02Icon} title={labels.allDone} description={labels.allDoneDescription} />
        ) : (
          <>
            <ListRows label={labels.steps}>
              {list.overdue.slice(0, LIST_LIMIT).map(({ invoice, balance }) => {
                const name = invoice.recipient.name || labels.unnamedCustomer;
                const last = lastReminderOf(invoice);
                const title = labels.reminderTitle(nextReminderLevel(invoice));
                const next = remindersExhausted(invoice) ? labels.reminderAgain(title) : title;
                return (
                  <ListRow
                    key={`overdue-${invoice.id}`}
                    lead={<StatusDot tone="error" />}
                    // The row answers „Is the money there?“: it opens the invoice at its payment; the letter has its button.
                    href={`/invoices/${invoice.id}#zahlung`}
                    title={name}
                    sub={[
                      labels.overdueSince(invoice.invoiceNumber || labels.noNumber, dateOf(invoice.dueDate)),
                      last ? labels.lastReminder(labels.reminderTitle(last.level), dateOf(last.date)) : null,
                    ].filter(Boolean).join(", ")}
                    value={money(balance.remainingAmount, invoice.currency ?? currency)}
                    status={<StatusPill tone="error">{labels.daysOverdue(daysBetweenDateOnly(invoice.dueDate, today))}</StatusPill>}
                    // Named after the letter that is due next, so a second „Zahlungserinnerung“ never goes out where
                    // the 1. Mahnung is due; the accessible name says which invoice it is for.
                    action={invoice.invoiceNumber
                      ? <LinkButton size="sm" href={`/invoices/${invoice.id}/reminder`} aria-label={labels.reminderFor(next, invoice.invoiceNumber, name)}>{next}</LinkButton>
                      : undefined}
                  />
                );
              })}
              {list.overdue.length > LIST_LIMIT && (
                <li className="border-b border-line py-3 [[data-bleed]>&]:px-(--page-inline)">
                  <TextLink arrow href="/invoices?status=overdue">{labels.showAllOverdue(list.overdue.length)}</TextLink>
                </li>
              )}
              {list.deductions.map((invoice) => (
                <ListRow
                  key={`deduction-${invoice.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/invoices/${invoice.id}`}
                  title={`${labels.deductionTitle(invoice.invoiceNumber || labels.noNumber)}${invoice.recipient.name ? `, ${invoice.recipient.name}` : ""}`}
                  sub={labels.deductionSub}
                  status={<StatusPill tone="attention">{labels.checkDeduction}</StatusPill>}
                />
              ))}
              {list.acceptedQuotes.map((quote) => {
                const status = quoteStatus(quote, today, language);
                const name = quote.recipient.name || labels.unnamedCustomer;
                return (
                  <ListRow
                    key={`accepted-${quote.id}`}
                    lead={<StatusDot tone={status.tone} />}
                    href={`/quotes/${quote.id}`}
                    title={name}
                    sub={[labels.acceptedSub(quote.invoiceNumber || labels.noNumber), quote.projectReference?.trim()].filter(Boolean).join(", ")}
                    value={money(computeInvoiceTotals(quote).total, quote.currency ?? currency)}
                    status={<StatusPill tone={status.tone}>{status.label}</StatusPill>}
                    action={<Button size="sm" onClick={() => convert(quote)} aria-label={labels.convertFor(quote.invoiceNumber || labels.noNumber, name)}>{labels.convert}</Button>}
                  />
                );
              })}
              {list.recurringDue.map((recurring) => (
                <ListRow
                  key={`recurring-${recurring.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/recurring/${recurring.id}`}
                  title={recurring.name || labels.unnamedRecurring}
                  sub={labels.recurringSub(recurring.recipient.name || labels.unnamedCustomer)}
                  status={<StatusPill tone="attention">{recurring.nextRunDate >= today ? labels.recurringDueToday : labels.recurringDue(dateOf(recurring.nextRunDate))}</StatusPill>}
                />
              ))}
              {/* Waiting on others: quieter, below what the user can do now. */}
              {list.dueSoon.slice(0, LIST_LIMIT).map(({ invoice, balance }) => (
                <ListRow
                  key={`due-${invoice.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/invoices/${invoice.id}#zahlung`}
                  title={invoice.recipient.name || labels.unnamedCustomer}
                  sub={labels.dueOn(invoice.invoiceNumber || labels.noNumber, dateOf(invoice.dueDate))}
                  value={money(balance.remainingAmount, invoice.currency ?? currency)}
                  status={<StatusPill tone="attention" appearance="dot">{labels.dueIn(daysBetweenDateOnly(today, invoice.dueDate))}</StatusPill>}
                />
              ))}
              {list.recurringUpcoming.map((recurring) => (
                <ListRow
                  key={`upcoming-${recurring.id}`}
                  lead={<StatusDot tone="info" />}
                  href={`/recurring/${recurring.id}`}
                  title={recurring.name || labels.unnamedRecurring}
                  sub={labels.recurringSub(recurring.recipient.name || labels.unnamedCustomer)}
                  status={<StatusPill tone="info" appearance="dot">{labels.next(dateOf(recurring.nextRunDate))}</StatusPill>}
                />
              ))}
            </ListRows>
          </>
        )}
      </Section>

      <Section
        title={labels.start}
        summary={labels.startSummary}
        headingId="neu-beginnen"
        actions={<Button onClick={createNewQuote}>{labels.newQuote}</Button>}
      >
        <Section title={labels.fromQuote} summary={labels.fromQuoteSummary} as="h3" link={list.openQuotes.length > LIST_LIMIT ? { href: "/quotes?status=open", label: labels.showAllQuotes } : undefined}>
          {list.openQuotes.length === 0
            ? <p className="font-sans text-lg text-ink-muted">{labels.noOpenQuotes}</p>
            : (
              <ListRows label={labels.fromQuote}>
                {list.openQuotes.slice(0, LIST_LIMIT).map((quote) => {
                  const status = quoteStatus(quote, today, language);
                  const name = quote.recipient.name || labels.unnamedCustomer;
                  return (
                    <ListRow
                      key={`quote-${quote.id}`}
                      lead={<StatusDot tone={status.tone} />}
                      href={`/quotes/${quote.id}`}
                      title={name}
                      sub={[`${de ? "Angebot" : "Quote"} ${quote.invoiceNumber}`, quote.projectReference?.trim(), quote.dueDate ? labels.validUntil(dateOf(quote.dueDate)) : null].filter(Boolean).join(", ")}
                      value={money(computeInvoiceTotals(quote).total, quote.currency ?? currency)}
                      status={<StatusPill tone={status.tone}>{status.label}</StatusPill>}
                      action={<Button size="sm" onClick={() => convert(quote)} aria-label={labels.convertFor(quote.invoiceNumber, name)}>{labels.convert}</Button>}
                    />
                  );
                })}
              </ListRows>
            )}
        </Section>
      </Section>

      {/* How much is open and what is due — quieter, below the work. Open and overdue amounts open the matching list. */}
      <Section title={labels.figures} summary={labels.figuresSummary} link={{ href: "/export", label: labels.taxExport }} headingId="zahlen">
        <KeyFigures
          items={[
            {
              label: labels.openTotal,
              value: money(stats.unpaidTotal),
              hint: stats.unpaidTotal <= 0 ? labels.openNone : labels.openSummary(stats.openCount),
              href: "/invoices?status=unpaid",
            },
            {
              label: labels.overdue,
              value: money(stats.overdueTotal),
              hint: stats.overdueCount > 0 ? labels.invoicesSuffix(stats.overdueCount) : labels.noOverdue,
              tone: stats.overdueCount > 0 ? "error" : "neutral",
              href: "/invoices?status=overdue",
            },
            {
              label: labels.dueNextSevenDays,
              value: money(stats.dueSoonTotal),
              hint: labels.invoicesSuffix(stats.dueSoonCount),
            },
            { label: labels.collectedThisMonth, value: money(stats.paidThisPeriod) },
            { label: labels.issuedThisMonth, value: money(stats.issuedThisMonthTotal), hint: labels.invoicesSuffix(stats.issuedThisMonthCount) },
          ]}
        />
      </Section>

      <Section title={labels.analysis} summary={labels.analysisSummary}>
        <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
          <Section title={labels.cashFlow} as="h3">
            {stats.revenueByMonth.length > 0 ? (
              <BarRows
                label={labels.cashFlow}
                rows={(() => {
                  const max = Math.max(...stats.revenueByMonth.map((entry) => Math.abs(entry.revenue)), 1);
                  return stats.revenueByMonth.map((entry) => ({ key: entry.month, label: formatMonthKey(entry.month, locale), share: Math.abs(entry.revenue) / max, value: money(entry.revenue) }));
                })()}
              />
            ) : <p className="font-sans text-lg text-ink-muted">{labels.noRevenue}. {labels.noRevenueDescription}</p>}
          </Section>
          <Section title={labels.receivablesAging} as="h3">
            <BarRows
              label={labels.receivablesAging}
              rows={(() => {
                const max = Math.max(...stats.agingBuckets.map((bucket) => bucket.total), 1);
                const names: Record<(typeof stats.agingBuckets)[number]["bucket"], string> = { current: labels.current, "1-30": de ? "1–30 Tage" : "1–30 days", "31-60": de ? "31–60 Tage" : "31–60 days", "61+": de ? "über 60 Tage" : "over 60 days" };
                return stats.agingBuckets.map((bucket) => ({
                  key: bucket.bucket,
                  label: names[bucket.bucket],
                  share: bucket.total / max,
                  tone: bucket.bucket === "current" ? "ink" as const : bucket.bucket === "1-30" ? "warn" as const : "danger" as const,
                  value: money(bucket.total),
                  sub: labels.invoicesSuffix(bucket.count),
                }));
              })()}
            />
          </Section>
          <Section title={labels.topCustomers} as="h3">
            {stats.topCustomers.length > 0 ? (
              <ListRows label={labels.topCustomers} bleed={false}>
                {stats.topCustomers.map((customer) => (
                  <ListRow
                    key={customer.key}
                    title={customer.name || labels.unnamedCustomer}
                    sub={labels.invoicesSuffix(customer.invoiceCount)}
                    value={money(customer.totalBilled)}
                    status={customer.outstanding > 0 ? <span className="font-sans text-base text-warn-ink tabular-nums">{money(customer.outstanding)} {labels.outstanding}</span> : undefined}
                  />
                ))}
              </ListRows>
            ) : <p className="font-sans text-lg text-ink-muted">{t(language, "customers.empty")} {labels.noInvoicesDescription}</p>}
          </Section>
          <Section title={labels.paymentBehaviour} as="h3">
            <KeyValueList
              variant="leader"
              items={[
                {
                  label: labels.avgDaysToPay,
                  value: stats.averageDaysToPay === null ? "–" : labels.days(stats.averageDaysToPay),
                  hint: stats.averageDaysToPay === null ? labels.noPaidInvoices : undefined,
                },
                { label: labels.collectionRate, value: `${stats.collectionRate} %`, hint: labels.paidOfBilled },
              ]}
            />
          </Section>
        </div>
      </Section>
    </Page>
  );
}
