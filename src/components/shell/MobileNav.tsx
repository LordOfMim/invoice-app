"use client";

import Link from "next/link";
import { useState } from "react";
import { Menu01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@/components/platform/icon";
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/platform/sheet";
import { cn } from "@/components/platform/lib/cn";
import { BackupHint } from "@/components/SessionNotices";
import { StorageStatus } from "@/components/StorageStatus";
import type { Language } from "@/lib/domain";
import { HelferleinLogoLink } from "./HelferleinLogo";
import type { NavGroup, NavItem } from "./nav";

/*
 * Below the `shell` breakpoint (960px) the sidebar folds into the header: a menu button at the left edge, then the
 * Helferlein mark. The button opens the same grouped navigation as a full list in a Platform `Sheet` from the left
 * (Radix Dialog: focus trap, Escape, focus returns to the button), with the save state and the backup reminder at its
 * foot like in the sidebar. The caller keys this component by the path, so every navigation closes the menu and it
 * never reopens by itself.
 */
export function MobileNav({ groups, badges = {}, group, item: page, language = "de", title, closeLabel, openLabel, currentLabel, menuLabel }: { groups: readonly NavGroup[]; badges?: Record<string, { count: number; label: string }>; group?: NavGroup; item?: NavItem; language?: Language; title: string; closeLabel: string; openLabel: string; currentLabel: string; menuLabel: string }) {
  const [open, setOpen] = useState(false);
  const place = page ? `${group?.label ? `${group.label}, ` : ""}${page.label}` : "";
  return (
    <div className="flex shrink-0 items-center gap-1 shell:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <button
            type="button"
            title={openLabel}
            className="-ml-2 inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink outline-none transition-colors duration-100 hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/50 touch:size-11"
          >
            <HugeiconsIcon icon={Menu01Icon} size={20} />
            <span className="sr-only">{menuLabel}: {openLabel}{place ? `, ${currentLabel}: ${place}` : ""}</span>
          </button>
        </SheetTrigger>
        <SheetContent side="left" closeLabel={closeLabel} aria-describedby={undefined} className="w-80 bg-surface-rail">
          <SheetHeader className="px-5 pt-5 pr-16 pb-3">
            <SheetTitle className="sr-only">{title}</SheetTitle>
            <HelferleinLogoLink className="self-start" />
          </SheetHeader>
          <SheetBody className="px-3 pt-2 pb-4">
            <nav aria-label={title} className="flex flex-col gap-6">
              {groups.map((entry) => (
                <div key={entry.key} className="flex flex-col gap-0.5">
                  {entry.label && <p id={`mobile-nav-group-${entry.key}`} className="px-3 pb-1.5 font-sans text-base font-medium text-ink-muted">{entry.label}</p>}
                  <ul aria-labelledby={entry.label ? `mobile-nav-group-${entry.key}` : undefined} className="flex flex-col gap-0.5">
                    {entry.items.map((item) => {
                      const current = page?.key === item.key;
                      const badge = badges[item.key];
                      return (
                        <li key={item.key}>
                          <Link
                            href={item.href}
                            aria-current={current ? "page" : undefined}
                            // A link to the current page does not change the path; close explicitly.
                            onClick={() => setOpen(false)}
                            className={cn(
                              "flex min-h-11 items-center gap-3 rounded-md px-3 py-2 font-sans text-xl outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                              current ? "bg-surface-selected font-medium text-ink" : "text-ink-body hover:bg-surface-muted hover:text-ink",
                            )}
                          >
                            <HugeiconsIcon icon={item.icon} size={18} className={cn("shrink-0", current ? "text-ink" : "text-ink-soft")} />
                            <span className="min-w-0 flex-1 hyphens-auto break-words">{item.label}</span>
                            {badge && badge.count > 0 && (
                              <span className="shrink-0 rounded-pill bg-fill px-1.5 py-0.5 font-sans text-sm/4 font-medium tabular-nums text-surface">
                                <span aria-hidden>{badge.count > 99 ? "99+" : badge.count}</span>
                                <span className="sr-only">, {badge.label}</span>
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </nav>
          </SheetBody>
          <div className="flex shrink-0 flex-col items-start gap-2 border-t border-line px-5 py-4">
            <BackupHint />
            <StorageStatus language={language} variant="line" />
          </div>
        </SheetContent>
      </Sheet>
      <HelferleinLogoLink mark className="max-sm:hidden" />
    </div>
  );
}
