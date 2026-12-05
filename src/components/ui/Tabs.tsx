"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { UnderlineTabs } from "@/components/platform/underline-tabs";
import { cn } from "@/components/platform/lib/cn";

/*
 * Page tabs that are links: the pages of one area side by side (Belege: Rechnungen · Angebote · Gutschriften · …),
 * each with its own address, so back, deep links and new windows keep working. Platform `UnderlineTabs` look (48px
 * row on a hairline, the current page in ink with a 2px bar), rendered as a `nav` with `aria-current="page"` on the
 * current link. The row runs flush from page edge to page edge like a list; in narrow windows the tabs wrap.
 * For views inside one page (no address of their own) use `UnderlineTabs` with buttons instead.
 */
export type NavTabItem = {
  key: string;
  label: ReactNode;
  href: string;
  /** Tooltip, e.g. the full page name when the tab shows a short one. */
  title?: string;
  /** Quiet number after the label. */
  count?: ReactNode;
};

export function NavTabs({ label, items, current, bleed = true, className }: { label: string; items: readonly NavTabItem[]; current?: string; bleed?: boolean; className?: string }) {
  return (
    <UnderlineTabs
      aria-label={label}
      items={items.map((item) => ({ value: item.key, label: item.label, count: item.count }))}
      value={current ?? ""}
      size="lg"
      className={cn("gap-x-6", bleed && "-mx-(--page-inline) w-auto px-(--page-inline)", className)}
      renderItem={(tab, content) => {
        const item = items.find((candidate) => candidate.key === tab.value);
        if (!item) return null;
        return (
          <Link
            href={item.href}
            title={item.title}
            aria-current={tab.value === current ? "page" : undefined}
            className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            {content}
          </Link>
        );
      }}
    />
  );
}

/**
 * A key or key combination as a quiet hint („⌘K“, „Strg K“) beside a control or in a footer. Hidden from screen
 * readers when the control names the shortcut itself (`aria-keyshortcuts`).
 */
export function Kbd({ className, children, ...props }: { className?: string; children: ReactNode; "aria-hidden"?: boolean }) {
  return (
    <kbd
      className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-surface-muted px-1.5 font-sans text-sm/none font-medium whitespace-nowrap text-ink-muted", className)}
      {...props}
    >
      {children}
    </kbd>
  );
}
