import type { ReactNode } from "react";
import { cn } from "@/components/platform/lib/cn";
import { Button } from "./Button";

/*
 * Form compositions: `FormPage` (880px column of stacked groups), `FormSection` (20px semibold title, one quiet
 * sentence, field grid), the filter row and the segmented status filter. Helferlein saves every input immediately,
 * so there is no submit row unless a form really submits something.
 */

/**
 * Form group: section head over a field grid. Groups stack 40px apart inside `FormPage`. The grid follows the width
 * of the section itself (container query), so a form in the narrow half of the invoice split never squeezes three
 * date fields into one row. Children spanning the grid use `@md:col-span-2` / `@2xl:col-span-3`.
 */
export function FormSection({ title, description, columns = 2, id, actions, as: Heading = "h2", className, children }: { title: ReactNode; description?: ReactNode; columns?: 1 | 2 | 3; id?: string; actions?: ReactNode; as?: "h2" | "h3"; className?: string; children: ReactNode }) {
  return (
    <section className={cn("@container flex min-w-0 scroll-mt-24 flex-col gap-5", className)} aria-labelledby={id ? `${id}-title` : undefined} id={id}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Heading id={id ? `${id}-title` : undefined} tabIndex={id ? -1 : undefined} className={cn("font-sans font-semibold text-ink outline-none", Heading === "h3" ? "text-2xl tracking-snug" : "text-title tracking-title")}>{title}</Heading>
          {description && <p className="max-w-reading font-sans text-lg text-ink-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className={cn("grid min-w-0 content-start gap-x-5 gap-y-4", { "@md:grid-cols-2": columns === 2, "@md:grid-cols-2 @2xl:grid-cols-3": columns === 3 })}>{children}</div>
    </section>
  );
}

/** Full-page form frame (narrow 880px column): stacked groups, then an optional action row. */
export function FormPage({ children, actions, className }: { children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex w-full min-w-0 max-w-form flex-col gap-10", className)}>
      {children}
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  );
}

/**
 * Filter row for live client-side filters: no box around the row, controls with fixed widths, the result count on the
 * right. `reset` adds „Zurücksetzen“ after the controls. It keeps its place while nothing is filtered (invisible, so
 * out of the tab order and the accessibility tree): typing into the search never pushes the list below down.
 */
export function FilterBar({ label, aside, reset, className, children }: {
  label: string;
  aside?: ReactNode;
  reset?: { active: boolean; label: string; onReset: () => void };
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="search" aria-label={label} className={cn("no-print flex flex-wrap items-end gap-3", className)}>
      {children}
      {reset && <Button variant="quiet" onClick={reset.onReset} className={cn(!reset.active && "invisible")}>{reset.label}</Button>}
      {aside && <div className="ml-auto flex items-center gap-3 self-center font-sans text-base text-ink-muted" role="status">{aside}</div>}
    </div>
  );
}

/** Sensible width for a filter control; on phones regular controls take the row, small ones share it in pairs. */
export function FilterControl({ width = "md", className, children }: { width?: "sm" | "md" | "lg" | "grow"; className?: string; children: ReactNode }) {
  return <div className={cn("min-w-0", { "w-44 max-sm:min-w-32 max-sm:flex-1": width === "sm", "w-52 max-sm:w-full": width === "md", "w-72 max-sm:w-full": width === "lg", "min-w-60 flex-1 max-sm:basis-full": width === "grow" }, className)}>{children}</div>;
}

export type FilterChoice<K extends string> = { key: K; label: string; count?: number };

/**
 * Segmented filter (Apple segmented control): the choices on a muted track, the chosen one lifted onto white. One
 * click filters; counts show what each choice holds. Buttons with `aria-pressed` in a labelled group. Too narrow a
 * window scrolls the track sideways instead of wrapping it; on phones the right edge fades so the cut reads as „more“.
 */
export function FilterChips<K extends string>({ label, options, value, onChange, className }: { label: string; options: readonly FilterChoice<K>[]; value: K; onChange: (key: K) => void; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("no-print flex max-w-full min-w-0 overflow-x-auto [scrollbar-width:none] max-sm:mask-r-from-[calc(100%-1.5rem)]", className)}>
      <div className="flex shrink-0 gap-0.5 rounded-lg bg-surface-muted p-1">
        {options.map((option) => {
          const active = option.key === value;
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.key)}
              className={cn(
                "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 font-sans text-base font-medium whitespace-nowrap outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/50 touch:h-10",
                active ? "bg-surface text-ink shadow-low" : "text-ink-secondary hover:text-ink",
              )}
            >
              {option.label}
              {option.count !== undefined && <span className="font-normal text-ink-muted tabular-nums">{option.count}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
