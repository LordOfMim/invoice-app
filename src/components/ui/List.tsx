import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/components/platform/lib/cn";

/*
 * Rows for work lists that are not tables (the start page's „Weiterführen“, „Zahlungen und nächste Schritte“): large
 * rows on hairlines, flush on the page (bleeding into the page padding like DataTable, text on the text edge). The main
 * information stands left (title 17px medium, one quiet line below), amount and status right, an optional small
 * action last. The title is the row's one link and is stretched over the whole row, so the row is one pointer target
 * and one tab stop; the action button stays on top and keeps working.
 * As soon as one row of a list has an action, every row keeps a slot of at least the same width for it (CSS `:has`),
 * so amounts and status words stay in one column instead of jumping between rows with and without a button.
 */

export function ListRows({ label, bleed = true, className, children }: { label: string; bleed?: boolean; className?: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className={cn("group/rows flex min-w-0 flex-col border-t border-line", bleed && "-mx-(--page-inline)", className)} data-bleed={bleed ? "" : undefined}>
      {children}
    </ul>
  );
}

export type ListRowProps = {
  /** The object's name; becomes the row link when `href` is given. */
  title: ReactNode;
  href?: string;
  /** One quiet line below the title (customer, number, date). */
  sub?: ReactNode;
  /** Leading mark (StatusDot, small icon). */
  lead?: ReactNode;
  /** Right side, top line: the amount or a date. */
  value?: ReactNode;
  /** Right side, below the value: status word or due line. */
  status?: ReactNode;
  /** Small trailing action (Button size sm / LinkButton size sm). */
  action?: ReactNode;
  /**
   * Quiet word in the action slot that says where the row leads („Weiter ausfüllen →“) when the row link itself is the
   * action. Not a second control: it is not focusable, a click on it is a click on the row.
   */
  cue?: ReactNode;
  className?: string;
};

export function ListRow({ title, href, sub, lead, value, status, action, cue, className }: ListRowProps) {
  return (
    <li
      className={cn(
        "relative flex min-h-16 items-center gap-4 border-b border-line py-3 [[data-bleed]>&]:px-(--page-inline)",
        href && "transition-colors duration-100 hover:bg-surface-subtle has-[[data-row-link]:focus-visible]:bg-surface-subtle",
        "max-sm:flex-wrap max-sm:gap-y-2",
        className,
      )}
    >
      {lead && <span className="flex shrink-0 items-center self-start pt-1.5 sm:self-center sm:pt-0">{lead}</span>}
      {/* Phones: the text takes the whole first line; amount and status follow in a line of their own below it. */}
      <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", lead ? "max-sm:basis-[calc(100%-1.5rem)]" : "max-sm:basis-full")}>
        {href
          ? (
            <Link
              href={href}
              data-row-link=""
              className="min-w-0 rounded-sm font-sans text-2xl/6 font-medium wrap-anywhere text-ink outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {title}
            </Link>
          )
          : <span className="min-w-0 font-sans text-2xl/6 font-medium wrap-anywhere text-ink">{title}</span>}
        {sub && <span className="min-w-0 font-sans text-base text-ink-muted max-sm:break-words sm:truncate">{sub}</span>}
      </div>
      {(value || status) && (
        <div className={cn("flex shrink-0 flex-col items-end gap-1 text-right max-sm:w-full max-sm:flex-row-reverse max-sm:items-center max-sm:justify-between max-sm:gap-3", lead && "max-sm:pl-6")}>
          {value && <span className="font-sans text-xl font-medium whitespace-nowrap text-ink tabular-nums">{value}</span>}
          {status}
        </div>
      )}
      {action
        ? <div data-row-action="" className="relative z-1 flex shrink-0 items-center justify-end gap-2 max-sm:w-full sm:min-w-44">{action}</div>
        : cue
        ? <div data-row-action="" aria-hidden className="pointer-events-none flex shrink-0 items-center justify-end gap-1.5 font-sans text-base font-medium whitespace-nowrap text-link max-sm:hidden sm:min-w-44">{cue}</div>
        // Reserved, empty slot: only while another row of the same list shows an action (not on phones).
        : <div aria-hidden className="hidden shrink-0 sm:min-w-44 sm:group-has-[[data-row-action]]/rows:block" />}
    </li>
  );
}
