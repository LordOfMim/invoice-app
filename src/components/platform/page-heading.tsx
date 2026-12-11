import * as React from "react";

import { cn } from "./lib/cn";

/* Page title: the large title (28/34 semibold, display tracking) with a muted 15px subtitle. */
export interface PageHeadingProps
  extends React.HTMLAttributes<HTMLDivElement> {
  subtitle?: React.ReactNode;
}

export function PageHeading({
  subtitle,
  className,
  children,
  ...props
}: PageHeadingProps) {
  return (
    <div
      data-slot="page-heading"
      className={cn("flex w-full flex-col gap-2", className)}
      {...props}
    >
      <h1 className="font-sans text-display font-semibold tracking-display text-ink hyphens-auto [overflow-wrap:anywhere]">
        {children}
      </h1>
      {subtitle != null && (
        <p className="font-sans text-lg tracking-snug text-ink-muted">
          {subtitle}
        </p>
      )}
    </div>
  );
}
