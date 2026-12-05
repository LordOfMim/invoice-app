"use client";

import { useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import {
  ArrowRight01Icon,
  Certificate01Icon,
  FileAddIcon,
  Invoice03Icon,
  NoteEditIcon,
  ReceiptDollarIcon,
  RepeatIcon,
  Search01Icon,
  UserAdd01Icon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import { Dialog, DialogContent, DialogTitle } from "@/components/platform/dialog";
import { HugeiconsIcon, type IconSvgElement } from "@/components/platform/icon";
import { cn } from "@/components/platform/lib/cn";
import { StatusPill } from "@/components/ui/Status";
import { Kbd } from "@/components/ui/Tabs";
import { todayLocalISO } from "@/lib/date";
import type { Language } from "@/lib/domain";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { getCurrentData } from "@/lib/storage/store";
import { buildSearchIndex, firstEntry, searchPalette, type PaletteAction, type SearchEntry } from "./search";

/*
 * Quick access (docs/design-reference.md, „Rahmen“ → Suche): ⌘K on the Mac, Strg+K elsewhere, or „Suchen“ in the
 * header. One field finds documents by number, customer or project, customers by name, every page of the navigation
 * (also by everyday words: „Steuer“, „Backup“, „IBAN“) and the three create actions. Without a query it offers the
 * actions, the last edited documents and the pages.
 *
 * ARIA combobox with a listbox popup: the focus stays in the field; ↑/↓ move the active option, Enter opens it, Esc
 * closes. A dialog over the page (Platform `Dialog`: focus trap, veil) placed in the upper third so the results grow
 * downwards. Focus goes back to the control that opened it — or to the page content after a navigation.
 */

const subscribeNothing = () => () => {};
function isMacPlatform(): boolean {
  if (typeof window === "undefined") return false;
  const api = (window as { electronAPI?: { platform?: string } }).electronAPI;
  return api?.platform ? api.platform === "darwin" : /mac/i.test(navigator.userAgent);
}

/** True on the Mac (⌘ instead of Strg); false while rendering on the server and during hydration. */
export function useIsMac(): boolean {
  return useSyncExternalStore(subscribeNothing, isMacPlatform, () => false);
}

/** The palette's own key: ⌘K on the Mac, Strg+K elsewhere; no other modifier. */
export function isPaletteShortcut(event: globalThis.KeyboardEvent, mac: boolean): boolean {
  if (event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

const iconByKind: Record<string, IconSvgElement> = {
  invoice: Invoice03Icon,
  quote: NoteEditIcon,
  credit: ReceiptDollarIcon,
  recurring: RepeatIcon,
  declaration: Certificate01Icon,
  customer: UserIcon,
  page: ArrowRight01Icon,
};

function entryIcon(entry: SearchEntry): IconSvgElement {
  if (entry.action === "new-customer") return UserAdd01Icon;
  if (entry.action) return FileAddIcon;
  return iconByKind[entry.id.slice(0, entry.id.indexOf(":"))] ?? ArrowRight01Icon;
}

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: Language;
  /** Go to a page of the app (client navigation). */
  onNavigate: (href: string) => void;
  /** Create a document or customer and open it. */
  onAction: (action: PaletteAction) => void;
  /** Where the focus goes back to when the palette closes without leaving the page. */
  returnFocus: () => HTMLElement | null;
};

export function CommandPalette(props: CommandPaletteProps) {
  const { open, onOpenChange, language, returnFocus } = props;
  const de = language === "de";
  // Set when an option was chosen: the focus then goes to the new page's content instead of back to the opener.
  const leftRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={de ? "Schließen" : "Close"}
        aria-describedby={undefined}
        data-command-palette=""
        // Upper third, so the results grow downwards; the close button centred on the 60px field row.
        className="top-[max(1rem,12dvh)] max-h-[calc(100dvh-max(1rem,12dvh)-1rem)] w-160 -translate-y-0 overflow-hidden [&>button:last-child]:top-2.5"
        onOpenAutoFocus={() => { leftRef.current = false; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = returnFocus();
          const target = !leftRef.current && opener?.isConnected ? opener : document.getElementById("inhalt");
          target?.focus({ preventScroll: true });
        }}
      >
        <DialogTitle className="sr-only">{de ? "Suchen und öffnen" : "Search and open"}</DialogTitle>
        {/* Radix mounts the content per opening: every opening starts with an empty field on the first option. */}
        <PaletteBody {...props} onLeave={() => { leftRef.current = true; }} />
      </DialogContent>
    </Dialog>
  );
}

function PaletteBody({ language, onOpenChange, onNavigate, onAction, onLeave }: CommandPaletteProps & { onLeave: () => void }) {
  const de = language === "de";
  const locale = de ? "de-DE" : "en-US";
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const listId = useId();
  const optionId = (entry: SearchEntry) => `${listId}-${entry.id}`;

  // The data as it stands when the palette opens; it is read, never written.
  const index = useMemo(() => {
    const data = getCurrentData();
    return buildSearchIndex(data, { language, locale, today: todayLocalISO(), directory: createInvoiceDirectory() });
  }, [language, locale]);
  const groups = useMemo(() => searchPalette(index, query, language), [index, query, language]);
  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const active = flat.find((entry) => entry.id === activeId) ?? firstEntry(groups);

  const choose = (entry: SearchEntry | undefined) => {
    if (!entry) return;
    onLeave();
    onOpenChange(false);
    if (entry.action) onAction(entry.action);
    else if (entry.href) onNavigate(entry.href);
  };

  const move = (step: number) => {
    if (flat.length === 0) return;
    const position = active ? flat.indexOf(active) : -1;
    const next = flat[(position + step + flat.length) % flat.length];
    setActiveId(next.id);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
    else if (event.key === "Enter") { event.preventDefault(); choose(active); }
  };

  const count = flat.length;
  const announcement = query.trim()
    ? count === 0
      ? (de ? "Keine Treffer" : "No results")
      : de ? `${count} Treffer` : `${count} ${count === 1 ? "result" : "results"}`
    : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-15 shrink-0 items-center gap-3 border-b border-line pr-16 pl-5">
        <HugeiconsIcon icon={Search01Icon} size={18} className="shrink-0 text-ink-soft" />
        <input
          role="combobox"
          aria-expanded={count > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(active) : undefined}
          aria-label={de ? "Suchen: Belege, Kunden, Seiten und Aktionen" : "Search documents, customers, pages and actions"}
          placeholder={de ? "Rechnungsnummer, Kunde, Projekt oder Seite" : "Invoice number, customer, project or page"}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActiveId(null); }}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent font-sans text-xl text-ink outline-none placeholder:text-ink-faint"
        />
      </div>
      <p aria-live="polite" className="sr-only">{announcement}</p>
      <div id={listId} role="listbox" aria-label={de ? "Ergebnisse" : "Results"} className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">
        {groups.map((group) => (
          <div key={group.key} role="group" aria-labelledby={`${listId}-${group.key}`} className="pb-1">
            <div id={`${listId}-${group.key}`} role="presentation" className="px-5 pt-2.5 pb-1 font-sans text-sm font-medium text-ink-muted">{group.label}</div>
            {group.entries.map((entry) => {
              const selected = entry.id === active?.id;
              return (
                <div
                  key={entry.id}
                  id={optionId(entry)}
                  role="option"
                  aria-selected={selected}
                  // The focus stays in the field; a click only chooses.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => { if (!selected) setActiveId(entry.id); }}
                  onClick={() => choose(entry)}
                  className={cn(
                    "mx-2 flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3 py-1.5",
                    selected ? "bg-surface-selected" : "",
                  )}
                >
                  <HugeiconsIcon icon={entryIcon(entry)} size={16} className={cn("shrink-0", selected ? "text-ink" : "text-ink-soft")} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-sans text-lg font-medium text-ink">{entry.title}</span>
                    {entry.sub && <span className="truncate font-sans text-base text-ink-muted">{entry.sub}</span>}
                  </span>
                  {entry.status
                    ? <StatusPill tone={entry.status.tone} appearance="dot" className="shrink-0 max-sm:hidden">{entry.status.label}</StatusPill>
                    : entry.meta && <span className="shrink-0 font-sans text-base text-ink-muted max-sm:hidden">{entry.meta}</span>}
                </div>
              );
            })}
          </div>
        ))}
        {count === 0 && (
          <div className="px-5 py-6 font-sans text-lg text-ink-muted">
            <p className="font-medium text-ink">{de ? `Nichts gefunden für „${query.trim()}“` : `Nothing found for “${query.trim()}”`}</p>
            <p>{de ? "Gesucht wird in Belegnummern, Kunden, Projekten und Seitennamen." : "Searches document numbers, customers, projects and page names."}</p>
          </div>
        )}
      </div>
      <div aria-hidden className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-t border-line px-5 py-2.5 font-sans text-sm text-ink-muted max-sm:hidden">
        <span className="inline-flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd>{de ? "Auswählen" : "Select"}</span>
        <span className="inline-flex items-center gap-1.5"><Kbd>↵</Kbd>{de ? "Öffnen" : "Open"}</span>
        <span className="inline-flex items-center gap-1.5"><Kbd>Esc</Kbd>{de ? "Schließen" : "Close"}</span>
      </div>
    </div>
  );
}
