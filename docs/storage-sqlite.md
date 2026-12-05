# Lokale Datenhaltung: verschlüsselte SQLite-Datenbank

Die Desktop-App speichert ihre Daten in einer verschlüsselten SQLite-Datenbank im Datenordner (`userData`), sobald der
Schlüsselspeicher des Betriebssystems ihren Schlüssel sicher aufbewahren kann. Bisher lag alles in einer einzigen
electron-store-Datei (`invoice-app-data.json`, Schlüssel `invoice-app:v1`), verschlüsselt mit einem festen, im
Programm enthaltenen Schlüssel. Diese Datei wird beim ersten Start einmalig und überprüft übernommen. Sie und ihre
älteren Kopien bleiben danach im bisherigen Format im Datenordner liegen (siehe „Dateien im bisherigen Format“).

Was gleich bleibt:

- Die Schnittstelle zum Renderer (`electron/preload.js`: `store.get/set/applyPatches/flush/getCached/listRecoveries/getRecovery`) und alle IPC-Kanäle.
- Der Browser-Fallback (`localStorage`) bleibt unverändert.
- Anhänge, Logos und die Unterschrift bleiben Dateien in `userData/attachments/` (SHA-256-Namen); die Datenbank enthält nur Verweise `{ id, type, size }`.
- Exporte und Sicherungen (ZIP/JSON) haben dasselbe Format wie bisher.
- `com.invoiceapp.desktop`, der Produktname `Helferlein`, der Datenordner sowie Name und Verschlüsselung der electron-store-Datei.

## Bausteine

| Datei | Aufgabe |
| --- | --- |
| `electron/sqlite-keys.cjs` | Wahl des Speicherverfahrens beim Start; Datenschlüssel erzeugen, im Schlüsselspeicher verpacken und wieder auspacken. |
| `electron/sqlite-crypto.cjs` | Verschlüsselung je Zeile (AES-256-GCM), Kennungen (HMAC), Prüfsumme über den gesamten Zustand. Reines Node-Crypto, ohne Datei-Zugriffe. |
| `electron/sqlite-schema.cjs` | Tabellen, Schema-Version, Verbindungseinstellungen, Soll-Schema für den Vergleich beim Öffnen. |
| `electron/sqlite-store.cjs` | Öffnen mit vollständiger Prüfung, Transaktionen, Kopien (per `ATTACH`, ohne Wiederherstellungspunkte), Dateien einzelner Wiederherstellungspunkte. |
| `electron/sqlite-migration.cjs` | Übernahme der bisherigen Datei, Kopie des Originals, Hinweisdatei. |
| `electron/sqlite-worker.cjs` | Speicher-Worker (gleiches Protokoll wie `storage-worker.cjs`): Start, Abgleich, Schreiben, Wiederherstellungspunkte, Kopien. |
| `electron/storage-client.cjs` | Startet den passenden Worker (`storage-worker.cjs` oder `sqlite-worker.cjs`) und leitet dessen Protokollzeilen (ohne Inhalte) an `main.log` weiter. |
| `electron/sqlite-error-page.cjs` | Abbruchseite, wenn Daten nicht sicher geöffnet werden können. |
| `electron/main.js` (Speicherteil) | Auswahl, Start des Workers, `get-app-info` → `storage`, Abbruchseite. |

Der Hauptprozess öffnet die Datenbank nie selbst. Er packt nur den Datenschlüssel aus und übergibt ihn dem Worker
(als übertragener Speicherbereich, danach im Hauptprozess nicht mehr vorhanden). Der Worker leitet daraus seine
Teilschlüssel ab und überschreibt die Rohbytes.

## Dateien im Datenordner

Der Datenordner heißt wie bisher nach dem Paketnamen `invoice-app` (z. B. `~/Library/Application Support/invoice-app`,
`%APPDATA%\invoice-app`, `~/.config/invoice-app`); den tatsächlichen Pfad zeigt die App unter Datensicherung. Die
nativen Tests bilden das nach (Paket ohne `productName` auf oberster Ebene) und prüfen den Pfad aus `get-app-info`.

| Pfad | Inhalt |
| --- | --- |
| `helferlein-data.sqlite` (+ `-wal`) | Die Datenbank (Modus 0600). Im Betrieb kann eine `-wal`-Datei daneben liegen; sie gehört zur Datenbank und darf nicht getrennt kopiert oder gelöscht werden. |
| `helferlein-data.key` | Schlüsseldatei (0600, JSON): verpackter Datenschlüssel, Herkunft (`safe-storage` oder `test-file`), Backend, `keyId`. Der Schlüssel selbst steht nie im Klartext darin. |
| `invoice-app-data.json` | Nach der Umstellung nur noch die **Hinweisdatei** (siehe unten), weiterhin mit dem bisherigen electron-store-Verfahren verschlüsselt. Enthält keine Geschäftsdaten. |
| `recovery/auto-JJJJ-MM-TT.sqlite` | Tageskopie der Datenbank (Stand vor dem ersten Schreiben des Tages, Europe/Berlin). Von den Tageskopien, die mit dem Schlüssel dieser Datenbank angelegt wurden (`keyId` in der Kopie), bleiben die letzten 7; ältere davon werden entfernt. Sonst wird nichts rotiert. |
| `recovery/before-<Version>.sqlite` | Kopie vor dem ersten Start einer neuen App-Version. Wird nie automatisch gelöscht. Zeichen außer `A–Z a–z 0–9 . _ -` in der Version werden zu `-`. |
| `recovery/auto-….<Tag>.sqlite`, `recovery/before-….<Tag>.sqlite` | Dieselben Kopien, wenn der einfache Name schon von einer Datei belegt ist, die dieser Schlüssel nicht lesen kann (z. B. die Tageskopie vom Vormittag, bevor der Schlüssel nach „ohne alten Schlüssel“ neu angelegt wurde, oder eine beschädigte Kopie). `<Tag>` sind die ersten 16 Zeichen der `keyId`. Die belegende Datei bleibt unverändert liegen, erscheint nicht in der Liste und wird nie gelöscht; `main.log` nennt sie (Name und Fehlercode). |
| `recovery/point-<sha256>.<Tag>.sqlite` | Ein einzelner Wiederherstellungspunkt (z. B. vor einem Import) als eigene, verschlüsselte Datei; `<sha256>` ist die SHA-256 des Punkt-Schlüssels. Entsteht vor dem Commit des Punkts, wird nie ersetzt und nie automatisch gelöscht. Keine vollständige Datenbank: Helferlein öffnet sie nie als `helferlein-data.sqlite` (`UNKNOWN`). |
| `recovery/.<Name>.sqlite.<UUID>.tmp` (+ `-journal`/`-wal`/`-shm`) | Arbeitsdatei einer Kopie, die gerade entsteht. Wurde die App dabei hart beendet, bleibt sie liegen und wird beim nächsten Start entfernt. Entfernt werden nur Dateien genau dieses Musters. |
| `migration/<Zeit>-<sha8>/` | Byte-genaue Kopie der bisherigen Datei (`invoice-app-data.json`, bisheriges Format) und `manifest.json` (SHA-256, Größe, Zeitpunkt, App-Version; keine Geschäftsdaten). Wird nie automatisch gelöscht. |
| `invoice-app-data.last-good.json`, `invoice-app-data.before-<Version>.json`, `recovery/auto-JJJJ-MM-TT.json`, `recovery/recovery-<sha256>.json`, `invoice-app-data.json.recovery-<Zeit>` | Sicherungen im bisherigen Format, siehe nächster Abschnitt. Bleiben unverändert und erscheinen weiter in der Liste der Wiederherstellungspunkte (außer reinen Kopien der Hinweisdatei). |
| `attachments/` | Anhänge wie bisher. |
| `main.log` | Startprotokoll. Enthält Verfahren, Schlüsselherkunft, Fehlercodes und Hinweise des Speicher-Workers (z. B. übersprungene Kopien), nie Schlüssel oder Inhalte. |

Alle Kopien (`*.sqlite` in `recovery/`) sind mit einem Datenschlüssel verschlüsselt, der nur im Schlüsselspeicher
dieses Kontos liegt, und werden vor dem Veröffentlichen schreibgeschützt geöffnet und vollständig geprüft. Eine
vorhandene Datei wird nie ersetzt, auch nicht unter einem anderen Schlüssel.

**Kopien und Wiederherstellungspunkte.** Tages- und Upgrade-Kopien enthalten Daten, Einstellungen und
Sitzungsbestätigungen, aber keine Wiederherstellungspunkte. Jeder Wiederherstellungspunkt liegt einmal in der Datenbank
und einmal als eigene `point-…`-Datei. Früher (`VACUUM INTO`) trug jede Kopie alle Punkte mit sich; gemessen mit dem
synthetischen Datensatz (`tests/fixtures/synthetic/dataset.json`, 250 KiB):

| Punkte in der Datenbank | Kopie bisher | Kopie jetzt | je `point-…`-Datei |
| --- | --- | --- | --- |
| 0 | 288 KiB | 288 KiB | – |
| 10 | 2,8 MiB | 288 KiB | 300 KiB |
| 50 | 12,6 MiB | 288 KiB | 300 KiB |

Bei 7 Tageskopien und 50 Punkten sind das rund 2 MiB + 15 MiB statt rund 88 MiB. Verloren geht dabei kein Punkt:
Ersetzt eine Kopie die Datenbank (Verfahren „Datenbank beschädigt“), zeigt die Liste die Punkte, die nur noch als
Datei vorliegen, weiter an, und sie lassen sich wie bisher einspielen. Punkt-Dateien eines älteren Schlüssels werden
nicht angezeigt, aber auch nicht gelöscht. Punkte, die nur in der Datenbank liegen (aus der Umstellung oder von einem
früheren Stand dieser Engine), legt jeder Start als Datei ab, bis keiner mehr fehlt.

### Dateien im bisherigen Format (fester, öffentlich bekannter Schlüssel)

Die bisherige electron-store-Datei ist mit einem festen Schlüssel verschlüsselt, der im Programm steht
(`electron/main.js`) und damit öffentlich bekannt ist. Diese Verschlüsselung schützt nicht gegen jemanden, der die
Dateien lesen kann. Nach der Umstellung liegen weiterhin folgende Dateien in diesem Format im Datenordner, und sie
enthalten **vollständige Geschäftsdaten** (Kunden, Rechnungen, Bankverbindung, Profil) im jeweiligen Stand:

| Datei | Woher | Stand |
| --- | --- | --- |
| `migration/<Zeit>-<sha8>/invoice-app-data.json` | Umstellung (Pflicht: byte-genaue, geprüfte Kopie vor jedem Schreiben) | Zeitpunkt der Umstellung |
| `invoice-app-data.last-good.json` | Beim Ersetzen der bisherigen Datei durch die Hinweisdatei bleibt die ersetzte Datei unter diesem Namen erhalten (Hardlink, keine neuen Bytes; Absicherung des Schreibvorgangs). Die vorherige `last-good`-Generation (Stand vor dem letzten Speichern in 1.4.x) wird dabei ersetzt, wie bei jedem Schreiben der bisherigen Engine. | Zeitpunkt der Umstellung |
| `invoice-app-data.before-<Version>.json` | Kopie vor dem ersten Start einer neuen Version: aus früheren Updates und, falls sich die Version geändert hat, unmittelbar vor der Umstellung. | jeweiliges Update |
| `recovery/auto-JJJJ-MM-TT.json` | Tageskopien der bisherigen Version. Sie werden nicht mehr rotiert. | bis zu 7 Tage vor der Umstellung |
| `recovery/recovery-<sha256>.json` | Wiederherstellungspunkte der bisherigen Version (vor Import, vor Ersetzen). | jeweiliger Anlass |
| `invoice-app-data.json.recovery-<Zeit>` | Kopie, die die bisherige Version anlegte, wenn sie ihre Datei nicht öffnen konnte. | Zeitpunkt des Fehlers |

Warum sie bleiben:

- `AGENTS.md` verlangt, Originale zu erhalten und Sicherungen nie automatisch zu löschen.
- Die Kopie in `migration/` ist der einzige Weg zurück, wenn der Schlüsselbund verloren ist („ohne alten Schlüssel“).
- Die Dateien werden für die Rückkehr zu 1.4.x gebraucht und stehen in der Liste der Wiederherstellungspunkte.

Gegenüber 1.4.x ist das keine Verschlechterung: Dort lagen dieselben Daten in denselben Dateien im selben Format.
Mit einem Schlüssel des Kontos geschützt ist aber nur, was ab der Umstellung entsteht. Wer den Datenordner lesen kann,
kann den Stand bis zur Umstellung samt älteren Sicherungen weiterhin entschlüsseln. Die Umstellung ist deshalb
kein Ersatz für eine Festplattenverschlüsselung (FileVault, BitLocker, LUKS).

Nach der Umstellung schreibt die SQLite-Engine keine neuen Daten im bisherigen Format:

- Tageskopien, Upgrade-Kopien und Wiederherstellungspunkte entstehen nur noch als `.sqlite`-Dateien.
- Mit vorhandener Datenbank legt der Hauptprozess keine `invoice-app-data.before-<Version>.json` mehr an.
- Die Hinweisdatei ist die einzige Datei, die noch im bisherigen Format geschrieben wird. Sie enthält keine
  Geschäftsdaten.

Erwogen und verworfen wurde, `invoice-app-data.last-good.json` beim Schreiben der Hinweisdatei wegzulassen. Ihr Inhalt
gleicht byte-genau der Kopie in `migration/` und legt nichts zusätzlich offen. Ohne sie wäre der Schreibvorgang nicht
mehr so abgesichert wie jeder andere Schreibvorgang der bisherigen Datei.

Entfernen nur von Hand und bewusst, nie automatisch:

1. Erst eine aktuelle Sicherung (ZIP) exportieren und an einem sicheren Ort ablegen.
2. Wer `migration/` entfernt, verliert den Weg „ohne alten Schlüssel“.
3. Wer `*.json`-Sicherungen entfernt, verliert die Rückkehr zu diesen Ständen.

Eine Anzeige dieser Dateien mit bestätigtem Entfernen in der Oberfläche ist noch offen.

## Schlüssel

- Der Datenschlüssel besteht aus 32 Zufallsbytes und wird einmal pro Datenordner erzeugt.
- Er wird mit Electron `safeStorage` verpackt: macOS Schlüsselbund, Windows DPAPI, Linux libsecret/KWallet.
  - Unter Linux gilt der Speicher nur als sicher, wenn das Backend weder `basic_text` noch `unknown` ist.
  - Ist er nicht sicher, bleibt die bisherige Datei in Gebrauch (siehe Auswahl).
- Die Schlüsseldatei wird exklusiv angelegt: temporäre Datei, `fsync`, Hardlink ohne Ersetzen, Ordner-`fsync`. Das geschieht vor der ersten Datenbankzeile, eine vorhandene Schlüsseldatei wird nie ersetzt.
- **Testschlüssel (nur Linux, nur für Tests):** `HELFERLEIN_INSECURE_TEST_KEY_FILE=<Datei mit 32 Bytes>`.
  - Ersetzt `safeStorage` für neue Profile; `safeStorage` wird dabei nicht abgefragt.
  - Eine so angelegte Datenbank ist in `get-app-info` und in der Schlüsseldatei als `keySource: "test-file"` gekennzeichnet.
  - Sie lässt sich danach nur mit genau diesem Schlüssel öffnen; fehlt die Variable, stoppt der Start sichtbar.
  - Unter macOS und Windows wird die Variable für neue Profile ignoriert.

## Verschlüsselung und Integrität

- Jede Zeile mit Inhalt (Datensätze, Einstellungen, Wiederherstellungspunkte, sonstige Werte) ist mit AES-256-GCM
  verschlüsselt. Die Zusatzdaten (AAD) binden Tabelle, Sammlung und Zeilenkennung: Eine Zeile, die in eine andere
  Zeile, Tabelle oder Sammlung kopiert wird, lässt sich nicht mehr öffnen.
- Datensatz-IDs stehen nur als HMAC-Kennung in der Datenbank. Datensätze ohne ID oder mit doppelter ID erhalten
  zufällige Kennungen.
- Eine Prüfsumme über alle Zeilen (Kennung, Position, GCM-Tag, Anzahl) und die sicherheitsrelevanten Metadaten liegt in
  `meta.state_mac`. Sie erkennt jede Veränderung von außen: geänderte, vertauschte, verschobene, fehlende, zusätzliche
  oder zurückgespielte ältere Zeilen. Nur der Schlüsselinhaber kann eine passende Prüfsumme bilden.
- Beim Öffnen prüft der Worker, bevor irgendetwas geschrieben wird:
  1. `user_version`, Tabellen und Format;
  2. das Schema genau: Jede Tabelle und jeder Index muss wörtlich dem Soll-Schema entsprechen (verglichen mit einer
     im Speicher angelegten Datenbank). Zusätzliche Trigger, Ansichten, Indizes oder Tabellen und veränderte Tabellen
     führen zu `INTEGRITY`, fehlende Tabellen zu `UNKNOWN`. Jede Verbindung setzt sofort `trusted_schema = OFF`;
  3. Schema-Version und `keyId`;
  4. `PRAGMA integrity_check`;
  5. die Prüfsumme;
  6. jede einzelne Zeile (Entschlüsselung, Kennung passt zum Inhalt, lückenlose Positionen);
  7. die Datenprüfung aus `storage-validation.cjs` (siehe „Daten, die die Prüfung ablehnt“).

  Erst danach wird die Verbindung zum Schreiben eingerichtet. Ein Trigger, den jemand mit Schreibzugriff auf die
  Datei einfügt, kann so nie beim Schreiben der App ausgeführt werden.
- Lesbar bleiben nur Metadaten ohne Geschäftsinhalt:
  - Schema, Format, Schlüssel-ID;
  - Zeitpunkte der Anlage und der Umstellung, App-Version, Herkunft der Umstellung (SHA-256 der bisherigen Datei);
  - Namen der Sammlungen, Anzahl und Reihenfolge der Datensätze, Größen;
  - Schlüssel der Wiederherstellungspunkte (Zeitpunkt und Anlass, z. B. `before-import`);
  - Sitzungs-IDs der Speicherbestätigungen;
  - in Dateinamen: SHA-256 des Punkt-Schlüssels und die ersten 16 Zeichen der `keyId`.

## Auswahl des Speicherverfahrens beim Start

`prepareStorage` (in `sqlite-keys.cjs`) entscheidet beim Start:

| Lage | Ergebnis |
| --- | --- |
| Datenbank vorhanden | Immer SQLite. Fehlt der Schlüssel, ist der Schlüsselspeicher nicht erreichbar, gibt er den Schlüssel nicht frei (gesperrt, Zugriff verweigert) oder passt der Schlüssel nicht, stoppt der Start mit der Abbruchseite. Es gibt **keinen** Rückfall auf die bisherige Datei. |
| Keine Datenbank, sicherer Schlüsselspeicher (oder Testschlüssel) | SQLite: Übernahme der bisherigen Datei oder neue, leere Datenbank. |
| Keine Datenbank, kein sicherer Schlüsselspeicher | Bisherige Datei wie bisher (`legacy-json`), es wird nichts angelegt. `reason` nennt den Grund (`linux-basic_text`, `safe-storage-unavailable`, `key-unavailable` …). |
| Bisherige Datei nicht lesbar, ungültig oder aus einer neueren Version | Sie bleibt unverändert in Gebrauch (`reason: "legacy-not-migratable"`). Die bisherige Fehlerbehandlung meldet das Problem wie gewohnt. |

`get-app-info` liefert zusätzlich (additiv):

```json
"storage": {
  "engine": "sqlite",
  "encryption": "aes-256-gcm",
  "keySource": "safe-storage",
  "schemaVersion": 1,
  "migratedAt": "2026-12-05T14:05:23.000Z",
  "legacyBackup": "/…/invoice-app/migration/20261205T140523Z-8b84ffae/invoice-app-data.json"
}
```

Andere Werte:

- `legacy-json`: `{ "engine": "legacy-json", "encryption": "electron-store-fixed-key", "keySource": "built-in", "schemaVersion": null, "reason": … }`.
- Abbruch: `{ "engine": "unavailable", "code": … }`.

## Umstellung (Migration)

Vor der Umstellung läuft wie bisher die Prüfung der bisherigen Datei mit der Kopie vor dem Upgrade
(`invoice-app-data.before-<Version>.json`). Danach gilt:

1. **Lesen:** Der Worker liest die bisherige Datei einmal als Bytes, entschlüsselt sie mit dem bisherigen Verfahren
   und prüft sie. Sie muss die Datenprüfung bestehen, `schemaVersion` 1 haben, eine gültige Sitzungsliste und keine
   doppelten Wiederherstellungspunkte enthalten.
2. **Original sichern:** Die Bytes kommen nach `migration/<Zeit>-<sha8>/` und werden über einen temporären Ordner
   veröffentlicht. Das `manifest.json` enthält die SHA-256 des Originals. Eine vorhandene Kopie mit gleicher SHA wird
   wiederverwendet.
3. **Datenbank bauen:** In `helferlein-data.sqlite.migrating-<pid>-<zufall>` entsteht in einer einzigen Transaktion
   die Datenbank. Sie enthält Daten, Einstellungen, alle Wiederherstellungspunkte (auch die verschachtelten),
   Sitzungsbestätigungen, unbekannte Schlüssel und die Herkunft (`migrated_from_sha256`, `migrated_at`,
   `legacy_backup`).
4. **Prüfen:** Die temporäre Datenbank wird schreibgeschützt neu geöffnet und Feld für Feld mit dem Gelesenen
   verglichen. Danach folgen Modus 0600 und `fsync`.
5. **Veröffentlichen:** Über einen Hardlink ohne Ersetzen (bzw. eine exklusive Kopie auf Dateisystemen ohne
   Hardlinks) wird sie zu `helferlein-data.sqlite`; danach folgt ein `fsync` des Ordners.
6. **Hinweisdatei:** Erst wenn die veröffentlichte Datenbank vollständig geöffnet und geprüft ist, wird
   `invoice-app-data.json` durch die Hinweisdatei ersetzt. Das geschieht auf dem bisherigen, dauerhaften Weg:
   Zwischendatei, Umbenennen, `last-good`.

**Fortsetzen nach Abbruch** (Absturz, Stromausfall): Jeder Schritt ist so angelegt, dass ein erneuter Start sicher
weitermacht.

- Ohne veröffentlichte Datenbank beginnt die Umstellung neu. Liegengebliebene `*.migrating-*`-Dateien werden entfernt; Kopien in `migration/` bleiben.
- Mit veröffentlichter Datenbank und unveränderter bisheriger Datei (gleiche SHA-256 wie `migrated_from_sha256`) wird nur noch die Hinweisdatei geschrieben.
- Fehlt die bisherige Datei, wird die Hinweisdatei neu angelegt.

Jeder dieser Abbruchpunkte ist getestet (`HELFERLEIN_SQLITE_TEST_CRASH_AT`, siehe Tests).

**Nie:** eine leere Datenbank über eine unlesbare Datei legen, die bisherige Datei vor der geprüften Datenbank
verändern, eine vorhandene Datenbank ersetzen, Anhänge löschen.

## Hinweisdatei und ältere Versionen

Nach der Umstellung enthält `invoice-app-data.json` nur noch:

```json
{ "invoice-app:v1": "{\"schemaVersion\":2,\"helferleinStorage\":{\"engine\":\"sqlite\",\"file\":\"helferlein-data.sqlite\",\"migratedAt\":\"…\"}}" }
```

Sie ist mit dem bisherigen Verfahren verschlüsselt, damit ältere Versionen sie lesen können. Wegen `schemaVersion: 2`
verhalten sich die Versionen 1.4.0 und 1.4.1 so (getestet mit `tests/runtime/sqlite-baseline.test.cjs`):

- Sie laden keine leeren Daten.
- Ihr Worker verweigert jedes Schreiben.
- Ihre Oberfläche zeigt einmal die Meldung „Daten konnten nicht sicher geladen werden …“ und sperrt das Speichern.

Kopien der Hinweisdatei (z. B. die Upgrade-Kopie einer älteren Version) werden nicht als Wiederherstellungspunkt
angeboten.

Das ist auch nativ geprüft: Die echten Electron-Apps beider Versionen (per `git archive`) laufen auf einem
umgestellten Profil (`tests/native/sqlite-app.cjs`). Ihr Worker lehnt Änderungen ab („Ungültiger oder neuerer
Datenbestand. Original bleibt erhalten.“). Hinweisdatei, Datenbank und Schlüssel bleiben byte-gleich.

Restrisiko:

- Den vollständigen Ersatz der Daten nimmt der Worker von 1.4.0/1.4.1 an. Ihre Oberfläche bietet ihn bei
  gesperrtem Speicher nicht an: Import und Wiederherstellung scheitern dort schon beim Lesen.
- Versionen vor 1.4.0 sind nicht geprüft.

Hat eine ältere Version die bisherige Datei trotzdem neu geschrieben, erkennt die neue Version das: Die SHA-256 passt
nicht mehr. Sie startet dann mit `HELFERLEIN_SQLITE_LEGACY_CHANGED`, ohne etwas zusammenzuführen; die Datenbank bleibt
unverändert. Den Ausweg beschreibt der Abschnitt „Ältere Version hat die Datei verändert“; er ist ebenfalls nativ
getestet.

## Schreiben

- Jede Speicherung des Renderers (Patch-Bündel, vollständiger Ersatz, Einstellungen) ist genau eine Transaktion.
  - Nur geänderte Zeilen werden geschrieben, eine reine Umsortierung ändert nur Positionen.
  - Eine Einstellung mit unverändertem Wert (z. B. dieselbe Fenstergröße bei jedem Beenden) löst keine Transaktion aus.
  - Die Speicherbestätigung einer Sitzung (Sitzung, Folgenummer) liegt in derselben Transaktion. Wiederholte Bündel nach einem Fehler werden daher nicht doppelt angewendet.
  - Gespeichert werden höchstens 64 Sitzungen; ältere werden zuerst verdrängt.
- WAL, `synchronous = FULL`, unter macOS `fullfsync`. Eine bestätigte Speicherung übersteht einen Absturz oder Stromausfall.
- Die Datenbank ist während des Betriebs exklusiv gesperrt (`locking_mode = EXCLUSIVE`): Ein zweites Programm kann sie
  weder lesen noch schreiben. Eine zweite Helferlein-Instanz übergibt wie bisher an die laufende.
- Vor dem Ersetzen der Daten wird der bisherige Stand als Wiederherstellungspunkt in derselben Transaktion abgelegt.
  Wiederherstellungspunkte werden nie überschrieben.
- Ein Fehler in einer Transaktion lässt den letzten bestätigten Stand unverändert. Der Renderer behält das Bündel und
  versucht es erneut, wie bisher.
- Vor dem Schreiben wird jede Änderung geprüft (je Bündel mit `storage-validation.cjs`, je Datensatz und Wert beim
  Schreiben). Eine Liste mit Lücke (z. B. ein `remove` auf einen Listenindex) oder mit einem Eintrag, den JSON nicht
  speichern kann (`undefined`, Funktion), wird abgelehnt: `HELFERLEIN_SQLITE_INVALID_CHANGE`, „Ungültige Änderungen
  wurden nicht gespeichert …“. Es wird nichts geschrieben und nichts still umgebaut (eine Lücke wird nicht zu `null`).
  Die laufende Sitzung meldet den Fehler wie jeden Speicherfehler; der nächste Start lädt den letzten bestätigten
  Stand. Die bisherige Engine nimmt solche Lücken an und scheitert erst beim nächsten Laden; dort fehlt die Prüfung
  noch (`storage-validation.cjs`).
- Beim Beenden wartet die App höchstens 5 Sekunden auf den Speicher-Worker.
  - In dieser Zeit schreibt er Ausstehendes, beendet eine laufende Tageskopie und führt das WAL zusammen.
  - Danach gibt er die Sperre frei. Erst dann endet die App.
  - Dauert das länger, endet die App trotzdem. Bestätigte Speicherungen sind dann bereits sicher, und eine halbe Kopie
    räumt der nächste Start weg.

### Daten, die die Prüfung ablehnt

Besteht der Inhalt einer unversehrten Datenbank (Prüfsumme und Zeilen in Ordnung) die Datenprüfung nicht, etwa weil
eine neuere Version ihn geschrieben hat, startet Helferlein trotzdem, und zwar wie die bisherige Engine:

- `get` liefert den Inhalt unverändert; die Oberfläche meldet „Daten konnten nicht sicher geladen werden …“ und
  sperrt das Speichern.
- Änderungen (Patches) und Einstellungen werden abgelehnt („Ungültiger oder neuerer Datenbestand. Original bleibt
  erhalten.“).
- Nur ein vollständiger, gültiger Ersatz (Wiederherstellung, Import) wird angenommen. Der abgelehnte Stand wird
  vorher als Wiederherstellungspunkt (`before-replacement`) abgelegt.
- Es entstehen keine Tageskopien des abgelehnten Stands. Die Upgrade-Kopie einer neuen Version entsteht trotzdem
  (unverändert, damit das Original vor jedem Schreiben gesichert ist).
- `main.log` vermerkt `"dataValid":false`.

Vorher stoppte derselbe Fall mit `INVALID_DATA` auf der Abbruchseite, obwohl nichts beschädigt war. Dasselbe gilt,
wenn eine Kopie aus `recovery/` als Datenbank eingespielt wird. Beim Einspielen eines Wiederherstellungspunkts über die
Oberfläche prüft wie bisher der Renderer den Inhalt.

## Sicherungen und Wiederherstellung

Die Liste „Wiederherstellungspunkte“ (`listRecoveries`) enthält:

- Punkte in der Datenbank (`db:…`, z. B. vor einem Import oder vor dem Ersetzen);
- Punkte, die nur noch als Datei vorliegen (`archive:point-….sqlite`, nach dem Einspielen einer Kopie als Datenbank);
- die Umstellungskopie (`migration:…`, liefert die Daten der bisherigen Datei vor der Umstellung);
- Tageskopien und Upgrade-Kopien der Datenbank (`archive:auto-….sqlite`, `archive:before-….sqlite`), nur solche, die
  mit dem Schlüssel dieser Datenbank lesbar sind;
- alle Sicherungsdateien aus der Zeit vor der Umstellung (`root:…`, `archive:…`), solange sie existieren.

Das Einspielen läuft wie bisher über die Oberfläche (der aktuelle Stand wird vorher gesichert).

Ohne den Schlüssel dieses Kontos lesbar sind Exporte (ZIP/JSON) und alle Dateien im bisherigen Format (siehe „Dateien
im bisherigen Format“); diese aber auch für jeden anderen, der den Datenordner lesen kann.

## Fehler und Abbruchseite

Kann die Datenbank nicht sicher geöffnet werden, zeigt Helferlein statt der App eine Abbruchseite.

- Sie ist ohne Skripte, ohne Navigation und ohne Preload.
- Sie nennt Ursache, Hinweis, die beteiligten Dateien und den Fehlercode.
- Es wird nichts überschrieben und nichts gelöscht. Wer das Fenster schließt, beendet die App.
- Im `main.log` stehen Code und Meldung.

| Code | Bedeutung | Vorgehen |
| --- | --- | --- |
| `HELFERLEIN_SQLITE_KEY_MISSING` | Schlüsseldatei fehlt, Datenbank vorhanden. | Schlüsseldatei aus einer Datensicherung des Rechners zurückholen (gehört zum selben Benutzerkonto). Sonst: Export einspielen (siehe „Neuer Rechner“). |
| `HELFERLEIN_SQLITE_KEY_UNREADABLE` | Schlüsseldatei beschädigt oder unbekanntes Format. | Wie oben. |
| `HELFERLEIN_SQLITE_KEYSTORE_UNAVAILABLE` | Schlüsselbund/Keyring nicht erreichbar (Dienst fehlt, unter Linux nur unsicherer Speicher). | Schlüsselbund entsperren bzw. unter Linux den Keyring-Dienst starten, dann neu starten. |
| `HELFERLEIN_SQLITE_KEY_UNWRAP_FAILED` | Der Schlüsselspeicher hat den Datenbankschlüssel nicht freigegeben: Schlüsselbund gesperrt, Zugriff verweigert („Nicht erlauben“), anderes Benutzerkonto. Die Daten sind unverändert. | Mit dem Konto anmelden, das die Daten angelegt hat, den Schlüsselbund entsperren (macOS: Schlüsselbundverwaltung, Anmeldeschlüsselbund; Windows: Anmeldung; Linux: GNOME Keyring oder KWallet) und den Zugriff für Helferlein erlauben. Helferlein beenden und neu starten. Bis dahin keine Dateien im Datenordner verändern. Bleibt die Meldung, Unterstützung holen. **Nicht** sofort zum Verfahren „ohne alten Schlüssel“ greifen (siehe dort). |
| `HELFERLEIN_SQLITE_KEY_MISMATCH` | Der freigegebene Schlüssel passt nicht zur Schlüsseldatei oder zur Datenbank (z. B. Datenbank oder Schlüsseldatei aus einem anderen Profil kopiert). | Datenbank und Schlüsseldatei zusammen aus derselben Rechner-Sicherung zurückholen; sonst Export einspielen oder „ohne alten Schlüssel“. |
| `HELFERLEIN_SQLITE_TEST_KEY_REQUIRED` / `_TEST_KEY_INVALID` | Mit Testschlüssel angelegte Datenbank ohne bzw. mit ungültiger Variable. | Nur in Tests: richtige Datei in `HELFERLEIN_INSECURE_TEST_KEY_FILE` setzen. |
| `HELFERLEIN_SQLITE_LOCKED` | Datenbank wird von einem anderen Programm benutzt. | Anderes Programm (z. B. Sicherungswerkzeug, zweite App-Kopie) beenden. |
| `HELFERLEIN_SQLITE_INTEGRITY` | Datei beschädigt oder von außen verändert (auch zusätzliche Trigger, Ansichten, Indizes, Tabellen oder veränderte Tabellen). | Datei liegen lassen, Kopie aus `recovery/` oder einer Rechner-Sicherung zurückholen (siehe unten). |
| `HELFERLEIN_SQLITE_INVALID_DATA` | Inhalt einer Kopie besteht die Datenprüfung nicht. Beim Start der Datenbank nicht mehr: dort gilt „Daten, die die Prüfung ablehnt“. | Wie `INTEGRITY`. |
| `HELFERLEIN_SQLITE_INVALID_CHANGE` | Keine Abbruchseite: Eine Speicherung enthielt eine Liste mit Lücke oder einen Eintrag, den JSON nicht speichern kann. Nichts wurde geschrieben. | Fehler der Oberfläche; der letzte bestätigte Stand bleibt. `main.log` und den Ablauf melden. |
| `HELFERLEIN_SQLITE_NEWER` | Datenbank aus einer neueren Helferlein-Version. | Neuere Version verwenden. |
| `HELFERLEIN_SQLITE_UNKNOWN` | Keine Helferlein-Datenbank, unbekanntes Schema, fehlende Tabellen oder eine `point-…`-Datei an Stelle der Datenbank. | Datei prüfen; nicht überschreiben. Als Datenbank nur `auto-…` oder `before-…` einspielen. |
| `HELFERLEIN_SQLITE_OPEN_FAILED` | Sonstiger Öffnungsfehler (Rechte, Speicherplatz). | Rechte und freien Speicher prüfen. |
| `HELFERLEIN_SQLITE_DATABASE_MISSING` | Hinweisdatei vorhanden, Datenbank fehlt. | Datenbank aus Rechner-Sicherung zurückholen oder Export einspielen; die Originalkopie liegt in `migration/`. |
| `HELFERLEIN_SQLITE_LEGACY_CHANGED` | Bisherige Datei wurde nach der Umstellung verändert (ältere Version). | Siehe „Ältere Version hat die Datei verändert“. |
| `HELFERLEIN_SQLITE_LEGACY_UNSAFE` | Bisherige Datei ist keine normale Datei (z. B. Link). | Datei prüfen. |
| `HELFERLEIN_SQLITE_DATABASE_EXISTS` | Während der Umstellung entstand bereits eine Datenbank (zweiter Prozess). | Neu starten; es wurde nichts überschrieben. |

## Verfahren für den Betrieb

### Neuer Rechner, neues Benutzerkonto, zurückgesetzter Schlüsselbund

Die Datenbank ist an den Schlüsselspeicher dieses Kontos gebunden. Eine kopierte `helferlein-data.sqlite` lässt sich
auf einem anderen Rechner nicht öffnen (`KEY_UNWRAP_FAILED`, ohne Schlüsseldatei `KEY_MISSING`). Der Weg ist immer der
Export:

1. Auf dem alten Rechner unter „Sicherung“ exportieren (ZIP mit Anhängen).
2. Auf dem neuen Rechner Helferlein starten (legt eine neue, leere Datenbank an).
3. Den Export einspielen.

**Ohne alten Schlüssel.** Erst wenn feststeht, dass der Eintrag im Schlüsselbund verloren ist (zurückgesetzter
Schlüsselbund, anderer Rechner ohne Export, gelöschtes Benutzerkonto), bleiben nur vorhandene Exporte sowie die
Originalkopie in `migration/`. Ein gesperrter Schlüsselbund oder ein verweigerter Zugriff (`KEY_UNWRAP_FAILED`) ist kein
solcher Fall: Dann entsperren, den Zugriff erlauben und neu starten; die Datenbank enthält alle Änderungen seit der
Umstellung, die Originalkopie nicht. Die Originalkopie ist mit dem bisherigen festen Verfahren verschlüsselt und lässt
sich so in eine neue Installation übernehmen:

1. Helferlein beenden.
2. Im Datenordner `helferlein-data.sqlite` (mit einer eventuellen `-wal`-Datei), `helferlein-data.key` und die
   Hinweisdatei `invoice-app-data.json` an einen anderen Ort verschieben (nicht löschen).
3. Die Originalkopie als `invoice-app-data.json` in den Datenordner kopieren und Helferlein starten.

Helferlein übernimmt die Datei dann mit einem neuen Schlüssel. Der Stand ist der vom Zeitpunkt der Umstellung. Die
Kopien in `recovery/` aus der Zeit des alten Schlüssels bleiben liegen und werden nicht angezeigt; neue Kopien
desselben Tages erhalten den Schlüssel-Tag im Namen (siehe „Dateien im Datenordner“).

### Datenbank beschädigt (`INTEGRITY`, `INVALID_DATA`)

1. Helferlein beenden.
2. Den Datenordner vollständig kopieren (Beweissicherung).
3. `helferlein-data.sqlite` und eine eventuelle `helferlein-data.sqlite-wal` an einen anderen Ort verschieben (nicht löschen).
4. Die jüngste Kopie aus `recovery/` (`auto-….sqlite` oder `before-….sqlite`, auch mit Schlüssel-Tag im Namen) als
   `helferlein-data.sqlite` in den Datenordner kopieren. Keine `point-…`-Datei: sie enthält nur einen einzelnen
   Wiederherstellungspunkt und wird abgelehnt (`UNKNOWN`).
5. Helferlein starten. Der Stand ist der dieser Kopie, spätere Änderungen fehlen. Alternativ einen Export einspielen.

Wiederherstellungspunkte gehen dabei nicht verloren: Kopien enthalten zwar keine Punkte, aber jeder Punkt liegt als
`point-…`-Datei in `recovery/` und erscheint nach dem Start wieder in der Liste.

### Ältere Version hat die Datei verändert (`LEGACY_CHANGED`)

Beide Dateien bleiben unverändert. So lassen sich die Änderungen übernehmen, ohne etwas zu verlieren:

1. In der älteren Version eine Sicherung (ZIP/JSON) exportieren.
2. `invoice-app-data.json` an einen anderen Ort verschieben (nicht löschen).
3. Diese Version starten (sie legt die Hinweisdatei neu an) und unter „Sicherung“ den Export einspielen. Der aktuelle Stand wird vorher gesichert.

### Zurück zu einer älteren Version

Ältere Versionen öffnen die Datenbank nicht und sperren sich auf der Hinweisdatei (keine leeren Daten). Wer
zurückwechseln muss:

1. In dieser Version exportieren.
2. Die Hinweisdatei beiseitelegen.
3. In der älteren Version den Export einspielen.

Spätere Rückkehr: siehe „Ältere Version hat die Datei verändert“.

### Sicherung des Rechners (Time Machine, Dateiversionsverlauf)

Die Datenbank ist während des Betriebs gesperrt und kann eine `-wal`-Datei haben. Nach einem normalen Beenden ist das
WAL zusammengeführt und entfernt. Eine konsistente Sicherung entsteht bei beendeter App oder über die Kopien in `recovery/`. Zum Wiederherstellen gehören `helferlein-data.sqlite`,
`helferlein-data.sqlite-wal` (falls vorhanden) und `helferlein-data.key` zusammen. Ohne den Schlüsselbund desselben
Kontos sind sie nicht lesbar.

## Tests

| Befehl | Inhalt |
| --- | --- |
| `node --test tests/runtime/sqlite-store.test.cjs` | Rundlauf mit exakten Beträgen; kein Klartext in Datenbank/WAL; Schreiben nur geänderter Zeilen; Manipulationen (Byte, Position, vertauschte/entfernte/hinzugefügte/zurückgespielte Zeilen, Herkunft, Sammlung, Prüfsumme); falscher Schlüssel; neuere/unbekannte Schemata; zusätzliche Trigger, Ansichten, Indizes, Tabellen und veränderte Tabellen (ohne dass ein Trigger je ausgeführt wird); Listen mit Lücken und nicht speicherbare Einträge werden abgelehnt, ohne etwas zu schreiben; abgelehnte Daten öffnen nur auf Anfrage und bleiben in Kopien exakt erhalten; Rollback; Sperre gegen zweiten Prozess. |
| `node --test tests/runtime/sqlite-keys.test.cjs` | Auswahl und Schlüssel mit simuliertem `safeStorage`: kein Rückfall bei vorhandener Datenbank, gesperrter bzw. verweigerter Schlüsselbund unter macOS, Windows und Linux (`KEY_UNWRAP_FAILED`, Hinweis „entsperren, neu starten“, kein Rat zum Export oder „ohne alten Schlüssel“, Schlüsseldatei unverändert), Testschlüssel-Regeln, keine Schlüssel im Klartext. |
| `node --test tests/runtime/sqlite-migration.test.cjs` | Vollständige Übernahme (inkl. verschachtelter Wiederherstellungspunkte, unbekannter Schlüssel, Sitzungen), historische Datei `legacy-ae06259`, Absturz an jedem Schritt und im Commit, Verweigerungen, Tageskopien (inkl. Entfernen liegengebliebener Arbeitsdateien, nur nach Muster), unveränderte Einstellungen ohne Schreibvorgang, Übergabe des Datenschlüssels an den Worker, gleiches Protokollverhalten wie der bisherige Worker; Listen mit Lücken aus dem Renderer werden abgelehnt und die nächste Sitzung startet normal; abgelehnte Daten verhalten sich wie in der bisherigen Engine (lesen ja, Patches/Einstellungen nein, vollständiger Ersatz mit Punkt davor); Kopien ohne Wiederherstellungspunkte, jeder Punkt genau einmal als Datei, nach dem Einspielen einer Kopie weiter in der Liste; Kopien eines früheren Schlüssels am selben Tag bleiben unverändert und unsichtbar, neue Kopien erhalten den Schlüssel-Tag. |
| `node --test tests/runtime/sqlite-baseline.test.cjs` | v1.4.0 und 1.4.1 (per `git archive`): Daten übernehmen, danach verweigern Worker, Hauptprozess und Oberfläche der alten Version das Schreiben auf der Hinweisdatei. |
| `node tests/native/sqlite-app.cjs [--renderer=3591] [--ports=3680-3689]` | Echte Electron-App, unsichtbar (offscreen, `--ozone-platform=headless`, eigene XDG-Profile, Testschlüssel): Übernahme beider synthetischer Datensätze (Datenordner `invoice-app` wie im Paket, Pfad aus `get-app-info`), Neustart, Upgrade-Kopie, nach dem Beenden keine Arbeits-, WAL- oder SHM-Dateien, SIGKILL nach bestätigter Speicherung, Absturz im Commit, zweite Instanz, Sperre gegen anderen Prozess, v1.4.0 und 1.4.1 (echte Apps per `git archive`) auf dem umgestellten Profil inkl. `LEGACY_CHANGED` und Ausweg, Abbruchseite bei fehlendem/falschem Schlüssel, `legacy-json` ohne sicheren Schlüsselspeicher, neues Profil; mit `--renderer` die echte Oberfläche eines laufenden Dev-Servers. `--ports` legt den Bereich für die eigene leere Seite fest (Standard 3600–3609), damit parallele Läufe sich nicht stören. |
| `node --test tests/runtime/sqlite-migration.test.cjs` (Teil) | Die beiden dokumentierten Verfahren „Datenbank beschädigt“ und „ohne alten Schlüssel“ sind als Tests nachgestellt. |
| Electron mit Wrapper (offscreen-inject, dann `tests/native/storage-main.cjs`; `TMPDIR` in den Lauf-Ordner legen, Chromium schreibt beim Beenden noch in sein Profil) | Preload/IPC-Szenario (sofortiges Schließen, verhindertes Schließen bei Schreibfehler) für beide Verfahren. |
| `ELECTRON_RUN_AS_NODE=1 <electron> tests/native/sqlite-runtime.cjs <appDir>` | `node:sqlite` der App: STRICT, WAL, exklusive Sperre, `ATTACH`, verschlüsselter Rundlauf, Kopie ohne Wiederherstellungspunkte. |
| `node scripts/smoke-packaged.mjs` | Gepackte App: SQLite-Module vorhanden, `sqlite-runtime.cjs` und `packaged-storage.cjs` (beide Verfahren) mit dem gebündelten Electron. |

Die Fehlerinjektion `HELFERLEIN_SQLITE_TEST_CRASH_AT=<Schritt>` wirkt nur mit Testschlüssel (`keySource: test-file`).
Mögliche Schritte: `legacy-read`, `legacy-copied`, `database-built`, `database-verified`, `database-published`,
`before-tombstone`, `tombstone-written`, `commit:<n>`.
