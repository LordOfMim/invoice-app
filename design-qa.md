# Designprüfung Helferlein

Stand: 05.12.2026. Aktueller Auftrag: Neugestaltung nach dem hellen Overwatch-Design (Grundlage, Rahmen, Bausteine,
Musterseite, Pilotseiten Übersicht und Rechnungsliste). Regeln und Abweichungen stehen in
[design-reference.md](docs/design-reference.md). Die Abschnitte ab „Aktueller Prüfstatus (Oktober 2026)“ beschreiben die
frühere Palermo-Oberfläche und gelten für die neue Gestaltung nicht mehr.

## Overwatch-Light-Neugestaltung (Dezember 2026)

Geprüft im Entwicklungsserver (Browsermodus, `localStorage`), headless System-Chromium über Playwright, je ein neuer
Browserkontext, ausschließlich synthetische Daten (24 Rechnungen, 6 Kunden, Serienrechnungen, Abschläge; dazu ein
Extremdatensatz mit sehr langen deutschen Namen, unteilbaren Adressen, Beträgen über 1 Mrd. €, Ein-Buchstaben-Namen und
fehlenden Feldern). Kein Produktionsbuild, kein Electron-Fenster, kein Mac.

| Prüfung | Ergebnis |
| --- | --- |
| Fenster 1440 × 900, 1024 × 700, 390 × 844: `/dashboard`, `/invoices`, `/invoices?status=overdue`, `/styleguide`, `/styleguide?daten=extrem`, beide Pilotseiten mit Extremdaten | kein waagrechtes Scrollen der Seite und keiner inneren Fläche (gemessen) |
| Regression im neuen Rahmen bei 1440 und 1024: Kunden, Angebote, Einstellungen, Datensicherung, Rechnungseditor, Serienrechnungen, E-Mail, Gutschriften, Produkte, Export, Vorlagen, Schlagwörter, Fachunternehmererklärung | kein Überlauf, keine Seitenfehler |
| Tastatur Rechnungsliste: Reihenfolge Sprunglink → Seitenleiste → „Neue Rechnung“ → Status-Segmente → Suche → Zeitraum → Reihenfolge → je Zeile Name, dann „…“ | bestanden; ein Tabstopp je Zeile plus Menü, sichtbarer blauer Fokusring |
| Enter auf dem Namen und Klick irgendwo in der Zeile öffnen die Rechnung | bestanden |
| „…“-Menü je Status (offen, Entwurf, überfällig, bezahlt, teilweise bezahlt) mit Tastatur; Escape gibt den Fokus an den Auslöser zurück | Einträge wie vorher, bestanden |
| Als bezahlt / unbezahlt markieren, Duplizieren, Löschen mit Rückfrage (Abbrechen behält die Zeile), „Neue Rechnung“ aus der Kopfleiste | bestanden |
| Suche, Zeitraum, Reihenfolge, Zurücksetzen, Summenzeile, `?status=` aus der Übersicht und Rückschreiben in die Adresse | bestanden |
| Eine Hauptaktion je Ansicht: „Neue Rechnung“ schwarz auf Übersicht und Liste, weiß auf Seiten mit eigener Hauptaktion (Editor, Musterseite) | bestanden |
| Konsole | keine Fehler (die frühere 404 war `/favicon.ico`; das Layout verweist jetzt auf `/icon.png`) |
| `npx tsc --noEmit`, `npx eslint` auf allen geänderten Dateien | bestanden |

Kontrast (gemessen im Browser aus den Tokens): Sekundärtext auf Weiß 6,0 : 1, auf `surface-muted` 5,4 : 1, auf der
Seitenleiste 5,7 : 1; Lesetext 8,2 : 1; Statusschrift auf ihrer Tönung grün 8,3, amber 6,6, rot 7,6, blau 7,0, grau
5,3 : 1; Links 7,7 : 1; Fokusring 5,0 : 1; Weiß auf der Hauptaktion 17,7 : 1, auf Rot 5,4 : 1. Nur Platzhalter liegen
bei 3,5 : 1 (sie tragen keine Pflichtinformation; jedes Feld hat eine Bezeichnung). Bilder:
`../evidence/design-wip/after/`.

Nicht geprüft: Systemschrift und Fensterleiste auf einem echten Mac, Electron-Fenster, Produktionsbuild
(`npm run build:app`), Bildschirmleser mit Sprachausgabe, physisches Touch-Gerät, Druck (die Druckfläche wurde nicht
geändert).

## Aktueller Prüfstatus (Oktober 2026)

Die folgenden Abschnitte dokumentieren die bereits abgeschlossene Oberflächeniteration bis `8603538`. Die anschließende Speicher-/Migration-/E-Rechnungsprüfung vom 28.10.2026 wird durch Codex durchgeführt; nach dem Nutzerwiderruf wurde Claude nicht mehr beauftragt. Neue Nachweise stehen in [offline-performance.md](docs/offline-performance.md), [macOS-upgrade.md](docs/macOS-upgrade.md) und [einvoice.md](docs/einvoice.md). Die ältere Claude-Abnahme erstreckt sich nicht auf diese neuen Laufzeitänderungen.

Implementierung, Funktionsprüfung und die unabhängige visuelle Claude-Abnahme der vorherigen Oberfläche sind abgeschlossen. **Claude Opus 5.5 im vorhandenen Team-Abo: ACCEPTED (visual/static, qualified).** Der Reviewer prüfte die korrigierten damaligen Bilder und den Quellcode nach; es bestanden keine weiteren erforderlichen Befunde für diese Oberflächeniteration. Dies ist keine Freigabe einer produktiven Mac-Installation.

Die Bilder unter `docs/screenshots/` sind neue Aufnahmen des aktuellen Produktionsbuilds vom 28.10.2026. Nach dem Ausfall der eingebetteten Screenshot-Funktion genehmigte der Nutzer ausdrücklich einen separaten lokalen Playwright-Browser. Verwendet wurden System-Chromium unter Linux, ein neuer nichtpersistenter BrowserContext und ausschließlich künstliche Testdaten; weder bestehende Browserprofile noch echte Mac-Daten wurden geöffnet. Es gab keine CSS-/DOM-Overrides oder nachgestellte Oberflächen. Mac-Systemschrift, native Fensterleiste und das vom Betriebssystem formatierte Datum sind damit nicht bildlich nachgewiesen.

Die unabhängige Abnahme erfolgte über Claude Code mit `claude-opus-5-5`, `apiKeySource: none`, im bestehenden Abo. Zunächst wurden die Überlappung bei 960px, Schriftgrößen, Navigationslandmarks, Zoom-Ansagen und erste Layoutmessung korrigiert. Die anschließende Bildprüfung fand einen ungünstigen Wortumbruch im Sidebar-Eintrag. Claude korrigierte diesen durch einen gezielten weichen Trennstrich, erhielt den aktuellen Pfad bei 320px und entfernte den doppelten Vorschauhinweis im breiten Arbeitsplatz. Neue Aufnahmen wurden danach erneut unabhängig lesend geprüft und akzeptiert. Das Prüfprotokoll meldet keine Änderung durch den Reviewer.

Der anschließende Nutzerwunsch ergänzt das originale Helferlein-Logo oben links im App-Kopf. Die PNG-Datei bleibt bytegleich; ein SVG-Ausschnitt blendet ausschließlich ihren transparenten Rand aus. Nach dem Wunsch „bisschen kleiner“ beträgt die Wortmarke 120×30px, das H-Zeichen unter 640px 28×28px; die klickbare Fläche bleibt mindestens 40px hoch und breit. Beide Varianten führen mit dem zugänglichen Namen „Helferlein“ zur Rechnungsliste. Alle zehn Ansichten wurden neu aufgenommen; Typprüfung, Lint und Produktionsbuild bestanden erneut. Claude akzeptierte die kleinere Fassung unabhängig anhand von Quellcode und neuen Bildern. Die echte eingebettete Vorschau wurde neu geladen und misst ebenfalls 120px Linkbreite ohne Seitenüberlauf. Absenderlogos und Rechnungsdokumente wurden nicht verändert.

Aktuelle Bildnachweise: [Rechnungen](docs/screenshots/rechnungen.jpg), [Editor](docs/screenshots/editor.jpg), [Positionen mit rechter Vorschau](docs/screenshots/vorschau.jpg), [schmales Fenster](docs/screenshots/schmal.jpg), [Navigationsmenü](docs/screenshots/menue.jpg), [Kunden](docs/screenshots/kunden.jpg). Das [Aufnahmemanifest](docs/screenshots/manifest.json) enthält Quellbezug, Fenstergrößen und Bildprüfsummen.

## Geprüfte Abläufe

Produktionsbuild auf `http://127.0.0.1:3128`, ausschließlich fiktive lokale Daten. Die sechs vorhandenen Rechnungen blieben erhalten. Für den Erstellungsablauf kam eine siebte Demo-Rechnung hinzu. Kein echter Datenordner des installierten Mac wurde geöffnet oder verändert.

1. **Navigation:** Alle elf bisherigen Ziele sind als beschriftete Einträge der linken Leiste vorhanden. Der aktuelle Listeneintrag und zugehörige Detailseiten sind markiert. Die horizontale Haupt-/Unterbereichsnavigation entfällt.
2. **Neue Rechnung:** Direkt nach „Neue Rechnung“ stehen Eingaben und Live-Vorschau gleichzeitig im DOM und sichtbar nebeneinander. Nummer, Empfänger, Beschreibung, Menge `2` und Einzelpreis `120,50` wurden über die Oberfläche erfasst. Vorschau und Eingaben zeigen übereinstimmend `241,00 €` netto, `45,79 €` Steuer und `286,79 €` gesamt. Der Einzelpreis behielt während der Eingabe den Fokus.
3. **Einpassen und Zoom:** Bei 1422 CSS-Pixeln ist das Formular etwa 519px breit. Die eingepasste Papierbreite beträgt etwa 521px; der Vorschaucontainer hat 555px Innenbreite einschließlich Padding. Bei 100% Zoom scrollt ausschließlich die Vorschau horizontal; die Seite läuft nicht über. „Einpassen“ stellt die passende Breite wieder her. Es gibt stets genau ein `#invoice-preview`.
4. **Bereichswechsel und Entwürfe:** Zahlungsentwurf `120,50` und Referenz bleiben über Gestaltung, E-Rechnung und Fenstergrößenwechsel erhalten. Die Vorschau bleibt im breiten Arbeitsplatz auch neben diesen Bereichen sichtbar. Es wurde keine Zahlung gespeichert.
5. **E-Rechnung:** Fehlende Pflichtangaben verhindern den Export und öffnen die betroffenen Gruppen. Der Fehlerlink für die Straße des Rechnungsstellers fokussiert `f-einvoice-seller-street`, nachdem der vorgesehene doppelte Animation-Frame abgelaufen ist. Die Vorschau bleibt erhalten.
6. **Fenstergrößen und Fokus:** Gemessene Breiten 1422, 1280, 1088 und 320 CSS-Pixel bei DPR etwa 0,9. Bei 1280 stehen beide Arbeitsspalten nebeneinander. Bei 1088 wechselt der Arbeitsplatz auf Eingaben/Vorschau. Beim Verkleinern bleibt eine fokussierte Vorschau sichtbar; beim Vergrößern wechselt der Fokus vom verschwindenden Vorschau-Umschalter in deren Scrollbereich. Bei 320 gibt es Menü und Ansichtsumschalter, ohne horizontales Seitenüberlaufen; das Papier passt sich bis ungefähr 30% an. Temporäre Viewportvorgaben wurden zurückgesetzt. Dies war kein physischer Touch-Test.
7. **Kleines Navigationsmenü:** Das Radix-Sheet zeigt dieselben elf Ziele. Escape schließt es und gibt den Fokus an den Menüauslöser zurück; die ausblendende Animation wurde vor der Fokusprüfung abgewartet.
8. **Bestehende lange Rechnung:** DEMO-2026-105 enthält weiterhin 18 Mengenpositionen plus zwei Überschriften, `1.150,08 €` netto, `218,52 €` Steuer und `1.368,60 €` gesamt. Hinweistext, beide Fußzeilen und `DEMO-Dokumentation.txt` mit Download-Aktion bleiben vorhanden. Der Vorschau-Scrollbereich erreicht das Ende der etwa 2532px hohen Darstellung; die Fußzeile liegt innerhalb seiner Begrenzung. Kein horizontales Seitenüberlaufen.
9. **Browsermeldungen:** Die frühere eingebettete Funktionsprüfung meldete keine Warnungen oder Fehler. Die neue Aufnahme-Serie enthält keine JavaScript-Ausnahme; Chromium meldete zusätzlich einen einzelnen HTTP-404-Ressourcenabruf. Das ist kein Beleg für einen fehlerhaften Rechnungsablauf, seine Ursache wurde nicht als Anwendungsfehler bestätigt.

## Technische Prüfungen

Erfolgreich: `npm ci` (Audit ohne bekannte Schwachstellen), `npm run einvoice:prepare`, `EINVOICE_REQUIRE_INTEGRATION=1 npm run check` (Typprüfung, ESLint, 46 bestandene Tests, keine übersprungenen Tests) und `npm run build:app`. Die Tests enthalten echte lokale XML-/PDF/A-Validierung und die bestehenden sieben Fälle zur Druckbereitschaft. Keine Tests oder Abhängigkeiten wurden für diese Iteration geändert.

Das neu gebaute native Linux-Paket besteht `scripts/smoke-packaged.mjs`: ZUGFeRD-PDF, XRechnung-XML und Standalone-Server/CSS mit den tatsächlich gebündelten Electron-/Java-Laufzeiten. Das belegt keine normale Druckvorschau oder macOS-Installation.

Quellprüfung durch Root und zwei unabhängige Sol-Reviews: einzelne Vorschau, dauerhaft montierte Eingabepanels, lokale Containerqueries, unveränderte Speicher-/Betragslogik und vollständige Druck-Overrides für die neuen Grid-/Sticky-/Scroll-Vorfahren. Die Fokuserhaltung für beide Spalten wurde ergänzt und anschließend über die Oberfläche geprüft.

## Normaler Mehrseiten-PDF-Druck

Zusätzlich zum separaten archivfesten E-Rechnungs-Export wurden neun normale Chromium-PDFs mit den produktiven Druck-CSS-Regeln erzeugt: Classic, Modern und Minimal, jeweils eingepasst, bei 150 Prozent Bildschirmzoom und aus der 840px breiten Eingaben-Ansicht mit auf dem Bildschirm versteckter Vorschau. Die lange Schema-1-Testrechnung erhielt ausschließlich im getrennten Testbrowser ein synthetisches DEMO-Logo. Der Druck verwendet dieselben Optionen `printBackground` und `preferCSSPageSize` wie Electron; er lief über Playwright `page.pdf`, nicht über das native Electron-Druckfenster.

Alle neun PDFs umfassen sechs A4-Seiten. Sämtliche 18 Mengenpositionen plus zwei Gliederungszeilen, vollständige Hinweise, `1.368,60 €` Gesamtbetrag und beide Fußzeilen sind enthalten; keine Editor-/Navigationsreste. Innerhalb jeder Vorlage sind alle sechs gerenderten Seiten zwischen Einpassen, 150 Prozent und versteckter Vorschau jeweils pixelidentisch. Alle 18 Vorlagenseiten wurden visuell geprüft: Logo, Tabellenfortsetzungen, Summen und Ende ohne abgeschnittene Inhalte oder Überlappungen. Claude sichtete zusätzlich sieben repräsentative Seiten und die vollständige Hash-/Inhaltsprüfung. Vorhandene lange Kontaktzeilen und die große Zeilenhöhe der Rechnungsvorlagen wurden nicht umgestaltet.

## Verbleibende Releaseprüfungen

- Reale macOS-Systemschrift, Fensterleiste, Datumsformat, Trackpad/Scrollverhalten und native Menü-Vergrößerung auf einem echten Mac prüfen.
- Das native Electron-Druckfenster beziehungsweise der Druckdialog des Ziel-Mac ist durch die Chromium-PDF-Prüfung nicht getestet.
- Gatekeeper, Signierung/Notarisierung und Upgrade mit einer Kopie des tatsächlichen Datenordners bleiben vor produktiver Installation erforderlich. Keine vollständige Barrierefreiheit oder sichere Produktionsmigration auf dem Zielgerät wird behauptet. Die tatsächlichen Daten des installierten Macs wurden nicht verändert.

final result: functional and Chromium print checks passed; independent Claude visual/static acceptance passed (qualified); physical Mac and release acceptance pending

## Anschließende Codex-Prüfung: lokaler Speicher und E-Rechnungsübergabe

Der aktuelle Produktionsbuild wurde erneut mit einem getrennten, ausschließlich synthetisch befüllten Chromium-Kontext geprüft. Die [E-Rechnungsansicht](docs/screenshots/e-rechnung.jpg) enthält vier eindeutig beschriftete Aktionen: ZUGFeRD-PDF beziehungsweise XRechnung-XML speichern oder als E-Mailentwurf vorbereiten. Fehlende Pflichtangaben blockieren die Ausgabe und verändern die vorhandene Rechnung nicht. Die [Datensicherung](docs/screenshots/datensicherung.jpg) lädt eine vollständige JSON-Sicherung aller sieben Sammlungen; ein nicht unterstütztes Schema wird ohne Änderung des ursprünglichen Browserbestands abgewiesen. Keine JavaScript-Ausnahme. Herkunft und Bildprüfsummen stehen im separaten [Aufnahmemanifest](docs/screenshots/offline-audit-manifest.json).

Diese zwei Bilder zeigen den Browser-Fallback. Die ausschließlich native Liste lokaler Wiederherstellungspunkte ist darin nicht dargestellt und wird nicht durch diese Bilder als visuell geprüft behauptet. Echte Worker-/Verschlüsselungs-/Close-IPC-Prüfungen sowie Speicher- und Skalierungsgrenzen stehen im [Speicherprüfbericht](docs/offline-performance.md). E-Rechnungsdateien bestehen die aktuelle Offline-Prüfung vor jeder Übergabe; SHA256-/MIME-/IPC-Tests prüfen die unveränderten Bytes bei Speicherung und Entwurf. Es wurde keine echte E-Mail versendet und kein Mac-Datenordner geöffnet.

Codex prüfte den finalen Quellstand und die beiden neuen Aufnahmen; Claude wurde für diese Erweiterung nicht mehr eingesetzt. Der letzte Gesamtcheck besteht Typprüfung, ESLint und 124 Tests ohne Überspringen sowie Produktionsbuild und natives Linux-Paket einschließlich eigener Electron-/Java-/KoSIT-Ressourcen.
