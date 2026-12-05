import Link from "next/link";
import { Children, type HTMLAttributes, type ReactNode } from "react";
import { Alert02Icon, InboxIcon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/platform/alert";
import { ArrowLink } from "@/components/platform/arrow-link";
import { HugeiconsIcon, type IconSvgElement } from "@/components/platform/icon";
import { IdentityHeader } from "@/components/platform/identity-header";
import { PageHeading } from "@/components/platform/page-heading";
import { cn } from "@/components/platform/lib/cn";

/*
 * Page compositions in the light Overwatch manner (docs/design-reference.md): the page is one calm white surface,
 * material (lists, figures) stands flush on hairlines, cards are the exception for grouped forms. Text sits on one
 * text edge; the large title opens the page.
 */

const pageWidth = {
  /** Lists, overviews, settings: columns up to 1200px. */
  work: "max-w-work",
  /** Forms and reading text: 880px. */
  narrow: "max-w-form",
  /** Workspaces (editor with preview): the whole window. */
  full: "",
} as const;

/**
 * Vertical rhythm for a page: header, then sections 40px apart. `width` caps the content column; it stays on the
 * text edge (left), so the header path and the title line up.
 */
export function Page({ width, className, ...props }: HTMLAttributes<HTMLDivElement> & { width?: "default" | "work" | "narrow" | "full" }) {
  // Editor-type pages (`invoice-editor`, the document and preview workspaces) keep the whole window until they set
  // `width="full"` themselves.
  const resolved = width === "narrow" || width === "full" || width === "work" ? width : className?.includes("invoice-editor") ? "full" : "work";
  return <div className={cn("flex w-full min-w-0 flex-col gap-10", pageWidth[resolved], className)} {...props} />;
}

/**
 * Card (16px radius, medium shadow as its edge, no border): groups the fields of one form part or one aggregate.
 * Never nested and never around a list — lists and tables stand flush on the page.
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("overflow-clip rounded-card bg-surface shadow-medium", className)} {...props} />;
}

/** Zone inside a card; zones are separated by full-bleed hairlines, never nested boxes. */
export function CardZone({ padding = "md", className, ...props }: HTMLAttributes<HTMLDivElement> & { padding?: "sm" | "md" }) {
  return <div className={cn("border-t border-line first:border-t-0", padding === "sm" ? "px-5 py-3.5" : "p-5 sm:p-6", className)} {...props} />;
}

export function initialsOf(name: string) {
  return name.trim().split(/[\s-]+/).filter((part) => /\p{L}/u.test(part[0] ?? "")).slice(0, 2).map((part) => part[0]).join("").toLocaleUpperCase("de-DE");
}

/** Facts in one line, set apart by space instead of a separator dot; they wrap as whole items. */
export function Facts({ items, className }: { items: readonly ReactNode[]; className?: string }) {
  return (
    <span className={cn("flex flex-wrap items-baseline gap-x-5 gap-y-1", className)}>
      {Children.toArray(items).map((item, index) => <span key={index} className="min-w-0 [overflow-wrap:anywhere]">{item}</span>)}
    </span>
  );
}

/**
 * Page-head action row. On phones it takes the full width below the title and its buttons share the row; order and
 * variants stay as given, so the one primary action remains the filled one.
 */
function HeaderActions({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("no-print flex flex-wrap items-center gap-2.5 max-sm:w-full max-sm:[&>[data-slot=button]]:grow", className)}>{children}</div>;
}

export type PageHeaderProps = {
  title: ReactNode;
  /** `tool` for lists and work pages (large title), `entity` for one object (mark + name + status). */
  variant?: "tool" | "entity";
  initials?: string;
  status?: ReactNode;
  description?: ReactNode;
  meta?: readonly ReactNode[];
  actions?: ReactNode;
  /**
   * `entity` only, for workspaces where height counts (the invoice editor in a 1024×700 window): the actions move
   * below the identity when the header itself is narrower than 56rem (container query, not the window), so the title
   * keeps one line instead of wrapping beside the buttons. Other entity pages keep the viewport rule.
   */
  compact?: boolean;
  className?: string;
};

/**
 * Every page answers: what is this (large title, 28px), what is it for (one sentence), what can I do (actions right,
 * at most one filled). The header bar above names the place; the title here names the content.
 */
export function PageHeader({ title, variant = "tool", initials, status, description, meta, actions, compact = false, className }: PageHeaderProps) {
  const metaRow = meta && meta.length > 0 ? <Facts items={meta} /> : null;
  if (variant === "entity") {
    return (
      <header className={cn("min-w-0", compact && "@container", className)}>
        <div className={cn("flex flex-col", compact ? "gap-3 @4xl:flex-row @4xl:items-center @4xl:gap-4" : "gap-4 md:flex-row md:items-center")}>
          <IdentityHeader
            name={title}
            initials={initials}
            status={status}
            description={description}
            className={cn("min-w-0 max-sm:items-start [&_.truncate]:whitespace-normal [&_.truncate]:wrap-anywhere", compact ? "@4xl:flex-1" : "md:flex-1")}
          />
          {actions && <HeaderActions className={compact ? "sm:pl-16 @4xl:ml-auto @4xl:shrink-0 @4xl:flex-nowrap @4xl:pl-0" : "md:ml-auto md:shrink-0 md:flex-nowrap"}>{actions}</HeaderActions>}
        </div>
        {metaRow && <div className="mt-3 font-sans text-base text-ink-muted sm:pl-16">{metaRow}</div>}
      </header>
    );
  }
  return (
    <header className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 max-w-reading flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <PageHeading className="w-auto min-w-0 wrap-break-word">{title}</PageHeading>
            {status}
          </div>
          {description && <p className="font-sans text-xl text-ink-muted">{description}</p>}
          {metaRow && <div className="font-sans text-base text-ink-muted">{metaRow}</div>}
        </div>
        {actions && <HeaderActions>{actions}</HeaderActions>}
      </div>
    </header>
  );
}

export type SectionHeaderProps = {
  title: ReactNode;
  summary?: ReactNode;
  link?: { href: string; label: ReactNode };
  actions?: ReactNode;
  as?: "h2" | "h3";
  id?: string;
  className?: string;
};

/** Section head: 20px semibold title, one quiet sentence, a trailing „Alle … →“ link or small actions. */
export function SectionHeader({ title, summary, link, actions, as: Heading = "h2", id, className }: SectionHeaderProps) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-4 gap-y-2", className)}>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading id={id} tabIndex={id ? -1 : undefined} className={cn("font-sans font-semibold text-ink outline-none", Heading === "h3" ? "text-2xl" : "text-title tracking-title")}>{title}</Heading>
        {summary !== undefined && summary !== null && <div className="max-w-reading font-sans text-lg text-ink-muted">{summary}</div>}
      </div>
      {(actions || link) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {actions}
          {link && <ArrowLink asChild className="text-lg"><Link href={link.href}>{link.label}</Link></ArrowLink>}
        </div>
      )}
    </div>
  );
}

export type SectionProps = Omit<HTMLAttributes<HTMLElement>, "title"> & Omit<SectionHeaderProps, "className" | "title" | "id"> & { title?: ReactNode; headingId?: string };

/** A titled block living directly on the page surface. */
export function Section({ title, summary, link, actions, as, headingId, className, children, ...props }: SectionProps) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-4", className)} aria-labelledby={title ? headingId : undefined} {...props}>
      {title && <SectionHeader title={title} summary={summary} link={link} actions={actions} as={as} id={headingId} />}
      {children}
    </section>
  );
}

/** Navigation only: an arrow link („Alle Rechnungen →“) or a quiet link for entity names. */
export function TextLink({ href, arrow = false, className, children }: { href: string; arrow?: boolean; className?: string; children: ReactNode }) {
  if (arrow) return <ArrowLink asChild className={cn("text-lg", className)}><Link href={href}>{children}</Link></ArrowLink>;
  return <Link href={href} className={cn("rounded-sm font-medium text-link outline-none underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50", className)}>{children}</Link>;
}

export type KeyValueItem = { label: ReactNode; value: ReactNode; hint?: ReactNode; emphasis?: boolean };

/**
 * `leader`: master data as rows on hairlines (label lane left, value right), flush on the page.
 * `pulse`: compact label/value rows, e.g. totals.
 */
export function KeyValueList({ items, variant = "pulse", className }: { items: readonly KeyValueItem[]; variant?: "pulse" | "leader"; className?: string }) {
  if (variant === "leader") {
    return (
      // Label lane beside the value only when the list itself is wide enough (container query), so a list in a half
      // column stacks label over value instead of squeezing the value.
      <dl className={cn("@container flex min-w-0 flex-col border-t border-line", className)}>
        {items.map((item, index) => (
          <div key={index} className="flex flex-col gap-1 border-b border-line py-3.5 @md:flex-row @md:items-baseline @md:gap-6">
            <dt className="shrink-0 font-sans text-base font-medium text-ink-muted @md:w-52">{item.label}</dt>
            <dd className="min-w-0 break-words font-sans text-lg text-ink">
              {item.value}
              {item.hint && <div className="mt-0.5 font-sans text-base font-normal text-ink-muted">{item.hint}</div>}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <dl className={cn("min-w-0", className)}>
      {items.map((item, index) => (
        <div key={index} className={cn("flex min-h-8 items-baseline justify-between gap-4", item.emphasis && "mt-1 border-t border-line pt-2")}>
          <dt className="min-w-0 font-sans text-base text-ink-muted">{item.label}</dt>
          <dd className={cn("shrink-0 whitespace-nowrap text-right font-sans text-ink tabular-nums", item.emphasis ? "text-2xl font-semibold" : "text-lg font-medium")}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type KeyFigure = { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: "neutral" | "ok" | "attention" | "error"; href?: string };
const figureValueTone = { neutral: "text-ink", ok: "text-success-ink", attention: "text-warn-ink", error: "text-danger-ink" } as const;

/**
 * Key figures as a flush band: hairlines above and below run from page edge to page edge (like the lists), the figures
 * stand side by side on the text edge and wrap into more rows in narrow windows. Label above, the figure large (28px
 * semibold, tabular), a quiet hint below. A tone colours the figure in the dark step of its hue; a figure with `href`
 * opens its list. Two to five figures; never tiles.
 */
export function KeyFigures({ items, className }: { items: readonly KeyFigure[]; className?: string }) {
  return (
    <div className={cn("-mx-(--page-inline) border-y border-line px-(--page-inline) py-5", className)}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11.5rem),1fr))] gap-x-8 gap-y-6">
        {items.map((item, index) => {
          const body = (
            <>
              <span className="font-sans text-base font-medium text-ink-muted">{item.label}</span>
              <span className={cn("font-sans text-display font-semibold tracking-display whitespace-nowrap tabular-nums", figureValueTone[item.tone ?? "neutral"])}>{item.value}</span>
              {item.hint && <span className="font-sans text-base text-ink-muted">{item.hint}</span>}
            </>
          );
          return item.href
            ? <Link key={index} href={item.href} className="-mx-3 -my-2 flex min-w-0 flex-col gap-1 rounded-lg px-3 py-2 outline-none transition-colors duration-100 hover:bg-surface-subtle focus-visible:ring-2 focus-visible:ring-ring/50">{body}</Link>
            : <div key={index} className="flex min-w-0 flex-col gap-1">{body}</div>;
        })}
      </div>
    </div>
  );
}

export type StatusNoteTone = "ok" | "attention" | "error" | "info";

const noteTone: Record<StatusNoteTone, string> = {
  ok: "border-success-line bg-success-tint text-success-ink",
  attention: "border-warn-line bg-warn-tint text-warn-ink",
  error: "border-danger-line bg-danger-tint text-danger-ink",
  info: "border-line bg-surface-subtle text-ink-body",
};

/**
 * Message in a flow: tinted plate with its own hairline (no shadow), optional medium title, prose, then at most a
 * small action row. Appears without fading (content is never faded in). Errors interrupt (role=alert).
 */
export function StatusNote({ tone = "info", title, action, className, children, ...props }: Omit<HTMLAttributes<HTMLDivElement>, "title"> & { tone?: StatusNoteTone; title?: ReactNode; action?: ReactNode }) {
  const variant = tone === "error" ? "danger" : tone === "ok" ? "success" : "info";
  return (
    <Alert variant={variant} className={cn("min-w-0 flex-col gap-1 rounded-lg px-4 py-3.5 text-lg", noteTone[tone], className)} {...props}>
      {title && <p className="font-medium">{title}</p>}
      {children && <div className="[&_li]:mt-0.5 [&_ul]:list-disc [&_ul]:pl-4">{children}</div>}
      {action && <div className="mt-2 flex flex-wrap items-center gap-2">{action}</div>}
    </Alert>
  );
}

/**
 * „Nothing here“: a recessed plate (subtle surface, no shadow) with a quiet glyph, one title sentence, an optional
 * explanation and at most one next action.
 */
export function EmptyState({ title, description, action, icon = InboxIcon, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; icon?: IconSvgElement; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-3 rounded-card bg-surface-subtle px-6 py-12 text-center", className)}>
      <span aria-hidden className="flex size-11 items-center justify-center rounded-full bg-surface text-ink-soft shadow-low">
        <HugeiconsIcon icon={icon} size={20} />
      </span>
      <div className="flex max-w-reading flex-col gap-1">
        <p className="font-sans text-2xl font-medium text-ink">{title}</p>
        {description && <p className="font-sans text-lg text-ink-muted">{description}</p>}
      </div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/**
 * Data on its way: static placeholder rows in the shape of the list that follows (no shimmer, no spinner loop), with
 * the label for assistive technology.
 */
export function LoadingState({ label = "Wird geladen …", rows = 4, className }: { label?: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn("flex flex-col border-t border-line", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden className="flex h-16 items-center justify-between gap-6 border-b border-line">
          <span className="flex flex-col gap-2">
            <span className="block h-3.5 w-56 max-w-[50vw] rounded-micro bg-surface-muted" />
            <span className="block h-3 w-36 max-w-[35vw] rounded-micro bg-surface-subtle" />
          </span>
          <span className="block h-3.5 w-20 rounded-micro bg-surface-muted" />
        </div>
      ))}
    </div>
  );
}

/**
 * Something could not be shown or done: what happened, what it means, and the one way out (retry, open recovery).
 * Data is never lost silently, so the text says where the original is.
 */
export function ErrorState({ title, description, action, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div role="alert" className={cn("flex items-start gap-3.5 rounded-card border border-danger-line bg-danger-tint px-5 py-4", className)}>
      <HugeiconsIcon icon={Alert02Icon} size={20} className="mt-0.5 shrink-0 text-danger-ink" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-sans text-xl font-medium text-danger-ink">{title}</p>
        {description && <div className="font-sans text-lg text-ink-body">{description}</div>}
        {action && <div className="mt-2 flex flex-wrap items-center gap-2">{action}</div>}
      </div>
    </div>
  );
}

/** Quiet timestamp row under an object form. */
export function RecordStamp({ children }: { children: ReactNode }) {
  return <p className="font-sans text-base text-ink-muted">{children}</p>;
}
