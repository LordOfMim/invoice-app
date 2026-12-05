import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/components/platform/lib/cn";
import { Button } from "./Button";

/*
 * List table (Overwatch light: material stands flush, never in a card). The table is a band on the page: hairlines
 * above the head and below every row run from page edge to page edge (it bleeds into the page padding), the text of
 * the first and last column stays on the text edge. Rows are at least 64px with 15px cells; the first column names
 * the object, amounts sit right with tabular figures, row actions last. No zebra stripes.
 *
 * `rowHref` makes the whole row a pointer target: an extra, hidden link stretched over the row (mouse), while
 * keyboard and screen reader users reach the row through the named link in the first cell (PrimaryCell `href`) — so
 * there is one tab stop per row, not two. Other controls in the row stay on top and keep working.
 * `footer` adds a summary row (sums), keyed by column.
 * Below md every row becomes a block with visible column labels, still on hairlines. A column can leave the block
 * (`mobile: "hide"`, when the first cell already shows its content in a short line) or sit in the block's top right
 * corner (`mobile: "corner"`, the row's „…“ menu), so a phone shows a compact entry instead of a form-like stack.
 */
export type DataTableColumn<T> = {
  key: string;
  header: ReactNode;
  /** Right-aligned tabular figures (amounts, counts). */
  numeric?: boolean;
  width?: string;
  /** Hide the header text visually (row action columns). */
  hideHeader?: boolean;
  render: (row: T) => ReactNode;
  className?: string;
  /** Below md: `hide` drops the cell from the block, `corner` puts it in the block's top right corner (row menu). */
  mobile?: "hide" | "corner";
};

export type DataTableProps<T> = {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  caption: string;
  empty?: ReactNode;
  rowClassName?: (row: T) => string | undefined;
  /** Whole row clickable (pointer); the first cell must still hold a real link for the keyboard. */
  rowHref?: (row: T) => string | undefined;
  /** Summary row below the rows, one cell per column key (e.g. the sum under „Betrag“). */
  footer?: Partial<Record<string, ReactNode>>;
  /** `false` keeps the table inside its box (in a card or a narrow column) instead of bleeding to the page edges. */
  bleed?: boolean;
  className?: string;
};

// Controls in a clickable row sit above the row's pointer link; the pointer link itself (data-row-overlay) stays absolute.
const interactiveOnTop = "[&_:is(a:not([data-row-overlay]),button,input,select,textarea,label,summary)]:relative [&_:is(a:not([data-row-overlay]),button,input,select,textarea,label,summary)]:z-1";

export function DataTable<T>({ columns, rows, rowKey, caption, empty, rowClassName, rowHref, footer, bleed = true, className }: DataTableProps<T>) {
  // Edge cells carry the page padding when the table bleeds, so their text stays on the text edge.
  const edge = bleed
    ? "md:first:pl-(--page-inline) md:last:pr-(--page-inline)"
    : "md:first:pl-0 md:last:pr-0";
  const blockInset = bleed ? "max-md:px-(--page-inline)" : "max-md:px-0";
  const corner = bleed ? "max-md:absolute max-md:top-3 max-md:right-(--page-inline)" : "max-md:absolute max-md:top-3 max-md:right-0";
  const hasCorner = columns.some((column) => column.mobile === "corner");
  return (
    <div
      className={cn("relative min-w-0 md:overflow-x-auto", bleed ? "-mx-(--page-inline) w-[calc(100%+2*var(--page-inline))]" : "w-full", className)}
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <table role="table" className="w-full border-collapse text-left max-md:block">
        <caption className="sr-only">{caption}</caption>
        <thead role="rowgroup" className="max-md:sr-only">
          <tr role="row">
            {columns.map((column) => (
              <th
                key={column.key}
                role="columnheader"
                scope="col"
                style={column.width ? { width: column.width } : undefined}
                className={cn("h-11 border-b border-line px-4 font-sans text-base font-medium whitespace-nowrap text-ink-muted", edge, column.numeric && "text-right", column.className)}
              >
                {column.hideHeader ? <span className="sr-only">{column.header}</span> : column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-md:flex max-md:flex-col max-md:border-t max-md:border-line">
          {rows.length ? rows.map((row) => {
            const href = rowHref?.(row);
            return (
              <tr
                key={rowKey(row)}
                role="row"
                data-row-href={href ? "" : undefined}
                className={cn(
                  "max-md:relative max-md:flex max-md:flex-col max-md:gap-2 max-md:border-b max-md:border-line max-md:py-4",
                  blockInset,
                  href && "relative cursor-pointer transition-colors duration-100 hover:bg-surface-subtle has-[a:focus-visible]:bg-surface-subtle",
                  rowClassName?.(row),
                )}
              >
                {columns.map((column, index) => {
                  const label = index > 0 && !column.hideHeader && !column.mobile && typeof column.header === "string" && column.header ? column.header : undefined;
                  return (
                    <td
                      key={column.key}
                      role="cell"
                      data-mobile={column.mobile}
                      className={cn(
                        "h-16 border-b border-line px-4 py-3 align-middle font-sans text-lg text-ink-body",
                        edge,
                        column.numeric && "md:text-right tabular-nums",
                        "max-md:h-auto max-md:min-w-0 max-md:border-0 max-md:p-0 max-md:whitespace-normal",
                        label && "max-md:flex max-md:flex-wrap max-md:items-baseline max-md:justify-between max-md:gap-x-4 max-md:gap-y-1",
                        !label && index > 0 && "max-md:flex max-md:flex-wrap max-md:justify-end max-md:gap-2",
                        href && interactiveOnTop,
                        index === 0 && hasCorner && "max-md:pr-14",
                        column.mobile === "hide" && "max-md:hidden",
                        column.mobile === "corner" && corner,
                        column.className,
                      )}
                    >
                      {index === 0 && href && (
                        // Pointer target over the whole row; hidden from the keyboard and the accessibility tree.
                        <Link href={href} tabIndex={-1} aria-hidden="true" data-row-overlay="" className="absolute inset-0 z-0" />
                      )}
                      {label ? (
                        <>
                          <span aria-hidden className="shrink-0 font-sans text-base text-ink-muted md:hidden">{label}</span>
                          <span className="min-w-0 max-md:ml-auto max-md:max-w-full max-md:text-right max-md:break-words">{column.render(row)}</span>
                        </>
                      ) : column.render(row)}
                    </td>
                  );
                })}
              </tr>
            );
          }) : (
            <tr role="row" className={cn("max-md:block max-md:border-b max-md:border-line", blockInset)}>
              <td role="cell" colSpan={Math.max(columns.length, 1)} className={cn("border-b border-line px-4 py-8 font-sans text-lg text-ink-muted max-md:block max-md:border-0 max-md:px-0", edge)}>{empty ?? "Keine Einträge."}</td>
            </tr>
          )}
        </tbody>
        {footer && rows.length > 0 && (
          <tfoot role="rowgroup" className="max-md:block">
            <tr role="row" className={cn("max-md:flex max-md:flex-col max-md:gap-1 max-md:py-4", blockInset)}>
              {columns.map((column, index) => {
                const content = footer[column.key];
                const label = index > 0 && typeof column.header === "string" ? column.header : undefined;
                return (
                  <td
                    key={column.key}
                    role="cell"
                    className={cn(
                      "h-14 px-4 py-3 align-middle font-sans text-lg font-medium text-ink",
                      edge,
                      column.numeric && "md:text-right tabular-nums",
                      "max-md:h-auto max-md:p-0",
                      content == null && "max-md:hidden",
                      label && content != null && "max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4",
                    )}
                  >
                    {label && content != null && <span aria-hidden className="font-sans text-base font-normal text-ink-muted md:hidden">{label}</span>}
                    {content}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/**
 * First cell of a row: the object's name (17px medium, the link of the row) with a quiet line below and optional
 * badges next to the name.
 */
export function PrimaryCell({ title, href, sub, aside }: { title: ReactNode; href?: string; sub?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {href
          ? <Link href={href} data-primary-link="" className="min-w-0 rounded-sm font-sans text-2xl/6 font-medium wrap-anywhere text-ink outline-none underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">{title}</Link>
          : <span className="min-w-0 font-sans text-2xl/6 font-medium wrap-anywhere text-ink">{title}</span>}
        {aside}
      </div>
      {/* line-clamp, not truncate: nowrap text would force its full width onto an auto-sized table column. */}
      {sub && <div className="mt-0.5 font-sans text-base wrap-anywhere text-ink-muted md:line-clamp-1">{sub}</div>}
    </div>
  );
}

/** Pager: page left, previous/next as secondary buttons right. One page needs no pager. */
export function Pagination({ total, page, pageSize, unit, onPageChange, labels }: { total: number; page: number; pageSize: number; unit: string; onPageChange: (page: number) => void; labels: { nav: string; page: (page: number, pages: number) => string; previous: string; next: string } }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav aria-label={labels.nav} className="no-print flex flex-wrap items-center justify-between gap-3">
      <span className="font-sans text-base text-ink-muted tabular-nums" title={`${total} ${unit}`}>{labels.page(page, pages)}</span>
      <span className="flex gap-2">
        <Button size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>{labels.previous}</Button>
        <Button size="sm" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>{labels.next}</Button>
      </span>
    </nav>
  );
}
