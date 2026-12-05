"use client";

import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { parsePersistedData } from "@/lib/storage/store";
import { STORAGE_KEY } from "@/lib/storage/keys";
import { Button } from "@/components/ui/Button";

function RecoveryScreen() {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dataFolder, setDataFolder] = useState("");
  const operation = useRef(false);

  // The real data folder of this installation (packaged builds use the folder `invoice-app`, not the product name).
  useEffect(() => {
    let active = true;
    window.electronAPI?.getAppInfo?.().then((info) => { if (active && typeof info?.path === "string") setDataFolder(info.path); }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function readOriginal() {
    const api = window.electronAPI?.store;
    const desktop = api ? await api.get(STORAGE_KEY) : null;
    return desktop ?? localStorage.getItem(STORAGE_KEY);
  }

  function originalBytes(original: unknown) {
    if (original === null || original === undefined) return null;
    if (typeof original === "string") return original;
    const serialized = JSON.stringify(original);
    if (serialized === undefined) throw new Error("Die Originaldaten lassen sich nicht sicher sichern. Wiederherstellung abgebrochen.");
    return serialized;
  }

  async function downloadOriginal() {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage("");
    try {
      const original = originalBytes(await readOriginal());
      if (original === null) throw new Error("Keine lesbare Sicherung vorhanden.");
      const url = URL.createObjectURL(new Blob([original], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `Helferlein-Original-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setMessage("Die Originaldatei konnte nicht gelesen werden. Bitte den Helferlein-Datenordner sichern.");
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  async function restore(file?: File) {
    if (!file || operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage("");
    try {
      const raw = await file.text();
      if (!parsePersistedData(raw)) throw new Error("Diese Datei ist keine unterstützte Helferlein-Sicherung.");
      if (!window.confirm("Diese Sicherung wiederherstellen? Die bisherigen Originaldaten werden vorher zusätzlich gesichert.")) return;
      const original = originalBytes(await readOriginal());
      const recoveryKey = `${STORAGE_KEY}:recovery:${new Date().toISOString()}:before-recovery`;
      const api = window.electronAPI?.store as (NonNullable<Window["electronAPI"]>["store"] & { flush?: () => Promise<boolean> }) | undefined;
      if (api) {
        if (!api.flush) throw new Error("Die sichere Wiederherstellung ist noch nicht verfügbar. Bitte die App neu starten.");
        if (original !== null && await api.set(recoveryKey, original) !== true) {
          throw new Error("Die Sicherung der Originaldaten ist fehlgeschlagen. Es wurden keine Ersatzdaten geschrieben.");
        }
        // The original recovery copy must be durable before replacing the primary.
        if (await api.flush() !== true) throw new Error("Die Sicherung der Originaldaten konnte nicht bestätigt werden. Wiederherstellung abgebrochen.");
        if (await api.set(STORAGE_KEY, raw) !== true || await api.flush() !== true) {
          throw new Error("Die Wiederherstellung konnte nicht dauerhaft gespeichert werden. Die Sicherung der Originaldaten bleibt erhalten. Bitte die App geöffnet lassen.");
        }
      } else {
        if (original !== null) localStorage.setItem(recoveryKey, original);
        localStorage.setItem(STORAGE_KEY, raw);
      }
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Wiederherstellung fehlgeschlagen. Es wurde keine erfolgreiche Speicherung bestätigt.");
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  // Recovery state (docs/design-reference.md): what happened, that nothing was overwritten, then two numbered steps.
  return <main className="mx-auto flex w-full max-w-form flex-col gap-10 px-5 py-14 sm:px-8">
    <div className="flex flex-col gap-3">
      <p className="inline-flex items-center gap-2 font-sans text-base font-medium text-warn-ink"><span aria-hidden className="size-2 rounded-pill bg-warn" />Wiederherstellung</p>
      <h1 className="font-sans text-display font-semibold tracking-display text-ink">Helferlein konnte die Daten nicht sicher öffnen</h1>
      <p className="max-w-reading font-sans text-xl text-ink-body">Die vorhandenen Daten werden nicht durch einen leeren Datenbestand ersetzt. Sichern Sie zuerst das Original und stellen Sie anschließend eine bekannte JSON-Sicherung wieder her.</p>
    </div>
    <ol className="flex flex-col border-t border-line">
      <li className="flex flex-col gap-3 border-b border-line py-6 sm:flex-row sm:items-start sm:gap-5">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-muted font-sans text-lg font-semibold text-ink-secondary">1</span>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <p className="font-sans text-2xl font-medium text-ink">Original sichern</p>
          <div><Button variant="primary" disabled={busy} onClick={() => { void downloadOriginal(); }}>Originaldaten sichern</Button></div>
        </div>
      </li>
      <li className="flex flex-col gap-3 border-b border-line py-6 sm:flex-row sm:items-start sm:gap-5">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-muted font-sans text-lg font-semibold text-ink-secondary">2</span>
        <label className="flex min-w-0 flex-1 flex-col gap-3 font-sans text-2xl font-medium text-ink">JSON-Sicherung wiederherstellen
          <input type="file" disabled={busy} accept=".json,application/json" className="block w-full font-sans text-base font-normal text-ink-secondary file:mr-3 file:h-10 file:cursor-pointer file:rounded-md file:border-0 file:bg-surface file:px-4 file:font-sans file:text-lg file:font-medium file:text-ink file:shadow-low hover:file:bg-surface-muted" onChange={(event) => { void restore(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
      </li>
    </ol>
    {busy && <p role="status" className="font-sans text-lg text-ink-muted">Daten werden gelesen und gesichert …</p>}
    {message && <p role="alert" className="rounded-lg border border-danger-line bg-danger-tint px-4 py-3.5 font-sans text-lg text-danger-ink">{message}</p>}
    <p className="font-sans text-base text-ink-muted">
      {dataFolder
        ? <>Datenordner dieser Installation: <span className="break-all font-mono">{dataFolder}</span>. </>
        : <>Der Datenordner liegt im Benutzerordner der App (auf dem Mac unter Library / Application Support / invoice-app). </>}
      Bei einer nicht lesbaren Datei bleibt diese am bisherigen Ort erhalten.
    </p>
  </main>;
}

export class StorageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <RecoveryScreen /> : this.props.children; }
}
