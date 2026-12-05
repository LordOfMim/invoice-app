"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { PDFWorker } from "pdfjs-dist";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/platform/lib/cn";
import { printDocumentPdf } from "@/lib/pdf";
import { withPrintLock } from "@/lib/printing";
import { fitLayout, readStoredZoom, storeZoom, ZOOM_STEPS, type TextBox, type Zoom } from "./fit";
import { PdfPagesView } from "./page-view";
import { createPdfWorker, loadPdfjs } from "./pdfjs";
import { createPreviewScheduler, StalePreviewError, type PreviewScheduler, type PreviewState } from "./scheduler";

/** A4 width in CSS pixels: the printed size at 100 %. */
const PAPER_WIDTH = (210 * 96) / 25.4;
/** A new PDF starts this long after the last change, so typing never waits for printing. */
export const PREVIEW_DELAY_MS = 700;
/** The element whose content is printed; its changes trigger a new PDF. */
const SOURCE_ID = "invoice-preview";
/** Shown for every failed print; the technical cause goes to the console only. */
const PRINT_FAILED = "Die PDF konnte nicht erstellt werden.";
const DRAW_FAILED = "Die PDF konnte nicht angezeigt werden.";

/** A message for people instead of an IPC or pdf.js error text; the original stays available for diagnosis. */
function friendly(message: string, error: unknown) {
  console.warn(`PDF-Vorschau: ${message}`, error);
  return new Error(message);
}

const noSubscribe = () => () => {};
const hasNativePdf = () => typeof window !== "undefined" && !!window.electronAPI?.printToPDF;
const isMac = () => typeof window !== "undefined" && (window.electronAPI?.platform === "darwin" || /mac/i.test(navigator.userAgent));

type Props = {
  /** Id of the section (`aria-controls` targets it). */
  id: string;
  className?: string;
  /** "Rechnung" or "Angebot": names the scroll region and the pages. */
  documentLabel: string;
  /** The pane is on screen. A hidden pane makes no PDFs and catches up when shown. */
  active: boolean;
  /** The scroll container (focus target of the narrow-layout switch). */
  frameRef?: RefObject<HTMLDivElement | null>;
  /**
   * Renders the printed document: the single `#invoice-preview.print-area`. It stays in the DOM in every mode
   * because the PDF is printed from it. `hidden` is true while the PDF pages stand in for it on screen; then it
   * must carry the `screen-hidden` class (print still sees it).
   */
  children: (paper: { scale: number; hidden: boolean }) => ReactNode;
};

const INITIAL_STATE: PreviewState = { running: false, stale: true, error: null, hasResult: false };

/**
 * The document pane of the invoice workspace. In the desktop app it shows the real PDF: printed with the export's
 * own function and options (`printDocumentPdf`), PREVIEW_DELAY_MS after the last change, drawn with pdf.js. Without
 * the desktop app (browser mode) it shows the HTML print view, labelled as such. Only viewing happens here; saving
 * and sending stay with the actions of the page.
 */
export function DocumentPreview({ id, className, documentLabel, active, frameRef, children }: Props) {
  const nativePdf = useSyncExternalStore(noSubscribe, hasNativePdf, () => false);
  const mac = useSyncExternalStore(noSubscribe, isMac, () => false);
  const [htmlFallback, setHtmlFallback] = useState(false);
  const pdfMode = nativePdf && !htmlFallback;

  const ownFrame = useRef<HTMLDivElement>(null);
  const frame = frameRef ?? ownFrame;
  const pagesRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PdfPagesView | null>(null);
  const schedulerRef = useRef<PreviewScheduler | null>(null);
  const anchor = useRef<{ x: number; y: number } | null>(null);

  const [state, setState] = useState<PreviewState>(INITIAL_STATE);
  /** Pages of some PDF are on screen (the first drawing finished). */
  const [shown, setShown] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageWidth, setPageWidth] = useState(PAPER_WIDTH);
  /** Text extent of the PDF's first page; „Einpassen“ fits it instead of the whole sheet (PDF mode only). */
  const [textBox, setTextBox] = useState<TextBox | null>(null);
  /** Width available to the pages (the frame's content box). */
  const [available, setAvailable] = useState(PAPER_WIDTH);
  // The zoom chosen on this device (localStorage, read after hydration); a choice in this session overrides it.
  const storedZoom = useSyncExternalStore(noSubscribe, readStoredZoom, () => "fit" as Zoom);
  const [chosenZoom, setChosenZoom] = useState<Zoom | null>(null);
  const zoom = chosenZoom ?? storedZoom;
  const layout = fitLayout(zoom, available, pageWidth, pdfMode ? textBox : null);
  const scale = layout.scale;
  const scaleRef = useRef(scale);
  /** Read by the page view right before it draws a new PDF (onLayout), outside React's render. */
  const fitInputs = useRef({ zoom, available });
  useLayoutEffect(() => { fitInputs.current = { zoom, available }; }, [zoom, available]);

  // Available width: measure before paint (also when a hidden pane becomes visible), then follow resizes.
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = (width: number) => { if (width > 2) setAvailable(width - 2); };
    const style = getComputedStyle(element);
    measure(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame, active]);

  // PDF mode: pdf.js, its worker, the page view and the scheduler live as long as the pane does.
  useEffect(() => {
    if (!pdfMode) return;
    const container = pagesRef.current;
    const scroller = frame.current;
    const source = document.getElementById(SOURCE_ID);
    if (!container || !scroller || !source) return;
    let disposed = false;
    let pdfWorker: { worker: PDFWorker; dispose: () => void } | null = null;
    let waiting: Uint8Array | null = null;
    let drawToken = 0;

    const draw = (bytes: Uint8Array) => {
      const view = viewRef.current;
      if (!view) { waiting = bytes; return; }
      const token = ++drawToken;
      setDrawing(true);
      view.show(bytes).then((replaced) => {
        if (disposed || !replaced) return;
        setShown(true);
      }, (error) => {
        if (!disposed) scheduler.fail(friendly(DRAW_FAILED, error));
      }).finally(() => {
        if (!disposed && token === drawToken) setDrawing(false);
      });
    };

    const scheduler = createPreviewScheduler<Uint8Array>({
      delayMs: PREVIEW_DELAY_MS,
      produce: (isCurrent) => withPrintLock(async () => {
        if (!isCurrent()) throw new StalePreviewError();
        let bytes: Uint8Array | null;
        try {
          bytes = await printDocumentPdf();
        } catch (error) {
          throw friendly(PRINT_FAILED, error);
        }
        if (!bytes) throw new Error("Die PDF-Vorschau gibt es nur in der Desktop-App.");
        if (!isCurrent()) throw new StalePreviewError();
        return bytes;
      }),
      deliver: draw,
      onState: setState,
    });
    schedulerRef.current = scheduler;

    // Any change of the printed DOM (text, a logo, another template) makes a new PDF. Zoom and visibility of the
    // paper itself are screen-only and ignored.
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !(record.type === "attributes" && record.target === source))) scheduler.changed();
    });
    observer.observe(source, { subtree: true, childList: true, characterData: true, attributes: true });
    scheduler.changed({ immediate: true });

    loadPdfjs().then((pdfjs) => {
      if (disposed) return;
      pdfWorker = createPdfWorker(pdfjs);
      viewRef.current = new PdfPagesView({
        pdfjs,
        worker: pdfWorker.worker,
        container,
        scroller,
        pageClassName: "bg-white shadow-low",
        pageLabel: (index, count) => `${documentLabel}, Seite ${index + 1} von ${count}`,
        onPageCount: setPageCount,
        // A changed sheet or type area changes the fitted zoom: apply it before this PDF is drawn, so the first
        // picture already has its final size (no second drawing, no jump), then let React follow.
        onLayout: ({ pageSize, textBox: box }) => {
          const { zoom: currentZoom, available: width } = fitInputs.current;
          const next = fitLayout(currentZoom, width, pageSize.width, box).scale;
          scaleRef.current = next;
          viewRef.current?.setScale(next);
          setPageWidth(pageSize.width);
          setTextBox((previous) => (previous && box && Math.abs(previous.left - box.left) < 0.5 && Math.abs(previous.right - box.right) < 0.5 ? previous : box));
        },
        onRenderError: (error) => scheduler.fail(friendly(DRAW_FAILED, error)),
      });
      viewRef.current.setScale(scaleRef.current);
      if (waiting) { const bytes = waiting; waiting = null; draw(bytes); }
    }, (error) => {
      if (!disposed) scheduler.fail(friendly("Die Anzeige für PDFs konnte nicht geladen werden.", error));
    });

    return () => {
      disposed = true;
      observer.disconnect();
      scheduler.dispose();
      schedulerRef.current = null;
      viewRef.current?.destroy();
      viewRef.current = null;
      pdfWorker?.dispose();
      setState(INITIAL_STATE);
      setShown(false);
      setDrawing(false);
      setPageCount(0);
      setTextBox(null);
    };
  }, [pdfMode, frame, documentLabel]);

  useEffect(() => { schedulerRef.current?.setActive(active); }, [active, pdfMode]);

  // Apply the zoom before paint and keep the point in the middle of the view where it was.
  useLayoutEffect(() => {
    scaleRef.current = scale;
    viewRef.current?.setScale(scale);
    const element = frame.current;
    const point = anchor.current;
    anchor.current = null;
    if (!element || !point) return;
    element.scrollLeft = point.x * element.scrollWidth - element.clientWidth / 2;
    element.scrollTop = point.y * element.scrollHeight - element.clientHeight / 2;
  }, [scale, frame]);

  const changeZoom = useCallback((next: Zoom) => {
    const element = frame.current;
    if (element && element.scrollHeight > 0) {
      anchor.current = {
        x: (element.scrollLeft + element.clientWidth / 2) / Math.max(1, element.scrollWidth),
        y: (element.scrollTop + element.clientHeight / 2) / Math.max(1, element.scrollHeight),
      };
    }
    setChosenZoom(next);
    storeZoom(next);
  }, [frame]);
  const zoomIn = () => changeZoom(ZOOM_STEPS.find((step) => step > scale + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  const zoomOut = () => changeZoom([...ZOOM_STEPS].reverse().find((step) => step < scale - 0.001) ?? ZOOM_STEPS[0]);

  // The page in the middle of the view, for "Seite 1 von 2".
  useEffect(() => {
    const element = frame.current;
    if (!element || !pdfMode) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const pages = viewRef.current?.pageElements ?? [];
      if (!pages.length) return;
      const box = element.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      let index = pages.findIndex((page) => page.getBoundingClientRect().bottom >= middle);
      if (index < 0) index = pages.length - 1;
      setCurrentPage(index + 1);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    element.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => { element.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, [frame, pdfMode, pageCount]);

  // ⌘/Ctrl + / − / 0 zoom the preview while it has focus (elsewhere they keep zooming the whole window).
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomIn();
    else if (event.key === "-" || event.key === "_") zoomOut();
    else if (event.key === "0") changeZoom("fit");
    else return;
    event.preventDefault();
  };

  const modKey = mac ? "⌘" : "Strg";
  const title = pdfMode ? "PDF-Vorschau" : "Druckansicht";
  const updating = pdfMode && shown && (state.stale || state.running || drawing) && !state.error;
  const showPlaceholder = pdfMode && !shown && !state.error;
  const blockingError = pdfMode && !!state.error && !shown;

  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      onKeyDown={onKeyDown}
      data-preview-mode={pdfMode ? "pdf" : "html"}
      data-preview-status={!pdfMode ? "ready" : state.error ? "error" : showPlaceholder ? "loading" : updating ? "updating" : "ready"}
      className={cn("min-w-0 overflow-hidden rounded-card-sm bg-surface-muted shadow-medium", className)}>
      <div className="no-print flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line bg-surface-rail px-3 py-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 id={`${id}-title`} className="font-sans text-base font-semibold tracking-snug text-ink">{title}</h2>
          <span className="font-sans text-base tracking-snug text-ink-muted tabular-nums">
            {updating ? "Wird aktualisiert …" : pdfMode && pageCount > 0 ? `Seite ${Math.min(currentPage, pageCount)} von ${pageCount}` : null}
          </span>
        </div>
        {/* 40px targets with a visible edge: „größer“ is the control this pane is used for most. */}
        <div role="group" aria-label="Vergrößerung der Vorschau" className="flex items-center gap-1.5">
          <Button aria-label="Vorschau verkleinern" title={`Verkleinern (${modKey} −)`} disabled={scale <= ZOOM_STEPS[0] + 0.001} onClick={zoomOut} className="w-10 px-0 text-2xl">−</Button>
          <span className="w-12 text-center font-sans text-base text-ink-body tabular-nums" aria-live="off" aria-label={`Vergrößerung ${Math.round(scale * 100)} Prozent`}>{Math.round(scale * 100)}%</span>
          <Button aria-label="Vorschau vergrößern" title={`Vergrößern (${modKey} +)`} disabled={scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.001} onClick={zoomIn} className="w-10 px-0 text-2xl">+</Button>
          <Button aria-pressed={zoom === "fit"} title={`An die Breite anpassen (${modKey} 0)`} onClick={() => changeZoom("fit")}>Einpassen</Button>
          {nativePdf && htmlFallback && <Button variant="ghost" onClick={() => setHtmlFallback(false)}>PDF-Vorschau</Button>}
        </div>
      </div>

      {/* Height budget so the sticky pane fits beside the inputs down to the page end: viewport minus the shell
          header, the 1rem sticky gap, this toolbar (~3.1rem: 40px controls, 4px
          padding) and the page's 4rem bottom padding (AppShell main pb-16).
          Taller, the pane would slide under the shell header once the inputs column ends. */}
      <div
        ref={frame}
        tabIndex={0}
        role="region"
        aria-label={`${pdfMode ? "PDF-Vorschau" : "Druckansicht"} ${documentLabel === "Angebot" ? "des Angebots" : "der Rechnung"}, scrollbar`}
        aria-busy={pdfMode && (showPlaceholder || updating) ? true : undefined}
        className="invoice-preview-frame max-h-[calc(100dvh_-_var(--shell-header,3.5rem)_-_8.25rem)] min-h-80 min-w-0 overflow-auto overscroll-contain p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {pdfMode && state.error && shown && (
          <div role="status" className="no-print sticky top-0 z-10 mx-auto mb-3 flex max-w-[210mm] flex-wrap items-center justify-between gap-2 rounded-md bg-warn-tint px-3 py-2 font-sans text-base tracking-snug text-warn-ink shadow-low">
            <span className="min-w-0">Die Vorschau zeigt einen älteren Stand. {state.error}</span>
            <Button size="sm" onClick={() => schedulerRef.current?.retry()}>Erneut versuchen</Button>
          </div>
        )}

        {blockingError && (
          <div role="status" className="no-print mx-auto flex w-full max-w-[210mm] flex-col items-start gap-3 rounded-md bg-surface p-5 font-sans text-base tracking-snug text-ink-body shadow-low">
            <p className="text-lg font-medium text-ink">Die PDF-Vorschau ist gerade nicht verfügbar.</p>
            <p>{state.error} Ihre Eingaben bleiben erhalten. Die Druckansicht zeigt das Dokument ohne PDF.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => schedulerRef.current?.retry()}>Erneut versuchen</Button>
              <Button size="sm" variant="ghost" onClick={() => setHtmlFallback(true)}>Druckansicht zeigen</Button>
            </div>
          </div>
        )}

        {showPlaceholder && (
          <div aria-hidden="true" className="no-print mx-auto flex items-start justify-center bg-white pt-24 shadow-low" style={{ width: PAPER_WIDTH * scale, height: PAPER_WIDTH * Math.SQRT2 * scale }}>
            <span className="font-sans text-base tracking-snug text-ink-muted">PDF-Vorschau wird erstellt …</span>
          </div>
        )}

        {/* „Einpassen“ may crop the sheet's blank margins on screen (fit.ts); the clip keeps them out of the scroll
            width, so no sideways scrolling appears. */}
        {pdfMode && (
          <div className={cn("no-print overflow-x-clip", (showPlaceholder || blockingError) && "hidden")}>
            <div
              ref={pagesRef}
              className="mx-auto flex w-max min-w-full flex-col items-center gap-4"
              style={layout.cropLeft || layout.cropRight ? { marginLeft: -layout.cropLeft, marginRight: -layout.cropRight } : undefined}
            />
          </div>
        )}

        {children({ scale: pdfMode ? 1 : scale, hidden: pdfMode })}
      </div>
    </section>
  );
}
