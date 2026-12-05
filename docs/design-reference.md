# Designreferenz für Helferlein

Stand: 05.12.2026. Die Oberfläche folgt dem **hellen Overwatch-Design** (Overwatch-Spezifikation `DESIGN.md`, Tokens aus
HumaifyID). Übernommen sind die Prinzipien und Maße: ruhige weiße Flächen, Haarlinien statt Kästen, Material bündig auf
der Seite, eine starke Schrifthierarchie aus wenigen Stufen, Farbe nur für Zustände, eine fast schwarze Hauptaktion je
Ansicht. Nicht übernommen sind Inhalte, Navigation, Marke und Texte von Overwatch. Helferlein ist eine lokale
Rechnungs-App für einen kleinen Handwerksbetrieb; Schrift und Ziele sind deshalb eine Stufe größer (Abweichung 2).

Alle Bausteine stehen in ihren Zuständen auf der **Musterseite `/styleguide`** (nur im Entwicklungsserver, nirgends
verlinkt; der Produktionsbuild antwortet 404). `?daten=extrem` zeigt sie mit Extremdaten. Die Pilotseiten für die Muster
sind `/dashboard` (Übersicht) und `/invoices` (Rechnungsliste).

Die Gestaltung bis Version 1.4.1 (Palermo) steht in der Git-Historie dieser Datei. Die Token-**Namen** (`ink`,
`surface`, `line` …) stammen von dort und bleiben, damit jede Seite ihre Klassen behält; Werte und Maße sind neu.

## Wo was liegt

| Bereich | Datei |
| --- | --- |
| Tokens: Farben, Radien, Schatten, Schriftstufen, Maße des Rahmens | `src/app/platform-theme.css` |
| Systemschrift auf dem Mac, Schriftgröße der App (`data-ui-scale`), Fokus, Druckfläche `.invoice-paper` | `src/app/globals.css` |
| Grundbausteine (Button, Dialog, Sheet, Menü, Feld …) | `src/components/platform/*` |
| App-Bausteine (Seite, Listen, Tabelle, Status, Formular, Zustände) | `src/components/ui/*` |
| Rahmen: Seitenleiste, Kopfleiste, Navigation | `src/components/shell/*` |
| Wiederherstellung bei unlesbaren Daten, Speicherstand | `src/components/StorageBoundary.tsx`, `src/components/StorageStatus.tsx` |
| Musterseite | `src/app/styleguide/*` |

## Rahmen

| Teil | Maß und Regel |
| --- | --- |
| Seitenleiste | 256 px (`--shell-sidebar`), ab 960 px Fensterbreite (`shell:`), volle Höhe ab Fensteroberkante, `surface-rail`, Linie rechts. Oben das Logo (führt zur Übersicht), dann drei Gruppen: Arbeit („Übersicht, Rechnungen, Angebote, Kunden, E-Mail, Produkte und Leistungen“), „Weitere Dokumente“, „Verwaltung“. Unten die Erinnerung an die Datensicherung und der Speicherstand. Einträge 36 px, 15 px, gewählt `surface-selected`. |
| Kopfleiste | 56 px (`--shell-header`), klebt oben, deckend weiß, Linie unten. Links der Ort (Eintrag der Seitenleiste, dahinter das Objekt über `usePageCrumb`), rechts **„Neue Rechnung“** auf jeder Seite. |
| „Neue Rechnung“ | Fast schwarz, solange die Seite selbst keine gefüllte Aktion zeigt. Zeigt die Seite einen sichtbaren `variant="primary"`/`"dark"` (Attribut `data-variant`), setzt der Rahmen `data-page-primary` an `<html>` und der Knopf wird weiß (`globals.css`). So bleibt es bei einer Hauptaktion je Ansicht. Seiten bauen keinen eigenen „Neue Rechnung“-Knopf (Ausnahme: Leerzustand der Rechnungsliste). |
| Großer Titel | Der Seitentitel (28/34) steht im Inhalt. Auf Listenseiten (Pfad = Eintrag der Seitenleiste) bleibt der Ort in der Kopfleiste unsichtbar, solange der Titel zu sehen ist, und blendet ein, sobald er unter der Kopfleiste verschwindet (Apple „Large Title“, nur `opacity`, 150 ms). |
| Textkante | `--page-inline`: 32 px, unter 960 px 20 px. Inhalt beginnt 32 px unter der Kopfleiste. Listen, Tabellen und Kennzahlen sind bündige Bänder von der Linie der Seitenleiste bis zum Fensterrand; ihr Text steht auf der Textkante. |
| Seitenbreite | `Page width="work"` (Standard, bis 1200 px: Listen, Übersichten, Einstellungen), `"narrow"` (880 px: Formulare), `"full"` (Arbeitsflächen mit Vorschau). Lesetext höchstens 736 px (`max-w-reading`). Die Seite steht links auf der Textkante. |
| Unter 960 px | Menüknopf und Logo-Zeichen links in derselben Kopfleiste, Navigation als Blatt von links (320 px), Speicherstand als Punkt. Kein zweites Band. |
| Fenster | Mindestfenster 1024 × 700 ohne waagrechtes Scrollen; geprüft bis 390 px Breite. Klebende Elemente einer Seite nutzen `top-[calc(var(--shell-header)+1rem)]`. |

Erhalten bleiben für Druck und Editor: `app-frame`, `app-main-column`, `app-main`, `app-page-wrapper`, `#inhalt`, der
Sprunglink „Zum Inhalt springen“ und `usePageCrumb`.

## Zuordnung der Tokens

| Helferlein | Overwatch-Rolle | Wert |
| --- | --- | --- |
| `ink` | text-primary | `#18181a` |
| `ink-body` | Lesetext in Zellen und Absätzen | `#4f4f52` |
| `ink-secondary`, `ink-muted` | text-secondary (Abweichung 1) | `#636363` |
| `ink-soft` | leise Marken neben einer Bezeichnung | `#787878` |
| `ink-faint` | Platzhalter (3,5 : 1) | `#8a8a8a` |
| `ink-disabled` | text-quaternary | `#b4b4b4` |
| `surface` | bg-base (Seite, Kopfleiste, Karten) | `#ffffff` |
| `surface-rail` | Seitenleiste | `#f9f9f9` |
| `surface-subtle` | Zeile unter dem Zeiger, Leerzustand | `#f9f9fa` |
| `surface-muted` | fill-secondary (Spur der Segmentsteuerung) | `#f3f3f4` |
| `surface-selected`, `surface-pressed` | gewählter Eintrag, gedrückt | `#ececed`, `#e5e5e6` |
| `line`, `line-strong` | Haarlinie, gestrichelte Kennzeichen | `#e8e8e8`, `#d4d4d8` |
| `fill`, `fill-hover` | Hauptaktion | `#18181a`, `#2c2c2e` |
| `success`, `warn`, `danger`, `info` mit `-ink`, `-line`, `-tint` | Grün, Amber, Rot, Blau (Basis, dunkle Schriftstufe, Linie, Tönung) | oklch, siehe Datei |
| `neutral-tint` | Grau für Entwurf | `#f1f1f2` |
| `ring` | Fokus (Abweichung 3) | `oklch(55% 0.2 260)` |
| `shadow-low`, `-medium`, `-high`, `-control` | Knopf, Karte, Menü/Dialog, Feld; jeder Schatten bringt seine 1-px-Kante mit | siehe Datei |
| Radien `micro, sm, md, lg, card-sm, card, pill` | 4, 6, 8, 10, 12, 16, rund | |

### Schriftstufen

| Klasse | Größe/Zeile | Verwendung |
| --- | --- | --- |
| `text-display-xl` | 34/40 | die eine große Zahl |
| `text-display` | 28/34, `tracking-display`, halbfett | Seitentitel, Kennzahlen |
| `text-title` | 20/26, `tracking-title`, halbfett | Abschnittstitel |
| `text-2xl` | 17/24, mittel | Name in einer Listenzeile |
| `text-xl`, `text-lg` | 15/22 | Beschreibung, Fließtext, Felder, Zellen |
| `text-md`, `text-base` | 14/20 | Bezeichnungen, Unterzeilen, Spaltenköpfe, Hinweise |
| `text-xs`, `text-sm` | 13/18 | Kennzeichen |
| `text-2xs`, `text-3xs` | 11/14 | nur Marken |

Mac: Systemschrift (SF), sonst die gebündelte Inter (OFL); Roboto Mono für Maschinenwerte (IBAN, Leitweg-ID). Keine
Netzwerkschriften. Keine Großbuchstaben-Bezeichnungen.

### Farbsprache

| Ton (`StatusPill tone`) | Farbe | Bedeutung |
| --- | --- | --- |
| `success` | Grün | bezahlt, erledigt, angenommen, gültig |
| `attention` | Amber | wartet, bald fällig, teilweise bezahlt, prüfen |
| `error` | Rot | überfällig, fehlgeschlagen, ungültig |
| `info` | Blau | offen beim Kunden, geplant, läuft von selbst |
| `muted` | Grau | Entwurf, inaktiv, archiviert |

Status steht immer als Wort; die Farbe wiederholt nur, was das Wort sagt.

## Bausteine

| Baustein | Datei | Regel |
| --- | --- | --- |
| `Page`, `PageHeader`, `Section`, `SectionHeader` | `ui/Layout.tsx` | Seite = Kopf (Titel, ein Satz, Aktionen rechts, höchstens eine `primary`) und Abschnitte 40 px auseinander. `PageHeader variant="entity"` für ein Objekt. |
| `KeyFigures` | `ui/Layout.tsx` | Kennzahlen als bündiges Band, keine Kacheln; Ton färbt die Zahl, `href` öffnet die Liste. |
| `ListRows`, `ListRow` | `ui/List.tsx` | Arbeitslisten ohne Spaltenköpfe. Ganze Zeile ist ein Link und ein Tabstopp; höchstens eine kleine Aktion. Unter 640 px stehen Betrag und Status unter dem Titel. |
| `DataTable`, `PrimaryCell`, `Pagination` | `ui/DataTable.tsx` | Tabelle als Band auf Haarlinien, Zeilen ≥ 64 px. `rowHref` macht die ganze Zeile klickbar (Zeiger), die erste Zelle trägt den Link für die Tastatur. `footer` für Summen. Unter 768 px Blöcke; `mobile: "hide"` / `"corner"` für kompakte Blöcke. |
| `FilterChips`, `FilterBar`, `FilterControl`, `SearchInput` | `ui/FormLayout.tsx`, `ui/Input.tsx` | Status als Segmentsteuerung mit Zahlen, darunter Suche und Auswahlfelder; „Zurücksetzen“ nur bei aktivem Filter. |
| `StatusPill`, `StatusDot`, `KindBadge`, `DashedBadge` | `ui/Status.tsx` | siehe Farbsprache; `appearance="dot"` für dichte Stellen. |
| `Button`, `LinkButton`, `IconButton` | `ui/Button.tsx` | `md` 40 px, `sm` 32 px, auf Touch 44 px. `primary` fast schwarz (eine je Ansicht), `secondary` weiß mit Schatten, `ghost`/`quiet` leise, `danger` nur im Löschdialog. |
| `OverflowMenu` | `ui/Menu.tsx` | Seltenes hinter „…“; Löschen zuletzt nach Trenner, mit „…“ im Text und Rückfrage. |
| `ConfirmDialog`, `SidePanel` | `ui/Dialog.tsx`, `ui/Sheet.tsx` | Dialog für eine Ja/Nein-Frage; Blatt von rechts für eine kleine Aufgabe neben der Seite. |
| `Field`, `Input`, `Select`, `Textarea`, `DecimalInput`, `Choice`, `FormSection`, `FormPage`, `Card` | `ui/*` | Felder 40 px mit 15 px Text, Bezeichnung darüber, Hinweis oder Fehler darunter. Karten nur für zusammengehörige Felder oder eine Summe, nie um Listen. |
| `StatusNote`, `EmptyState`, `LoadingState`, `ErrorState` | `ui/Layout.tsx` | Hinweis im Ablauf ohne Einblenden; Leer: ein Satz, höchstens eine Aktion; Laden: statische Platzhalter; Fehler: was, was es heißt, ein Ausweg. |
| `Disclosure` | `ui/Disclosure.tsx` | Fortgeschrittenes (Buchhaltung) bleibt erreichbar, aber eingeklappt. |

## Seitenmuster

- **Übersicht** (`/dashboard`): Satz „N Punkte brauchen Ihre Aufmerksamkeit“, Kennzahlen-Band, „Zu tun“ (überfällig mit
  Zahlungserinnerung, fällige Serienrechnungen, Abzüge prüfen, Entwürfe), „Demnächst“, „Zuletzt bearbeitet“, darunter die
  Auswertung. Zahlen führen in die gefilterte Liste (`/invoices?status=overdue`).
- **Liste** (`/invoices`): Titel, ein Satz, Status-Segmente mit Zahlen, Suche, Zeitraum und Reihenfolge in einer Zeile,
  Tabelle mit ganzer Zeile als Link, Summe darunter. Der Status steht in der Adresse (`?status=`), damit „Zurück“ zur
  gleichen Liste führt.
- **Formular**: `FormPage` (880 px) mit `FormSection`s, Karten nur um zusammengehörige Felder; alles speichert sofort.
- **Objekt**: `PageHeader variant="entity"` mit Kürzel, Name und Status; Stammdaten als `KeyValueList leader`.
- **Arbeitsfläche** (Rechnungseditor): `Page width="full"`, Eingaben und Vorschau nebeneinander.

## Regeln

- Eine Fläche mit Schatten bekommt keinen zusätzlichen Rahmen. Trennung innerhalb einer Fläche über Haarlinien.
- Eine fast schwarze Hauptaktion je Ansicht. Keine Reihen aus drei oder mehr gleichrangigen Knöpfen.
- Material (Listen, Tabellen, Kennzahlen) steht bündig auf der Seite, nie in einer Karte.
- Angaben in einer Zeile trennt Abstand (`Facts`), kein „·“.
- Bewegung nur über `transform`/`opacity`, kurz (100 bis 200 ms auf `--ease-out`, Austritt kürzer). Inhalt wird nie
  eingeblendet; keine dauerhaften Animationen; bei reduzierter Bewegung keine.
- Texte deutsch, „Sie“, kurz; Knöpfe ein Verb.

## Bewusste Abweichungen von Overwatch

1. **Textkontrast.** Fließender Sekundärtext `#636363` (6 : 1 auf Weiß) statt der helleren Overwatch-Stufe; die App wird
   auch von älteren Nutzern gelesen.
2. **Größen.** Eine Stufe größer als Overwatch: Fließtext 15 px, Unterzeilen 14 px, Zeilen ≥ 64 px, Felder und Knöpfe
   40 px (Touch 44 px). Die Einstellung „Schriftgröße“ vergrößert zusätzlich alle Stufen (`data-ui-scale`).
3. **Fokus.** 2-px-Ring in Systemblau statt Tinte; auf weißen und grauen Flächen leichter zu finden.
4. **Feldkante.** Textfelder tragen `shadow-control` (Kante 10 %), damit sie als Feld erkennbar sind.
5. **Großer Titel im Inhalt.** Overwatch setzt den Titel klein in die Kopfleiste. Helferlein zeigt ihn groß im Inhalt
   („größer“, klarer Einstieg) und den Ort in der Kopfleiste erst, wenn der Titel weggescrollt ist.
6. **„Neue Rechnung“ statt „Neu“-Menü.** Es gibt eine Hauptaufgabe; sie steht direkt in der Kopfleiste. Keine Suche (⌘K)
   und kein einklappbarer Rahmen, solange es keine Suche über alle Bereiche gibt.
7. **Anrede „Sie“.** Overwatch nutzt intern „du“; Helferlein spricht wie bisher mit „Sie“.
8. **Karten.** Erlaubt für zusammengehörige Formularfelder und Summen (Overwatch: fast keine Karten).
9. **Kein Dunkelmodus.** Helferlein hatte nie einen; es wird keiner erfunden. Die Tokens sind dafür vorbereitet
   (`@custom-variant dark`), Werte fehlen.
10. **Druckfläche.** Rechnungsvorlagen, Fachunternehmererklärung und Briefe (`.invoice-paper`,
    `src/components/templates`) sind Kundendokumente und behalten ihre bisherige Schrift und Gestaltung.
11. **Kopfleiste deckend.** Keine Unschärfe hinter der Kopfleiste (keine dauerhafte GPU-Last).
12. **Rot für Löschen.** Rote Knöpfe `danger-solid` (5 : 1 mit weißer Schrift), nur im Löschdialog.
