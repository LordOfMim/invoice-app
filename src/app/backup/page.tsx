"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Choice } from "@/components/ui/Field";
import { FormPage } from "@/components/ui/FormLayout";
import { Facts, KeyValueList, Page, PageHeader, Section, SectionHeader, StatusNote, type KeyValueItem } from "@/components/ui/Layout";
import { ListRow, ListRows } from "@/components/ui/List";
import { OverflowMenu } from "@/components/ui/Menu";
import { StatusPill, type Tone } from "@/components/ui/Status";
import { t } from "@/lib/i18n";
import { todayLocalISO } from "@/lib/date";
import { flushElectronStoreSync, usePersistedData } from "@/lib/storage/useStore";
import { isElectron, saveTextFile } from "@/lib/storage/electronAdapter";
import { exportData, flushPendingPersist, importData, updateSettings } from "@/lib/storage/store";
import { recoveryTitle } from "./recoveryTitle";
import { AUTO_BACKUP_INTERVAL_DAYS, BACKUP_HINT_AFTER_DAYS, backupAgeText, daysSinceBackup, markBackupDone, writeFolderBackup } from "@/lib/sessionTasks";

/*
 * Datensicherung — answers „Sind meine Daten sicher?“ first (the word next to the title and one sentence), then the
 * three jobs in their order: save a backup now (one filled action, chosen by the state of the backup folder), see
 * where and how the data is kept on this computer, and bring an earlier state back. All flows, locks and messages
 * are the ones from before; the two browser confirms became dialogs.
 */

type RecoveryEntry = { id: string; label: string; createdAt: string; size: number; kind: "upgrade" | "last-good" | "recovery" | "automatic" };
type RecoveryStore = NonNullable<Window["electronAPI"]>["store"] & {
  listRecoveries?: () => Promise<RecoveryEntry[]>;
  getRecovery?: (id: string) => Promise<string>;
};

/** `getAppInfo().storage` from the desktop app (electron/main.js); absent in the browser and in older versions. */
type StorageInfo =
  | { engine: "sqlite"; encryption?: string; keySource?: string; schemaVersion?: number | null; migratedAt?: string; legacyBackup?: string }
  | { engine: "legacy-json"; encryption?: string; keySource?: string; schemaVersion?: null; reason?: string }
  | { engine: "pending" | "unavailable"; code?: string };
type AppInfo = { version?: string; path?: string; storage?: StorageInfo };

type Confirmation = { title: string; description: string; confirmLabel: string };

const noSubscribe = () => () => {};

/** Says that a backup lacks files the data refers to (an attachment folder that was not kept with its JSON). */
function missingFilesText(count: number, de: boolean) {
  return de
    ? `${count} ${count === 1 ? "Anhang oder Bild fehlt" : "Anhänge oder Bilder fehlen"} in der Sicherung und ${count === 1 ? "lässt" : "lassen"} sich daraus nicht wiederherstellen.`
    : `${count} ${count === 1 ? "attachment or image is" : "attachments or images are"} missing from the backup and cannot be restored from it.`;
}

const dateDe = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });

/** „12 Rechnungen“ / „1 Rechnung“; empty kinds are left out. */
function countText(count: number, one: string, many: string) {
  return count > 0 ? `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}` : null;
}

/**
 * The one sentence about protection that stays visible, in everyday words, and only what is true for the running
 * storage: the database is encrypted with a key in the system's key store, the previous file is encrypted as in the
 * versions before. Nothing is promised while the app has not said how it stores the data.
 */
function protectionSentence(storage: StorageInfo | undefined, platform: string | undefined): string | null {
  if (storage?.engine === "sqlite") {
    if (storage.keySource === "test-file") return "Ihre Daten sind auf diesem Computer verschlüsselt gespeichert (Testbetrieb).";
    if (platform === "darwin") return "Ihre Daten sind auf diesem Computer verschlüsselt gespeichert, der Schlüssel liegt im Schlüsselbund Ihres Mac.";
    if (platform === "win32") return "Ihre Daten sind auf diesem Computer verschlüsselt gespeichert, geschützt durch Ihre Windows-Anmeldung.";
    return "Ihre Daten sind auf diesem Computer verschlüsselt gespeichert, der Schlüssel liegt im Schlüsselbund des Systems.";
  }
  if (storage?.engine === "legacy-json") return "Ihre Daten sind auf diesem Computer wie bisher verschlüsselt gespeichert.";
  return null;
}

/** Where the key of the encrypted database lives, in the words of the system the app runs on. */
function keyText(keySource: string | undefined, platform: string | undefined) {
  if (keySource === "test-file") return "Verschlüsselt. Testbetrieb: Der Schlüssel kommt aus einer Testdatei statt aus dem Schlüsselbund.";
  if (platform === "darwin") return "Verschlüsselt. Der Schlüssel liegt im Schlüsselbund von macOS.";
  if (platform === "win32") return "Verschlüsselt. Der Schlüssel ist durch Ihre Windows-Anmeldung geschützt.";
  return "Verschlüsselt. Der Schlüssel liegt im Schlüsselbund des Systems.";
}

/** Why the app still works with the previous data file; always says that nothing was lost. */
function legacyReasonText(reason: string | undefined) {
  if (reason === "legacy-not-migratable") return "Die bisherige Datei ließ sich nicht sicher in die Datenbank übernehmen. Sie bleibt deshalb unverändert in Gebrauch.";
  if (reason && /^(linux-|safe-storage-(missing|unavailable))/.test(reason)) return "Auf diesem Computer steht kein Schlüsselbund für die verschlüsselte Datenbank bereit. Die bisherige Datei bleibt deshalb unverändert in Gebrauch.";
  return "Der Schlüssel für die verschlüsselte Datenbank war beim Start nicht verfügbar. Die bisherige Datei bleibt deshalb unverändert in Gebrauch.";
}

export default function BackupPage() {
  const { adapter, data } = usePersistedData();
  const language = data?.settings.language ?? "de";
  const de = language === "de";
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<"idle" | "success" | "error">("idle");
  const [importMessage, setImportMessage] = useState("");
  const [exportWarning, setExportWarning] = useState("");
  const [exportMessage, setExportMessage] = useState<{ tone: "ok" | "info" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const reloadScheduled = useRef(false);
  const [recoveries, setRecoveries] = useState<RecoveryEntry[]>([]);
  const [recoveryLimit, setRecoveryLimit] = useState(20);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const desktop = useSyncExternalStore(noSubscribe, () => isElectron(), () => false);
  const platform = useSyncExternalStore(noSubscribe, () => window.electronAPI?.platform, () => undefined);
  const [folder, setFolder] = useState<{ folder: string | null; available: boolean } | null>(null);
  const [folderMessage, setFolderMessage] = useState<{ tone: "ok" | "error" | "attention"; text: string } | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const confirmResolver = useRef<((confirmed: boolean) => void) | null>(null);
  const backupAge = data ? daysSinceBackup(data.settings) : null;
  const autoBackup = data?.settings.backupEnabled === true;

  /** In-page replacement for window.confirm: resolves true on the action, false on cancel, Escape or close. */
  const askConfirmation = (next: Confirmation) => new Promise<boolean>((resolve) => {
    confirmResolver.current = resolve;
    setConfirmation(next);
  });
  const settleConfirmation = (confirmed: boolean) => {
    const resolve = confirmResolver.current;
    confirmResolver.current = null;
    setConfirmation(null);
    resolve?.(confirmed);
  };

  const loadFolder = useCallback(async () => {
    const api = window.electronAPI?.backup;
    if (!api) return;
    try {
      const result = await api.getFolder();
      setFolder({ folder: result.folder, available: result.available });
    } catch {
      setFolder({ folder: null, available: false });
    }
  }, []);
  useEffect(() => { if (desktop) void loadFolder(); }, [desktop, loadFolder]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    // Older desktop versions report no storage; the section then shows only what the page knows itself.
    Promise.resolve(window.electronAPI?.getAppInfo?.())
      .then((info) => { if (active && info) setAppInfo(info as AppInfo); })
      .catch(() => {});
    return () => { active = false; };
  }, [desktop]);

  const chooseFolder = async () => {
    const api = window.electronAPI?.backup;
    if (!api || !adapter || operation.current) return;
    operation.current = true;
    setBusy(true);
    setFolderMessage(null);
    try {
      const result = await api.chooseFolder();
      if (result.canceled) return;
      if (!result.ok) throw new Error(result.error || "Der Ordner konnte nicht übernommen werden.");
      setFolder({ folder: result.folder ?? null, available: result.available !== false });
      // Choosing a folder is the decision for automatic backups; the first one is written right away.
      updateSettings(adapter, (prev) => ({ ...prev, backupEnabled: true }));
      const written = await writeFolderBackup(adapter);
      setFolderMessage({ tone: "ok", text: `Automatische Sicherung eingerichtet. Erste Sicherung gespeichert${written.file ? `: ${written.file}` : ""}.` });
    } catch (error) {
      setFolderMessage({ tone: "error", text: error instanceof Error ? error.message : "Der Ordner konnte nicht übernommen werden." });
    } finally {
      operation.current = false;
      setBusy(false);
    }
  };

  const backupNow = async () => {
    if (!adapter || operation.current) return;
    operation.current = true;
    setBusy(true);
    setFolderMessage(null);
    try {
      const written = await writeFolderBackup(adapter);
      setFolderMessage(written.missingFiles
        ? { tone: "attention", text: `Sicherung gespeichert${written.file ? `: ${written.file}` : ""}. ${missingFilesText(written.missingFiles, true)}` }
        : { tone: "ok", text: `Sicherung gespeichert${written.file ? `: ${written.file}` : ""}.` });
    } catch (error) {
      setFolderMessage({ tone: "error", text: error instanceof Error ? error.message : "Die Sicherung ist fehlgeschlagen." });
      void loadFolder();
    } finally {
      operation.current = false;
      setBusy(false);
    }
  };

  const openFolder = async () => {
    const result = await window.electronAPI?.backup?.openFolder();
    if (result && !result.ok) setFolderMessage({ tone: "error", text: result.error || "Der Ordner konnte nicht geöffnet werden." });
  };

  const stopAutoBackup = async () => {
    if (!adapter) return;
    updateSettings(adapter, (prev) => ({ ...prev, backupEnabled: false }));
    setFolderMessage({ tone: "attention", text: "Die automatische Sicherung ist ausgeschaltet. Vorhandene Sicherungsdateien bleiben im Ordner." });
  };

  const loadRecoveries = useCallback(async () => {
    const api = window.electronAPI?.store as RecoveryStore | undefined;
    if (!api?.listRecoveries) return;
    try {
      setRecoveries(await api.listRecoveries());
      setRecoveryMessage("");
    } catch {
      setRecoveryMessage("Lokale Sicherungen konnten nicht gelesen werden. Vorhandene Dateien werden nicht verändert.");
    }
  }, []);

  useEffect(() => { if (desktop) void loadRecoveries(); }, [desktop, loadRecoveries]);

  async function importSnapshot(raw: string) {
    const pending: unknown = await Promise.resolve(flushPendingPersist());
    if (pending === false) throw new Error("Pending changes could not be prepared");
    const imported = await Promise.resolve(importData(adapter!, raw));
    if (imported !== true) throw new Error("Import or original-data backup failed");
    const prepared: unknown = await Promise.resolve(flushPendingPersist());
    if (prepared === false || await flushElectronStoreSync() !== true) throw new Error("Import persistence failed");
    setImportStatus("success");
    reloadScheduled.current = true;
    setTimeout(() => window.location.reload(), 1000);
  }

  async function handleRecovery(entry: RecoveryEntry, restore: boolean) {
    if (!adapter || operation.current) return;
    operation.current = true;
    setBusy(true);
    setRecoveryMessage("");
    try {
      const api = window.electronAPI?.store as RecoveryStore | undefined;
      if (!api?.getRecovery) throw new Error("Lokale Sicherungen sind noch nicht verfügbar. Bitte die App neu starten.");
      const raw = await api.getRecovery(entry.id);
      if (typeof raw !== "string") throw new Error("Die Sicherung enthält keine lesbaren JSON-Daten.");
      if (restore) {
        // The lock stays while the question is open; the buttons only look idle so focus can return to them.
        setBusy(false);
        const confirmed = await askConfirmation({
          title: `„${recoveryTitle(entry, true)}“ wiederherstellen?`,
          description: `Stand vom ${new Date(entry.createdAt).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })}. Alle aktuellen Daten werden durch diesen Stand ersetzt. Der aktuelle Stand wird vorher zusätzlich gesichert.`,
          confirmLabel: "Wiederherstellen",
        });
        if (!confirmed) return;
        setBusy(true);
        setImportStatus("idle");
        await importSnapshot(raw);
      } else {
        const name = entry.id.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 80);
        await saveTextFile(`Helferlein-Sicherung-${name}.json`, "json", raw);
      }
    } catch (error) {
      if (restore) setImportStatus("error");
      setRecoveryMessage(error instanceof Error ? error.message : "Die Sicherung konnte nicht gelesen oder wiederhergestellt werden.");
    } finally {
      if (!reloadScheduled.current) {
        operation.current = false;
        setBusy(false);
      }
    }
  }

  const handleExport = async () => {
    if (!adapter || operation.current) return;
    operation.current = true;
    setBusy(true);
    setExportWarning("");
    setExportMessage(null);
    try {
      let persisted = false;
      try {
        const pending: unknown = await Promise.resolve(flushPendingPersist());
        if (pending !== false) persisted = await flushElectronStoreSync();
      } catch { /* A disk failure must not block rescuing the in-memory state. */ }
      const json = exportData(adapter);
      // The desktop app saves one ZIP with the data and every attachment, logo and image it refers to.
      const saveArchive = window.electronAPI?.backup?.saveArchive;
      if (saveArchive) {
        const result = await saveArchive(json, `Helferlein-Sicherung-${todayLocalISO()}`);
        if (result.canceled) {
          setExportMessage({ tone: "info", text: de ? "Nicht gespeichert. Es wurde keine Sicherungsdatei angelegt." : "Not saved. No backup file was created." });
          return;
        }
        if (!result.ok) {
          setExportWarning(result.error || (de ? "Die Sicherung konnte nicht gespeichert werden. Bitte die App geöffnet lassen und erneut versuchen." : "The backup could not be saved. Leave the app open and try again."));
          return;
        }
        markBackupDone(adapter);
        const files = result.files ?? 0;
        setExportMessage({ tone: "ok", text: de
          ? `Die Sicherung wurde gespeichert${files > 0 ? ` (mit ${files} ${files === 1 ? "Anhang oder Bild" : "Anhängen und Bildern"})` : ""}.`
          : `The backup was saved${files > 0 ? ` (with ${files} ${files === 1 ? "attachment or image" : "attachments and images"})` : ""}.` });
        const warnings: string[] = [];
        if (result.missingFiles) warnings.push(missingFilesText(result.missingFiles, de));
        if (!persisted) warnings.push(de
          ? "Die Speicherung der App-Daten ist nicht bestätigt. Die Sicherung enthält den aktuellen Stand aus dem Arbeitsspeicher. Bitte die Sicherungsdatei sicher aufbewahren und die App geöffnet lassen."
          : "Saving the app data could not be confirmed. The backup contains the current in-memory state. Keep the file safe and leave the app open.");
        if (warnings.length) setExportWarning(warnings.join(" "));
        return;
      }
      // The browser reports only that a download started.
      const outcome = await saveTextFile(`invoice-app-backup-${todayLocalISO()}.json`, "json", json);
      if (outcome === "canceled") {
        setExportMessage({ tone: "info", text: de ? "Nicht gespeichert. Es wurde keine Sicherungsdatei angelegt." : "Not saved. No backup file was created." });
        return;
      }
      // A browser only starts the download; it is noted as today's backup because the page cannot learn more.
      markBackupDone(adapter);
      setExportMessage(outcome === "saved"
        ? { tone: "ok", text: de ? "Die Sicherung wurde gespeichert." : "The backup was saved." }
        : { tone: "info", text: de ? "Die Datei wird heruntergeladen. Bitte prüfen Sie, ob sie im Download-Ordner angekommen ist." : "The file is being downloaded. Please check that it arrived in your downloads folder." });
      if (!persisted) setExportWarning(de
        ? "Die Speicherung der App-Daten ist nicht bestätigt. Die JSON-Sicherung enthält den aktuellen Stand aus dem Arbeitsspeicher. Bitte die Sicherungsdatei sicher aufbewahren und die App geöffnet lassen."
        : "Saving the app data could not be confirmed. The JSON backup contains the current in-memory state. Keep the downloaded file safe and leave the app open.");
    } catch {
      setExportMessage(null);
      setExportWarning(de ? "Die JSON-Sicherung konnte nicht gespeichert werden. Bitte die App geöffnet lassen und erneut versuchen." : "The JSON backup could not be saved. Leave the app open and try again.");
    } finally {
      operation.current = false;
      setBusy(false);
    }
  };

  /** Desktop app: pick a ZIP or JSON backup in the system dialog; its attachments are taken over with the data. */
  const handleOpenBackup = async () => {
    const open = window.electronAPI?.backup?.open;
    if (!adapter || !open || operation.current) return;
    operation.current = true;
    setBusy(true);
    setImportStatus("idle");
    setImportMessage("");
    try {
      const result = await open();
      if (result.canceled) return;
      if (!result.ok || typeof result.json !== "string") {
        setImportMessage(result.error || "");
        throw new Error(result.error || "Backup could not be read");
      }
      if (result.missingFiles) {
        setBusy(false);
        const confirmed = await askConfirmation({
          title: de ? "Sicherung ohne alle Anhänge wiederherstellen?" : "Restore backup without all attachments?",
          description: `${missingFilesText(result.missingFiles, de)} ${de ? "Die übrigen Daten trotzdem wiederherstellen?" : "Restore the remaining data anyway?"}`,
          confirmLabel: de ? "Trotzdem wiederherstellen" : "Restore anyway",
        });
        if (!confirmed) return;
        setBusy(true);
      }
      await importSnapshot(result.json);
    } catch {
      setImportStatus("error");
    } finally {
      if (!reloadScheduled.current) {
        operation.current = false;
        setBusy(false);
      }
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!adapter || !file || operation.current) return;
    operation.current = true;
    setBusy(true);
    setImportStatus("idle");
    try {
      const raw = await file.text();
      await importSnapshot(raw);
    } catch {
      setImportStatus("error");
    } finally {
      if (!reloadScheduled.current) {
        operation.current = false;
        setBusy(false);
      }
    }
  };

  // „Sind meine Daten sicher?“ — one word beside the title and one sentence below it.
  const folderUnavailable = desktop && !!folder?.folder && !folder.available;
  const folderGone = folderUnavailable && autoBackup;
  const backupDue = backupAge === null || backupAge >= BACKUP_HINT_AFTER_DAYS;
  const state: { tone: Tone; word: string } = folderGone
    ? { tone: "attention", word: "Ordner nicht erreichbar" }
    : backupAge === null
      ? { tone: "attention", word: "Noch nie gesichert" }
      : backupDue
        ? { tone: "attention", word: "Sicherung fällig" }
        // Without the automatic backup only the last manual one protects the data; say so instead of a green word.
        : desktop && !autoBackup
          ? { tone: "muted", word: "Automatik aus" }
          : { tone: "success", word: "Gesichert" };
  const nextAutomatic = desktop && autoBackup && folder?.available
    ? (backupAge === null || backupAge >= AUTO_BACKUP_INTERVAL_DAYS ? "Die nächste automatische Sicherung folgt beim nächsten Öffnen der App." : `Die nächste automatische Sicherung folgt in ${AUTO_BACKUP_INTERVAL_DAYS - backupAge} ${AUTO_BACKUP_INTERVAL_DAYS - backupAge === 1 ? "Tag" : "Tagen"}.`)
    : null;
  const headline = folderGone
    ? "Der Sicherungsordner ist gerade nicht erreichbar. Speichern Sie bis dahin eine Sicherung als Datei an einem anderen Ort."
    : [backupAgeText(backupAge), nextAutomatic ?? (backupDue ? "Speichern Sie jetzt eine Sicherung, am besten auf einem USB-Stick oder einer externen Festplatte." : desktop && !autoBackup && !folderGone ? "Die automatische Sicherung ist ausgeschaltet: Was Sie seitdem eingegeben haben, ist erst mit der nächsten Sicherung geschützt." : null)].filter(Boolean).join(" ");

  const contents = data
    ? [
        countText(data.invoices.length, "Rechnung", "Rechnungen"),
        countText(data.quotes?.length ?? 0, "Angebot", "Angebote"),
        countText(data.customers.length, "Kunde", "Kunden"),
        countText(data.products.length, "Produkt oder Leistung", "Produkte und Leistungen"),
        countText(data.creditNotes.length, "Gutschrift oder Storno", "Gutschriften und Stornos"),
        countText(data.recurringInvoices.length, "wiederkehrende Rechnung", "wiederkehrende Rechnungen"),
        countText(data.tags.length, "Schlagwort", "Schlagwörter"),
      ].filter(Boolean)
    : [];
  const contentsText = contents.length
    ? `Eine Sicherung enthält alles: ${contents.join(", ")}, dazu die Einstellungen sowie ${desktop ? "alle Anhänge, Logos und Bilder" : "Anhänge, Logos und Bilder"}.`
    : t(language, "backup.downloadDescription");

  const lastBackupValue = data?.settings.lastBackupDate
    ? `${backupAge === 0 ? "Heute" : backupAge === 1 ? "Gestern" : `Vor ${backupAge} Tagen`}, am ${dateDe(data.settings.lastBackupDate)}`
    : "Noch keine";

  // „Letzte Sicherung“ and „Automatisch“ always stand in „Sichern“, with or without a folder: the state as words.
  const saveFacts: KeyValueItem[] = [];
  if (desktop && folder?.folder) {
    saveFacts.push({
      label: "Sicherungsordner",
      value: <span className="break-all">{folder.folder}</span>,
      hint: folder.available ? "Anhänge, Logos und Bilder liegen daneben im Unterordner „attachments“; bitte beides zusammen aufbewahren." : undefined,
    });
  }
  saveFacts.push({ label: "Letzte Sicherung", value: lastBackupValue });
  if (desktop) {
    saveFacts.push({
      label: "Automatisch",
      value: autoBackup && folder?.folder ? `An, alle ${AUTO_BACKUP_INTERVAL_DAYS} Tage beim Öffnen der App` : "Aus",
      hint: autoBackup && folder?.folder
        ? "Die letzten zwölf Sicherungen bleiben im Ordner erhalten."
        : folder?.folder ? "Sie sichern nur von Hand." : "Noch kein Ordner gewählt. Sie sichern nur von Hand.",
    });
  } else {
    saveFacts.push({ label: "Automatisch", value: "Nur in der installierten App", hint: "Hier sichern Sie von Hand, indem Sie die Sicherung herunterladen." });
  }

  const saveZipLabel = desktop ? "Als ZIP-Datei speichern …" : "Sicherung herunterladen (.json)";
  const exportButton = (primary: boolean, label = saveZipLabel) => (
    <Button variant={primary ? "primary" : "secondary"} disabled={busy} onClick={() => { void handleExport(); }}>{label}</Button>
  );

  // The one filled action follows the state of the backup folder.
  let saveActions: ReactNode;
  if (!desktop) {
    saveActions = exportButton(true);
  } else if (!folder?.folder) {
    saveActions = (
      <>
        <Button variant="primary" disabled={busy} onClick={() => { void chooseFolder(); }}>Ordner wählen und einschalten …</Button>
        {exportButton(false, "Einmalig als ZIP-Datei speichern …")}
      </>
    );
  } else if (!folder.available) {
    saveActions = (
      <>
        {exportButton(true)}
        <Button disabled={busy} onClick={() => { void chooseFolder(); }}>Anderen Ordner wählen …</Button>
      </>
    );
  } else {
    saveActions = (
      <>
        <Button variant="primary" disabled={busy} onClick={() => { void backupNow(); }}>Jetzt sichern</Button>
        {exportButton(false)}
        <OverflowMenu
          label="Weitere Aktionen zum Sicherungsordner"
          items={[
            { label: "Ordner öffnen", onSelect: () => { void openFolder(); } },
            { label: "Anderen Ordner wählen …", onSelect: () => { void chooseFolder(); } },
          ]}
        />
      </>
    );
  }

  const storage = appInfo?.storage;
  const storageItems: KeyValueItem[] = [];
  const protection = protectionSentence(storage, platform);
  if (storage?.engine === "sqlite") {
    storageItems.push(
      {
        label: "Zustand",
        value: <StatusPill tone="success">In Ordnung</StatusPill>,
        hint: "Beim Start vollständig geprüft. Jede Änderung wird sofort gespeichert.",
      },
    );
    if (storage.migratedAt) {
      storageItems.push({
        label: "Umgestellt",
        value: `Am ${dateDe(storage.migratedAt)} aus der bisherigen Datei übernommen`,
        hint: storage.legacyBackup ? "Die bisherige Datei liegt unverändert als zusätzliche Sicherung daneben." : undefined,
      });
    }
  } else if (!desktop) {
    storageItems.push({ label: "Gespeichert in", value: "Diesem Browser auf diesem Computer", hint: "Wer die Browserdaten löscht, löscht auch die Rechnungen. Bitte regelmäßig eine Sicherung herunterladen." });
  }
  storageItems.push({
    label: "Vor Updates",
    value: desktop ? <StatusPill tone="success">Automatisch gesichert</StatusPill> : <StatusPill tone="muted">In der installierten App</StatusPill>,
    hint: "Die installierte App sichert den vorhandenen Datenbestand automatisch vor dem ersten Start einer neuen Version.",
  });

  // Where exactly and how the data is protected: for questions to the support, not for the daily look.
  const technical = ([
    storage?.engine === "sqlite" ? { label: "Gespeichert als", value: "Datenbank auf diesem Computer" } : null,
    storage?.engine === "legacy-json" ? { label: "Gespeichert als", value: "Datendatei im bisherigen Format auf diesem Computer" } : null,
    storage?.engine === "sqlite" ? { label: "Schutz", value: keyText(storage.keySource, platform) } : null,
    storage?.engine === "legacy-json" ? { label: "Schutz", value: "Mit dem in der App eingebauten Schlüssel verschlüsselt, nicht über den Schlüsselbund geschützt.", hint: legacyReasonText(storage.reason) } : null,
    appInfo?.path ? { label: "Datenordner", value: <span className="break-all font-mono text-base">{appInfo.path}</span> } : null,
    storage ? { label: "Speicherart", value: <span className="font-mono text-base">{storage.engine}</span> } : null,
    storage && "encryption" in storage && storage.encryption ? { label: "Verschlüsselung", value: <span className="font-mono text-base">{storage.encryption}</span> } : null,
    storage && "keySource" in storage && storage.keySource ? { label: "Schlüssel", value: <span className="font-mono text-base">{storage.keySource}</span> } : null,
    storage && "schemaVersion" in storage && storage.schemaVersion != null ? { label: "Datenbankversion", value: <span className="font-mono text-base">{storage.schemaVersion}</span> } : null,
    storage?.engine === "sqlite" && storage.legacyBackup ? { label: "Bisherige Datei", value: <span className="break-all font-mono text-base">{storage.legacyBackup}</span> } : null,
    storage?.engine === "legacy-json" && storage.reason ? { label: "Grund", value: <span className="font-mono text-base">{storage.reason}</span> } : null,
    appInfo?.version ? { label: "App-Version", value: <span className="font-mono text-base">{appInfo.version}</span> } : null,
  ] as (KeyValueItem | null)[]).filter((item): item is KeyValueItem => item !== null);

  const shownRecoveries = recoveries.slice(0, recoveryLimit);

  return (
    <Page>
      <PageHeader
        title={de ? "Datensicherung" : t(language, "backup.title")}
        status={data ? <StatusPill tone={state.tone}>{state.word}</StatusPill> : undefined}
        description={data ? headline : t(language, "backup.description")}
      />

      <FormPage>
        <Section
          title="Sichern"
          headingId="sichern"
          summary={desktop && !folder?.folder
            ? `Helferlein speichert alle ${AUTO_BACKUP_INTERVAL_DAYS} Tage beim Öffnen der App eine Sicherungsdatei in einen Ordner Ihrer Wahl, am besten auf einem USB-Stick, einer externen Festplatte oder in einem Cloud-Ordner. Die letzten zwölf Sicherungen bleiben erhalten.`
            : contentsText}
        >
          <KeyValueList variant="leader" items={saveFacts} />
          {folderUnavailable && (
            <StatusNote tone="attention" title="Der Sicherungsordner ist gerade nicht erreichbar.">
              Ist der USB-Stick oder die Festplatte angeschlossen? Bis dahin können Sie die Sicherung als ZIP-Datei an einem anderen Ort speichern.
            </StatusNote>
          )}
          <div className="flex flex-wrap items-center gap-2.5">{saveActions}</div>
          {desktop && folder?.folder && (
            <Choice
              label="Automatisch sichern"
              hint="Ausgeschaltet bleibt der Ordner gemerkt; Sie sichern dann nur noch von Hand."
              checked={autoBackup}
              disabled={busy}
              onChange={(e) => { if (!adapter) return; if (e.target.checked) { updateSettings(adapter, (prev) => ({ ...prev, backupEnabled: true })); setFolderMessage(null); } else void stopAutoBackup(); }}
            />
          )}
          {!desktop && <p className="font-sans text-base text-ink-muted">Automatische Sicherungen in einen Ordner gibt es in der installierten Desktop-App.</p>}
          {folderMessage && <StatusNote tone={folderMessage.tone} role={folderMessage.tone === "error" ? "alert" : "status"}>{folderMessage.text}</StatusNote>}
          {exportMessage && <StatusNote tone={exportMessage.tone} role="status">{exportMessage.text}</StatusNote>}
          {exportWarning && <StatusNote tone="attention" role="alert">{exportWarning}</StatusNote>}
        </Section>

        <Section
          title={desktop ? "Ihre Daten auf diesem Computer" : "Ihre Daten in diesem Browser"}
          headingId="daten"
          summary={desktop && !folder?.folder ? contentsText : undefined}
        >
          {protection && <p className="max-w-reading font-sans text-lg text-ink-body">{protection}</p>}
          <KeyValueList variant="leader" items={storageItems} />
          {technical.length > 0 && (
            <Disclosure title="Technische Angaben" summary="Für Rückfragen beim Support: Speicherort, Schutz, Speicherart und Versionen.">
              <KeyValueList variant="leader" items={technical} />
            </Disclosure>
          )}
        </Section>

        <Section title={de ? "Wiederherstellen" : t(language, "backup.import")} headingId="wiederherstellen" summary={t(language, "backup.restoreDescription")}>
          <StatusNote tone="attention">{t(language, "backup.replaceWarning")}</StatusNote>
          <div className="flex flex-wrap items-center gap-3">
            {desktop
              ? <Button disabled={busy} onClick={() => { void handleOpenBackup(); }}>{de ? "Sicherungsdatei wählen …" : "Choose backup file …"}</Button>
              : (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={handleImport}
                    tabIndex={-1}
                    aria-label={de ? "Sicherungsdatei wählen" : "Choose backup file"}
                    className="sr-only"
                  />
                  <Button disabled={busy} onClick={() => fileInputRef.current?.click()}>{de ? "Sicherungsdatei wählen …" : "Choose backup file …"}</Button>
                  <span className="font-sans text-base text-ink-muted">{de ? "JSON-Datei aus „Sicherung herunterladen“" : "JSON file from a downloaded backup"}</span>
                </>
              )}
          </div>
          {busy && <p role="status" className="font-sans text-base text-ink-muted">{de ? "Daten werden gelesen und gesichert …" : "Reading and saving data …"}</p>}
          {importStatus === "success" && <StatusNote tone="ok" role="status">{t(language, "backup.importSuccess")}</StatusNote>}
          {importStatus === "error" && <StatusNote tone="error" role="alert">{importMessage || t(language, "backup.importError")}</StatusNote>}

          {desktop && (
            <div className="mt-6 flex min-w-0 flex-col gap-4">
              <SectionHeader
                as="h3"
                title={de ? "Wiederherstellungspunkte" : "Local recovery snapshots"}
                summary={de ? "Helferlein legt sie selbst an: vor Updates und Wiederherstellungen sowie von zuletzt bestätigten Speicherständen. Jeder lässt sich auch zuerst als JSON-Datei speichern." : "Backups before updates and restores, plus confirmed recent snapshots. You can download any snapshot as JSON first."}
                actions={<Button size="sm" variant="ghost" disabled={busy} onClick={() => { void loadRecoveries(); }}>{de ? "Aktualisieren" : "Refresh"}</Button>}
              />
              {recoveryMessage && <StatusNote tone="error" role="alert">{recoveryMessage}</StatusNote>}
              {recoveries.length === 0
                ? <p className="font-sans text-lg text-ink-muted">{de ? "Noch keine lokalen Wiederherstellungspunkte verfügbar." : "No local recovery snapshots available yet."}</p>
                : (
                  <ListRows label={de ? "Wiederherstellungspunkte" : "Recovery snapshots"} bleed={false}>
                    {shownRecoveries.map((entry) => (
                      <ListRow
                        key={entry.id}
                        title={<span title={entry.label}>{recoveryTitle(entry, de)}</span>}
                        sub={<Facts items={[
                          new Date(entry.createdAt).toLocaleString(de ? "de-DE" : "en-US", { dateStyle: "medium", timeStyle: "short" }),
                          `${(entry.size / 1024).toLocaleString(de ? "de-DE" : "en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`,
                        ]} />}
                        action={(
                          <>
                            <Button size="sm" disabled={busy} onClick={() => { void handleRecovery(entry, true); }}>{de ? "Wiederherstellen …" : "Restore …"}</Button>
                            <OverflowMenu
                              label={`${de ? "Weitere Aktionen für" : "More actions for"} „${recoveryTitle(entry, de)}“ (${new Date(entry.createdAt).toLocaleString(de ? "de-DE" : "en-US", { dateStyle: "medium", timeStyle: "short" })})`}
                              items={[{ label: de ? "Als JSON-Datei speichern" : "Save as JSON", onSelect: () => { void handleRecovery(entry, false); } }]}
                            />
                          </>
                        )}
                      />
                    ))}
                  </ListRows>
                )}
              {recoveries.length > recoveryLimit && (
                <div>
                  <Button variant="quiet" disabled={busy} onClick={() => setRecoveryLimit((limit) => limit + 20)}>
                    {de ? `Weitere anzeigen (noch ${recoveries.length - recoveryLimit})` : "Show more snapshots"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </Section>
      </FormPage>

      <ConfirmDialog
        open={confirmation !== null}
        onClose={() => settleConfirmation(false)}
        onConfirm={() => settleConfirmation(true)}
        title={confirmation?.title ?? ""}
        description={confirmation?.description}
        confirmLabel={confirmation?.confirmLabel}
        cancelLabel={de ? "Abbrechen" : "Cancel"}
        returnFocusSelector="#wiederherstellen"
      />
    </Page>
  );
}
