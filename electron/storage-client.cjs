'use strict';
const { Worker } = require('node:worker_threads');
const path = require('node:path');

// One storage worker per app: storage-worker.cjs (legacy electron-store file) or sqlite-worker.cjs (engine 'sqlite').
// Both speak the same protocol. The SQLite data key is transferred (not copied) to the worker and wiped there.
class StorageClient {
  constructor(options) {
    this.nextId = 0;
    this.pending = new Map();
    this.failure = null;
    this.engine = options.engine === 'sqlite' ? 'sqlite' : 'legacy-json';
    this.info = { engine: this.engine };
    const file = this.engine === 'sqlite' ? 'sqlite-worker.cjs' : 'storage-worker.cjs';
    // Only a key with its own ArrayBuffer is transferred; a view into a shared buffer (e.g. a pooled Buffer slab)
    // would detach unrelated memory, so that one is copied and the caller's bytes are wiped instead.
    // `onLog` (main process diagnostics) stays here: functions cannot be sent to a worker.
    const { onLog, ...data } = options;
    this.onLog = typeof onLog === 'function' ? onLog : null;
    let workerData = data, transferList = [];
    if (this.engine === 'sqlite' && options.dataKey instanceof Uint8Array) {
      const key = options.dataKey;
      if (key.byteOffset === 0 && key.byteLength === key.buffer.byteLength && !(key.buffer instanceof SharedArrayBuffer)) transferList = [key.buffer];
      else {
        const own = new Uint8Array(new ArrayBuffer(key.byteLength));
        own.set(key);
        key.fill(0);
        workerData = { ...data, dataKey: own };
        transferList = [own.buffer];
      }
    }
    this.worker = new Worker(path.join(__dirname, file), { workerData, transferList });
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    // A failed start is reported through `ready`; avoid an unhandled rejection when nobody awaits it yet.
    this.ready.catch(() => {});
    this.worker.on('message', message => {
      if (message.ready) { if (message.info) this.info = message.info; this.resolveReady(); return; }
      if (message.fatal) { this.fail(Object.assign(new Error(message.error), message.details ?? {})); return; }
      if (typeof message.log === 'string') { try { this.onLog?.(message.log); } catch {} return; }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.ok) request.resolve(message.value);
      else { const error = new Error(message.error || 'Lokales Speichern fehlgeschlagen.'); Object.assign(error, message.details); request.reject(error); }
    });
    this.worker.on('error', error => this.fail(error));
    this.worker.on('exit', code => { if (code !== 0 || this.pending.size) this.fail(new Error('Der lokale Speicherprozess wurde beendet. Ungespeicherte Änderungen bitte exportieren.')); });
  }
  fail(error) {
    if (this.failure) return;
    this.failure = error;
    this.rejectReady(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    void this.worker.terminate();
  }
  async request(command, payload = {}) {
    await this.ready;
    if (this.failure) throw this.failure;
    if (this.pending.size >= 256) throw new Error('Der Speicher ist ausgelastet. Änderungen bleiben vorgemerkt; bitte kurz warten.');
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, command, ...payload }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  get(key) { return this.request('get', { key }); }
  set(key, value) { return this.request('set', { key, value }); }
  delete(key) { return this.request('delete', { key }); }
  commit(batches) { return this.request('commit', { batches }); }
  flush() { return this.request('flush'); }
  listRecoveries() { return this.request('list-recoveries'); }
  getRecovery(id) { return this.request('get-recovery', { recoveryId: id }); }
  async close() {
    try {
      await this.flush();
      // SQLite: merge the write-ahead log and release the exclusive lock before the thread ends.
      if (this.engine === 'sqlite') await this.request('close');
    } finally { await this.worker.terminate(); }
  }
}
module.exports = { StorageClient };
