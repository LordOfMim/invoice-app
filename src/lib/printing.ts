/** Wait for the single invoice DOM, its local fonts and every rendered logo before either PDF flow. */
export async function waitForInvoicePrintReady(timeoutMs = 7000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frames = new Set<number>();
  const frame = () => new Promise<void>((resolve) => {
    const id = requestAnimationFrame(() => { frames.delete(id); resolve(); });
    frames.add(id);
  });
  const ready = async () => {
    await frame();
    await frame();
    await document.fonts.ready;
    const preview = document.getElementById("invoice-preview");
    if (!preview) throw new Error("Die Rechnungsvorschau ist noch nicht verfügbar. Bitte erneut versuchen.");
    await Promise.all(Array.from(preview.querySelectorAll("img")).map(async (image) => {
      try {
        await image.decode();
        if (!image.complete || image.naturalWidth <= 0) throw new Error("Image is incomplete");
      } catch {
        throw new Error("Ein Logo oder Bild der Rechnung konnte nicht geladen werden. Bitte die Bilddatei prüfen oder das Logo entfernen. Es wurde keine PDF erstellt.");
      }
    }));
  };
  try {
    await Promise.race([
      ready(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Die Schrift oder ein Bild der Rechnung konnte nicht rechtzeitig geladen werden. Es wurde keine PDF erstellt. Bitte erneut versuchen oder das Logo prüfen.")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    for (const id of frames) cancelAnimationFrame(id);
  }
}

let printQueue: Promise<void> = Promise.resolve();
let printsWaiting = 0;

/**
 * Runs one print of this window after every earlier one has finished. A window prints one document at a time; the
 * live PDF preview, "PDF speichern" and the mail attachment all print the same page, so they queue here instead of
 * failing or interleaving. Keep only the print itself inside (not save dialogs), so the queue never waits for a person.
 */
export function withPrintLock<T>(task: () => Promise<T>): Promise<T> {
  printsWaiting += 1;
  const run = printQueue.then(task);
  printQueue = run.then(() => undefined, () => undefined).finally(() => { printsWaiting -= 1; });
  return run;
}

/** Whether a print is running or queued, e.g. to let a background preview yield to an export. */
export function printLockBusy(): boolean {
  return printsWaiting > 0;
}
