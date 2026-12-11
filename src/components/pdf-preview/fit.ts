/*
 * Zoom arithmetic of the PDF preview, free of DOM and pdf.js so it can be tested on its own.
 *
 * „Einpassen“ fits the type area (the text of the first page plus a safety margin) instead of the whole sheet: the
 * empty page margins cost about a fifth of the width, and the preview exists to read amounts and addresses. Only the
 * screen picture is cropped; the PDF itself stays as printed. Without a usable type area the whole sheet is fitted.
 */

/** CSS pixels per millimetre. */
const MM = 96 / 25.4;
/** Kept around the text, so table rules and right-aligned amounts are never cut. */
export const TEXT_SAFETY = 6 * MM;
/** A detected type area narrower than this share of the sheet is not trusted (e.g. a page with one short line). */
const MIN_TEXT_SHARE = 0.5;
/** „Einpassen“ never enlarges beyond the printed size. */
const MAX_FIT = 1;

export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type Zoom = "fit" | number;

/** Horizontal extent of the text on the first page, in CSS pixels at 100 % (from the sheet's left edge). */
export type TextBox = { left: number; right: number };

/** The type area to fit, widened by TEXT_SAFETY and checked for plausibility; null fits the whole sheet. */
export function typeArea(box: TextBox | null | undefined, pageWidth: number): TextBox | null {
  if (!box || !(pageWidth > 0) || !Number.isFinite(box.left) || !Number.isFinite(box.right)) return null;
  const left = Math.max(0, box.left - TEXT_SAFETY);
  const right = Math.min(pageWidth, box.right + TEXT_SAFETY);
  if (right - left < pageWidth * MIN_TEXT_SHARE) return null;
  return { left, right };
}

export type FitLayout = {
  /** Scale of the page (1 = printed size). */
  scale: number;
  /** Screen-only crop of the sheet's blank margins at this scale, in CSS pixels; 0 when the sheet fits. */
  cropLeft: number;
  cropRight: number;
};

/**
 * Layout of the pages for the available width. `zoom` is a fixed step or „fit“; only „fit“ crops, and only as much
 * of the blank margins as the page is wider than the view (the visible part is the type area or more, never less).
 */
export function fitLayout(zoom: Zoom, available: number, pageWidth: number, box: TextBox | null): FitLayout {
  const width = Math.max(1, available);
  const area = typeArea(box, pageWidth);
  if (zoom !== "fit") return { scale: zoom, cropLeft: 0, cropRight: 0 };
  const scale = Math.min(MAX_FIT, width / (area ? area.right - area.left : pageWidth));
  const excess = pageWidth * scale - width;
  if (!area || excess <= 0.5) return { scale, cropLeft: 0, cropRight: 0 };
  const marginLeft = area.left;
  const marginRight = pageWidth - area.right;
  const margins = marginLeft + marginRight;
  if (margins <= 0) return { scale, cropLeft: 0, cropRight: 0 };
  // Rounded down: a pixel of margin too much stays (the clip hides it), a pixel of the type area is never cut.
  return { scale, cropLeft: Math.floor((excess * marginLeft) / margins), cropRight: Math.floor((excess * marginRight) / margins) };
}

/** A stored zoom: „fit“ or one of the steps; anything else (old or foreign values) means „fit“. */
export function parseZoom(value: string | null | undefined): Zoom {
  if (!value || value === "fit") return "fit";
  const number = Number(value);
  return (ZOOM_STEPS as readonly number[]).includes(number) ? number : "fit";
}

export const ZOOM_STORAGE_KEY = "helferlein.pdfPreview.zoom";

/** The zoom chosen on this device. Storage may be missing or blocked; then the preview simply fits. */
export function readStoredZoom(): Zoom {
  try {
    return parseZoom(typeof window === "undefined" ? null : window.localStorage.getItem(ZOOM_STORAGE_KEY));
  } catch {
    return "fit";
  }
}

export function storeZoom(zoom: Zoom) {
  try {
    window.localStorage.setItem(ZOOM_STORAGE_KEY, String(zoom));
  } catch {
    // Without storage the choice lasts until the page is left.
  }
}
