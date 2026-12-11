'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { createPreviewScheduler, StalePreviewError } = load('src/components/pdf-preview/scheduler.ts');
const { withPrintLock, printLockBusy } = load('src/lib/printing.ts');

const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** A scheduler with a manual clock: `tick()` fires the pending timer. Every produce call waits for `finish`. */
function setup({ delayMs = 700 } = {}) {
  let timer = null;
  const runs = [];
  const delivered = [];
  const states = [];
  const scheduler = createPreviewScheduler({
    delayMs,
    produce(isCurrent) {
      const run = { isCurrent, ...deferred() };
      runs.push(run);
      return run.promise;
    },
    deliver: (value) => delivered.push(value),
    onState: (state) => states.push(state),
    setTimer(callback, ms) {
      assert.equal(ms, delayMs);
      timer = callback;
      return callback;
    },
    clearTimer(handle) {
      if (timer === handle) timer = null;
    },
  });
  return {
    scheduler, runs, delivered, states,
    tick() {
      const callback = timer;
      timer = null;
      callback?.();
    },
    hasTimer: () => timer !== null,
    running: () => runs.filter((run) => !run.done).length,
    async finish(index, value) {
      runs[index].done = true;
      runs[index].resolve(value);
      await settle();
    },
    async fail(index, error) {
      runs[index].done = true;
      runs[index].reject(error);
      await settle();
    },
  };
}

test('typing waits for the pause: one PDF per burst of changes', async () => {
  const t = setup();
  t.scheduler.changed();
  t.scheduler.changed();
  t.scheduler.changed();
  assert.equal(t.runs.length, 0, 'nothing is printed while typing');
  assert.equal(t.scheduler.getState().stale, true);
  t.tick();
  assert.equal(t.runs.length, 1);
  await t.finish(0, 'pdf-1');
  assert.deepEqual(t.delivered, ['pdf-1']);
  assert.deepEqual(t.scheduler.getState(), { running: false, stale: false, error: null, hasResult: true });
});

test('the first preview starts at once', () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  assert.equal(t.runs.length, 1);
  assert.equal(t.hasTimer(), false);
});

test('never two runs at once; a change during a run drops its result', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  t.scheduler.changed();
  assert.equal(t.runs[0].isCurrent(), false, 'the running print learns that it is stale');
  t.tick();
  assert.equal(t.runs.length, 1, 'the next run waits for the running one');
  await t.finish(0, 'old');
  assert.deepEqual(t.delivered, [], 'a stale result is never shown');
  assert.equal(t.runs.length, 2, 'the queued run starts once the first one is done');
  assert.equal(t.running(), 1);
  await t.finish(1, 'new');
  assert.deepEqual(t.delivered, ['new']);
});

test('a change during a run whose delay has not passed yet waits for its timer', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  t.scheduler.changed();
  await t.finish(0, 'old');
  assert.equal(t.runs.length, 1, 'typing goes on: no print before the pause');
  assert.equal(t.hasTimer(), true);
  t.tick();
  assert.equal(t.runs.length, 2);
});

test('a failed run is not retried in a loop; retry() and the next change try again', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  await t.fail(0, new Error('Die PDF konnte nicht erstellt werden.'));
  assert.equal(t.scheduler.getState().error, 'Die PDF konnte nicht erstellt werden.');
  t.scheduler.setActive(false);
  t.scheduler.setActive(true);
  assert.equal(t.runs.length, 1, 'showing the pane again does not repeat a failure');
  t.scheduler.retry();
  assert.equal(t.runs.length, 2);
  await t.fail(1, new Error('again'));
  t.scheduler.changed();
  t.tick();
  assert.equal(t.runs.length, 3);
  await t.finish(2, 'ok');
  assert.deepEqual(t.scheduler.getState(), { running: false, stale: false, error: null, hasResult: true });
});

test('the last good result stays while a later run fails', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  await t.finish(0, 'good');
  t.scheduler.changed();
  t.tick();
  await t.fail(1, new Error('kaputt'));
  assert.deepEqual(t.delivered, ['good']);
  const state = t.scheduler.getState();
  assert.equal(state.hasResult, true);
  assert.equal(state.stale, true);
  assert.equal(state.error, 'kaputt');
});

test('a stale run that noticed the change itself is no error', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  t.scheduler.changed();
  await t.fail(0, new StalePreviewError());
  assert.equal(t.scheduler.getState().error, null);
});

test('retry after a shown result produces the document again (e.g. after a drawing error)', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  await t.finish(0, 'pdf');
  t.scheduler.fail(new Error('Die PDF konnte nicht angezeigt werden.'));
  assert.equal(t.scheduler.getState().error, 'Die PDF konnte nicht angezeigt werden.');
  t.scheduler.retry();
  assert.equal(t.runs.length, 2);
  await t.finish(1, 'pdf-again');
  assert.deepEqual(t.delivered, ['pdf', 'pdf-again']);
  assert.equal(t.scheduler.getState().error, null);
});

test('a hidden pane prints nothing and catches up when shown', async () => {
  const t = setup();
  t.scheduler.setActive(false);
  t.scheduler.changed({ immediate: true });
  t.scheduler.changed();
  t.tick();
  assert.equal(t.runs.length, 0);
  t.scheduler.setActive(true);
  assert.equal(t.runs.length, 1, 'one run for everything that changed meanwhile');
  await t.finish(0, 'pdf');
  assert.deepEqual(t.delivered, ['pdf']);
});

test('after dispose nothing runs or is delivered', async () => {
  const t = setup();
  t.scheduler.changed({ immediate: true });
  t.scheduler.dispose();
  await t.finish(0, 'late');
  t.scheduler.changed({ immediate: true });
  assert.deepEqual(t.delivered, []);
  assert.equal(t.runs.length, 1);
});

test('state changes are reported once each', async () => {
  const t = setup();
  t.scheduler.changed();
  t.scheduler.changed();
  t.tick();
  await t.finish(0, 'pdf');
  assert.deepEqual(t.states.map((state) => `${state.running}/${state.stale}/${state.hasResult}`), ['false/true/false', 'true/true/false', 'false/false/true']);
});

test('the print lock serializes preview, export and mail prints', async () => {
  const order = [];
  const first = deferred();
  const a = withPrintLock(async () => { order.push('preview:start'); await first.promise; order.push('preview:end'); return 'a'; });
  const b = withPrintLock(async () => { order.push('export:start'); return 'b'; });
  const c = withPrintLock(async () => { order.push('mail:start'); throw new Error('mail failed'); });
  const d = withPrintLock(async () => { order.push('next:start'); return 'd'; });
  await settle();
  assert.equal(printLockBusy(), true);
  assert.deepEqual(order, ['preview:start']);
  first.resolve();
  assert.equal(await a, 'a');
  assert.equal(await b, 'b');
  await assert.rejects(c, /mail failed/);
  assert.equal(await d, 'd', 'a failed print does not block the next one');
  await settle();
  assert.deepEqual(order, ['preview:start', 'preview:end', 'export:start', 'mail:start', 'next:start']);
  assert.equal(printLockBusy(), false);
});
