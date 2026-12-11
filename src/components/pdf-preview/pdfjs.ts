import type { PDFWorker } from "pdfjs-dist";

type Pdfjs = typeof import("pdfjs-dist");

let loading: Promise<Pdfjs> | null = null;

/** pdf.js is loaded only when a PDF preview is shown (desktop app), never for the browser mode or other pages. */
export function loadPdfjs(): Promise<Pdfjs> {
  loading ??= import("pdfjs-dist").catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

/**
 * A pdf.js worker for one preview. The worker script is bundled with the app (`new Worker(new URL(…))` is resolved
 * by the bundler into a local static file), so nothing is fetched from the network. Call `dispose` when done.
 */
export function createPdfWorker(pdfjs: Pdfjs): { worker: PDFWorker; dispose: () => void } {
  const port = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module", name: "pdf-preview" });
  const worker = new pdfjs.PDFWorker({ port: port as never });
  return {
    worker,
    dispose() {
      worker.destroy();
      // A caller-supplied port is not terminated by pdf.js.
      port.terminate();
    },
  };
}
