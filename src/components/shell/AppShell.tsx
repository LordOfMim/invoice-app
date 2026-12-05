"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@/components/platform/icon";
import { cn } from "@/components/platform/lib/cn";
import { BackupHint, SessionNotices } from "@/components/SessionNotices";
import { StorageStatus } from "@/components/StorageStatus";
import { Button } from "@/components/ui/Button";
import { getMailState, getServerMailState, lastMailAttempt, loadMail, subscribeMail, syncMail, unreadCount } from "@/lib/mail";
import { runSessionTasks } from "@/lib/sessionTasks";
import { createInvoice, getCurrentData } from "@/lib/storage/store";
import { usePersistedSettings } from "@/lib/storage/useStore";
import { HelferleinLogoLink } from "./HelferleinLogo";
import { locate, navGroups, type NavGroup, type NavItem } from "./nav";
import { MobileNav } from "./MobileNav";

/*
 * Helferlein frame (docs/design-reference.md, „Rahmen“), after the light Overwatch shell:
 * - Sidebar (from the `shell` breakpoint, 960px): full window height, rail surface, hairline on the right, scrolls by
 *   itself. Logo row as tall as the header, the grouped navigation, and at the foot the save state and the backup
 *   reminder — the quiet facts about the app itself, away from the work. In low windows (up to 832px, e.g. the
 *   1024×700 minimum) rows and group gaps get tighter, so every entry is reachable without scrolling the sidebar;
 *   the text size stays.
 * - Header (56px, sticky): where the user is (the sidebar entry, then the object the page names via usePageCrumb;
 *   a long object name is shortened, never the way back)
 *   and on the right „Neue Rechnung“, the one task that has to be reachable from everywhere. It is the near-black
 *   action unless the page shows a filled action of its own (see useShellObservers); then it turns secondary.
 * - Below the breakpoint the sidebar folds into a menu button at the left of the same header (MobileNav), and the save
 *   state moves into the header as a dot that only grows into words when saving failed.
 * The page title itself stays in the content (PageHeader, large title) — a deliberate deviation from Overwatch, which
 * puts it into the header; on a list page the header shows the place only after the title scrolled away (Apple's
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

function SidebarLink({ item, current, exact, badge }: { item: NavItem; current: boolean; exact: boolean; badge?: { count: number; label: string } }) {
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
      {badge && badge.count > 0 && (
        <span className="ml-auto shrink-0 rounded-pill bg-fill px-1.5 py-0.5 font-sans text-sm/4 font-medium tabular-nums text-surface">
          <span aria-hidden>{badge.count > 99 ? "99+" : badge.count}</span>
          <span className="sr-only">, {badge.label}</span>
        </span>
      )}
    </Link>
  );
}

function Sidebar({ groups, active, pathname, label, badges, language }: { groups: readonly NavGroup[]; active?: NavItem; pathname: string; label: string; badges: Record<string, { count: number; label: string }>; language: "de" | "en" }) {
  return (
    <aside className="no-print sticky top-0 hidden h-dvh w-(--shell-sidebar) shrink-0 flex-col border-r border-line bg-surface-rail shell:flex">
      <div className="flex h-(--shell-header) shrink-0 items-center px-4">
        <HelferleinLogoLink />
      </div>
      {/* Low windows (up to 832px high): tighter rows and group gaps, same text size; see the comment at the top. */}
      <nav aria-label={label} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-3 pt-3 pb-6 [@media(max-height:52rem)]:gap-4 [@media(max-height:52rem)]:pt-1 [@media(max-height:52rem)]:pb-2">
        {groups.map((group) => (
          <div key={group.key} className="flex flex-col gap-0.5 [@media(max-height:52rem)]:gap-0">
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
  const loaded = settings !== null;

  // Text size of the app chrome; documents keep their own sizes (globals.css).
  useEffect(() => {
    const root = document.documentElement;
    if (!loaded) return; // until the settings are read, the copy applied by the layout script stands
    if (uiScale === "normal") delete root.dataset.uiScale;
    else root.dataset.uiScale = uiScale;
    try { localStorage.setItem("helferlein:ui-scale", uiScale); } catch { /* only avoids a flash on the next load */ }
  }, [uiScale, loaded]);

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
  const badges = useMemo(() => ({ mail: { count: unreadMail, label: unreadMail === 1 ? "1 ungelesene E-Mail" : `${unreadMail} ungelesene E-Mails` } }), [unreadMail]);

  const titleInView = useShellObservers();

  const pathname = usePathname() ?? "";
  const [objectLabel, setObjectLabel] = useState<string | null>(null);
  const groups = useMemo(() => navGroups(language), [language]);
  const { group, item } = locate(groups, pathname);
  const atItem = item ? pathname === item.href : false;

  const crumbs: { label: string; href?: string }[] = [];
  if (item) crumbs.push({ label: item.label, href: item.href });
  if (objectLabel && !atItem) crumbs.push({ label: objectLabel });

  const de = language === "de";
  const createNew = adapter
    ? () => {
      const created = createInvoice(adapter);
      window.location.assign(`/invoices/${created.id}`);
    }
    : undefined;

  return (
    <CrumbContext.Provider value={setObjectLabel}>
      <div className="app-frame flex min-h-dvh bg-surface">
        <a
          href="#inhalt"
          className="no-print sr-only rounded-md bg-surface px-3 py-2 font-sans text-lg font-medium text-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:shadow-high"
        >
          {de ? "Zum Inhalt springen" : "Skip to content"}
        </a>
        <Sidebar groups={groups} active={item} pathname={pathname} label={de ? "Hauptnavigation" : "Main navigation"} badges={badges} language={language} />
        <div className="app-main-column flex min-w-0 flex-1 flex-col">
          <header data-shell-header="" className="no-print sticky top-0 z-30 flex h-(--shell-header) shrink-0 items-center gap-3 border-b border-line bg-surface px-(--page-inline)">
            <MobileNav
              key={pathname}
              badges={badges}
              groups={groups}
              group={group}
              item={item}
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
                    // On the list page itself the large title names the place; the header takes over once it scrolled away.
                    const quiet = current && atItem && titleInView;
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
                          : <span aria-current="page" title={crumb.label} className="min-w-0 truncate font-sans text-lg font-medium text-ink">{crumb.label}</span>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </nav>
            <div className="flex shrink-0 items-center gap-3">
              <span className="shell:hidden"><StorageStatus language={language} variant="dot" /></span>
              <NewInvoiceButton label={de ? "Neue Rechnung" : "New invoice"} onCreate={createNew} />
            </div>
          </header>
          <main id="inhalt" tabIndex={-1} className="app-main flex w-full grow flex-col px-(--page-inline) pt-8 pb-16 outline-none">
            <div className="app-page-wrapper flex w-full flex-col"><SessionNotices />{children}</div>
          </main>
        </div>
      </div>
    </CrumbContext.Provider>
  );
}
