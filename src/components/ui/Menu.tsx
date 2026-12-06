"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Slottable } from "@radix-ui/react-slot";
import { MoreHorizontalIcon } from "@hugeicons/core-free-icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/platform/dropdown-menu";
import { HugeiconsIcon } from "@/components/platform/icon";
import { cn } from "@/components/platform/lib/cn";
import { buttonClasses, iconButtonClasses } from "./Button";

export type MenuItem =
  | { kind?: "action"; label: ReactNode; onSelect: () => void; tone?: "default" | "danger" }
  | { kind: "link"; label: ReactNode; href: string }
  | { kind: "separator" }
  | { kind: "label"; label: ReactNode };

/** Menu rows at the readability size: at least 40px (recipe rows are 32px), 15px. */
const rowSize = "h-auto min-h-10 px-2.5 py-2 text-lg";

/**
 * humaify-overwatch `OverflowMenu` on the Platform `DropdownMenu` (Radix): secondary actions behind an icon-only „…“
 * trigger (named by its label) or a labelled secondary button. Radix provides roles, roving focus, arrow keys,
 * typeahead, Escape and focus return. Below md, in table blocks, the „…“ trigger also reads „Aktionen“ (not in the
 * block's corner, where it stays an icon).
 */
/**
 * An entry that put the focus somewhere else on purpose – the field it jumps to („Zahlung erfassen“), a dialog it
 * opened – keeps it there. Only a menu closed without such a move (Escape, an entry that just runs) gives the focus
 * back to its button, Radix's default. The menu returns the focus after its closing animation, so the entry's own
 * focus has already landed by then.
 */
function keepMovedFocus(event: Event) {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) event.preventDefault();
}

export function OverflowMenu({ items, label, trigger, align = "end", className }: { items: readonly (MenuItem | false | null | undefined)[]; label: string; trigger?: ReactNode; align?: "start" | "end"; className?: string }) {
  const entries = items.filter(Boolean) as MenuItem[];
  if (!entries.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ? (
          <button type="button" data-slot="button" aria-label={label} className={buttonClasses({ variant: "secondary", className })}>{trigger}</button>
        ) : (
          <button
            type="button"
            data-slot="icon-button"
            aria-label={label}
            title={label}
            className={iconButtonClasses({ variant: "outline", className: cn("max-md:[[role=cell]:not([data-mobile=corner])_&]:w-auto max-md:[[role=cell]:not([data-mobile=corner])_&]:gap-1.5 max-md:[[role=cell]:not([data-mobile=corner])_&]:px-3 max-md:[[role=cell]:not([data-mobile=corner])_&]:font-sans max-md:[[role=cell]:not([data-mobile=corner])_&]:text-base max-md:[[role=cell]:not([data-mobile=corner])_&]:font-medium max-md:[[role=cell]:not([data-mobile=corner])_&]:text-ink-secondary", className) })}
          >
            <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
            <span className="hidden max-md:[[role=cell]:not([data-mobile=corner])_&]:inline">Aktionen</span>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} aria-label={label} collisionPadding={8} onCloseAutoFocus={keepMovedFocus} className="max-w-[calc(100vw-1rem)]">
        {entries.map((item, index) => {
          if (item.kind === "separator") return <DropdownMenuSeparator key={index} />;
          if (item.kind === "label") return <DropdownMenuLabel key={index} className="font-sans text-sm font-medium text-ink-muted">{item.label}</DropdownMenuLabel>;
          if (item.kind === "link") {
            // The Platform item renders an icon lane next to its children, so the link is the slot target.
            return <DropdownMenuItem key={index} asChild className={rowSize}><Slottable><Link href={item.href}>{item.label}</Link></Slottable></DropdownMenuItem>;
          }
          return <DropdownMenuItem key={index} variant={item.tone ?? "default"} className={rowSize} onSelect={item.onSelect}>{item.label}</DropdownMenuItem>;
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
