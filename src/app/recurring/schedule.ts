import type { Tone } from "@/components/ui/Status";
import { computeLineTotal } from "@/lib/calc";
import { addDays, daysBetweenDateOnly } from "@/lib/date";
import type { Language, RecurringInvoice } from "@/lib/domain";
import { t } from "@/lib/i18n";
import { roundMoney } from "@/lib/money";

/*
 * Display helpers shared by the list and the page of a recurring invoice: one status word for the schedule and the
 * next run in words. „Fällig“ and „Anstehend“ follow the reminder window exactly as before (next run on or before
 * today; next run within the reminder days).
 */

export type ScheduleKey = "paused" | "due" | "upcoming" | "planned";

export function scheduleState(recurring: RecurringInvoice, today: string, language: Language): { key: ScheduleKey; tone: Tone; label: string } {
  if (!recurring.active) return { key: "paused", tone: "muted", label: t(language, "recurring.paused") };
  if (recurring.nextRunDate <= today) return { key: "due", tone: "attention", label: t(language, "recurring.due") };
  if (recurring.nextRunDate <= addDays(today, recurring.reminderDays)) return { key: "upcoming", tone: "info", label: t(language, "recurring.upcoming") };
  return { key: "planned", tone: "success", label: t(language, "recurring.active") };
}

/** „heute“, „morgen“, „in 12 Tagen“, „seit 3 Tagen fällig“. */
export function nextRunInWords(nextRunDate: string, today: string, language: Language): string {
  const de = language === "de";
  const days = daysBetweenDateOnly(today, nextRunDate);
  if (days === 0) return de ? "heute" : "today";
  if (days === 1) return de ? "morgen" : "tomorrow";
  if (days > 1) return de ? `in ${days} Tagen` : `in ${days} days`;
  if (days === -1) return de ? "seit gestern fällig" : "due since yesterday";
  return de ? `seit ${-days} Tagen fällig` : `due for ${-days} days`;
}

export function frequencyLabel(frequency: string, language: Language): string {
  switch (frequency) {
    case "monthly": return t(language, "recurring.monthly");
    case "quarterly": return t(language, "recurring.quarterly");
    case "yearly": return t(language, "recurring.yearly");
    default: return frequency;
  }
}

/** Net sum of the positions: what each run bills before VAT (VAT and § 13b are settled on the created invoice). */
export function netPerRun(recurring: Pick<RecurringInvoice, "lineItems">): number {
  return roundMoney(recurring.lineItems.reduce((sum, item) => sum + computeLineTotal(item).net, 0));
}
