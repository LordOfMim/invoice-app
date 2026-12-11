import type { HTMLAttributes } from "react";
import { Badge } from "@/components/platform/badge";
import { cn } from "@/components/platform/lib/cn";

/*
 * Status vocabulary (Overwatch light „Farbsprache“): a status is always a word. The colour only repeats it —
 * green done/paid, amber waiting or due soon, red overdue or failed, blue planned or running by itself, grey draft
 * or inactive. Text sits in the dark step of its hue (`*-ink`) on the lightest one (`*-tint`), so it reads at AA.
 *
 * - `StatusPill` (default `appearance="tint"`): the word on a tinted pill, 26px high, 14px medium — lists and heads.
 * - `appearance="dot"`: dot plus word without a plate, for dense rows and running text.
 * - `DashedBadge`: provisional or mode states (Standard), `KindBadge`: fixed kinds (Abschlag, Storno).
 */
export type Tone = "success" | "attention" | "error" | "info" | "muted";

const tintClasses: Record<Tone, string> = {
  success: "bg-success-tint text-success-ink",
  attention: "bg-warn-tint text-warn-ink",
  error: "bg-danger-tint text-danger-ink",
  info: "bg-info-tint text-info-ink",
  muted: "bg-neutral-tint text-ink-secondary",
};

const dotClasses: Record<Tone, string> = {
  success: "bg-success",
  attention: "bg-warn",
  error: "bg-danger",
  info: "bg-info",
  muted: "border-[1.5px] border-line-dot bg-transparent",
};

const dotTextClasses: Record<Tone, string> = {
  success: "text-success-ink",
  attention: "text-warn-ink",
  error: "text-danger-ink",
  info: "text-info-ink",
  muted: "text-ink-secondary",
};

export function StatusPill({ tone, appearance = "tint", className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { tone: Tone; appearance?: "tint" | "dot" }) {
  if (appearance === "dot") {
    return (
      <span data-slot="status-pill" data-tone={tone} className={cn("inline-flex items-center gap-2 font-sans text-base font-medium whitespace-nowrap", dotTextClasses[tone], className)} {...props}>
        <span aria-hidden className={cn("size-2 shrink-0 rounded-pill", dotClasses[tone])} />
        {children}
      </span>
    );
  }
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn("inline-flex h-6.5 items-center rounded-pill px-2.5 font-sans text-base font-medium whitespace-nowrap", tintClasses[tone], className)}
      {...props}
    >
      {children}
    </span>
  );
}

/** Coloured dot alone, next to a word that names the state (list leads, legends). */
export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-pill", dotClasses[tone], className)} />;
}

/** Dashed stage badge for provisional or mode states, e.g. Standard. */
export function DashedBadge({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <Badge variant="stage" className={cn("h-6 px-2 text-sm whitespace-nowrap", className)} {...props} />;
}

/** Quiet role badge (Platform `Badge` role) for fixed kinds, e.g. Storno, Gutschrift. */
export function KindBadge({ className, children, title, ...props }: HTMLAttributes<HTMLSpanElement>) {
  // Long categories end in „…“ instead of widening a table column; the full text stays available as tooltip.
  return (
    <Badge variant="role" title={title ?? (typeof children === "string" ? children : undefined)} className={cn("h-6 max-w-48 px-2 text-sm whitespace-nowrap", className)} {...props}>
      <span className="min-w-0 truncate">{children}</span>
    </Badge>
  );
}
