/**
 * Timing of the live PDF preview, free of DOM and React so it can be tested on its own.
 *
 * - `changed()` marks the document as edited; a new PDF starts `delayMs` after the last change (throttled typing).
 * - Never two runs at once. A change during a run makes that run stale: its result is dropped, never shown, and the
 *   next run starts once the delay has passed.
 * - A failed run is not retried in a loop: the next change or `retry()` tries again. The last good result stays.
 * - While inactive (the preview pane is hidden) nothing runs; activating it catches up at once.
 */

export type PreviewState = {
  /** A run is producing a PDF right now. */
  running: boolean;
  /** The shown result does not match the current document (a change is waiting or running). */
  stale: boolean;
  /** Message of the failed run for the current document, until a run succeeds. */
  error: string | null;
  /** Some result was delivered (pages can be shown). */
  hasResult: boolean;
};

export type PreviewSchedulerOptions<T> = {
  delayMs: number;
  /** Produce the output for the current document. `isCurrent()` turns false as soon as the document changes. */
  produce: (isCurrent: () => boolean) => Promise<T>;
  /** Receives every result that still matches the current document. */
  deliver: (value: T) => void;
  onState?: (state: PreviewState) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

/** Thrown by `produce` when it noticed by itself that the document changed meanwhile; never shown as an error. */
export class StalePreviewError extends Error {
  constructor() {
    super("The document changed while the preview was produced.");
    this.name = "StalePreviewError";
  }
}

export type PreviewScheduler = {
  /** The document changed (typing, a new logo, another template). */
  changed: (options?: { immediate?: boolean }) => void;
  /** Try again now, also for a document whose last run failed. */
  retry: () => void;
  /** Start or stop producing (hidden pane, unmounted view). */
  setActive: (active: boolean) => void;
  /** Report that showing a delivered result failed, so the state names the cause. */
  fail: (error: unknown) => void;
  getState: () => PreviewState;
  dispose: () => void;
};

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Die PDF-Vorschau konnte nicht erstellt werden.";
}

export function createPreviewScheduler<T>(options: PreviewSchedulerOptions<T>): PreviewScheduler {
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let revision = 0;
  let delivered = -1;
  let failedRevision = -1;
  let error: string | null = null;
  let running = false;
  let queued = false;
  let active = true;
  let disposed = false;
  let timer: unknown = null;
  let last: PreviewState | null = null;

  const state = (): PreviewState => ({ running, stale: delivered !== revision, error, hasResult: delivered >= 0 });

  function emit() {
    if (disposed) return;
    const next = state();
    if (last && last.running === next.running && last.stale === next.stale && last.error === next.error && last.hasResult === next.hasResult) return;
    last = next;
    options.onState?.(next);
  }

  function cancelTimer() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function run(force = false) {
    cancelTimer();
    if (disposed || !active) return;
    if (running) { queued = true; return; }
    if (delivered === revision) return;
    if (!force && failedRevision === revision) return;
    const target = revision;
    running = true;
    emit();
    let produced: Promise<T>;
    try {
      produced = options.produce(() => !disposed && revision === target);
    } catch (reason) {
      produced = Promise.reject(reason);
    }
    produced.then((value) => {
      if (disposed || revision !== target) return;
      delivered = target;
      failedRevision = -1;
      error = null;
      options.deliver(value);
    }, (reason) => {
      if (disposed || revision !== target || reason instanceof StalePreviewError) return;
      failedRevision = target;
      error = messageOf(reason);
    }).finally(() => {
      running = false;
      if (disposed) return;
      // A change arrived while this run was busy and its delay is already over: catch up now.
      if (queued) {
        queued = false;
        if (timer === null) run();
      }
      emit();
    });
  }

  return {
    changed({ immediate = false } = {}) {
      if (disposed) return;
      revision += 1;
      if (immediate) run();
      else {
        cancelTimer();
        timer = setTimer(() => { timer = null; run(); }, options.delayMs);
      }
      emit();
    },
    retry() {
      if (disposed) return;
      // A retry after a successful result produces the same document again (e.g. a rendering error).
      if (delivered === revision) revision += 1;
      run(true);
      emit();
    },
    setActive(next) {
      if (disposed || active === next) return;
      active = next;
      if (active && delivered !== revision) run();
      else if (!active) cancelTimer();
    },
    fail(reason) {
      if (disposed) return;
      failedRevision = revision;
      error = messageOf(reason);
      emit();
    },
    getState: state,
    dispose() {
      disposed = true;
      cancelTimer();
    },
  };
}
