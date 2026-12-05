'use strict';
// The encrypted SQLite database behind the desktop storage worker. One instance owns one connection
// (locking_mode=EXCLUSIVE: no other process or connection can read or write while it is open).
//
// Layout of the persisted snapshot (the value of `invoice-app:v1`):
// - every element of a known top-level array (invoices, customers, …) is one row in `records`, its plain-text id an
//   opaque token, its position the array index;
// - every other top-level field is one row in `singletons`; their order and kinds are the `sys:layout` singleton;
// - main-process values (`fachunternehmer-defaults`, window size, backup folder) are `cfg:` singletons;
// - recovery points (`invoice-app:v1:recovery:*`) are rows in `recoveries`, never replaced or deleted;
// - `commits` holds the last applied batch per renderer session (idempotent replays).
// Copies (snapshotTo) hold everything except the recovery points; each recovery point is kept once more as its own
// small database (createRecoveryPoint), so neither the copies multiply them nor does restoring a copy lose one.
// A commit writes only rows whose content changed: copy-on-write patches create new objects only on changed paths,
// so an element that is still the same object is unchanged; a new object with identical JSON is not written either.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const C = require('./sqlite-crypto.cjs');
const S = require('./sqlite-schema.cjs');
const { isValidPersistedData } = require('./storage-validation.cjs');
const { syncDirectory, syncFile } = require('./durable-store.cjs');

const COLLECTIONS = new Set(S.RECORD_COLLECTIONS);
const KNOWN_DATA = new Set(S.KNOWN_DATA_FIELDS);
const KNOWN_CONFIG = new Set(S.KNOWN_CONFIG_KEYS);
const LAYOUT_KEY = 'sys:layout';
// Metadata bound into the state checksum: changing any of it is detected like a changed row.
const MAC_META = Object.freeze(['format', 'schema_version', 'key_id', 'created_at', 'migrated_from_sha256', 'migrated_at', 'legacy_backup']);
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK']);
// meta.origin of a file that holds one recovery point and no data (createRecoveryPoint).
const RECOVERY_POINT_ORIGIN = 'recovery-point';

// A change that JSON cannot store as it is: inside an array, a hole, undefined, a function or a symbol becomes null.
// What would be stored is then not what was validated (the validation skips holes, it refuses null), and the next
// start would find invalid data. Such a change is refused as a whole.
class InvalidChangeError extends Error {
  constructor() {
    super('Ungültige Änderungen wurden nicht gespeichert: Eine Liste enthält eine Lücke oder einen leeren Eintrag.');
    this.name = 'InvalidChangeError';
    this.code = 'HELFERLEIN_SQLITE_INVALID_CHANGE';
  }
}
const lostInArray = value => value === undefined || typeof value === 'function' || typeof value === 'symbol';
// Called after JSON.stringify succeeded (no cycles, no BigInt), so the walk ends.
function assertJsonFaithful(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (!(index in value) || lostInArray(value[index])) throw new InvalidChangeError();
      assertJsonFaithful(value[index]);
    }
    return;
  }
  for (const key of Object.keys(value)) assertJsonFaithful(value[key]);
}
// Top-level fields JSON leaves out are left out of the layout as well.
const storedField = value => !lostInArray(value);

class StorageOpenError extends Error {
  constructor(message, code, file) {
    super(message);
    this.name = 'StorageOpenError';
    this.code = code;
    this.file = file;
  }
}

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const hashText = text => crypto.createHash('sha256').update(text).digest('hex');
function put(object, key, value) { Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true }); }

function dataRowKey(keys, name) { return KNOWN_DATA.has(name) ? `data:${name}` : `data:~${C.token(keys, 'data', name)}`; }
function configRowKey(keys, name) { return KNOWN_CONFIG.has(name) ? `cfg:${name}` : `cfg:~${C.token(keys, 'cfg', name)}`; }
function recordToken(keys, collection, element) {
  return isRecord(element) && typeof element.id === 'string' && element.id ? C.token(keys, 'record', collection, element.id) : null;
}
const anonymousToken = () => `x${crypto.randomBytes(15).toString('hex')}`;
const ANONYMOUS = /^x[0-9a-f]{30}$/;
const jsonText = value => JSON.stringify(value) ?? 'null';
const isCollection = (name, value) => COLLECTIONS.has(name) && Array.isArray(value);

const recordDescriptor = (keys, collection, token, position, tag) => C.descriptor(keys, ['r', collection, token, position, tag]);
const singletonDescriptor = (keys, rowKey, tag) => C.descriptor(keys, ['s', rowKey, tag]);
const recoveryDescriptor = (keys, key, createdAt, tag) => C.descriptor(keys, ['v', key, createdAt, tag]);
const commitDescriptor = (keys, batchId, session, sequence, appliedAt) => C.descriptor(keys, ['c', batchId, session, sequence, appliedAt]);

function wrapOpenError(error, file) {
  if (error instanceof StorageOpenError) return error;
  if (error?.code === 'HELFERLEIN_SQLITE_INTEGRITY') return new StorageOpenError(error.message, 'HELFERLEIN_SQLITE_INTEGRITY', file);
  const text = String(error?.message || error);
  if (/locked|busy/i.test(text)) return new StorageOpenError('Die Datenbank wird bereits von einem anderen Helferlein-Fenster oder Programm verwendet.', 'HELFERLEIN_SQLITE_LOCKED', file);
  if (/not a database|malformed|corrupt/i.test(text)) return new StorageOpenError(`Die Datenbank ist beschädigt oder keine Helferlein-Datenbank: ${text}`, 'HELFERLEIN_SQLITE_INTEGRITY', file);
  return new StorageOpenError(`Die Datenbank konnte nicht geöffnet werden: ${text}`, 'HELFERLEIN_SQLITE_OPEN_FAILED', file);
}

class SqliteStore {
  #db; #keys; #statements = new Map(); #platform;
  /** @private use SqliteStore.open / SqliteStore.create */
  constructor(db, keys, file, { platform = process.platform, readOnly = false, allowInvalidData = false } = {}) {
    this.#db = db;
    this.#keys = keys;
    this.#platform = platform;
    this.file = file;
    this.readOnly = readOnly;
    this.allowInvalidData = allowInvalidData;
    this.state = null;
    this.broken = null;
  }

  /** A new database at `file` (must not exist), built and filled in one transaction. */
  static create(file, keys, { meta = {}, content = {}, platform = process.platform, now = () => new Date() } = {}) {
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
    const db = new DatabaseSync(file);
    const store = new SqliteStore(db, keys, file, { platform });
    try {
      db.exec('PRAGMA trusted_schema = OFF');
      db.exec('PRAGMA locking_mode = EXCLUSIVE');
      // Built with a rollback journal: after close there is exactly one file to fsync and rename. WAL starts on open.
      db.exec('PRAGMA journal_mode = DELETE');
      db.exec('PRAGMA synchronous = FULL');
      if (platform === 'darwin') db.exec('PRAGMA fullfsync = ON');
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('BEGIN IMMEDIATE');
      db.exec(S.DDL);
      db.exec(`PRAGMA user_version = ${S.SCHEMA_VERSION}`);
      const initialMeta = { format: S.FORMAT, schema_version: String(S.SCHEMA_VERSION), key_id: keys.keyId, created_at: now().toISOString(), ...meta };
      store.state = {
        data: undefined, dataValid: true, layout: null, collections: new Map(), singles: new Map(), config: new Map(),
        recoveries: new Map(), sessions: new Map(), acc: new C.StateAccumulator(), meta: new Map(),
      };
      const draft = store.#draft();
      for (const [key, value] of Object.entries(initialMeta)) if (value !== undefined && value !== null) store.#setMeta(draft, key, String(value));
      store.#apply(draft, content, now);
      db.exec('COMMIT');
      store.state = draft;
      return store;
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch {}
      try { db.close(); } catch {}
      throw error;
    }
  }

  /**
   * Opens and verifies everything (schema, key, integrity_check, state checksum, every row, data shape). Data that is
   * intact but refused by the validation (e.g. written by a newer version) is an error, unless `allowInvalidData`:
   * then it is opened with `dataValid === false` and the caller decides what may still be written.
   */
  static open(file, keys, { readOnly = false, platform = process.platform, busyTimeout = 3000, allowInvalidData = false } = {}) {
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { throw wrapOpenError(error, file); }
    if (!stat.isFile()) throw new StorageOpenError('Die Datenbank ist keine normale Datei.', 'HELFERLEIN_SQLITE_UNKNOWN', file);
    let db;
    try { db = new DatabaseSync(file, { readOnly, timeout: busyTimeout }); }
    catch (error) { throw wrapOpenError(error, file); }
    const store = new SqliteStore(db, keys, file, { platform, readOnly, allowInvalidData });
    try {
      // Before anything from the file's schema is used: no functions with side effects in schema expressions.
      db.exec('PRAGMA trusted_schema = OFF');
      if (!readOnly) db.exec('PRAGMA locking_mode = EXCLUSIVE');
      store.state = store.#load();
      // A single recovery point copied into place of the database would look like an empty database: refused before
      // anything is written (switching to WAL would already change the file).
      if (!readOnly && store.state.meta.get('origin') === RECOVERY_POINT_ORIGIN) throw new StorageOpenError('Die Datei ist ein einzelner Wiederherstellungspunkt (point-…), keine vollständige Datenbank. Bitte eine Kopie auto-… oder before-… verwenden. Es wird nichts verändert.', 'HELFERLEIN_SQLITE_UNKNOWN', file);
      if (!readOnly) {
        S.configureWriter(db, { platform });
        // Take the write lock now; in exclusive locking mode it is held until close (no second writer or reader).
        db.exec('BEGIN EXCLUSIVE');
        db.exec('COMMIT');
      }
      return store;
    } catch (error) {
      try { db.close(); } catch {}
      throw wrapOpenError(error, file);
    }
  }

  close() { try { if (this.#db.isOpen) this.#db.close(); } catch {} }
  get isOpen() { return this.#db.isOpen; }

  #stmt(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) { statement = this.#db.prepare(sql); this.#statements.set(sql, statement); }
    return statement;
  }

  #load() {
    const db = this.#db;
    const keys = this.#keys;
    const userVersion = S.pragmaValue(db, 'user_version');
    if (userVersion > S.SCHEMA_VERSION) throw new StorageOpenError(`Die Datenbank stammt aus einer neueren Helferlein-Version (Schema ${userVersion}). Bitte die neuere Version verwenden; es wird nichts verändert.`, 'HELFERLEIN_SQLITE_NEWER', this.file);
    if (userVersion !== S.SCHEMA_VERSION) throw new StorageOpenError('Die Datei ist keine vollständige Helferlein-Datenbank.', 'HELFERLEIN_SQLITE_UNKNOWN', this.file);
    // Exactly the tables and indexes Helferlein creates, nothing else: a foreign trigger or view would run inside our
    // own transactions (e.g. delete rows after a commit that reports success).
    const difference = S.schemaDifference(db);
    if (difference?.missingTable) throw new StorageOpenError('Der Datenbank fehlen Tabellen.', 'HELFERLEIN_SQLITE_UNKNOWN', this.file);
    if (difference) throw new StorageOpenError(`Die Datenbank enthält Änderungen, die nicht von Helferlein stammen (${difference.text}). Es wird nichts verändert.`, 'HELFERLEIN_SQLITE_INTEGRITY', this.file);
    const meta = new Map(db.prepare('SELECT key, value FROM meta').all().map(row => [row.key, row.value]));
    if (meta.get('format') !== S.FORMAT) throw new StorageOpenError('Die Datei ist keine Helferlein-Datenbank.', 'HELFERLEIN_SQLITE_UNKNOWN', this.file);
    const schema = Number(meta.get('schema_version'));
    if (schema > S.SCHEMA_VERSION) throw new StorageOpenError(`Die Datenbank stammt aus einer neueren Helferlein-Version (Schema ${schema}). Bitte die neuere Version verwenden; es wird nichts verändert.`, 'HELFERLEIN_SQLITE_NEWER', this.file);
    if (schema !== S.SCHEMA_VERSION) throw new StorageOpenError('Die Schema-Version der Datenbank ist unbekannt.', 'HELFERLEIN_SQLITE_UNKNOWN', this.file);
    if (meta.get('key_id') !== keys.keyId) throw new StorageOpenError('Der Schlüssel passt nicht zu dieser Datenbank.', 'HELFERLEIN_SQLITE_KEY_MISMATCH', this.file);
    const integrity = db.prepare('PRAGMA integrity_check').all().map(row => Object.values(row)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new StorageOpenError(`Die Datenbankdatei ist beschädigt (integrity_check: ${integrity.slice(0, 3).join('; ')}).`, 'HELFERLEIN_SQLITE_INTEGRITY', this.file);

    const acc = new C.StateAccumulator();
    const recordRows = db.prepare('SELECT collection, id, position, payload FROM records ORDER BY collection, position').all();
    const singletonRows = db.prepare('SELECT key, payload FROM singletons').all();
    const recoveryRows = db.prepare('SELECT key, created_at, length(payload) AS size, substr(payload, 1, 29) AS head FROM recoveries ORDER BY rowid').all();
    const commitRows = db.prepare('SELECT batch_id, session, sequence, applied_at FROM commits ORDER BY rowid').all();
    const tampered = message => new StorageOpenError(`Die Datenbank wurde außerhalb von Helferlein verändert oder ist unvollständig (${message}). Es wird nichts überschrieben.`, 'HELFERLEIN_SQLITE_INTEGRITY', this.file);

    for (const row of recordRows) {
      if (typeof row.id !== 'string' || !Number.isSafeInteger(row.position)) throw tampered('Datensatz');
      acc.add(recordDescriptor(keys, row.collection, row.id, row.position, C.tagOf(row.payload)));
    }
    for (const row of singletonRows) acc.add(singletonDescriptor(keys, row.key, C.tagOf(row.payload)));
    const recoveries = new Map();
    for (const row of recoveryRows) {
      const tag = C.tagOf(row.head);
      const desc = recoveryDescriptor(keys, row.key, row.created_at, tag);
      acc.add(desc);
      recoveries.set(row.key, { createdAt: row.created_at, size: row.size, tag, desc });
    }
    const sessions = new Map();
    for (const row of commitRows) {
      if (!Number.isSafeInteger(row.sequence) || row.sequence < 1 || row.batch_id !== `${row.session}#${row.sequence}`) throw tampered('Speicherbestätigung');
      const desc = commitDescriptor(keys, row.batch_id, row.session, row.sequence, row.applied_at);
      acc.add(desc);
      sessions.set(row.session, { sequence: row.sequence, batchId: row.batch_id, appliedAt: row.applied_at, desc });
    }
    const macMeta = Object.fromEntries(MAC_META.map(key => [key, meta.get(key) ?? null]));
    if (!C.sameMac(acc.mac(keys, macMeta), meta.get('state_mac'))) throw tampered('Prüfsumme');

    // Every row decrypts under its own table/collection/id, and its content matches its plain-text key.
    const singles = new Map();
    const config = new Map();
    let layout = null;
    for (const row of singletonRows) {
      const tag = C.tagOf(row.payload);
      const text = C.open(keys, ['singletons', row.key], row.payload).toString('utf8');
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string') throw tampered('Einzelwert');
      const [name, value] = parsed;
      const single = { rowKey: row.key, name, ref: value, hash: hashText(text), tag, desc: singletonDescriptor(keys, row.key, tag) };
      if (row.key === LAYOUT_KEY) {
        if (name !== LAYOUT_KEY || !Array.isArray(value)) throw tampered('Aufbau');
        layout = value;
      } else if (row.key.startsWith('cfg:')) {
        if (configRowKey(keys, name) !== row.key) throw tampered('Einstellung');
        config.set(name, value);
      } else if (!row.key.startsWith('data:') || dataRowKey(keys, name) !== row.key) throw tampered('Einzelwert');
      singles.set(row.key, single);
    }
    const grouped = new Map();
    for (const row of recordRows) {
      let rows = grouped.get(row.collection);
      if (!rows) grouped.set(row.collection, rows = []);
      if (row.position !== rows.length) throw tampered('Reihenfolge');
      const tag = C.tagOf(row.payload);
      const text = C.open(keys, ['records', row.collection, row.id], row.payload).toString('utf8');
      const element = JSON.parse(text);
      // A record with an id lives under its keyed token; one without (or a duplicate) under a random token.
      if (recordToken(keys, row.collection, element) !== row.id && !ANONYMOUS.test(row.id)) throw tampered('Datensatzkennung');
      rows.push({ token: row.id, ref: element, hash: hashText(text), position: row.position, tag, desc: recordDescriptor(keys, row.collection, row.id, row.position, tag) });
    }

    let data;
    let dataValid = true;
    const collections = new Map();
    if (layout) {
      data = {};
      const seen = new Set();
      for (const entry of layout) {
        if (!Array.isArray(entry) || entry.length !== 3 || typeof entry[0] !== 'string' || seen.has(entry[0])) throw tampered('Aufbau');
        const [name, kind, rowKey] = entry;
        seen.add(name);
        if (kind === 'c') {
          if (!COLLECTIONS.has(name) || rowKey !== null) throw tampered('Aufbau');
          const rows = grouped.get(name) ?? [];
          grouped.delete(name);
          collections.set(name, rows);
          put(data, name, rows.map(row => row.ref));
        } else if (kind === 's') {
          const single = singles.get(rowKey);
          if (!single || single.name !== name || rowKey !== dataRowKey(keys, name)) throw tampered('Einzelwert fehlt');
          put(data, name, single.ref);
        } else throw tampered('Aufbau');
      }
      if (grouped.size) throw tampered('zusätzliche Datensätze');
      for (const key of singles.keys()) if (key.startsWith('data:') && !layout.some(entry => entry[2] === key)) throw tampered('zusätzlicher Einzelwert');
      dataValid = isValidPersistedData(data);
      if (!dataValid && !this.allowInvalidData) throw new StorageOpenError('Die Daten in der Datenbank sind ungültig oder stammen aus einer neueren Version. Es wird nichts verändert.', 'HELFERLEIN_SQLITE_INVALID_DATA', this.file);
    } else if (recordRows.length || [...singles.keys()].some(key => key.startsWith('data:'))) throw tampered('Aufbau fehlt');
    return { data, dataValid, layout, collections, singles, config, recoveries, sessions, acc, meta };
  }

  /** Re-reads the committed state (after a failed transaction whose outcome is unknown). */
  reload() { this.state = this.#load(); }

  // ── Queries ─────────────────────────────────────────────────────────────────────────────────────────────────
  get data() { return this.state.data; }
  /** false only for data opened with `allowInvalidData` that the validation refuses (until valid data is committed). */
  get dataValid() { return this.state.dataValid; }
  dataString() { return this.state.data === undefined ? undefined : JSON.stringify(this.state.data); }
  getConfig(name) { return this.state.config.get(name); }
  configEntries() { return [...this.state.config.entries()]; }
  get meta() { return Object.fromEntries(this.state.meta); }
  sessions() { return new Map([...this.state.sessions].map(([session, entry]) => [session, entry.sequence])); }
  hasRecovery(key) { return this.state.recoveries.has(key); }
  recoveryEntries() { return [...this.state.recoveries].map(([key, entry]) => ({ key, createdAt: entry.createdAt, size: entry.size })); }
  readRecovery(key) {
    const entry = this.state.recoveries.get(key);
    if (!entry) return undefined;
    const row = this.#stmt('SELECT created_at, payload FROM recoveries WHERE key = ?').get(key);
    if (!row || row.created_at !== entry.createdAt || C.tagOf(row.payload) !== entry.tag) throw new C.StorageIntegrityError('Eine Sicherung in der Datenbank wurde verändert.');
    return C.open(this.#keys, ['recoveries', key, entry.createdAt], row.payload).toString('utf8');
  }

  // ── Writes ──────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * One transaction (BEGIN IMMEDIATE … COMMIT) for all changes:
   * { data?: object|undefined, dataValid?: boolean (the caller validated `data`; otherwise it is validated here),
   *   config?: [name, value|undefined][], recoveries?: {key, raw, createdAt}[],
   *   sessions?: Map<session, sequence> (complete, in order), meta?: object }.
   * On any error the transaction is rolled back and the in-memory state stays the last committed one.
   */
  commit(changes, { now = () => new Date(), beforeCommit } = {}) {
    if (this.readOnly) throw new Error('Read-only database.');
    if (this.broken) throw this.broken;
    const draft = this.#draft();
    this.#db.exec('BEGIN IMMEDIATE');
    let committing = false;
    try {
      this.#apply(draft, changes, now);
      beforeCommit?.();
      committing = true;
      this.#db.exec('COMMIT');
    } catch (error) {
      try { if (this.#db.isTransaction) this.#db.exec('ROLLBACK'); } catch {}
      if (committing) {
        // COMMIT itself failed (I/O): what is on disk is re-read and becomes the confirmed state. If even that fails,
        // this connection refuses all further writes until the app is restarted.
        try { this.reload(); } catch (reloadError) { this.broken = reloadError; }
      }
      throw error;
    }
    this.state = draft;
    return true;
  }

  #draft() {
    const s = this.state;
    return { ...s, collections: new Map(s.collections), singles: new Map(s.singles), config: new Map(s.config), sessions: new Map(s.sessions), meta: new Map(s.meta), acc: s.acc.clone(), recoveriesCopied: false };
  }

  #apply(draft, changes, now) {
    if (Object.hasOwn(changes, 'data')) this.#applyData(draft, changes.data, changes.dataValid);
    for (const [name, value] of changes.config ?? []) {
      this.#applySingleton(draft, configRowKey(this.#keys, name), name, value);
      if (value === undefined) draft.config.delete(name); else draft.config.set(name, value);
    }
    for (const recovery of changes.recoveries ?? []) this.#insertRecovery(draft, recovery, now);
    if (changes.sessions) this.#applySessions(draft, changes.sessions, now);
    for (const [key, value] of Object.entries(changes.meta ?? {})) this.#setMeta(draft, key, String(value));
    this.#setMeta(draft, 'updated_at', now().toISOString());
    const macMeta = Object.fromEntries(MAC_META.map(key => [key, draft.meta.get(key) ?? null]));
    this.#setMeta(draft, 'state_mac', draft.acc.mac(this.#keys, macMeta));
    delete draft.recoveriesCopied;
  }

  #setMeta(draft, key, value) {
    this.#stmt('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
    draft.meta.set(key, value);
  }

  #applySingleton(draft, rowKey, name, value) {
    const previous = draft.singles.get(rowKey);
    if (value === undefined) {
      if (previous) {
        this.#stmt('DELETE FROM singletons WHERE key = ?').run(rowKey);
        draft.acc.remove(previous.desc);
        draft.singles.delete(rowKey);
      }
      return;
    }
    if (previous && Object.is(previous.ref, value)) return;
    if (lostInArray(value)) throw new InvalidChangeError();
    const text = jsonText([name, value]);
    assertJsonFaithful(value);
    const hash = hashText(text);
    if (previous && previous.hash === hash) { draft.singles.set(rowKey, { ...previous, ref: value }); return; }
    const payload = C.seal(this.#keys, ['singletons', rowKey], text);
    this.#stmt('INSERT INTO singletons (key, payload) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET payload = excluded.payload').run(rowKey, payload);
    const tag = C.tagOf(payload);
    const desc = singletonDescriptor(this.#keys, rowKey, tag);
    if (previous) draft.acc.remove(previous.desc);
    draft.acc.add(desc);
    draft.singles.set(rowKey, { rowKey, name, ref: value, hash, tag, desc });
  }

  #applyData(draft, next, valid) {
    const keys = this.#keys;
    if (next !== undefined && !isRecord(next)) throw new Error('Ungültiger Datenbestand.');
    const previousLayout = draft.layout ?? [];
    const nextLayout = next === undefined ? [] : Object.keys(next).filter(name => storedField(next[name]))
      .map(name => isCollection(name, next[name]) ? [name, 'c', null] : [name, 's', dataRowKey(keys, name)]);
    const kept = new Map(nextLayout.map(entry => [entry[0], entry[1]]));
    for (const [name, kind, rowKey] of previousLayout) {
      if (kept.get(name) === kind) continue;
      if (kind === 'c') this.#applyCollection(draft, name, []);
      else this.#applySingleton(draft, rowKey, name, undefined);
      draft.collections.delete(name);
    }
    for (const [name, kind, rowKey] of nextLayout) {
      if (kind === 'c') this.#applyCollection(draft, name, next[name]);
      else this.#applySingleton(draft, rowKey, name, next[name]);
    }
    if (next === undefined) {
      this.#applySingleton(draft, LAYOUT_KEY, LAYOUT_KEY, undefined);
      draft.layout = null;
    } else {
      if (JSON.stringify(nextLayout) !== JSON.stringify(draft.layout)) this.#applySingleton(draft, LAYOUT_KEY, LAYOUT_KEY, nextLayout);
      draft.layout = nextLayout;
    }
    draft.data = next;
    draft.dataValid = next === undefined || (typeof valid === 'boolean' ? valid : isValidPersistedData(next));
  }

  #applyCollection(draft, name, next) {
    const keys = this.#keys;
    const previous = draft.collections.get(name) ?? [];
    if (previous.length === next.length && previous.every((row, index) => row.ref === next[index])) return;
    const byRef = new Map();
    const byToken = new Map();
    const anonymousByHash = new Map();
    for (const row of previous) {
      if (row.ref && typeof row.ref === 'object' && !byRef.has(row.ref)) byRef.set(row.ref, row);
      byToken.set(row.token, row);
      if (ANONYMOUS.test(row.token)) { const list = anonymousByHash.get(row.hash) ?? []; list.push(row); anonymousByHash.set(row.hash, list); }
    }
    const claimed = new Set();
    const rows = new Array(next.length);
    const position = (row, index, ref) => {
      if (row.position === index) return { ...row, ref };
      this.#stmt('UPDATE records SET position = ? WHERE collection = ? AND id = ?').run(index, name, row.token);
      const desc = recordDescriptor(keys, name, row.token, index, row.tag);
      draft.acc.remove(row.desc);
      draft.acc.add(desc);
      return { ...row, ref, position: index, desc };
    };
    for (let index = 0; index < next.length; index++) {
      if (!(index in next) || lostInArray(next[index])) throw new InvalidChangeError();
      const element = next[index];
      // The same object as the committed row (copy-on-write: unchanged) was checked when it was written.
      const same = element && typeof element === 'object' ? byRef.get(element) : undefined;
      if (same && !claimed.has(same.token)) { claimed.add(same.token); rows[index] = position(same, index, element); continue; }
      const text = jsonText(element);
      assertJsonFaithful(element);
      const hash = hashText(text);
      let token = recordToken(keys, name, element);
      // A second element with the same id (not accepted by the validation, kept anyway) gets its own random row.
      if (token !== null && claimed.has(token)) token = null;
      if (token === null) {
        const reusable = (anonymousByHash.get(hash) ?? []).find(row => !claimed.has(row.token));
        if (reusable) token = reusable.token;
      }
      const prior = token !== null ? byToken.get(token) : undefined;
      if (prior && prior.hash === hash) { claimed.add(token); rows[index] = position(prior, index, element); continue; }
      if (token === null) token = anonymousToken();
      claimed.add(token);
      const payload = C.seal(keys, ['records', name, token], text);
      this.#stmt('INSERT INTO records (collection, id, position, payload) VALUES (?, ?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET position = excluded.position, payload = excluded.payload').run(name, token, index, payload);
      const tag = C.tagOf(payload);
      const desc = recordDescriptor(keys, name, token, index, tag);
      if (prior) draft.acc.remove(prior.desc);
      draft.acc.add(desc);
      rows[index] = { token, ref: element, hash, position: index, tag, desc };
    }
    for (const row of previous) {
      if (claimed.has(row.token)) continue;
      this.#stmt('DELETE FROM records WHERE collection = ? AND id = ?').run(name, row.token);
      draft.acc.remove(row.desc);
    }
    draft.collections.set(name, rows);
  }

  #insertRecovery(draft, { key, raw, createdAt }, now) {
    if (typeof key !== 'string' || typeof raw !== 'string') throw new Error('Ungültige Sicherung.');
    if (draft.recoveries.has(key)) throw new Error('Eine vorhandene Originalsicherung darf nicht überschrieben werden.');
    const created = createdAt ?? now().toISOString();
    const payload = C.seal(this.#keys, ['recoveries', key, created], raw);
    this.#stmt('INSERT INTO recoveries (key, created_at, payload) VALUES (?, ?, ?)').run(key, created, payload);
    const tag = C.tagOf(payload);
    const desc = recoveryDescriptor(this.#keys, key, created, tag);
    draft.acc.add(desc);
    if (!draft.recoveriesCopied) { draft.recoveries = new Map(draft.recoveries); draft.recoveriesCopied = true; }
    draft.recoveries.set(key, { createdAt: created, size: payload.length, tag, desc });
  }

  #applySessions(draft, next, now) {
    const previous = draft.sessions;
    const result = new Map();
    const appliedAt = now().toISOString();
    for (const [session, entry] of previous) {
      if (next.get(session) === entry.sequence) continue;
      this.#stmt('DELETE FROM commits WHERE session = ?').run(session);
      draft.acc.remove(entry.desc);
    }
    for (const [session, sequence] of next) {
      if (typeof session !== 'string' || !Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Ungültige Speicherbestätigung.');
      const old = previous.get(session);
      if (old && old.sequence === sequence) { result.set(session, old); continue; }
      const batchId = `${session}#${sequence}`;
      this.#stmt('INSERT INTO commits (batch_id, session, sequence, applied_at) VALUES (?, ?, ?, ?)').run(batchId, session, sequence, appliedAt);
      const desc = commitDescriptor(this.#keys, batchId, session, sequence, appliedAt);
      draft.acc.add(desc);
      result.set(session, { sequence, batchId, appliedAt, desc });
    }
    draft.sessions = result;
  }

  // ── Maintenance ─────────────────────────────────────────────────────────────────────────────────────────────
  checkpoint() { if (!this.readOnly) this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }

  /**
   * A consistent, still encrypted copy of the committed state without the recovery points (those are kept once as
   * their own files, see createRecoveryPoint), built in a private temporary file, verified, fsynced, then published
   * under `destination` without ever replacing an existing file. Returns false when `destination` already existed.
   */
  snapshotTo(destination) {
    if (this.broken) throw this.broken;
    const directory = path.dirname(destination);
    const temporary = temporaryFor(destination);
    try {
      createEmptyFile(temporary, this.#platform);
      // The copy's checksum is the database's minus the recovery rows it leaves out.
      const acc = this.state.acc.clone();
      for (const entry of this.state.recoveries.values()) acc.remove(entry.desc);
      const macMeta = Object.fromEntries(MAC_META.map(key => [key, this.state.meta.get(key) ?? null]));
      const mac = acc.mac(this.#keys, macMeta);
      this.#stmt('ATTACH DATABASE ? AS copy').run(temporary);
      try {
        this.#db.exec('BEGIN');
        try {
          for (const table of ['meta', 'records', 'singletons', 'commits']) this.#db.exec(`INSERT INTO copy.${table} SELECT * FROM main.${table}`);
          this.#db.prepare("UPDATE copy.meta SET value = ? WHERE key = 'state_mac'").run(mac);
          this.#db.exec('COMMIT');
        } catch (error) { try { if (this.#db.isTransaction) this.#db.exec('ROLLBACK'); } catch {} throw error; }
      } finally { this.#db.exec('DETACH DATABASE copy'); }
      SqliteStore.open(temporary, this.#keys, { readOnly: true, platform: this.#platform, allowInvalidData: !this.state.dataValid }).close();
      return publishFile(temporary, destination, this.#platform);
    } finally { removeTemporary(temporary); }
  }
}

function temporaryFor(destination) { return path.join(path.dirname(destination), `.${path.basename(destination)}.${crypto.randomUUID()}.tmp`); }
function removeTemporary(temporary) { for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.unlinkSync(`${temporary}${suffix}`); } catch {} } }

/** An empty database file with the schema (rollback journal: one file), to be filled by ATTACH. */
function createEmptyFile(file, platform) {
  fs.closeSync(fs.openSync(file, 'wx', 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec('PRAGMA synchronous = FULL');
    if (platform === 'darwin') db.exec('PRAGMA fullfsync = ON');
    db.exec('BEGIN IMMEDIATE');
    db.exec(S.DDL);
    db.exec(`PRAGMA user_version = ${S.SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } finally { db.close(); }
}

/** Makes a verified temporary file durable and links it under `destination`, never replacing a file. */
function publishFile(temporary, destination, platform) {
  const directory = path.dirname(destination);
  if (platform !== 'win32') fs.chmodSync(temporary, 0o600);
  syncFile(temporary);
  let published = true;
  try { fs.linkSync(temporary, destination); }
  catch (error) {
    if (error.code === 'EEXIST') published = false;
    else if (!LINK_UNSUPPORTED.has(error.code)) throw error;
    else {
      try { fs.copyFileSync(temporary, destination, fs.constants.COPYFILE_EXCL); }
      catch (copyError) { if (copyError.code === 'EEXIST') published = false; else throw copyError; }
      if (published) { syncFile(destination); if (!fs.readFileSync(destination).equals(fs.readFileSync(temporary))) throw new Error('Die Datenbanksicherung ist unvollständig.'); }
    }
  }
  syncDirectory(directory, { platform });
  return published;
}

/**
 * One recovery point as its own encrypted database file (no data, exactly this point), written once and never
 * replaced. Returns false when `destination` already existed.
 */
function createRecoveryPoint(destination, keys, { key, raw, createdAt }, { platform = process.platform } = {}) {
  const temporary = temporaryFor(destination);
  try {
    SqliteStore.create(temporary, keys, { platform, meta: { origin: RECOVERY_POINT_ORIGIN }, content: { recoveries: [{ key, raw, createdAt }] } }).close();
    const check = readRecoveryPoint(temporary, keys, { platform });
    if (check.key !== key || check.raw !== raw || check.createdAt !== createdAt) throw new Error('Der Wiederherstellungspunkt wurde nicht vollständig gespeichert.');
    // The file's time is the point's time: lists of files show when the point was made, not when its file was.
    const time = new Date(createdAt);
    if (Number.isFinite(time.getTime())) fs.utimesSync(temporary, time, time);
    return publishFile(temporary, destination, platform);
  } finally { removeTemporary(temporary); }
}

/** Reads and verifies a file written by createRecoveryPoint: { key, createdAt, raw }. */
function readRecoveryPoint(file, keys, options = {}) {
  const store = SqliteStore.open(file, keys, { ...options, readOnly: true });
  try {
    const entries = store.recoveryEntries();
    if (store.meta.origin !== RECOVERY_POINT_ORIGIN || store.data !== undefined || entries.length !== 1) throw new StorageOpenError('Die Datei ist kein einzelner Wiederherstellungspunkt.', 'HELFERLEIN_SQLITE_UNKNOWN', file);
    return { key: entries[0].key, createdAt: entries[0].createdAt, raw: store.readRecovery(entries[0].key) };
  } finally { store.close(); }
}

/** The key id a database file records in plain text (nothing is decrypted), or null when it cannot be read. */
function databaseKeyId(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA trusted_schema = OFF');
    const row = db.prepare("SELECT value FROM meta WHERE key = 'key_id'").get();
    return typeof row?.value === 'string' ? row.value : null;
  } catch { return null; } finally { try { db?.close(); } catch {} }
}

// The hidden work file of snapshotTo() (`.<copy>.sqlite.<uuid>.tmp` plus SQLite side files). It is never a published
// copy: a copy exists only once it is linked under its final name. One left behind by a process that ended during
// the copy (quit, crash, power loss) is incomplete and unreferenced.
const COPY_TEMPORARY = /^\.[A-Za-z0-9][A-Za-z0-9._-]*\.sqlite\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp(?:-journal|-wal|-shm)?$/;

/** Removes only snapshotTo() work files left behind in a copy folder (recovery/), never anything else. */
function removeStaleCopyTemporaries(directory) {
  let names = [];
  try { names = fs.readdirSync(directory); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!COPY_TEMPORARY.test(name)) continue;
    const file = path.join(directory, name);
    try { if (fs.lstatSync(file).isFile()) { fs.unlinkSync(file); removed++; } } catch {}
  }
  return removed;
}

/**
 * Reads one database copy (a daily or upgrade copy) read-only, fully verified, and returns its data snapshot string.
 * Like a legacy copy, its content is returned even when the validation refuses it; a restore validates it again.
 */
function readSnapshotFile(file, keys, options = {}) {
  const store = SqliteStore.open(file, keys, { allowInvalidData: true, ...options, readOnly: true });
  try { return store.dataString(); } finally { store.close(); }
}

module.exports = {
  InvalidChangeError,
  LAYOUT_KEY,
  RECOVERY_POINT_ORIGIN,
  SqliteStore,
  StorageOpenError,
  createRecoveryPoint,
  databaseKeyId,
  readRecoveryPoint,
  readSnapshotFile,
  removeStaleCopyTemporaries,
};
