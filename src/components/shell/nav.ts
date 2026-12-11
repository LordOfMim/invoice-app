import type { IconSvgElement } from "@/components/platform/icon";
import {
  DatabaseExportIcon,
  FileExportIcon,
  Home03Icon,
  Invoice03Icon,
  Mail01Icon,
  PackageIcon,
  Settings02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import type { Language } from "@/lib/domain";

/*
 * Navigation described once as data and rendered as the sidebar, the navigation sheet of narrow windows, the tab rows
 * of an area and the pages of the search (⌘K). docs/design-reference.md, „Rahmen“.
 *
 * Few task areas lead (group `main`): Start (what is next), Belege (every document kind as a tab), Kunden, E-Mail.
 * Administration stands quietly at the foot of the sidebar (group `foot`). Further pages of an area are tabs of its
 * entry, never further entries: the documents are tabs of „Belege“, templates and tags are tabs of „Einstellungen“.
 * Every route keeps its URL; an entry covers its own path, its tabs' paths and everything below them, so a detail page
 * (/quotes/abc) marks „Belege“ and names „Angebote“ as the way back. Matching: the longest covering prefix wins.
 */
export type NavTab = {
  key: string;
  /** Short name on the tab. */
  label: string;
  href: string;
  /** Full page name (search, tooltip) when the tab label is a short form of it. */
  title?: string;
  /** One sentence about what the page contains (tooltip, search). */
  hint: string;
  /** More words the search finds the page by. */
  keywords?: string;
};

export type NavItem = {
  key: string;
  label: string;
  href: string;
  /** One sentence about what the entry contains (tooltip, search). */
  hint: string;
  icon: IconSvgElement;
  /** Pages of the area shown as a tab row on each of them; the first tab is the entry's own page. */
  tabs?: readonly NavTab[];
  keywords?: string;
};

export type NavGroup = {
  key: string;
  label?: string;
  /** `main`: the task areas at the top. `foot`: administration, quiet at the foot of the sidebar. */
  placement: "main" | "foot";
  items: readonly NavItem[];
};

const text = (language: Language, de: string, en: string) => (language === "de" ? de : en);

export function navGroups(language: Language): readonly NavGroup[] {
  const de = language === "de";
  return [
    {
      key: "work",
      placement: "main",
      items: [
        {
          key: "start",
          href: "/dashboard",
          icon: Home03Icon,
          label: text(language, "Start", "Start"),
          hint: text(language, "Was als Nächstes dran ist: Entwürfe weiterführen, offene Zahlungen, neue Rechnung", "What is next: drafts to finish, open payments, a new invoice"),
          keywords: de ? "übersicht heute zu tun auswertung dashboard" : "overview today to do insights dashboard",
        },
        {
          key: "documents",
          href: "/invoices",
          icon: Invoice03Icon,
          label: text(language, "Belege", "Documents"),
          hint: text(language, "Rechnungen, Angebote, Gutschriften, Serienrechnungen und Fachunternehmererklärungen", "Invoices, quotes, credit notes, recurring invoices and contractor declarations"),
          tabs: [
            { key: "invoices", href: "/invoices", label: text(language, "Rechnungen", "Invoices"), hint: text(language, "Alle Rechnungen suchen, öffnen und als PDF speichern", "Find, open and save invoices as PDF"), keywords: de ? "entwürfe offen überfällig bezahlt mahnung zahlungserinnerung" : "drafts open overdue paid reminder" },
            { key: "quotes", href: "/quotes", label: text(language, "Angebote", "Quotes"), hint: text(language, "Angebote und Kostenvoranschläge, mit einem Klick zur Rechnung", "Quotes and estimates, one click to an invoice"), keywords: de ? "kostenvoranschlag" : "estimate" },
            { key: "credit-notes", href: "/credit-notes", label: text(language, "Gutschriften", "Credit notes"), title: text(language, "Gutschriften und Stornos", "Credit notes and cancellations"), hint: text(language, "Korrekturen und Stornos zu gestellten Rechnungen", "Corrections and cancellations of issued invoices"), keywords: de ? "storno stornorechnung korrektur" : "cancellation correction" },
            { key: "recurring", href: "/recurring", label: text(language, "Serienrechnungen", "Recurring"), title: text(language, "Wiederkehrende Rechnungen", "Recurring invoices"), hint: text(language, "Rechnungen, die regelmäßig neu entstehen", "Invoices that are created on a schedule"), keywords: de ? "wiederkehrend serie wartung abo monatlich" : "subscription monthly schedule" },
            { key: "fachunternehmer", href: "/fachunternehmer", label: text(language, "Erklärungen", "Declarations"), title: text(language, "Fachunternehmer\u00ADerklärungen", "Contractor declarations"), hint: text(language, "Fachunternehmererklärungen je Bauvorhaben speichern und drucken", "Save and print contractor declarations per project"), keywords: de ? "fachunternehmererklärung bauvorhaben kommission" : "contractor declaration project" },
          ],
        },
        {
          key: "customers",
          href: "/customers",
          icon: UserGroupIcon,
          label: text(language, "Kunden", "Customers"),
          hint: text(language, "Empfänger, die Sie in Rechnungen und Angebote übernehmen", "Recipients you fill into invoices and quotes"),
          keywords: de ? "kontakte empfänger adressen" : "contacts recipients addresses",
        },
        {
          key: "mail",
          href: "/mail",
          icon: Mail01Icon,
          label: text(language, "E-Mail", "E-mail"),
          hint: text(language, "Eingang, Ausgang und Gespräche; Rechnungen direkt senden", "Inbox, sent mail and conversations; send invoices directly"),
          keywords: de ? "postfach posteingang nachrichten senden" : "mailbox inbox messages send",
        },
      ],
    },
    {
      key: "admin",
      placement: "foot",
      label: text(language, "Verwaltung", "Administration"),
      items: [
        {
          key: "products",
          href: "/products",
          icon: PackageIcon,
          label: text(language, "Produkte und Leistungen", "Products and services"),
          hint: text(language, "Wiederkehrende Positionen mit Preis", "Reusable line items with price"),
          keywords: de ? "leistungen preise artikel positionen katalog" : "services prices items catalogue",
        },
        {
          key: "export",
          href: "/export",
          icon: FileExportIcon,
          label: text(language, "Export für die Steuer", "Tax export"),
          hint: text(language, "Rechnungen eines Zeitraums als Liste und PDFs für den Steuerberater", "Invoices of a period as a list and PDFs for the tax advisor"),
          keywords: de ? "steuerberater buchhaltung datev zip csv quartal" : "tax advisor accounting zip csv quarter",
        },
        {
          key: "backup",
          href: "/backup",
          icon: DatabaseExportIcon,
          label: text(language, "Datensicherung", "Backup"),
          hint: text(language, "Daten sichern und wiederherstellen", "Back up and restore your data"),
          keywords: de ? "sichern backup wiederherstellen sicherung" : "restore save",
        },
        {
          key: "settings",
          href: "/settings",
          icon: Settings02Icon,
          label: text(language, "Einstellungen", "Settings"),
          hint: text(language, "Absender, Standardwerte, Logo, Vorlagen und Schlagwörter", "Sender, defaults, logo, templates and tags"),
          tabs: [
            { key: "settings", href: "/settings", label: text(language, "Allgemein", "General"), title: text(language, "Einstellungen", "Settings"), hint: text(language, "Absender, Bankverbindung, Standardwerte, Logo und Sprache", "Sender, bank details, defaults, logo and language"), keywords: de ? "absender bank iban logo sprache schriftgröße fußzeile steuernummer" : "sender bank logo language" },
            { key: "templates", href: "/templates", label: text(language, "Vorlagen", "Templates"), hint: text(language, "Varianten für das Rechnungslayout", "Variants of the invoice layout"), keywords: de ? "layout aussehen design briefpapier" : "layout design" },
            { key: "tags", href: "/tags", label: text(language, "Schlagwörter", "Tags"), hint: text(language, "Rechnungen mit Farben ordnen", "Organise invoices with colours"), keywords: de ? "tags farben etiketten" : "labels colours" },
          ],
        },
      ],
    },
  ];
}

const covers = (prefix: string, pathname: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export type NavPlace = { group?: NavGroup; item?: NavItem; tab?: NavTab };

/**
 * Group, entry and tab for a path: the longest covering prefix among entries and tabs wins; detail pages resolve to
 * their list. `tab` is set on every page of an area with tabs (also on detail pages, for the way back).
 */
export function locate(groups: readonly NavGroup[], pathname: string): NavPlace {
  let found: { group: NavGroup; item: NavItem; tab?: NavTab; length: number } | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      const candidates = item.tabs?.length ? item.tabs.map((tab) => ({ href: tab.href, tab })) : [{ href: item.href, tab: undefined }];
      for (const candidate of candidates) {
        if (covers(candidate.href, pathname) && (!found || candidate.href.length > found.length)) {
          found = { group, item, tab: candidate.tab, length: candidate.href.length };
        }
      }
    }
  }
  return found ? { group: found.group, item: found.item, tab: found.tab } : {};
}

/** True on the list page of an entry or tab itself (not below it): the page whose large title names the place. */
export function isAreaPage(place: NavPlace, pathname: string): boolean {
  return place.tab ? pathname === place.tab.href : place.item ? pathname === place.item.href : false;
}

/** Every page reachable from the navigation, once, in navigation order (the search lists them). */
export type NavPage = {
  key: string;
  /** Full page name. */
  label: string;
  /** The tab's short name when it differs („Serienrechnungen“ for „Wiederkehrende Rechnungen“). */
  short?: string;
  href: string;
  hint: string;
  /** Name of the entry a tab belongs to. */
  area?: string;
  keywords?: string;
};

export function navPages(groups: readonly NavGroup[]): NavPage[] {
  const pages: NavPage[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      if (item.tabs?.length) {
        for (const tab of item.tabs) {
          const label = (tab.title ?? tab.label).replace(/\u00AD/g, "");
          pages.push({ key: tab.key, label, short: tab.label !== label ? tab.label : undefined, href: tab.href, hint: tab.hint, area: item.label, keywords: tab.keywords });
        }
      } else {
        pages.push({ key: item.key, label: item.label, href: item.href, hint: item.hint, keywords: item.keywords });
      }
    }
  }
  return pages;
}
