# Kompatibilitäts- und Upgradeprüfung

Stand: 05.12.2026. Diese Prüfungen vergleichen eine neue Version mit veröffentlichten Ständen (v1.4.0 = `8de2ae8`,
GitHub main/1.4.1 = `88818ed`) anhand echter Aufrufe, nicht nur anhand von Typen. Alles läuft unsichtbar, offline und mit
eigenen Profilen; echte Daten, echte Profile und der Schlüsselbund werden nie berührt.

## Synthetischer Datensatz

`tests/fixtures/synthetic/` enthält einen deterministischen Datenbestand (Seed `20261205`, Referenzzeit
2026-12-05 10:00 Europe/Berlin): 14 Kunden, 43 Rechnungen in allen Zuständen, Angebote, Gutschriften/Stornos,
Serienrechnungen, Vorlagen, Schlagwörter, Fachunternehmererklärungen und fünf Dateien (Logo, Unterschrift, Anhänge).
`dataset.json` ist der Stand von 1.4.1, `dataset-v1.4.0.json` derselbe Stand ohne die Felder, die erst 1.4.1 kennt.
`manifest.json` nennt Zählungen, Status je Rechnung, Beträge, IDs und nützliche Routen.

- Neu erzeugen: `node tests/fixtures/synthetic/generate.mjs` (byte-gleich, auch mit anderer `TZ`).
- Prüfen gegen v1.4.0, main und den Arbeitsbaum: `node tests/fixtures/synthetic/check.mjs --worktree`.
- Browser (Playwright): `context.addInitScript({ content: require('…/seed.cjs').browserInitScript({ variant: 'main' }) })`.
- Electron-Profil, geschrieben von der App selbst: `node tests/harness/seed-userdata.mjs <app> <profil> --variant main`.

## Harness

`tests/harness/app-harness.cjs` wird vor `electron/main.js` geladen: alle Fenster offscreen und unsichtbar
(`offscreen-inject.cjs`), Dialoge und `shell` als aufzeichnende Stubs, `alert`/`confirm`/`prompt` abgefangen, Uhr und
Zeitzone per CDP gesetzt, Netzwerkanfragen blockiert und protokolliert. `tests/harness/launch.mjs` startet paketierte
Apps (`…/linux-unpacked`) über einen eigenen Harness-Baum, ohne das Original zu ändern, oder den Quellstand gegen einen
Dev-Server (`--dev-port`, Umgebungsvariable `HELFERLEIN_DEV_PORT`). Jeder Lauf bekommt eigene `HOME`/`XDG_*`-Ordner.

## Baselines bauen

```bash
node tests/compat/build-baseline.mjs 8de2ae8e54d19aa220667b26c6b061710695f37d /tmp/helferlein-compat-baselines/v1.4.0 --label v1.4.0
node tests/compat/build-baseline.mjs 88818edebb89ac2d43c5362dab4ecbc9ba6b08b4 /tmp/helferlein-compat-baselines/main --label main-1.4.1
```

`git archive` des Commits, `npm ci`, `build:app`, `build-electron.mjs --linux --dir`. Die gepinnte E-Rechnungs-Laufzeit
wird aus dem Checkout kopiert, wenn Prepare-Skript und Pins gleich sind; sonst bricht der Bau ab (Download nur mit
`--allow-einvoice-download`, die Dateien sind per SHA-256 gepinnt).

## Contract

```bash
node tests/compat/run-contract.mjs <app> <out.json> --label <name> [--variant v1.4.0] [--sqlite-test-key] [--dev-port 3591]
node tests/compat/diff-contract.mjs --baseline v1.4.0=<a.json> --baseline main=<b.json> [--candidate name=<c.json>] --out <diff.json> --md <diff.md>
```

Zwei Phasen (voll und Neustart) mit echten Aufrufen der Preload-API und Roh-IPC: Lesen/Schreiben, Patches,
Commit-Idempotenz, Ablehnungen, Wiederherstellungspunkte, Dateien, Sicherung (ZIP/JSON, Altformate, kaputte Dateien),
CSV/JSON/PDF/Archiv-Export, E-Rechnung (XRechnung, ZUGFeRD, Fehlerfälle), `.eml` mit Abwehr von Kopfzeilen-Injektion.
Danach wird die Platte untersucht (Dateien, Modi, entschlüsselte electron-store-Datei, Anhänge, SQLite-Dateien).
`diff-contract.mjs` trennt Unterschiede zwischen den Baselines von Abweichungen des Kandidaten; jede Abweichung muss
erklärt sein (Exit 1, sobald es welche gibt).

## Altbestände, Upgrade und Downgrade

`tests/compat/make-legacy-fixture.mjs` lässt eine paketierte Baseline ihren eigenen Bestand schreiben (Start mit Seed,
zweiter Start ohne). Ergebnisse mit Prüfsummen: `../evidence/fixtures/legacy-v1.4.0`, `../evidence/fixtures/legacy-main`
(außerhalb des Repos, Abgabeordner). Immer nur Kopien öffnen; die Werkzeuge kopieren selbst.

- Upgrade: `run-contract.mjs <kandidat> <out.json> --legacy <fixture>/userData --expected-sha <sha> [--variant v1.4.0]`
  prüft, dass Daten, Erklärungsvorgaben und Anhänge nach der Übernahme byte-gleich sind.
- Downgrade/Unberührtheit: `node tests/compat/open-profile.mjs <app> <userData> <out.json> [--shot bild.png]` öffnet eine
  Kopie und protokolliert Seitentext, Dialoge und jede geänderte Datei. Eine ältere Version muss ein umgestelltes Profil
  ablehnen, ohne eine Datei zu ändern.

## Bilder vorher/nachher

```bash
node tests/compat/screenshots.mjs <app> <out-dir> --label <name> [--routes views.json] [--dev-port 3591] [--sqlite-test-key]
```

Gleiche Ansichtsliste, gleicher Datensatz, gleiche Uhr und Fenstergröße für beide Seiten eines Vergleichs.
Standardliste: Übersicht, Rechnungsliste, Entwurf mit Vorschau, lange gestellte Rechnung, Kunden, Einstellungen,
Datensicherung, Mindestfenster 1024×700.

## Grenzen

Linux, Electron des Repos, Testschlüssel statt echtem Schlüsselbund für SQLite-Profile. macOS (Schlüsselbund, Signatur,
Datenordner) und Windows (DPAPI) sind damit nicht bewiesen; siehe `docs/macOS-upgrade.md` und
`docs/storage-sqlite.md`. Installierte Profile vor 1.4.0 sind nur über den historischen Fixture
`tests/runtime/fixtures/legacy-ae06259` und den JSON-Import abgedeckt.
