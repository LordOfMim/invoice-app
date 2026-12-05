/** The narrow workspace shows the preview instead of the inputs while the hash is #vorschau. */
export const PREVIEW_HASH = "vorschau";

/** DOM id of the control behind a validation field key such as `lineItems.2.quantity`. */
export function fieldId(field: string) {
  return `f-${field.replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
}

/**
 * Scroll margin of every jump target in the input mask. While the task bar is on the page, the page's scroll padding
 * already stops jumps below the top bar and the task bar, including a message in the bar, plus air
 * (`html:has(.invoice-task-bar)` in platform-theme.css, both heights measured into CSS variables). A margin of the
 * target would add to it and land the area one bar height too low, so the anchors marked the area above it; the
 * margin of the shared section blocks (`scroll-mt-24`) is therefore cancelled here.
 */
export const JUMP_MARGIN = "scroll-mt-0";
