"use client";

import { useEffect, useState } from "react";
import { cn } from "@/components/platform/lib/cn";
import { StatusPill } from "@/components/ui/Status";
import type { Language } from "@/lib/domain";

/**
 * Autosave state. Nothing to click: saving is automatic.
 * - `pill` (default): word in a status pill.
 * - `line`: a quiet line with a coloured dot, for the foot of the sidebar.
 * - `dot`: only the dot while all is well (narrow header); a failed save always shows its words.
 */
export function StorageStatus({ language = "de", variant = "pill" }: { language?: Language; variant?: "pill" | "line" | "dot" }) {
  const [status, setStatus] = useState<"saving" | "saved" | "error">("saved");
  useEffect(() => window.electronAPI?.store.onStatus?.(setStatus), []);
  const de = language === "de";
  const label = status === "saving"
    ? (de ? "Wird gespeichert …" : "Saving …")
    : status === "error"
      ? (de ? "Speichern fehlgeschlagen. App geöffnet lassen." : "Saving failed. Keep the app open.")
      : (de ? "Lokal gespeichert" : "Saved locally");
  const hint = de ? "Alle Eingaben werden automatisch auf diesem Gerät gespeichert. Offline nutzbar." : "Every input is saved automatically on this device. Works offline.";
  const tone = status === "error" ? "error" : status === "saving" ? "attention" : "success";

  if (variant === "pill") {
    return (
      <span role="status" aria-live="polite" title={hint}>
        <StatusPill tone={tone}>{label}</StatusPill>
      </span>
    );
  }

  const dot = <span aria-hidden className={cn("size-2 shrink-0 rounded-pill", status === "error" ? "bg-danger" : status === "saving" ? "bg-warn" : "bg-success")} />;
  const words = status === "error" || variant === "line";
  return (
    <span
      role="status"
      aria-live="polite"
      title={words ? hint : `${label}. ${hint}`}
      className={cn(
        "inline-flex min-w-0 items-center gap-2 font-sans",
        status === "error" ? "font-medium text-danger-ink" : "text-ink-muted",
        variant === "line" ? "text-base" : "text-base max-sm:max-w-40",
        !words && "size-6 justify-center",
      )}
    >
      {dot}
      {words ? <span className="min-w-0">{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}
