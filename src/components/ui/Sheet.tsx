"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/platform/sheet";

/**
 * Side panel (Blatt) on the Platform `Sheet` (Radix dialog): a task that belongs to the page behind it — record a
 * payment, pick a customer, look something up — without leaving the page. Title and one sentence on top, the content
 * scrolls, actions stay at the bottom (cancel left, the one action right). Focus is trapped, Escape closes, focus
 * returns to the opener. Use `ConfirmDialog` for a yes/no question; a full form with its own address is a page.
 */
export function SidePanel({ open, onClose, title, description, footer, size = "default", closeLabel = "Schließen", className, children }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Bottom row: `Abbrechen` (secondary) left, the action (primary) right. */
  footer?: ReactNode;
  size?: "default" | "wide";
  closeLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) return;
    // Controlled panels have no Radix trigger, so Radix would return focus to <body>. Remember the control that had
    // focus last (for a menu item: its persistent menu button) and return there on close.
    const rememberFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      const focused = event.target;
      if (focused === document.body || focused.closest('[data-slot="sheet-content"], [data-slot="dialog-content"]')) return;
      const menu = focused.closest<HTMLElement>('[role="menu"]');
      const trigger = menu?.id
        ? Array.from(document.querySelectorAll<HTMLElement>('[aria-haspopup="menu"][aria-controls]'))
          .find((element) => element.getAttribute("aria-controls") === menu.id)
        : undefined;
      openerRef.current = trigger ?? focused;
    };
    document.addEventListener("focusin", rememberFocus);
    return () => document.removeEventListener("focusin", rememberFocus);
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="right"
        size={size}
        closeLabel={closeLabel}
        className={className}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = openerRef.current;
          const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>("#inhalt");
          target?.focus({ preventScroll: true });
        }}
      >
        <SheetHeader className="pr-16">
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription className="text-lg text-ink-muted">{description}</SheetDescription>}
        </SheetHeader>
        <SheetBody className="gap-5 px-7 pb-6">{children}</SheetBody>
        {footer && <SheetFooter className="gap-3">{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  );
}
