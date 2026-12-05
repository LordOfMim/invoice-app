import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask } from "pdfjs-dist";
import type { TextBox } from "./fit";

type Pdfjs = typeof import("pdfjs-dist");

/** PDF points to CSS pixels (72 → 96 per inch): a 100 % preview has the size of the printed sheet. */
export const PDF_TO_CSS = 96 / 72;
/** Upper bound of one page canvas. Above it the page renders with fewer device pixels instead of growing memory. */
const MAX_CANVAS_PIXELS = 4096 * 4096;

type Size = { width: number; height: number };
type Rendered = { doc: PDFDocumentProxy; scale: number; ratio: number };

type Slot = {
  element: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  rendered: Rendered | null;
  /** Close to the visible part of the scroll container (IntersectionObserver with a margin). */
  near: boolean;
};

export type PagesViewOptions = {
  pdfjs: Pdfjs;
  worker: PDFWorker;
  /** The element the pages are appended to; owned by this view. */
  container: HTMLElement;
  /** The scroll container around it (for lazy rendering of pages far from view). */
  scroller: HTMLElement;
  /** Accessible name of page `index` of `count`. */
  pageLabel: (index: number, count: number) => string;
  /** Classes of each page box (paper colour, shadow). */
  pageClassName?: string;
  onPageCount?: (count: number) => void;
  /**
   * A new PDF is about to be drawn: size and text extent of its first page (CSS pixels at 100 %). Called before any
   * page of it is drawn, so a zoom that depends on it (setScale) applies to the first drawing already.
   */
  onLayout?: (layout: { pageSize: Size; textBox: TextBox | null }) => void;
  /** A page could not be drawn (a broken PDF); the previous drawing stays. */
  onRenderError?: (error: unknown) => void;
};

function isCancel(error: unknown) {
  return !!error && typeof error === "object" && (error as { name?: string }).name === "RenderingCancelledException";
}

/** Horizontal extent of the text on a page; null when it has none or cannot be read (the sheet is fitted then). */
async function textBox(page: PDFPageProxy): Promise<TextBox | null> {
  try {
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    let left = Infinity;
    let right = -Infinity;
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [x, y] = [item.transform[4], item.transform[5]];
      for (const [px] of [viewport.convertToViewportPoint(x, y), viewport.convertToViewportPoint(x + item.width, y)]) {
        left = Math.min(left, px);
        right = Math.max(right, px);
      }
    }
    return right > left ? { left: left * PDF_TO_CSS, right: right * PDF_TO_CSS } : null;
  } catch {
    return null;
  }
}

function release(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  canvas.remove();
  // Free the backing store now instead of at the next garbage collection.
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Draws a PDF with pdf.js into one canvas per page, imperatively and outside React's tree.
 *
 * Double buffered: a new document or zoom is drawn into detached canvases first; only finished canvases replace the
 * shown ones, inside page boxes of fixed size, so the scroll position and the picture never jump or flash white.
 * Pages near the viewport are drawn first; the others are drawn when they scroll into view. Every replaced document is
 * destroyed (its fonts and worker memory go with it) and every replaced canvas releases its pixels.
 */
export class PdfPagesView {
  private readonly options: PagesViewOptions;
  private readonly observer: IntersectionObserver;
  private slots: Slot[] = [];
  private doc: PDFDocumentProxy | null = null;
  private pages: PDFPageProxy[] = [];
  private sizes: Size[] = [];
  private scale = 1;
  private loadToken = 0;
  private pumping = false;
  private destroyed = false;
  private readonly tasks = new Map<RenderTask, Rendered>();
  private resolutionQuery: MediaQueryList | null = null;

  constructor(options: PagesViewOptions) {
    this.options = options;
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const slot = this.slots.find((candidate) => candidate.element === entry.target);
        if (slot) slot.near = entry.isIntersecting;
      }
      void this.pump();
    }, { root: options.scroller, rootMargin: "50% 0px" });
    this.watchResolution();
  }

  get pageCount() {
    return this.slots.length;
  }

  /** Page boxes in document order, e.g. to find the page in view. */
  get pageElements(): HTMLElement[] {
    return this.slots.map((slot) => slot.element);
  }

  /** Size of the first page at 100 % in CSS pixels (A4 unless the template changes it). */
  get firstPageSize(): Size | null {
    return this.sizes[0] ?? null;
  }

  /**
   * Show a new PDF. Resolves true once it replaced the shown pages, false if a newer call or destroy() superseded it.
   * The bytes are handed to the pdf.js worker (the buffer is detached afterwards).
   */
  async show(bytes: Uint8Array): Promise<boolean> {
    const token = ++this.loadToken;
    const superseded = () => this.destroyed || token !== this.loadToken;
    const task = this.options.pdfjs.getDocument({
      data: bytes,
      worker: this.options.worker,
      // Chromium embeds every font it prints; nothing has to be fetched. Rendering stays on this thread (one
      // canvas per page, only after typing paused), so no second worker per document is started.
      useWasm: false,
      useSystemFonts: false,
      disableWorkerRendering: true,
      stopAtErrors: false,
    });
    let doc: PDFDocumentProxy;
    try {
      doc = await task.promise;
    } catch (error) {
      if (superseded()) return false;
      throw error;
    }
    if (superseded()) { void doc.loadingTask.destroy(); return false; }

    const canvases: Array<{ index: number; canvas: HTMLCanvasElement; rendered: Rendered }> = [];
    try {
      const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, index) => doc.getPage(index + 1)));
      if (superseded()) { void doc.loadingTask.destroy(); return false; }
      const sizes = pages.map((page) => {
        const viewport = page.getViewport({ scale: 1 });
        return { width: viewport.width * PDF_TO_CSS, height: viewport.height * PDF_TO_CSS };
      });
      if (this.options.onLayout) {
        const box = await textBox(pages[0]);
        if (superseded()) { void doc.loadingTask.destroy(); return false; }
        this.options.onLayout({ pageSize: sizes[0], textBox: box });
      }

      // Draw what is (nearly) in view before swapping; the first page when nothing is shown yet.
      const targets = this.slots.flatMap((slot, index) => (slot.near && index < pages.length ? [index] : []));
      if (!targets.length) targets.push(0);
      for (const index of targets) {
        let result: { canvas: HTMLCanvasElement; rendered: Rendered } | null = null;
        while (!result) {
          try {
            result = await this.render(doc, pages[index], sizes[index], this.scale);
          } catch (error) {
            // A zoom change cancels drawings at the old zoom: draw this page again at the new one.
            if (!isCancel(error) || superseded()) throw error;
          }
        }
        if (superseded()) { release(result.canvas); throw new Superseded(); }
        canvases.push({ index, ...result });
      }

      // Commit: keep page boxes, swap finished canvases, then let go of the previous document.
      const previous = this.doc;
      this.cancelTasks((rendered) => rendered.doc !== doc);
      this.doc = doc;
      this.pages = pages;
      this.sizes = sizes;
      this.syncSlots();
      for (const { index, canvas, rendered } of canvases) this.place(this.slots[index], canvas, rendered);
      if (previous) void previous.loadingTask.destroy();
      this.options.onPageCount?.(pages.length);
      void this.pump();
      return true;
    } catch (error) {
      for (const { canvas } of canvases) release(canvas);
      if (this.doc !== doc) void doc.loadingTask.destroy();
      if (error instanceof Superseded || superseded()) return false;
      throw error;
    }
  }

  /** Change the zoom (1 = printed size). Boxes resize at once; sharp pages follow, page by page, near the view first. */
  setScale(scale: number) {
    if (this.destroyed || !(scale > 0) || scale === this.scale) return;
    this.scale = scale;
    this.cancelTasks((rendered) => rendered.scale !== scale);
    this.layoutSlots();
    void this.pump();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.loadToken += 1;
    this.cancelTasks(() => true);
    this.observer.disconnect();
    this.resolutionQuery?.removeEventListener("change", this.onResolutionChange);
    for (const slot of this.slots) { release(slot.canvas); slot.element.remove(); }
    this.slots = [];
    void this.doc?.loadingTask.destroy();
    this.doc = null;
    this.pages = [];
  }

  private ratioFor(size: Size, scale: number) {
    const device = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    const cssPixels = size.width * scale * size.height * scale;
    return Math.max(0.5, Math.min(device, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssPixels))));
  }

  private async render(doc: PDFDocumentProxy, page: PDFPageProxy, size: Size, scale: number) {
    const ratio = this.ratioFor(size, scale);
    const viewport = page.getViewport({ scale: scale * PDF_TO_CSS * ratio });
    const canvas = document.createElement("canvas");
    // Rounded like the page box (layoutSlots), so at a ratio of 1 every canvas pixel is one screen pixel.
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    const rendered = { doc, scale, ratio };
    const task = page.render({ canvas, viewport });
    this.tasks.set(task, rendered);
    try {
      await task.promise;
    } catch (error) {
      release(canvas);
      throw error;
    } finally {
      this.tasks.delete(task);
    }
    return { canvas, rendered };
  }

  private cancelTasks(match: (rendered: Rendered) => boolean) {
    for (const [task, rendered] of this.tasks) if (match(rendered)) task.cancel();
  }

  private syncSlots() {
    const count = this.pages.length;
    while (this.slots.length > count) {
      const slot = this.slots.pop()!;
      this.observer.unobserve(slot.element);
      release(slot.canvas);
      slot.element.remove();
    }
    while (this.slots.length < count) {
      const element = document.createElement("div");
      element.setAttribute("role", "img");
      element.className = this.options.pageClassName ?? "";
      element.style.flex = "none";
      this.options.container.append(element);
      this.slots.push({ element, canvas: null, rendered: null, near: false });
      this.observer.observe(element);
    }
    this.slots.forEach((slot, index) => slot.element.setAttribute("aria-label", this.options.pageLabel(index, count)));
    this.layoutSlots();
  }

  private layoutSlots() {
    this.slots.forEach((slot, index) => {
      const size = this.sizes[index];
      if (!size) return;
      slot.element.style.width = `${Math.round(size.width * this.scale)}px`;
      slot.element.style.height = `${Math.round(size.height * this.scale)}px`;
    });
  }

  private place(slot: Slot, canvas: HTMLCanvasElement, rendered: Rendered) {
    const old = slot.canvas;
    slot.element.append(canvas);
    slot.canvas = canvas;
    slot.rendered = rendered;
    release(old);
  }

  private current(slot: Slot, index: number) {
    const rendered = slot.rendered;
    return !!rendered && rendered.doc === this.doc && rendered.scale === this.scale
      && rendered.ratio === this.ratioFor(this.sizes[index], this.scale);
  }

  /** Draw stale pages near the view, one at a time. */
  private async pump() {
    if (this.pumping || this.destroyed) return;
    this.pumping = true;
    try {
      for (;;) {
        const doc = this.doc;
        if (!doc || this.destroyed) return;
        const index = this.slots.findIndex((slot, i) => slot.near && !this.current(slot, i));
        if (index < 0) return;
        const scale = this.scale;
        const page = this.pages[index];
        try {
          const { canvas, rendered } = await this.render(doc, page, this.sizes[index], scale);
          const slot = this.slots[index];
          if (this.destroyed || this.doc !== doc || this.scale !== scale || !slot) { release(canvas); continue; }
          this.place(slot, canvas, rendered);
        } catch (error) {
          if (this.destroyed) return;
          if (isCancel(error) || this.doc !== doc || this.scale !== scale) continue;
          // Remember the failure for this state so the loop does not retry it forever; report it once.
          const slot = this.slots[index];
          if (slot) slot.rendered = { doc, scale, ratio: this.ratioFor(this.sizes[index], scale) };
          this.options.onRenderError?.(error);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private watchResolution() {
    if (typeof window === "undefined" || !window.matchMedia) return;
    this.resolutionQuery?.removeEventListener("change", this.onResolutionChange);
    this.resolutionQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.resolutionQuery.addEventListener("change", this.onResolutionChange);
  }

  /** Moving the window to a display with another pixel density redraws the pages sharp for it. */
  private onResolutionChange = () => {
    if (this.destroyed) return;
    this.watchResolution();
    void this.pump();
  };
}

class Superseded extends Error {}
