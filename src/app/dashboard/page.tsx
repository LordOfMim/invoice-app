"use client";

import { useMemo } from "react";
import { CheckmarkCircle02Icon, Invoice03Icon, Settings02Icon } from "@hugeicons/core-free-icons";
import { t } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { usePersistedData } from "@/lib/storage/useStore";
import { createInvoice, getDashboardStats, getUpcomingReminders, getDueRecurringInvoices } from "@/lib/storage/store";
import { dateToLocalISO, daysBetweenDateOnly, formatDocumentDate, formatMonthKey, todayLocalISO } from "@/lib/date";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { checkAdvanceDeductions, nextReminderLevel, reminderTitle } from "@/lib/documents";
import type { Invoice, Language, PaymentReminder } from "@/lib/domain";
import { EmptyState, KeyFigures, KeyValueList, LoadingState, Page, PageHeader, Section, TextLink } from "@/components/ui/Layout";
import { ListRow, ListRows } from "@/components/ui/List";
import { StatusDot, StatusPill } from "@/components/ui/Status";
import { Button, LinkButton } from "@/components/ui/Button";
import { cn } from "@/components/platform/lib/cn";

/*
 * Übersicht — the start page. It answers, in this order: what do I have to do now (overdue invoices, recurring
 * invoices that are due, final invoices whose deducted advance changed, drafts to finish), how much is open, what is
 * coming up, what did I work on last, and — further down and quieter — how the business is doing. The page does the
 * looking up: every row says why it is listed and leads straight to the place where it gets done.
 * An overdue invoice names the last letter already sent and offers the next one by its name, so a second
 * „Zahlungserinnerung“ never goes out where the 1. Mahnung is due. Before the first invoice the page is a way in
 * (sender first, then the first invoice) instead of zeros and „Alles erledigt“.
 */

const LIST_LIMIT = 5;

const dashboardLabels: Record<Language, {
  title: string;
  summaryTodo: (count: number) => string;
  summaryDone: string;
  todo: string;
  todoSummary: string;
  allDone: string;
  allDoneDescription: string;
  upcoming: string;
  upcomingSummary: string;
  nothingUpcoming: string;
  recent: string;
  analysis: string;
  analysisSummary: string;
  viewAll: string;
  showAllOverdue: (count: number) => string;
  showAllDrafts: (count: number) => string;
  noNumber: string;
  unnamedRecurring: string;
  unnamedCustomer: string;
  noRecipient: string;
  draft: string;
  remaining: string;
  daysOverdue: (days: number) => string;
  overdueSince: (number: string, date: string) => string;
  lastReminder: (title: string, date: string) => string;
  reminderTitle: (level: PaymentReminder["level"]) => string;
  reminderFor: (title: string, number: string, name: string) => string;
  welcome: string;
  setupTitle: string;
  setupDescription: string;
  setupAction: string;
  firstInvoiceTitle: string;
  firstInvoiceDescription: string;
  firstInvoiceAction: string;
  recurringDue: (date: string) => string;
  recurringDueToday: string;
  deductionTitle: (number: string) => string;
  deductionSub: string;
  checkDeduction: string;
  draftSub: (date: string) => string;
  dueIn: (days: number) => string;
  dueOn: (number: string, date: string) => string;
  next: (date: string) => string;
  editedOn: (date: string) => string;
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
    title: "Übersicht",
    summaryTodo: (count) => `${count} ${count === 1 ? "Punkt braucht" : "Punkte brauchen"} Ihre Aufmerksamkeit.`,
    summaryDone: "Heute ist nichts zu erledigen.",
    todo: "Zu tun",
    todoSummary: "Das Dringendste steht oben.",
    allDone: "Alles erledigt",
    allDoneDescription: "Nichts ist überfällig, keine Entwürfe und keine fälligen Serienrechnungen.",
    upcoming: "Demnächst",
    upcomingSummary: "Fällig in den nächsten sieben Tagen und anstehende Serienrechnungen.",
    nothingUpcoming: "In den nächsten sieben Tagen wird nichts fällig.",
    recent: "Zuletzt bearbeitet",
    analysis: "Auswertung",
    analysisSummary: "Zahlungseingänge, Alter der offenen Beträge und Ihre größten Kunden.",
    viewAll: "Alle Rechnungen",
    showAllOverdue: (count) => `Alle ${count} überfälligen Rechnungen`,
    showAllDrafts: (count) => `Alle ${count} Entwürfe`,
    noNumber: "Ohne Nummer",
    unnamedRecurring: "Unbenannte Serienrechnung",
    unnamedCustomer: "Unbenannter Kunde",
    noRecipient: "Noch kein Empfänger",
    draft: "Entwurf",
    remaining: "offen",
    daysOverdue: (days) => `${days} ${days === 1 ? "Tag" : "Tage"} überfällig`,
    overdueSince: (number, date) => `${number}, fällig seit ${date}`,
    lastReminder: (title, date) => `zuletzt ${title} am ${date}`,
    reminderTitle,
    reminderFor: (title, number, name) => `${title} für ${number}, ${name}`,
    welcome: "Hier steht, was zu tun ist, sobald Sie Rechnungen schreiben.",
    setupTitle: "Zuerst Ihren Betrieb eintragen",
    setupDescription: "Name und Anschrift stehen dann als Absender auf jeder neuen Rechnung. Danach schreiben Sie Ihre erste Rechnung.",
    setupAction: "Absender eintragen",
    firstInvoiceTitle: "Noch keine Rechnungen",
    firstInvoiceDescription: "Ihr Absender ist eingetragen. Kunden und Positionen legen Sie direkt in der Rechnung an.",
    firstInvoiceAction: "Erste Rechnung schreiben",
    recurringDue: (date) => `Fällig seit ${date}`,
    recurringDueToday: "Heute fällig",
    deductionTitle: (number) => `Schlussrechnung ${number}`,
    deductionSub: "Eine abgezogene Abschlagsrechnung wurde storniert, geändert oder gelöscht. Der Restbetrag stimmt möglicherweise nicht mehr.",
    checkDeduction: "Abzug prüfen",
    draftSub: (date) => `Entwurf, zuletzt bearbeitet am ${date}`,
    dueIn: (days) => days === 0 ? "Heute fällig" : days === 1 ? "Morgen fällig" : `Fällig in ${days} Tagen`,
    dueOn: (number, date) => `${number}, fällig am ${date}`,
    next: (date) => `Nächste am ${date}`,
    editedOn: (date) => `bearbeitet am ${date}`,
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
    title: "Overview",
    summaryTodo: (count) => `${count} ${count === 1 ? "item needs" : "items need"} your attention.`,
    summaryDone: "Nothing to do today.",
    todo: "To do",
    todoSummary: "The most urgent comes first.",
    allDone: "All done",
    allDoneDescription: "Nothing is overdue, no drafts and no recurring invoices due.",
    upcoming: "Coming up",
    upcomingSummary: "Due in the next seven days and upcoming recurring invoices.",
    nothingUpcoming: "Nothing is due in the next seven days.",
    recent: "Recently edited",
    analysis: "Analysis",
    analysisSummary: "Payments received, age of open amounts and your largest customers.",
    viewAll: "All invoices",
    showAllOverdue: (count) => `All ${count} overdue invoices`,
    showAllDrafts: (count) => `All ${count} drafts`,
    noNumber: "No number",
    unnamedRecurring: "Unnamed recurring invoice",
    unnamedCustomer: "Unnamed customer",
    noRecipient: "No recipient yet",
    draft: "Draft",
    remaining: "remaining",
    daysOverdue: (days) => `${days} ${days === 1 ? "day" : "days"} overdue`,
    overdueSince: (number, date) => `${number}, due since ${date}`,
    lastReminder: (title, date) => `last ${title} on ${date}`,
    reminderTitle: (level) => (level === 1 ? "Payment reminder" : level === 2 ? "1st dunning letter" : "2nd dunning letter"),
    reminderFor: (title, number, name) => `${title} for ${number}, ${name}`,
    welcome: "This page shows what to do once you write invoices.",
    setupTitle: "Enter your business first",
    setupDescription: "Name and address then appear as the sender on every new invoice. After that, write your first invoice.",
    setupAction: "Enter sender",
    firstInvoiceTitle: "No invoices yet",
    firstInvoiceDescription: "Your sender is set. Customers and line items are entered right in the invoice.",
    firstInvoiceAction: "Write first invoice",
    recurringDue: (date) => `Due since ${date}`,
    recurringDueToday: "Due today",
    deductionTitle: (number) => `Final invoice ${number}`,
    deductionSub: "A deducted advance invoice was cancelled, changed or deleted. The amount due may be wrong.",
    checkDeduction: "Check deduction",
    draftSub: (date) => `Draft, last edited on ${date}`,
    dueIn: (days) => days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due in ${days} days`,
    dueOn: (number, date) => `${number}, due on ${date}`,
    next: (date) => `Next on ${date}`,
    editedOn: (date) => `edited on ${date}`,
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
  const upcomingReminders = useMemo(() => {
    if (!adapter) return [];
    return getUpcomingReminders(adapter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, data]);
  const dueRecurring = useMemo(() => {
    if (!adapter) return [];
    return getDueRecurringInvoices(adapter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, data]);

  // One row per invoice with balance and status word (the same as in the invoice list).
  const directory = useMemo(() => createInvoiceDirectory(), []);
  const rows = useMemo(
    () => directory.rows(data?.invoices ?? [], data?.creditNotes ?? [], locale, language, today),
    [directory, data?.invoices, data?.creditNotes, locale, language, today],
  );
  const overdue = useMemo(() => rows.filter((row) => row.status.key !== "draft" && row.balance.isOverdue).sort((a, b) => a.invoice.dueDate.localeCompare(b.invoice.dueDate)), [rows]);
  const drafts = useMemo(() => rows.filter((row) => row.status.key === "draft").sort((a, b) => (b.invoice.updatedAt ?? "").localeCompare(a.invoice.updatedAt ?? "")), [rows]);
  const dueSoon = useMemo(() => {
    const limit = new Date(`${today}T00:00:00`);
    limit.setDate(limit.getDate() + 7);
    const dueSoonLimit = dateToLocalISO(limit);
    return rows
      .filter(({ invoice, status, balance }) => status.key !== "draft" && !balance.isFullyPaid && invoice.dueDate >= today && invoice.dueDate <= dueSoonLimit)
      .sort((a, b) => a.invoice.dueDate.localeCompare(b.invoice.dueDate))
      .slice(0, LIST_LIMIT);
  }, [rows, today]);
  const recent = useMemo(() => rows.slice().sort((a, b) => (b.invoice.updatedAt || b.invoice.createdAt).localeCompare(a.invoice.updatedAt || a.invoice.createdAt)).slice(0, LIST_LIMIT), [rows]);

  // Final invoices that still deduct an advance invoice which was cancelled, changed or deleted since.
  const staleDeductions = useMemo(() => (data?.invoices ?? [])
    .filter((invoice) => checkAdvanceDeductions(invoice, data?.invoices ?? [], data?.creditNotes ?? []).length > 0),
  [data?.invoices, data?.creditNotes]);

  if (!stats) {
    return (
      <Page>
        <PageHeader title={labels.title} />
        <LoadingState label={t(language, "common.loading")} />
      </Page>
    );
  }

  const todoCount = overdue.length + dueRecurring.length + staleDeductions.length + drafts.length;
  // Date-only values stay as they are; timestamps (createdAt, updatedAt) are shown as the local calendar day.
  const dateOf = (iso: string | undefined) => {
    if (!iso) return "";
    const day = iso.length > 10 ? dateToLocalISO(new Date(iso)) : iso;
    // Same spelling as every list (02.06.2026), not the short form (2.6.2026).
    return formatDocumentDate(day, locale);
  };

  // First start: no invoice yet. Zeros and „Alles erledigt“ would say nothing; the page shows the way in instead —
  // the sender first (it goes on every invoice), then the first invoice. Recurring work that is already due stays.
  if ((data?.invoices.length ?? 0) === 0) {
    const sender = data?.settings.defaultSender;
    const senderReady = !!(sender?.name.trim() && sender.address.trim());
    const createFirst = () => {
      if (!adapter) return;
      window.location.assign(`/invoices/${createInvoice(adapter).id}`);
    };
    return (
      <Page>
        <PageHeader title={labels.title} description={todoCount > 0 ? labels.summaryTodo(todoCount) : labels.welcome} />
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
        {dueRecurring.length > 0 && (
          <Section title={labels.todo} headingId="zu-tun">
            <ListRows label={labels.todo}>
              {dueRecurring.map((recurring) => (
                <ListRow
                  key={`recurring-${recurring.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/recurring/${recurring.id}`}
                  title={recurring.name || labels.unnamedRecurring}
                  sub={recurring.recipient.name || labels.unnamedCustomer}
                  status={<StatusPill tone="attention">{recurring.nextRunDate >= today ? labels.recurringDueToday : labels.recurringDue(dateOf(recurring.nextRunDate))}</StatusPill>}
                />
              ))}
            </ListRows>
          </Section>
        )}
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title={labels.title} description={todoCount > 0 ? labels.summaryTodo(todoCount) : labels.summaryDone} />

      {/* How much is open and what is due — each figure opens the matching list. */}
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
            tone: stats.dueSoonCount > 0 ? "attention" : "neutral",
          },
          { label: labels.collectedThisMonth, value: money(stats.paidThisPeriod) },
          { label: labels.issuedThisMonth, value: money(stats.issuedThisMonthTotal), hint: labels.invoicesSuffix(stats.issuedThisMonthCount) },
        ]}
      />

      <Section title={labels.todo} summary={todoCount > 0 ? labels.todoSummary : undefined} headingId="zu-tun">
        {todoCount === 0 ? (
          <EmptyState icon={CheckmarkCircle02Icon} title={labels.allDone} description={labels.allDoneDescription} />
        ) : (
          <>
            <ListRows label={labels.todo}>
              {overdue.slice(0, LIST_LIMIT).map(({ invoice, balance }) => {
                const name = invoice.recipient.name || labels.unnamedCustomer;
                const last = lastReminderOf(invoice);
                const next = labels.reminderTitle(nextReminderLevel(invoice));
                return (
                  <ListRow
                    key={`overdue-${invoice.id}`}
                    lead={<StatusDot tone="error" />}
                    href={`/invoices/${invoice.id}`}
                    title={name}
                    sub={[
                      labels.overdueSince(invoice.invoiceNumber || labels.noNumber, dateOf(invoice.dueDate)),
                      last ? labels.lastReminder(labels.reminderTitle(last.level), dateOf(last.date)) : null,
                    ].filter(Boolean).join(", ")}
                    value={money(balance.remainingAmount, invoice.currency ?? currency)}
                    status={<StatusPill tone="error">{labels.daysOverdue(daysBetweenDateOnly(invoice.dueDate, today))}</StatusPill>}
                    // Named after the letter that is due next; the accessible name says which invoice it is for.
                    action={invoice.invoiceNumber
                      ? <LinkButton size="sm" href={`/invoices/${invoice.id}/reminder`} aria-label={labels.reminderFor(next, invoice.invoiceNumber, name)}>{next}</LinkButton>
                      : undefined}
                  />
                );
              })}
              {dueRecurring.map((recurring) => (
                <ListRow
                  key={`recurring-${recurring.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/recurring/${recurring.id}`}
                  title={recurring.name || labels.unnamedRecurring}
                  sub={recurring.recipient.name || labels.unnamedCustomer}
                  status={<StatusPill tone="attention">{recurring.nextRunDate >= today ? labels.recurringDueToday : labels.recurringDue(dateOf(recurring.nextRunDate))}</StatusPill>}
                />
              ))}
              {staleDeductions.map((invoice) => (
                <ListRow
                  key={`deduction-${invoice.id}`}
                  lead={<StatusDot tone="attention" />}
                  href={`/invoices/${invoice.id}`}
                  title={`${labels.deductionTitle(invoice.invoiceNumber || labels.noNumber)}${invoice.recipient.name ? `, ${invoice.recipient.name}` : ""}`}
                  sub={labels.deductionSub}
                  status={<StatusPill tone="attention">{labels.checkDeduction}</StatusPill>}
                />
              ))}
              {drafts.slice(0, LIST_LIMIT).map(({ invoice, balance }) => (
                <ListRow
                  key={`draft-${invoice.id}`}
                  lead={<StatusDot tone="muted" />}
                  href={`/invoices/${invoice.id}`}
                  title={invoice.recipient.name || labels.noRecipient}
                  sub={labels.draftSub(dateOf(invoice.updatedAt || invoice.createdAt))}
                  value={money(balance.effectiveTotal, invoice.currency ?? currency)}
                  status={<StatusPill tone="muted">{labels.draft}</StatusPill>}
                />
              ))}
            </ListRows>
            {(overdue.length > LIST_LIMIT || drafts.length > LIST_LIMIT) && (
              <div className="flex flex-wrap gap-x-8 gap-y-2">
                {overdue.length > LIST_LIMIT && <TextLink arrow href="/invoices?status=overdue">{labels.showAllOverdue(overdue.length)}</TextLink>}
                {drafts.length > LIST_LIMIT && <TextLink arrow href="/invoices?status=draft">{labels.showAllDrafts(drafts.length)}</TextLink>}
              </div>
            )}
          </>
        )}
      </Section>

      <Section title={labels.upcoming} summary={labels.upcomingSummary}>
        {dueSoon.length + upcomingReminders.length === 0 ? (
          <p className="font-sans text-lg text-ink-muted">{labels.nothingUpcoming}</p>
        ) : (
          <ListRows label={labels.upcoming}>
            {dueSoon.map(({ invoice, balance }) => (
              <ListRow
                key={`due-${invoice.id}`}
                lead={<StatusDot tone="attention" />}
                href={`/invoices/${invoice.id}`}
                title={invoice.recipient.name || labels.unnamedCustomer}
                sub={labels.dueOn(invoice.invoiceNumber || labels.noNumber, dateOf(invoice.dueDate))}
                value={money(balance.remainingAmount, invoice.currency ?? currency)}
                status={<StatusPill tone="attention">{labels.dueIn(daysBetweenDateOnly(today, invoice.dueDate))}</StatusPill>}
              />
            ))}
            {upcomingReminders.map((recurring) => (
              <ListRow
                key={`upcoming-${recurring.id}`}
                lead={<StatusDot tone="info" />}
                href={`/recurring/${recurring.id}`}
                title={recurring.name || labels.unnamedRecurring}
                sub={recurring.recipient.name || labels.unnamedCustomer}
                status={<StatusPill tone="info">{labels.next(dateOf(recurring.nextRunDate))}</StatusPill>}
              />
            ))}
          </ListRows>
        )}
      </Section>

      <Section title={labels.recent} link={{ href: "/invoices", label: labels.viewAll }}>
        {recent.length > 0 ? (
          <ListRows label={labels.recent}>
            {recent.map(({ invoice, balance, status }) => (
              <ListRow
                key={`recent-${invoice.id}`}
                href={`/invoices/${invoice.id}`}
                title={invoice.recipient.name || labels.noRecipient}
                sub={`${invoice.invoiceNumber || labels.draft}, ${labels.editedOn(dateOf(invoice.updatedAt || invoice.createdAt))}`}
                value={money(balance.effectiveTotal, invoice.currency ?? currency)}
                status={(
                  <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                    {balance.isPartiallyPaid && <span className="font-sans text-base text-ink-muted tabular-nums">{money(balance.remainingAmount, invoice.currency ?? currency)} {labels.remaining}</span>}
                    <StatusPill tone={status.tone}>{status.label}</StatusPill>
                  </span>
                )}
              />
            ))}
          </ListRows>
        ) : <EmptyState title={t(language, "invoices.empty")} description={labels.noInvoicesDescription} />}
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
