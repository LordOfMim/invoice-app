"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { PlusSignIcon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@/components/platform/icon";
import { cn } from "@/components/platform/lib/cn";
import { BackupHint, SessionNotices } from "@/components/SessionNotices";
import { StorageStatus } from "@/components/StorageStatus";
import { Button } from "@/components/ui/Button";
import { Kbd, NavTabs } from "@/components/ui/Tabs";
import { buildWorklist } from "@/app/dashboard/worklist";
import { todayLocalISO } from "@/lib/date";
import type { PersistedDataV1 } from "@/lib/domain";
import { createInvoiceDirectory } from "@/lib/invoiceDirectory";
import { getMailState, getServerMailState, lastMailAttempt, loadMail, subscribeMail, syncMail, unreadCount } from "@/lib/mail";
import { runSessionTasks } from "@/lib/sessionTasks";
import { createCustomer, createInvoice, createQuote, getCurrentData, subscribe } from "@/lib/storage/store";
import { usePersistedSettings } from "@/lib/storage/useStore";
import { CommandPalette, isPaletteShortcut, useIsMac } from "./CommandPalette";
import { HelferleinLogoLink } from "./HelferleinLogo";
import { isAreaPage, locate, navGroups, type NavGroup, type NavItem } from "./nav";
import { MobileNav, type NavBadge } from "./MobileNav";
import type { PaletteAction } from "./search";

/*
 * Helferlein frame (docs/design-reference.md, „Rahmen“), after the light Overwatch shell:
 * - Sidebar (from the `shell` breakpoint, 960px): full window height, rail surface, hairline on the right, scrolls by
 *   itself. Logo row as tall as the header, the four task areas (Start with a quiet count of what waits for the user,
 *   Belege, Kunden, E-Mail with the unread count), and at the foot „Verwaltung“ (products, tax export, backup,
 *   settings) above the save state and the backup reminder — the quiet things about the app itself, away from the
 *   work. In low windows (up to 832px, e.g. the 1024×700 minimum) rows and gaps get tighter; the text size stays.
 * - Area tabs: an area with several pages (Belege, Einstellungen) shows them as a row of link tabs right below the
 *   header on each of its list pages. Detail pages show no tabs; the header path leads back.
 * - Header (56px, sticky): where the user is (area, the tab, then the object the page names via usePageCrumb; a long
 *   object name is shortened, never the way back), then „Suchen“ (⌘K / Strg+K, CommandPalette) and „Neue Rechnung“,
 *   the one task that has to be reachable from everywhere. It is the near-black action unless the page shows a filled
 *   action of its own (see useShellObservers); then it turns secondary.
 * - Below the breakpoint the sidebar folds into a menu button at the left of the same header (MobileNav), and the save
 *   state moves into the header as a dot that only grows into words when saving failed.
 * The page title itself stays in the content (PageHeader, large title) — a deliberate deviation from Overwatch, which
 * puts it into the header; on a list page the header shows the page's name only after the title scrolled away (Apple's
 * large title). See the design reference.
 */

const CrumbContext = createContext<(label: string | null) => void>(() => {});

/** Lets an object page name itself as the last breadcrumb segment (e.g. the invoice number). */
export function usePageCrumb(label: string | null) {
  const setLabel = useContext(CrumbContext);
  useEffect(() => {
    setLabel(label);
    return () => setLabel(null);
  }, [label, setLabel]);
}

const MAIL_FETCH_INTERVAL_MS = 5 * 60 * 1000;
const PAGE_PRIMARY_SELECTOR = '[data-variant="primary"], [data-variant="dark"]';

/**
 * Two things the shell reads from the page content, kept current by one MutationObserver on `#inhalt`:
 * - `data-page-primary` on the document while the page shows a visible filled action, so the header's „Neue
 *   Rechnung“ steps back (globals.css). Set synchronously in the observer callback: the attribute is in place before
 *   the next paint, so two filled buttons never show together. Dialogs render outside `#inhalt` and do not count.
 * - whether the page's large title (first `h1`) is in view below the header. On a list page the header names the
 *   place only once the title has scrolled away (Apple's large-title pattern), so the name never stands twice.
 */
function useShellObservers() {
  const [titleInView, setTitleInView] = useState(true);
  useEffect(() => {
    const main = document.getElementById("inhalt");
    if (!main) return;
    const root = document.documentElement;
    const headerHeight = document.querySelector("[data-shell-header]")?.getBoundingClientRect().height ?? 56;
    const titles = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setTitleInView(entry.isIntersecting);
    }, { rootMargin: `-${Math.round(headerHeight)}px 0px 0px 0px` });
    let observedTitle: Element | null = null;
    const check = () => {
      let found = false;
      for (const element of main.querySelectorAll<HTMLElement>(PAGE_PRIMARY_SELECTOR)) {
        if (element.closest("[inert], [hidden]")) continue;
        if (element.getClientRects().length > 0) { found = true; break; }
      }
      if (found !== root.hasAttribute("data-page-primary")) root.toggleAttribute("data-page-primary", found);
      const title = main.querySelector("h1");
      if (title !== observedTitle) {
        if (observedTitle) titles.unobserve(observedTitle);
        observedTitle = title;
        if (title) titles.observe(title);
        else setTitleInView(false);
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-variant", "hidden", "class", "style", "open", "inert"] });
    window.addEventListener("resize", check);
    return () => {
      observer.disconnect();
      titles.disconnect();
      window.removeEventListener("resize", check);
      root.removeAttribute("data-page-primary");
    };
  }, []);
  return titleInView;
}

/*
 * The count beside „Start“: what waits for the user's action (start page, `buildWorklist().waiting`). Read from the
 * store's current data without loading or writing anything; a number as snapshot, so the shell renders again only
 * when the count changes, not on every edit.
 */
const worklistDirectory = createInvoiceDirectory();
let waitingCache: { data: PersistedDataV1; today: string; count: number } | null = null;
function waitingSnapshot(): number {
  const data = getCurrentData();
  if (!data) return 0;
  const today = todayLocalISO();
  if (waitingCache && waitingCache.data === data && waitingCache.today === today) return waitingCache.count;
  const count = buildWorklist(data, { today, locale: "de-DE", language: "de", directory: worklistDirectory }).waiting;
  waitingCache = { data, today, count };
  return count;
}
const noWaiting = () => 0;

function Badge({ badge }: { badge: NavBadge }) {
  return (
    <span
      className={cn(
        "ml-auto shrink-0 font-sans text-sm/4 font-medium tabular-nums",
        badge.tone === "quiet" ? "px-1 text-ink-muted" : "rounded-pill bg-fill px-1.5 py-0.5 text-surface",
      )}
    >
      <span aria-hidden>{badge.count > 99 ? "99+" : badge.count}</span>
      <span className="sr-only">, {badge.label}</span>
    </span>
  );
}

function SidebarLink({ item, current, exact, badge }: { item: NavItem; current: boolean; exact: boolean; badge?: NavBadge }) {
  return (
    <Link
      href={item.href}
      title={item.hint}
      // Detail pages keep their list entry marked: „page“ on the list itself, „true“ below it.
      aria-current={current ? (exact ? "page" : "true") : undefined}
      className={cn(
        "flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-1.5 font-sans text-lg outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
        "[@media(max-height:52rem)]:min-h-8 [@media(max-height:52rem)]:py-1 [@media(max-height:52rem)]:leading-5.5",
        current ? "bg-surface-selected font-medium text-ink" : "text-ink-body hover:bg-surface-muted hover:text-ink",
      )}
    >
      <HugeiconsIcon icon={item.icon} size={18} className={cn("shrink-0", current ? "text-ink" : "text-ink-soft")} />
      <span className="min-w-0 hyphens-auto break-words">{item.label}</span>
      {badge && badge.count > 0 && <Badge badge={badge} />}
    </Link>
  );
}

function Sidebar({ groups, active, pathname, label, badges, language }: { groups: readonly NavGroup[]; active?: NavItem; pathname: string; label: string; badges: Record<string, NavBadge>; language: "de" | "en" }) {
  return (
    <aside className="no-print sticky top-0 hidden h-dvh w-(--shell-sidebar) shrink-0 flex-col border-r border-line bg-surface-rail shell:flex">
      <div className="flex h-(--shell-header) shrink-0 items-center px-4">
        <HelferleinLogoLink />
      </div>
      {/* Low windows (up to 832px high): tighter rows and group gaps, same text size; see the comment at the top.
          The administration group stands at the foot (`mt-auto`), the task areas at the top. */}
      <nav aria-label={label} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-3 pt-3 pb-4 [@media(max-height:52rem)]:gap-4 [@media(max-height:52rem)]:pt-1 [@media(max-height:52rem)]:pb-2">
        {groups.map((group, index) => (
          <div key={group.key} className={cn("flex flex-col gap-0.5 [@media(max-height:52rem)]:gap-0", group.placement === "foot" && groups[index - 1]?.placement !== "foot" && "mt-auto")}>
            {group.label && <p id={`sidebar-group-${group.key}`} className="px-2.5 pb-1.5 font-sans text-base font-medium text-ink-muted [@media(max-height:52rem)]:pb-1">{group.label}</p>}
            <ul aria-labelledby={group.label ? `sidebar-group-${group.key}` : undefined} className="flex flex-col gap-0.5 [@media(max-height:52rem)]:gap-0">
              {group.items.map((item) => (
                <li key={item.key}>
                  <SidebarLink item={item} current={active?.key === item.key} exact={pathname === item.href} badge={badges[item.key]} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="flex shrink-0 flex-col items-start gap-2 border-t border-line px-5 py-4 [@media(max-height:52rem)]:gap-1.5 [@media(max-height:52rem)]:py-2.5">
        <BackupHint />
        <StorageStatus language={language} variant="line" />
      </div>
    </aside>
  );
}

/** Opens the quick access. Looks like a quiet search field; in narrow windows only the glyph remains. */
function SearchButton({ label, hint, mac, expanded, onOpen }: { label: string; hint: string; mac: boolean; expanded: boolean; onOpen: (opener: HTMLElement) => void }) {
  return (
    <button
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      aria-label={hint}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
      title={`${hint} (${mac ? "⌘K" : "Strg+K"})`}
      className={cn(
        "inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-md bg-surface font-sans text-lg text-ink-muted shadow-control outline-none transition-colors duration-100 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50 touch:h-11",
        "w-10 justify-center touch:w-11 lg:w-52 lg:justify-start lg:px-3",
      )}
    >
      <HugeiconsIcon icon={Search01Icon} size={16} className="shrink-0" />
      <span className="max-lg:sr-only">{label}</span>
      <Kbd aria-hidden className="ml-auto max-lg:hidden">{mac ? "⌘K" : "Strg K"}</Kbd>
    </button>
  );
}

/** The one task reachable from every page. Creates the draft and opens it in the editor. */
function NewInvoiceButton({ label, onCreate }: { label: string; onCreate?: () => void }) {
  return (
    <Button
      variant="primary"
      data-shell-new=""
      // Stays enabled while the data loads (no flash of a disabled control); the click waits for the adapter.
      onClick={() => onCreate?.()}
      className="max-sm:px-3"
    >
      <HugeiconsIcon icon={PlusSignIcon} size={16} strokeWidth={2} />
      <span>{label}</span>
    </Button>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { adapter, settings } = usePersistedSettings();
  const language = settings?.language ?? "de";
  const uiScale = settings?.uiScale ?? "normal";
  const appearance = settings?.appearance ?? "standard";
  const loaded = settings !== null;

  // Text size of the app chrome; documents keep their own sizes (globals.css).
  useEffect(() => {
    const root = document.documentElement;
    if (!loaded) return; // until the settings are read, the copy applied by the layout script stands
    if (uiScale === "normal") delete root.dataset.uiScale;
    else root.dataset.uiScale = uiScale;
    try { localStorage.setItem("helferlein:ui-scale", uiScale); } catch { /* only avoids a flash on the next load */ }
  }, [uiScale, loaded]);

  // Darstellung: „Standard“ (white page) or „Ruhig“ (a quiet grey page behind white work surfaces, platform-theme.css).
  useEffect(() => {
    const root = document.documentElement;
    if (!loaded) return;
    if (appearance === "calm") root.dataset.appearance = "calm";
    else delete root.dataset.appearance;
    try { localStorage.setItem("helferlein:appearance", appearance); } catch { /* only avoids a flash on the next load */ }
  }, [appearance, loaded]);

  // Recurring invoices and the weekly backup, once the data is there.
  useEffect(() => {
    if (!adapter || !loaded) return;
    const data = getCurrentData();
    if (!data) return;
    void runSessionTasks(adapter, data.settings, data.invoices.length > 0 || (data.quotes?.length ?? 0) > 0);
  }, [adapter, loaded]);
  // The mailbox is fetched at the start, every few minutes and when the window comes back to the front. A login the
  // provider refused is not repeated by itself (that can lock the account): fetching resumes once the account was
  // saved again or a fetch the user started by hand got through.
  const mail = useSyncExternalStore(subscribeMail, getMailState, getServerMailState);
  const mailConfigured = mail.configured && !mail.needsPassword && !mail.authFailed;
  useEffect(() => { void loadMail(); }, []);
  useEffect(() => {
    if (!mailConfigured) return;
    // Measured from the last attempt, not the last success: a server that is down is not asked on every focus.
    const due = () => Date.now() - lastMailAttempt() > MAIL_FETCH_INTERVAL_MS;
    if (due()) void syncMail();
    const timer = window.setInterval(() => { if (!document.hidden) void syncMail(); }, MAIL_FETCH_INTERVAL_MS);
    const onVisible = () => { if (!document.hidden && due()) void syncMail(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible); };
  }, [mailConfigured]);
  const unreadMail = unreadCount(mail);
  // Re-read when the settings arrive (the data is in the store then) and after every change of the data.
  const waiting = useSyncExternalStore(subscribe, waitingSnapshot, noWaiting);
  const de = language === "de";
  const badges = useMemo<Record<string, NavBadge>>(() => ({
    start: { count: waiting, tone: "quiet", label: de ? `${waiting} zu erledigen` : `${waiting} to do` },
    mail: { count: unreadMail, tone: "strong", label: de ? (unreadMail === 1 ? "1 ungelesene E-Mail" : `${unreadMail} ungelesene E-Mails`) : `${unreadMail} unread` },
  }), [waiting, unreadMail, de]);

  const titleInView = useShellObservers();

  const pathname = usePathname() ?? "";
  const router = useRouter();
  const [objectLabel, setObjectLabel] = useState<string | null>(null);
  const groups = useMemo(() => navGroups(language), [language]);
  const place = locate(groups, pathname);
  const { group, item, tab } = place;
  const areaPage = isAreaPage(place, pathname);

  // Area, then the tab (the list a detail page belongs to), then the object. An area with tabs is no link of its own:
  // its address is its first tab's.
  const crumbs: { label: string; href?: string }[] = [];
  if (item && tab) crumbs.push({ label: item.label }, { label: tab.label, href: tab.href });
  else if (item) crumbs.push({ label: item.label, href: item.href });
  if (objectLabel && !areaPage) crumbs.push({ label: objectLabel });

  const createNew = adapter
    ? () => {
      const created = createInvoice(adapter);
      window.location.assign(`/invoices/${created.id}`);
    }
    : undefined;

  // Quick access: ⌘K on the Mac, Strg+K elsewhere, or the header control. Not over another open dialog.
  const mac = useIsMac();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const openPalette = useCallback((opener: HTMLElement | null) => {
    openerRef.current = opener;
    setPaletteOpen(true);
  }, [setPaletteOpen]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isPaletteShortcut(event, mac)) return;
      const ownDialog = document.querySelector("[data-command-palette]");
      if (!ownDialog && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      if (ownDialog) setPaletteOpen(false);
      else openPalette(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac, openPalette]);
  const runAction = useCallback((action: PaletteAction) => {
    if (!adapter) return;
    const href = action === "new-invoice" ? `/invoices/${createInvoice(adapter).id}`
      : action === "new-quote" ? `/quotes/${createQuote(adapter).id}`
      : `/customers/${createCustomer(adapter).id}`;
    window.location.assign(href);
  }, [adapter]);

  return (
    <CrumbContext.Provider value={setObjectLabel}>
      <div className="app-frame flex min-h-dvh bg-page">
        <a
          href="#inhalt"
          className="no-print sr-only rounded-md bg-surface px-3 py-2 font-sans text-lg font-medium text-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:shadow-high"
        >
          {de ? "Zum Inhalt springen" : "Skip to content"}
        </a>
        <Sidebar groups={groups} active={item} pathname={pathname} label={de ? "Hauptnavigation" : "Main navigation"} badges={badges} language={language} />
        <div className="app-main-column flex min-w-0 flex-1 flex-col">
          <header data-shell-header="" className="no-print sticky top-0 z-30 flex h-(--shell-header) shrink-0 items-center gap-3 border-b border-line bg-page px-(--page-inline)">
            <MobileNav
              key={pathname}
              badges={badges}
              groups={groups}
              group={group}
              item={item}
              tab={tab}
              pathname={pathname}
              language={language}
              title="Navigation"
              closeLabel={de ? "Schließen" : "Close"}
              openLabel={de ? "Navigation öffnen" : "Open navigation"}
              currentLabel={de ? "aktuell" : "current"}
              menuLabel={de ? "Menü" : "Menu"}
            />
            <nav aria-label={de ? "Pfad" : "Breadcrumb"} className="flex min-w-0 flex-1 items-center">
              {crumbs.length > 0 && (
                <ol className="flex min-w-0 items-center gap-2">
                  {crumbs.map((crumb, index) => {
                    const current = index === crumbs.length - 1;
                    // On the list page itself the large title names the page; the header takes over once it scrolled away.
                    const quiet = current && areaPage && titleInView;
                    return (
                      <li key={`${crumb.label}-${index}`} className={cn("flex min-w-0 items-center gap-2 transition-opacity duration-150 ease-out motion-reduce:transition-none", !current && "shrink-0 max-sm:hidden", quiet && "opacity-0")}>
                        {index > 0 && <span aria-hidden className="shrink-0 font-sans text-lg text-ink-disabled">/</span>}
                        {crumb.href && !current
                          ? (
                            <Link
                              href={crumb.href}
                              title={crumb.label}
                              className="-mx-1.5 min-w-0 truncate rounded-sm px-1.5 py-1 font-sans text-lg text-ink-muted outline-none transition-colors duration-100 hover:bg-surface-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50"
                            >
                              {crumb.label}
                            </Link>
                          )
                          : current
                          ? <span aria-current="page" title={crumb.label} className="min-w-0 truncate font-sans text-lg font-medium text-ink">{crumb.label}</span>
                          // The area of a tab: names the place, leads nowhere of its own.
                          : <span title={crumb.label} className="min-w-0 truncate font-sans text-lg text-ink-muted">{crumb.label}</span>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </nav>
            <div className="flex shrink-0 items-center gap-3 max-sm:gap-2">
              <span className="shell:hidden"><StorageStatus language={language} variant="dot" /></span>
              <SearchButton
                label={de ? "Suchen" : "Search"}
                hint={de ? "Suchen: Belege, Kunden, Seiten und Aktionen" : "Search documents, customers, pages and actions"}
                mac={mac}
                expanded={paletteOpen}
                onOpen={openPalette}
              />
              <NewInvoiceButton label={de ? "Neue Rechnung" : "New invoice"} onCreate={createNew} />
            </div>
          </header>
          <main id="inhalt" tabIndex={-1} className="app-main flex w-full grow flex-col px-(--page-inline) pt-8 pb-16 outline-none">
            {areaPage && item?.tabs && (
              <NavTabs
                label={item.label}
                current={tab?.key}
                items={item.tabs.map((entry) => ({ key: entry.key, label: entry.label, href: entry.href, title: entry.title?.replace(/\u00AD/g, "") ?? entry.hint }))}
                className="no-print -mt-8 mb-8"
              />
            )}
            <div className="app-page-wrapper flex w-full flex-col"><SessionNotices />{children}</div>
          </main>
        </div>
      </div>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        language={language}
        onNavigate={(href) => router.push(href)}
        onAction={runAction}
        returnFocus={() => openerRef.current}
      />
    </CrumbContext.Provider>
  );
}
