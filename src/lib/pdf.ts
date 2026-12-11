import { waitForInvoicePrintReady, withPrintLock } from "@/lib/printing";

export type PdfResult = { ok: boolean; canceled?: boolean; message: string };

/**
 * The options of every ordinary document PDF ("PDF speichern", the live PDF preview and the declarations/reminders).
 * Changing them changes every printed document: do not, without a print comparison against older PDFs.
 */
export const DOCUMENT_PDF_OPTIONS = Object.freeze({ printBackground: true, preferCSSPageSize: true });

/**
 * Print the page's single `.print-area` into PDF bytes in the desktop app: wait until its fonts and images are ready,
 * then print the window with DOCUMENT_PDF_OPTIONS. The export and the live preview both call exactly this, so the
 * preview shows the bytes the export would save. Returns null outside the desktop app. The caller holds the print
 * lock (`withPrintLock`), so no two prints of the window overlap.
 */
export async function printDocumentPdf(): Promise<Uint8Array | null> {
  const api = window.electronAPI;
  if (!api?.printToPDF) return null;
  await waitForInvoicePrintReady();
  const bytes = await api.printToPDF({ ...DOCUMENT_PDF_OPTIONS });
  if (!bytes) throw new Error("Die PDF konnte nicht erstellt werden.");
  return new Uint8Array(bytes);
}

/**
 * Save the document currently shown in the page's single `.print-area` as a PDF. The desktop app prints it natively
 * and asks where to save; in a browser the system print dialog opens instead. Callers show `message` to the user.
 */
export async function savePrintAreaAsPdf(filename: string): Promise<PdfResult> {
  const api = window.electronAPI;
  if (!api?.printToPDF) {
    await waitForInvoicePrintReady();
    const original = document.title;
    document.title = filename.replace(/\.pdf$/i, "");
    try { window.print(); } finally { document.title = original; }
    return { ok: true, message: "" };
  }
  const bytes = await withPrintLock(printDocumentPdf);
  if (!bytes) throw new Error("Die PDF konnte nicht erstellt werden.");
  if (api.saveDocument) {
    const result = await api.saveDocument({ filename, bytes });
    if (!result.ok && !result.canceled) throw new Error(result.error || "Speichern fehlgeschlagen.");
    return result.ok ? { ok: true, message: "PDF gespeichert." } : { ok: false, canceled: true, message: "" };
  }
  downloadPdf(bytes, filename);
  return { ok: true, message: "PDF gespeichert." };
}

/** Hand PDF bytes to the browser as a download (desktop builds without the native save dialog). */
export function downloadPdf(bytes: Uint8Array, filename: string) {
  const copy = new Uint8Array(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** File-name safe text for PDFs named after a document number or a customer. */
export function safeFilePart(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return cleaned.slice(0, 80) || fallback;
}
