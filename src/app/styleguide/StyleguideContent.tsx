"use client";

import { useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowRight02Icon, CheckmarkCircle02Icon, UserGroupIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@/components/platform/icon";
import { usePageCrumb } from "@/components/shell/AppShell";
import { Button, IconButton, LinkButton } from "@/components/ui/Button";
import { Field, Choice } from "@/components/ui/Field";
import { Input, SearchInput } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { DataTable, Pagination, PrimaryCell, type DataTableColumn } from "@/components/ui/DataTable";
import { ListRow, ListRows } from "@/components/ui/List";
import { Kbd, NavTabs } from "@/components/ui/Tabs";
import { FilterBar, FilterChips, FilterControl, FormSection } from "@/components/ui/FormLayout";
import { Card, CardZone, EmptyState, ErrorState, KeyFigures, KeyValueList, LoadingState, Page, PageHeader, Section, StatusNote, TextLink } from "@/components/ui/Layout";
import { OverflowMenu } from "@/components/ui/Menu";
import { DashedBadge, KindBadge, StatusDot, StatusPill, type Tone } from "@/components/ui/Status";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { SidePanel } from "@/components/ui/Sheet";
import { Disclosure } from "@/components/ui/Disclosure";
import { formatMoney } from "@/lib/money";

/*
 * Musterseite: the building blocks as they are used, with synthetic data only. `?daten=extrem` swaps in worst-case
 * content (very long German names, unbreakable addresses, huge amounts, a one-letter name, missing fields, empty
 * lists) to show where layouts hold. Not linked from the app; the server page answers 404 in production.
 */

const money = (amount: number) => formatMoney(amount, "EUR", "de-DE");

type SampleInvoice = { id: string; customer: string; number: string; project?: string; date: string; status: { tone: Tone; label: string }; due?: string; total: number; open?: number; kind?: string; standard?: boolean };

const NORMAL: SampleInvoice[] = [
  { id: "a", customer: "Hausverwaltung Sonnenhof", number: "RE-2026-0142", project: "BV Lindenallee 12", date: "03.12.2026", status: { tone: "info", label: "Offen" }, due: "17.12.2026", total: 839.31 },
  { id: "b", customer: "Wohnbau Nord GmbH", number: "RE-2026-0139", date: "15.11.2026", status: { tone: "error", label: "Überfällig" }, due: "29.11.2026", total: 1986.11 },
  { id: "c", customer: "Klaus Beispiel", number: "RE-2026-0137", date: "10.10.2026", status: { tone: "attention", label: "Teilweise bezahlt" }, due: "24.10.2026", total: 1986.11, open: 1191.67, kind: "Abschlag" },
  { id: "d", customer: "Anna Musterfrau", number: "Noch ohne Nummer", date: "24.11.2026", status: { tone: "muted", label: "Entwurf" }, total: 302.14, standard: true },
  { id: "e", customer: "Dr. Peter Testmann", number: "RE-2026-0131", date: "01.10.2026", status: { tone: "success", label: "Bezahlt" }, total: 261.8 },
];

const EXTREME: SampleInvoice[] = [
  {
    id: "x1",
    customer: "Wohnungsbaugenossenschaft Rheinland-Pfälzische Gemeinnützige Siedlungsgesellschaft mbH & Co. KG, Niederlassung Ludwigshafen am Rhein",
    number: "RE-2026-000000012345-NACHTRAG-ÄNDERUNGSRECHNUNG",
    project: "Sanierung Mehrfamilienhaus Friedrich-Ebert-Straße 123–127, 3. Bauabschnitt, Heizungs-, Lüftungs- und Sanitärinstallation",
    date: "31.12.2026",
    status: { tone: "attention", label: "Teilweise bezahlt" },
    due: "31.12.2026",
    total: 1234567890.12,
    open: 987654321.98,
    kind: "Schlussrechnung",
    standard: true,
  },
  { id: "x2", customer: "buchhaltung.rechnungseingang.zentralverwaltung@wohnungsbaugenossenschaft-rheinland-pfalz.example", number: "RE-2026-0001", date: "01.01.2026", status: { tone: "error", label: "Überfällig" }, due: "15.01.2026", total: 0.01 },
  { id: "x3", customer: "Ö", number: "R1", date: "02.01.2026", status: { tone: "success", label: "Bezahlt" }, total: 99999999.99 },
  { id: "x4", customer: "", number: "Noch ohne Nummer", date: "05.12.2026", status: { tone: "muted", label: "Entwurf" }, total: 0 },
];

const SECTIONS = [
  ["grundlagen", "Farben und Schrift"],
  ["kennzahlen", "Kennzahlen"],
  ["arbeitsliste", "Arbeitsliste"],
  ["navigation", "Navigation"],
  ["tabelle", "Tabelle"],
  ["status", "Status"],
  ["knoepfe", "Knöpfe und Menüs"],
  ["formular", "Formular"],
  ["hinweise", "Hinweise"],
  ["zustaende", "Zustände"],
  ["dialoge", "Dialog und Blatt"],
] as const;

export function StyleguideContent() {
  usePageCrumb("Musterseite");
  const extreme = useSearchParams().get("daten") === "extrem";
  const invoices = extreme ? EXTREME : NORMAL;
  const [filter, setFilter] = useState<"all" | "open" | "overdue" | "paid" | "draft">("all");
  const [query, setQuery] = useState("");
  const [amount, setAmount] = useState<number | undefined>(1250.5);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [page, setPage] = useState(1);

  const columns: DataTableColumn<SampleInvoice>[] = [
    {
      key: "invoice",
      header: "Rechnung",
      render: (row) => (
        <PrimaryCell
          title={row.customer ? row.customer : <span className="text-ink-muted">Noch kein Empfänger</span>}
          href={`#${row.id}`}
          sub={[row.number, row.project].filter(Boolean).join(", ")}
          aside={<>{row.kind && <KindBadge>{row.kind}</KindBadge>}{row.standard && <DashedBadge title="Vorlage für neue Rechnungen">Standard</DashedBadge>}</>}
        />
      ),
    },
    { key: "date", header: "Datum", width: "7.5rem", render: (row) => <span className="whitespace-nowrap tabular-nums">{row.date}</span> },
    {
      key: "status",
      header: "Status",
      width: "10.5rem",
      render: (row) => (
        <span className="flex flex-col items-start gap-1 max-md:items-end">
          <StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>
          {row.due && <span className="font-sans text-base whitespace-nowrap text-ink-muted tabular-nums">fällig {row.due}</span>}
        </span>
      ),
    },
    {
      key: "total",
      header: "Betrag",
      numeric: true,
      width: "9.5rem",
      render: (row) => (
        <span className="flex flex-col items-end">
          <span className="font-sans text-xl font-medium text-ink">{money(row.total)}</span>
          {row.open !== undefined && <span className="font-sans text-base text-ink-muted">{money(row.open)} offen</span>}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Aktionen",
      hideHeader: true,
      width: "5.5rem",
      mobile: "corner",
      render: (row) => (
        <span className="flex justify-end">
          <OverflowMenu
            label={`Weitere Aktionen für ${row.number}, ${row.customer || "Noch kein Empfänger"}`}
            items={[
              { kind: "link", label: "Öffnen", href: `#${row.id}` },
              { label: "Als bezahlt markieren", onSelect: () => undefined },
              { label: "Duplizieren", onSelect: () => undefined },
              { kind: "separator" },
              { label: "Rechnung löschen …", tone: "danger", onSelect: () => setConfirmOpen(true) },
            ]}
          />
        </span>
      ),
    },
  ];

  return (
    <Page>
      <PageHeader
        title="Musterseite"
        description="Alle Bausteine von Helferlein mit erfundenen Daten. Nur im Entwicklungsmodus erreichbar, nirgends verlinkt."
        actions={(
          <>
            <LinkButton href={extreme ? "/styleguide" : "/styleguide?daten=extrem"}>{extreme ? "Normale Daten" : "Extremdaten"}</LinkButton>
            <Button variant="primary" onClick={() => setPanelOpen(true)}>Hauptaktion</Button>
          </>
        )}
      />

      <nav aria-label="Inhalt der Musterseite" className="-mt-4 flex flex-wrap gap-x-5 gap-y-2 font-sans text-lg">
        {SECTIONS.map(([id, label]) => <TextLink key={id} href={`#${id}`}>{label}</TextLink>)}
      </nav>

      <StatusNote tone="info" title="Regeln in einem Satz">
        Eine fast schwarze Hauptaktion je Ansicht (hier „Hauptaktion“; „Neue Rechnung“ oben wird dann zum weißen Nebenknopf), Material bündig auf Haarlinien, Status immer als Wort.
      </StatusNote>

      <Section headingId="grundlagen" title="Farben und Schrift" summary="Ruhige weiße Flächen, Haarlinien statt Kästen, Farbe nur für Zustände. Schrift: macOS-Systemschrift, sonst Inter.">
        <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2">
          <ul aria-label="Flächen und Linien" className="flex flex-col border-t border-line">
            <Swatch className="bg-surface" name="surface" use="Seite, Kopfleiste, Karten" />
            <Swatch className="bg-surface-rail" name="surface-rail" use="Seitenleiste" />
            <Swatch className="bg-surface-subtle" name="surface-subtle" use="Zeile unter dem Zeiger, Leerzustand" />
            <Swatch className="bg-surface-muted" name="surface-muted" use="Spur der Segmentsteuerung, Flächen in Zeilen" />
            <Swatch className="bg-surface-selected" name="surface-selected" use="Gewählter Eintrag der Seitenleiste" />
            <Swatch className="bg-line" name="line" use="Haarlinien" />
            <Swatch className="bg-fill" name="fill" use="Hauptaktion (fast schwarz)" />
          </ul>
          <ul aria-label="Zustandsfarben" className="flex flex-col border-t border-line">
            <Swatch className="bg-success-tint" name="success" use="Bezahlt, erledigt, gültig" ink="text-success-ink" />
            <Swatch className="bg-warn-tint" name="warn" use="Wartet, bald fällig, teilweise bezahlt" ink="text-warn-ink" />
            <Swatch className="bg-danger-tint" name="danger" use="Überfällig, fehlgeschlagen" ink="text-danger-ink" />
            <Swatch className="bg-info-tint" name="info" use="Offen beim Kunden, geplant, läuft von selbst" ink="text-info-ink" />
            <Swatch className="bg-neutral-tint" name="neutral" use="Entwurf, inaktiv" ink="text-ink-secondary" />
          </ul>
        </div>
        <ul aria-label="Schriftgrößen" className="flex flex-col border-t border-line">
          <TypeRow token="text-display-xl 34/40" sample={<span className="text-display-xl font-semibold tracking-display text-ink">Rechnungen</span>} />
          <TypeRow token="text-display 28/34" sample={<span className="text-display font-semibold tracking-display text-ink">Großer Seitentitel</span>} />
          <TypeRow token="text-title 20/26" sample={<span className="text-title font-semibold tracking-title text-ink">Abschnittstitel</span>} />
          <TypeRow token="text-2xl 17/24" sample={<span className="text-2xl font-medium text-ink">Name in einer Zeile</span>} />
          <TypeRow token="text-xl 15/22" sample={<span className="text-xl text-ink-muted">Beschreibung unter dem Seitentitel</span>} />
          <TypeRow token="text-lg 15/22" sample={<span className="text-lg text-ink-body">Fließtext, Felder, Tabellenzellen</span>} />
          <TypeRow token="text-base 14/20" sample={<span className="text-base text-ink-muted">Bezeichnungen, Unterzeilen, Hinweise</span>} />
          <TypeRow token="font-mono" sample={<span className="font-mono text-lg text-ink-body">DE02 1203 0000 0000 2020 51</span>} />
        </ul>
      </Section>

      <Section headingId="kennzahlen" title="Kennzahlen" summary="Ein bündiges Band, keine Kacheln. Farbe nur, wenn die Zahl etwas verlangt; ein Klick öffnet die passende Liste.">
        <KeyFigures
          items={extreme
            ? [
              { label: "Offene Forderungen aus allen laufenden Bauvorhaben", value: money(1234567890.12), hint: "9.999 Rechnungen, davon 4.321 aus Abschlagsrechnungen", href: "#tabelle" },
              { label: "Überfällig", value: money(987654321.98), tone: "error", hint: "1.234 Rechnungen", href: "#tabelle" },
              { label: "Fällig in 7 Tagen", value: money(0), hint: "Keine" },
              { label: "Eingegangen diesen Monat", value: money(99999999.99), tone: "ok" },
            ]
            : [
              { label: "Offene Forderungen", value: money(11440.34), hint: "13 Rechnungen", href: "#tabelle" },
              { label: "Überfällig", value: money(6832.9), tone: "error", hint: "9 Rechnungen", href: "#tabelle" },
              { label: "Fällig in 7 Tagen", value: money(839.31), tone: "attention", hint: "1 Rechnung" },
              { label: "Eingegangen diesen Monat", value: money(2250) },
            ]}
        />
      </Section>

      <Section headingId="arbeitsliste" title="Arbeitsliste" summary="ListRows für das, was zu tun ist: Name links, Betrag und Status rechts, höchstens eine kleine Aktion. Hat eine Zeile eine Aktion, halten alle Zeilen ihren Platz frei; Beträge bleiben in einer Spalte." link={{ href: "#tabelle", label: "Alle Rechnungen" }}>
        {invoices.length ? (
          <ListRows label="Zu tun">
            {invoices.slice(0, 3).map((row) => (
              <ListRow
                key={row.id}
                href={`#${row.id}`}
                lead={<StatusDot tone={row.status.tone} />}
                title={row.customer || <span className="text-ink-muted">Noch kein Empfänger</span>}
                sub={`${row.number}${row.due ? `, fällig seit ${row.due}` : ""}`}
                value={money(row.open ?? row.total)}
                status={<StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>}
                action={row.status.tone === "error" ? <LinkButton size="sm" href={`#${row.id}`} aria-label={`Zahlungserinnerung für ${row.number}, ${row.customer || "Noch kein Empfänger"}`}>Zahlungserinnerung</LinkButton> : undefined}
              />
            ))}
          </ListRows>
        ) : null}
        <ListRows label="Weiterführen">
          {invoices.filter((row) => row.status.tone === "muted").slice(0, 2).map((row) => (
            <ListRow
              key={`draft-${row.id}`}
              href={`#${row.id}`}
              lead={<StatusDot tone="muted" />}
              title={row.customer || "Ohne Empfänger"}
              sub={`Rechnungsentwurf, zuletzt bearbeitet am ${row.date}`}
              value={money(row.total)}
              status={<StatusPill tone="muted">Entwurf</StatusPill>}
              // `cue`: says where the row leads when the row itself is the action; no second control.
              cue={<>Weiter ausfüllen<HugeiconsIcon icon={ArrowRight02Icon} size={12} /></>}
            />
          ))}
        </ListRows>
      </Section>

      <Section headingId="navigation" title="Navigation" summary="Seiten eines Bereichs als Reiter mit eigener Adresse (NavTabs), direkt unter der Kopfleiste; der aktuelle Reiter trägt aria-current. Tastenkürzel als ruhiger Hinweis (Kbd).">
        <NavTabs
          label="Belege (Beispiel)"
          current="angebote"
          items={(extreme
            ? [
              { key: "rechnungen", label: "Rechnungen und Abschlagsrechnungen aller Bauvorhaben", count: 9999 },
              { key: "angebote", label: "Angebote", count: 0 },
              { key: "gutschriften", label: "Gutschriften und Stornos" },
              { key: "serien", label: "Serienrechnungen" },
              { key: "erklaerungen", label: "Fachunternehmer\u00ADerklärungen" },
            ]
            : [
              { key: "rechnungen", label: "Rechnungen" },
              { key: "angebote", label: "Angebote" },
              { key: "gutschriften", label: "Gutschriften", title: "Gutschriften und Stornos" },
              { key: "serien", label: "Serienrechnungen", title: "Wiederkehrende Rechnungen" },
              { key: "erklaerungen", label: "Erklärungen", title: "Fachunternehmererklärungen" },
            ]).map((item) => ({ ...item, href: `#navigation-${item.key}` }))}
        />
        <p className="max-w-reading font-sans text-lg text-ink-body">
          Schnellzugriff: <Kbd>⌘K</Kbd> auf dem Mac, <Kbd>Strg K</Kbd> sonst, oder „Suchen“ in der Kopfleiste. Findet Belege nach Nummer, Kunde oder Bauvorhaben, Kunden nach Namen, jede Seite und die Aktionen Neue Rechnung, Neues Angebot, Neuer Kunde. <Kbd>↑</Kbd> <Kbd>↓</Kbd> wählen, <Kbd>↵</Kbd> öffnet, <Kbd>Esc</Kbd> schließt.
        </p>
      </Section>

      <Section headingId="tabelle" title="Tabelle" summary="DataTable: ganze Zeile öffnet die Rechnung, Summe darunter, seltene Aktionen hinter „…“. Unter 768 px kompakte Blöcke.">
        <div className="flex flex-col gap-4">
          <FilterChips
            label="Zahlungsstatus"
            value={filter}
            onChange={setFilter}
            options={[
              { key: "all", label: "Alle", count: extreme ? 9999 : 24 },
              { key: "open", label: "Offen", count: extreme ? 4321 : 13 },
              { key: "overdue", label: "Überfällig", count: extreme ? 1234 : 9 },
              { key: "paid", label: "Bezahlt", count: extreme ? 4444 : 9 },
              { key: "draft", label: "Entwürfe", count: extreme ? 0 : 2 },
            ]}
          />
          <FilterBar label="Rechnungen filtern" reset={{ active: query !== "", label: "Zurücksetzen", onReset: () => setQuery("") }}>
            <FilterControl width="grow">
              <Field label="Suchen" hideLabel><SearchInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Kunde, Nummer oder Bauvorhaben" /></Field>
            </FilterControl>
            <FilterControl width="sm">
              <Field label="Zeitraum" hideLabel>
                <Select defaultValue="all"><option value="all">Alle Zeiträume</option><option value="month">Dieser Monat</option></Select>
              </Field>
            </FilterControl>
          </FilterBar>
        </div>
        <DataTable
          caption="Beispielrechnungen"
          columns={columns}
          rows={filter === "draft" && extreme ? [] : invoices}
          rowKey={(row) => row.id}
          rowHref={(row) => `#${row.id}`}
          footer={{
            invoice: <span className="font-sans text-lg font-medium text-ink">Summe <span className="font-normal text-ink-muted">{invoices.length} Rechnungen</span></span>,
            total: <span className="font-sans text-xl font-semibold text-ink">{money(invoices.reduce((sum, row) => sum + row.total, 0))}</span>,
          }}
          empty="Keine passende Rechnung. Ändern Sie die Suche, den Zeitraum oder den Status."
        />
        <Pagination
          total={extreme ? 9999 : 120}
          page={page}
          pageSize={50}
          unit="Rechnungen"
          onPageChange={setPage}
          labels={{ nav: "Beispielseiten", page: (p, pages) => `Seite ${p} von ${pages}`, previous: "Zurück", next: "Weiter" }}
        />
      </Section>

      <Section headingId="status" title="Status" summary="Immer ein Wort; die Farbe wiederholt nur, was das Wort sagt.">
        <ul aria-label="Statusfarben" className="flex flex-col border-t border-line">
          <StatusRow tone="success" word="Bezahlt" use="Bezahlt, erledigt, angenommen, gültig" />
          <StatusRow tone="attention" word="Teilweise bezahlt" use="Wartet, bald fällig, teilweise, prüfen" />
          <StatusRow tone="error" word="Überfällig" use="Überfällig, fehlgeschlagen, ungültig" />
          <StatusRow tone="info" word="Offen" use="Beim Kunden, geplant, läuft von selbst" />
          <StatusRow tone="muted" word="Entwurf" use="Entwurf, inaktiv, archiviert" />
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <KindBadge>Abschlag</KindBadge>
          <KindBadge>Storno</KindBadge>
          <DashedBadge title="Vorlage für neue Rechnungen">Standard</DashedBadge>
          <span className="inline-flex items-center gap-2 font-sans text-lg text-ink-body"><StatusDot tone="success" />Lokal gespeichert</span>
        </div>
      </Section>

      <Section headingId="knoepfe" title="Knöpfe und Menüs" summary="40 px für Seitenaktionen, 32 px in Zeilen. Die Hauptaktion steht oben im Seitenkopf; alles andere ist weiß oder leise. Rot nur im Löschdialog.">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button>Als PDF speichern</Button>
            <Button variant="ghost">Vorschau</Button>
            <Button variant="quiet">Zurücksetzen</Button>
            <Button disabled>Nicht verfügbar</Button>
            <IconButton label="Kunde auswählen"><HugeiconsIcon icon={UserGroupIcon} size={16} /></IconButton>
            <OverflowMenu
              label="Weitere Aktionen für die Musterrechnung"
              items={[
                { kind: "link", label: "Öffnen", href: "#knoepfe" },
                // An entry that moves the focus keeps it there (the menu does not hand it back to its button).
                { label: "Zahlung erfassen", onSelect: () => requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("styleguide-payment")?.focus())) },
                { label: "Duplizieren", onSelect: () => undefined },
                { label: "Zahlungserinnerung schreiben", onSelect: () => undefined },
                { kind: "separator" },
                { label: "Rechnung löschen …", tone: "danger", onSelect: () => setConfirmOpen(true) },
              ]}
            />
          </div>
          <div className="w-60"><Input id="styleguide-payment" inputMode="decimal" aria-label="Zahlungsbetrag (Ziel von „Zahlung erfassen“ im Menü)" placeholder="Betrag" /></div>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm">Zeilenaktion</Button>
            <LinkButton size="sm" href="#knoepfe">Zahlungserinnerung</LinkButton>
            <Button size="sm" variant="ghost">Leise</Button>
          </div>
        </div>
      </Section>

      <Section headingId="formular" title="Formular" summary="Karten nur für zusammengehörige Felder. Bezeichnung darüber, Hinweis oder Fehler darunter, alles speichert sofort.">
        <Card>
          <CardZone>
            <FormSection title="Rechnungsempfänger" description="Diese Angaben erscheinen im Anschriftenfeld der Rechnung.">
              <Field label="Name"><Input defaultValue={extreme ? EXTREME[0].customer : "Hausverwaltung Sonnenhof"} /></Field>
              <Field label="E-Mail für Rechnungen" hint="Für den Versand als E-Rechnung.">
                <Input type="email" defaultValue={extreme ? EXTREME[1].customer : "rechnung@sonnenhof.example"} />
              </Field>
              <Field label="Zahlungsziel">
                <Select defaultValue="14"><option value="7">7 Tage</option><option value="14">14 Tage</option><option value="30">30 Tage</option></Select>
              </Field>
              <Field label="Betrag netto" error={extreme ? "Bitte einen Betrag über 0 € eingeben." : undefined}>
                <DecimalInput value={extreme ? 0 : amount} onValueChange={setAmount} decimalPlaces={2} />
              </Field>
              <Field label="Notiz" className="@md:col-span-2"><Textarea rows={3} defaultValue={extreme ? EXTREME[0].project : "Bitte Rechnung zusätzlich per Post."} /></Field>
              <div className="@md:col-span-2"><Choice label="Als Standard für neue Rechnungen verwenden" hint="Neue Rechnungen übernehmen dann Empfänger und Zahlungsziel." /></div>
            </FormSection>
          </CardZone>
          <CardZone>
            <Disclosure title="Buchhaltung" summary="Konten und Steuerschlüssel für den Export. Nur ändern, wenn Ihr Steuerbüro das verlangt.">
              <KeyValueList
                variant="leader"
                items={[
                  { label: "Erlöskonto", value: "8400" },
                  { label: "Steuerschlüssel", value: "3", hint: "Umsatzsteuer 19 %" },
                  { label: "Leitweg-ID", value: extreme ? "991-0123456789012345678901234567890-12" : "991-01234-56" },
                ]}
              />
            </Disclosure>
          </CardZone>
        </Card>
        <Card className="max-w-sm">
          <CardZone>
            <KeyValueList items={[
              { label: "Netto", value: money(extreme ? 1037452008.5 : 1050.84) },
              { label: "Umsatzsteuer 19 %", value: money(extreme ? 197115881.62 : 199.66) },
              { label: "Gesamt", value: money(extreme ? 1234567890.12 : 1250.5), emphasis: true },
            ]} />
          </CardZone>
        </Card>
      </Section>

      <Section headingId="hinweise" title="Hinweise" summary="StatusNote im Ablauf: getönte Fläche, kein Einblenden. Ein Fehler unterbricht und wird vorgelesen.">
        <div className="flex flex-col gap-3">
          <StatusNote tone="ok" title="E-Rechnung geprüft">Die XRechnung ist gültig und kann versendet werden.</StatusNote>
          <StatusNote tone="attention" title="Sicherung ist 14 Tage alt">Legen Sie eine neue Datensicherung an, bevor Sie größere Änderungen machen.</StatusNote>
          <StatusNote tone="error" title="Prüfung fehlgeschlagen" action={<Button size="sm">Erneut prüfen</Button>}>
            {extreme ? "BR-DE-15: Das Element „Buyer reference“ (BT-10) muss übermittelt werden. Leitweg-ID 991-0123456789012345678901234567890-12 ist ungültig." : "Die Leitweg-ID fehlt. Tragen Sie sie beim Kunden ein."}
          </StatusNote>
          <StatusNote tone="info">Rechnungen ab 250 € brauchen die vollständige Anschrift des Empfängers.</StatusNote>
        </div>
      </Section>

      <Section headingId="zustaende" title="Zustände" summary="Leer: ein Satz und höchstens eine Aktion. Laden: ruhige Platzhalter. Fehler: was passiert ist, was es heißt, ein Ausweg.">
        <div className="grid gap-6 lg:grid-cols-2">
          <EmptyState icon={UserGroupIcon} title="Noch keine Kunden" description="Kunden entstehen auch automatisch aus Ihren Rechnungen." action={<Button>Kunden anlegen</Button>} />
          <EmptyState icon={CheckmarkCircle02Icon} title="Alles erledigt" description="Keine überfälligen Rechnungen, keine offenen Entwürfe." />
          <ErrorState title="Die Daten konnten nicht gelesen werden" description="Es wurde nichts überschrieben. Ihre Originaldaten bleiben erhalten." action={<Button>Erneut versuchen</Button>} />
          <LoadingState rows={3} />
        </div>
        <p className="max-w-reading font-sans text-lg text-ink-muted">
          Wiederherstellung (unlesbare oder neuere Daten) zeigt die App selbst an (<code className="font-mono text-base">StorageBoundary</code>): Hinweiswort, Titel, der Satz „nichts wurde überschrieben“ und nummerierte Schritte.
        </p>
      </Section>

      <Section headingId="dialoge" title="Dialog und Blatt" summary="Dialog für eine Ja/Nein-Frage, Blatt für eine kleine Aufgabe neben der Seite.">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setConfirmOpen(true)}>Dialog öffnen</Button>
          <Button onClick={() => setPanelOpen(true)}>Blatt öffnen</Button>
        </div>
      </Section>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => setConfirmOpen(false)}
        title="Rechnung löschen?"
        description="Die Rechnung RE-2026-0142 wird aus Helferlein entfernt."
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        warningLabel="Das lässt sich nicht rückgängig machen."
        variant="danger"
      />

      <SidePanel
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        title="Zahlung erfassen"
        description="Für RE-2026-0142, Hausverwaltung Sonnenhof. Offen: 839,31 €."
        footer={(
          <>
            <Button onClick={() => setPanelOpen(false)}>Abbrechen</Button>
            <Button variant="primary" onClick={() => setPanelOpen(false)}>Zahlung speichern</Button>
          </>
        )}
      >
        <Field label="Betrag"><DecimalInput value={839.31} onValueChange={() => undefined} decimalPlaces={2} /></Field>
        <Field label="Eingegangen am"><Input type="date" defaultValue="2026-12-05" /></Field>
        <Field label="Zahlungsart"><Select defaultValue="transfer"><option value="transfer">Überweisung</option><option value="cash">Bar</option></Select></Field>
      </SidePanel>
    </Page>
  );
}

function Swatch({ className, name, use, ink }: { className: string; name: string; use: string; ink?: string }) {
  return (
    <li className="flex min-h-14 items-center gap-4 border-b border-line py-2.5">
      <span aria-hidden className={`size-9 shrink-0 rounded-card-sm border border-line ${className}`} />
      <span className="flex min-w-0 flex-col">
        <span className={`font-mono text-base ${ink ?? "text-ink"}`}>{name}</span>
        <span className="font-sans text-base text-ink-muted">{use}</span>
      </span>
    </li>
  );
}

function TypeRow({ token, sample }: { token: string; sample: ReactNode }) {
  return (
    <li className="flex flex-col gap-1 border-b border-line py-3 font-sans sm:flex-row sm:items-baseline sm:gap-6">
      <span className="shrink-0 font-mono text-base text-ink-muted sm:w-52">{token}</span>
      <span className="min-w-0">{sample}</span>
    </li>
  );
}

function StatusRow({ tone, word, use }: { tone: Tone; word: string; use: string }) {
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-6 gap-y-2 border-b border-line py-2.5">
      <span className="flex w-64 shrink-0 items-center gap-3">
        <StatusPill tone={tone}>{word}</StatusPill>
        <StatusPill tone={tone} appearance="dot">{word}</StatusPill>
      </span>
      <span className="font-sans text-base text-ink-muted">{use}</span>
    </li>
  );
}
