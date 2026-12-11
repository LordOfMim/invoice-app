/**
 * A readable name for a local recovery snapshot. Both storage engines list files and points under their technical
 * names (e.g. `recovery-<sha256>`, `invoice-app-data.before-1.4.1.json`); those stay unchanged in the IPC and remain
 * visible as a tooltip, while the list and the restore question say what the snapshot is.
 */
export type RecoveryKind = "upgrade" | "last-good" | "recovery" | "automatic";

export function recoveryTitle(entry: { id: string; kind: RecoveryKind | string; label: string }, de: boolean): string {
  if (entry.id.startsWith("migration:")) return de ? "Vor der Umstellung auf die Datenbank" : "Before the switch to the database";
  if (entry.kind === "upgrade") {
    // `invoice-app-data.before-1.4.1.json`, `before-1.5.0.sqlite`, `before-1.5.0.<key tag>.sqlite`
    const version = /before-(.+?)(?:\.[0-9a-f]{16})?\.(?:json|sqlite)$/.exec(entry.label)?.[1];
    if (version) return de ? `Vor dem Update auf ${version}` : `Before the update to ${version}`;
    return de ? "Vor einem Update" : "Before an update";
  }
  if (entry.kind === "automatic") {
    const day = /auto-(\d{4})-(\d{2})-(\d{2})/.exec(entry.label);
    if (day) return de ? `Tageskopie vom ${day[3]}.${day[2]}.${day[1]}` : `Daily copy of ${day[1]}-${day[2]}-${day[3]}`;
    return de ? "Tageskopie" : "Daily copy";
  }
  if (entry.kind === "last-good") return de ? "Letzter bestätigter Speicherstand" : "Last confirmed save";
  if (entry.kind === "recovery") return de ? "Vor einer Wiederherstellung gesichert" : "Saved before a restore";
  return entry.label;
}
