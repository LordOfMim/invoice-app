'use strict';
// Storage worker for the SQLite engine. Same message protocol as storage-worker.cjs (get/set/commit/flush/
// list-recoveries/get-recovery), so preload, renderer and main stay unchanged. Only this thread holds the database
// connection (exclusive lock) and the derived data keys; the plain data key is wiped right after derivation.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('./sqlite-crypto.cjs');
const S = require('./sqlite-schema.cjs');
const M = require('./sqlite-migration.cjs');
const { SqliteStore, StorageOpenError, createRecoveryPoint, databaseKeyId, readRecoveryPoint, readSnapshotFile, removeStaleCopyTemporaries } = require('./sqlite-store.cjs');
const { createDurableStoreClass, ensurePrivateDirectory, syncDirectory, lastGoodPathFor } = require('./durable-store.cjs');
const { applyDataPatches } = require('./data-patches.cjs');
const { isValidPersistedData } = require('./storage-validation.cjs');

const { DATA_KEY, RECOVERY_PREFIX } = M;
const AUX_KEY = 'fachunternehmer-defaults';
const AUTO_LIMIT = 7;
const platform = workerData.platform ?? process.platform;
const directory = workerData.directory;
const recoveryDirectory = path.join(directory, 'recovery');
const migrationDirectory = path.join(directory, M.MIGRATION_DIRECTORY);
const legacyFile = path.join(directory, `${workerData.name}.json`);
const databaseFile = path.join(directory, M.DB_FILE);
const paths = { directory, database: databaseFile, keyFile: path.join(directory, 'helferlein-data.key'), legacy: legacyFile };
const appVersion = String(workerData.appVersion || '').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);
const keys = C.deriveKeys(workerData.dataKey);
workerData.dataKey.fill(0);
// Files written with this key carry this tag in their name when another key's file already holds the plain name
// (e.g. today's copy, made before the key had to be replaced). The key id is public: it is in every database's meta.
const KEY_TAG = keys.keyId.slice(0, 16);
const KEY_TAGGED = /\.([0-9a-f]{16})\.sqlite$/;
const POINT_FILE = /^point-([a-f0-9]{64})\.([0-9a-f]{16})\.sqlite$/;
const DAILY_COPY = /^auto-(\d{4}-\d{2}-\d{2})(?:\.[0-9a-f]{16})?\.sqlite$/;
const BLOCKED = 'Ungültiger oder neuerer Datenbestand. Original bleibt erhalten.';

// Fault injection for disposable test profiles only (test key in use): kill the whole process at a named step.
const crashAt = workerData.keySource === 'test-file' ? process.env.HELFERLEIN_SQLITE_TEST_CRASH_AT : undefined;
let commitCount = 0;
function hook(step) { if (crashAt && crashAt === step) process.kill(process.pid, 'SIGKILL'); }
function beforeCommit() { commitCount++; hook(`commit:${commitCount}`); }

let Store, codec, store, dailyConfirmed, info;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const errorText = error => String(error?.message || error);
// Diagnostics for the main process log (no content, no keys).
function log(text) { try { parentPort.postMessage({ log: text }); } catch {} }
function exists(file) {
  try { fs.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
// Data that is intact but refused by the validation (a newer version wrote it, or a bug): like the legacy engine,
// it is shown as it is and only a complete, valid replacement (a restore) may be written over it.
const blocked = () => store.data !== undefined && !store.dataValid;

class StartError extends Error {
  constructor(message, code, hint) { super(message); this.code = code; this.hint = hint; }
}

function snapshot(raw) {
  if (typeof raw !== 'string') throw new Error('Unbekanntes Desktop-Datenformat. Original bleibt erhalten.');
  const parsed = JSON.parse(raw);
  if (!isValidPersistedData(parsed)) throw new Error('Ungültiger oder neuerer Datenbestand. Original bleibt erhalten.');
  return parsed;
}
function readIfExists(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new StartError(`Die bisherige Datendatei ist keine normale Datei: ${file}`, 'HELFERLEIN_SQLITE_LEGACY_UNSAFE');
    return fs.readFileSync(file);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function decodeBytes(bytes) { return JSON.parse(codec._decryptData(bytes)); }
function decodeFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsichere Sicherungsdatei.');
  return decodeBytes(fs.readFileSync(file));
}
function rawRecovery(file) {
  const config = decodeFile(file);
  if (M.tombstoneOf(config)) throw new Error('Diese Datei enthält keine Daten mehr, nur den Hinweis auf die Datenbank. Bitte eine andere Sicherung wählen.');
  const value = config[DATA_KEY];
  if (typeof value !== 'string') throw new Error('Die Sicherung enthält keinen vollständigen Rechnungsbestand.');
  return value;
}
function ensureRecoveryDirectory() {
  fs.mkdirSync(recoveryDirectory, { recursive: true, mode: 0o700 });
  ensurePrivateDirectory(recoveryDirectory, { platform });
}
function legacyRecoveryFile(key) { return path.join(recoveryDirectory, `recovery-${sha(key)}.json`); }
// Every recovery point is kept once more as its own encrypted file, so that copies need not carry them and a copy
// that replaces the database (docs/storage-sqlite.md) loses none.
function pointFileName(key) { return `point-${sha(key)}.${KEY_TAG}.sqlite`; }
function pointFile(key) { return path.join(recoveryDirectory, pointFileName(key)); }
/** The content of this key's own point file, or undefined when there is none or it cannot be read. */
function readPointFile(key) {
  const file = pointFile(key);
  if (!exists(file)) return undefined;
  try {
    const point = readRecoveryPoint(file, keys, { platform });
    if (point.key !== key) throw new StorageOpenError('Die Sicherungsdatei passt nicht zu ihrem Namen.', 'HELFERLEIN_SQLITE_INTEGRITY', file);
    return point.raw;
  } catch (error) {
    if (!(error instanceof StorageOpenError)) throw error;
    log(`Wiederherstellungspunkt ${path.basename(file)} ist nicht lesbar (${error.code}); er bleibt unverändert liegen.`);
    return undefined;
  }
}
function ensurePointFile({ key, raw, createdAt }) {
  ensureRecoveryDirectory();
  const file = pointFile(key);
  // An existing file is never replaced (its content was compared in existingRecovery, or it is unreadable and kept).
  if (!exists(file)) createRecoveryPoint(file, keys, { key, raw, createdAt }, { platform });
}
/** Points of the database that have no file yet (written by an earlier version of this engine, or by the migration). */
function backfillPointFiles() {
  const entries = store.recoveryEntries();
  if (!entries.length) return;
  try {
    ensureRecoveryDirectory();
    const present = new Set(fs.readdirSync(recoveryDirectory));
    for (const entry of entries) {
      if (present.has(pointFileName(entry.key))) continue;
      createRecoveryPoint(pointFile(entry.key), keys, { key: entry.key, raw: store.readRecovery(entry.key), createdAt: entry.createdAt }, { platform });
    }
  } catch (error) {
    // The points stay in the database; the next start tries again.
    log(`Wiederherstellungspunkte konnten nicht als Dateien abgelegt werden: ${errorText(error)}`);
  }
}

// ── Legacy file: tombstone ──────────────────────────────────────────────────────────────────────────────────────
function writeTombstone(migratedAt) {
  // Constructing the store reads the current file; it must still be readable (it is: its SHA-256 was checked).
  const legacy = new Store({ cwd: directory, configName: workerData.name, encryptionKey: workerData.encryptionKey, configFileMode: 0o600 });
  const tombstone = M.tombstoneConfig(migratedAt);
  legacy._write(tombstone);
  if (!M.tombstoneOf(decodeFile(legacyFile))) throw new Error('Der Hinweis in der bisherigen Datendatei konnte nicht bestätigt werden.');
}

/** Every start with an existing database: the legacy file must be the tombstone, or exactly what was migrated. */
function reconcileLegacy() {
  const meta = store.meta;
  const migratedAt = meta.migrated_at ?? meta.created_at;
  const bytes = readIfExists(legacyFile);
  if (!bytes) { writeTombstone(migratedAt); return 'tombstone-recreated'; }
  let config = null;
  try { config = decodeBytes(bytes); } catch {}
  if (config && M.tombstoneOf(config)) return 'tombstone';
  if (meta.migrated_from_sha256 && C.sha256(bytes) === meta.migrated_from_sha256) {
    hook('before-tombstone');
    writeTombstone(migratedAt);
    return 'migration-completed';
  }
  throw new StartError(
    'Die bisherige Datendatei wurde nach der Umstellung auf die Datenbank verändert – vermutlich von einer älteren Helferlein-Version. Damit keine Änderungen verloren gehen, wird nichts automatisch zusammengeführt oder überschrieben.',
    'HELFERLEIN_SQLITE_LEGACY_CHANGED',
    `Beide Dateien bleiben unverändert: ${databaseFile} (Stand dieser Version) und ${legacyFile} (von der älteren Version geändert). So lassen sich die Änderungen übernehmen, ohne etwas zu verlieren: 1. in der älteren Version eine Sicherung (ZIP/JSON) exportieren; 2. die Datei ${legacyFile} an einen anderen Ort verschieben (nicht löschen); 3. diese Version starten und die Sicherung unter „Sicherung“ einspielen – der aktuelle Stand wird vorher gesichert.`,
  );
}

// ── Recovery points ─────────────────────────────────────────────────────────────────────────────────────────────
function existingRecovery(key, raw, pending) {
  const queued = pending.find(item => item.key === key);
  if (queued) { if (queued.raw !== raw) throw new Error('Eine vorhandene Originalsicherung darf nicht überschrieben werden.'); return true; }
  if (store.hasRecovery(key)) {
    if (store.readRecovery(key) !== raw) throw new Error('Eine vorhandene Originalsicherung darf nicht überschrieben werden.');
    return true;
  }
  // Only in its file (a copy replaced the database): the same content is taken into the database again.
  const kept = readPointFile(key);
  if (kept !== undefined && kept !== raw) throw new Error('Eine vorhandene Originalsicherung darf nicht überschrieben werden.');
  const file = legacyRecoveryFile(key);
  if (fs.existsSync(file)) {
    const existing = decodeFile(file);
    if (existing.recoveryKey !== key || existing[DATA_KEY] !== raw) throw new Error('Eine vorhandene Originalsicherung darf nicht überschrieben werden.');
    return true;
  }
  return false;
}
function addRecovery(key, raw, pending) {
  if (typeof raw !== 'string') throw new Error('Originaldaten lassen sich nicht unverändert sichern.');
  if (!existingRecovery(key, raw, pending)) pending.push({ key, raw, createdAt: new Date().toISOString() });
}
// The encrypted tombstone is a few hundred bytes; anything larger is never checked (and never decrypted on listing).
const TOMBSTONE_MAX_BYTES = 4096;
function isTombstoneFile(file) {
  try { return !!M.tombstoneOf(decodeFile(file)); } catch { return false; }
}
function readRecoveryKey(key) {
  if (store.hasRecovery(key)) return store.readRecovery(key);
  const kept = readPointFile(key);
  if (kept !== undefined) return kept;
  const file = legacyRecoveryFile(key);
  if (fs.existsSync(file)) {
    const value = decodeFile(file)[DATA_KEY];
    if (typeof value !== 'string') throw new Error('Die Sicherung enthält keinen vollständigen Rechnungsbestand.');
    return value;
  }
  return undefined;
}

/**
 * A copy under `stem` that this key can read: the plain name, or (when another file already holds it, e.g. one made
 * with an earlier key, or a damaged one) the name tagged with this key. Existing files are never replaced or deleted,
 * and a copy that cannot be made under either name is skipped (logged), never a reason to refuse saving.
 */
function keepCopy(stem) {
  for (const name of [`${stem}.sqlite`, `${stem}.${KEY_TAG}.sqlite`]) {
    const file = path.join(recoveryDirectory, name);
    if (!exists(file) && store.snapshotTo(file)) return name;
    try { readSnapshotFile(file, keys, { platform }); return name; }
    catch (error) {
      if (!(error instanceof StorageOpenError)) throw error;
      log(`Kopie ${name} ist mit dem Schlüssel dieser Datenbank nicht lesbar (${error.code}); sie bleibt unverändert liegen.`);
    }
  }
  log(`Für ${stem} wurde keine Kopie angelegt.`);
  return null;
}

/** Today's encrypted database copy (the state before the first write of the day), and rotation of older ones. */
function dailyGeneration() {
  // Invalid data is never copied into the daily generations (the same rule as the legacy engine).
  if (store.data === undefined || blocked()) return;
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  if (dailyConfirmed === day) return;
  ensureRecoveryDirectory();
  keepCopy(`auto-${day}`);
  // Only the app's own daily database copies of this key rotate. Copies of another key or unreadable ones, legacy
  // daily files, recovery points, upgrade copies and attachments are never deleted.
  const own = [];
  for (const name of fs.readdirSync(recoveryDirectory)) {
    const match = DAILY_COPY.exec(name);
    if (match && databaseKeyId(path.join(recoveryDirectory, name)) === keys.keyId) own.push({ name, day: match[1] });
  }
  own.sort((a, b) => b.day.localeCompare(a.day) || b.name.localeCompare(a.name));
  const removed = own.slice(AUTO_LIMIT);
  for (const { name } of removed) fs.unlinkSync(path.join(recoveryDirectory, name));
  if (removed.length) syncDirectory(recoveryDirectory, { platform });
  dailyConfirmed = day;
}

/** Before the first start of a new app version: an encrypted copy of the database as it was. */
function upgradeSnapshot() {
  const version = appVersion;
  if (!version || store.meta.app_version === version) return;
  if (store.data !== undefined) {
    ensureRecoveryDirectory();
    // Same file-name rule as the legacy upgrade copy in main.js (a version string never becomes a path).
    const safe = String(version).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);
    keepCopy(`before-${safe}`);
  }
  store.commit({ meta: { app_version: version } }, { beforeCommit });
}

function persist(changes) {
  const hasData = Object.hasOwn(changes, 'data');
  if (!hasData && !changes.recoveries?.length && !changes.config?.length && !changes.sessions) return true;
  dailyGeneration();
  // Each new recovery point is on disk as its own file before the transaction that records it.
  for (const point of changes.recoveries ?? []) ensurePointFile(point);
  // Data reaching this point was validated by the caller (snapshot() or isValidPersistedData()).
  store.commit(hasData ? { ...changes, dataValid: true } : changes, { beforeCommit });
  return true;
}

function sameSessions(a, b) {
  if (a.size !== b.size) return false;
  const left = [...a], right = [...b];
  return left.every(([session, sequence], index) => right[index][0] === session && right[index][1] === sequence);
}

function commitBatches(batches) {
  if (!Array.isArray(batches) || batches.length > 128) throw new Error('Ungültige Speicherbestätigung.');
  const sessions = store.sessions();
  const before = new Map(sessions);
  const recoveries = [];
  let candidate = store.data;
  // Invalid stored data takes no patches, only a complete valid replacement (after which patches apply again).
  let trusted = !blocked();
  let changed = false;
  // Everything is validated before anything is written; one transaction for all batches.
  for (const batch of batches) {
    if (!batch || typeof batch.session !== 'string' || batch.session.length > 160 || !Number.isSafeInteger(batch.sequence) || batch.sequence < 1 || !Array.isArray(batch.operations)) throw new Error('Ungültige Speichersequenz.');
    if (batch.sequence <= (sessions.get(batch.session) ?? 0)) continue;
    let touched = false;
    for (const operation of batch.operations) {
      if (operation?.type === 'replace') {
        const replacement = snapshot(operation.value);
        const previous = candidate !== undefined ? JSON.stringify(candidate) : undefined;
        if (typeof previous === 'string' && previous !== operation.value) addRecovery(`${RECOVERY_PREFIX}before-replacement:${sha(previous)}`, previous, recoveries);
        candidate = replacement;
        trusted = true;
        changed = touched = true;
      } else if (operation?.type === 'patch') {
        if (candidate === undefined) snapshot(undefined);
        if (!trusted) throw new Error(BLOCKED);
        candidate = applyDataPatches(candidate, operation.patches);
        changed = touched = true;
      } else throw new Error('Unbekannte Speicheränderung.');
    }
    if (touched && candidate !== undefined && !isValidPersistedData(candidate)) throw new Error('Ungültige Änderungen wurden nicht gespeichert.');
    // Most recently used last; the oldest session is forgotten first.
    sessions.delete(batch.session);
    sessions.set(batch.session, batch.sequence);
    if (sessions.size > 64) sessions.delete(sessions.keys().next().value);
  }
  const changes = {};
  if (changed && candidate !== store.data) changes.data = candidate;
  if (recoveries.length) changes.recoveries = recoveries;
  if (!sameSessions(before, sessions)) changes.sessions = sessions;
  return persist(changes);
}

function setValue(key, value) {
  if (String(key).startsWith(RECOVERY_PREFIX)) {
    const recoveries = [];
    addRecovery(key, value, recoveries);
    return persist(recoveries.length ? { recoveries } : {});
  }
  if (key === DATA_KEY) {
    const candidate = snapshot(value);
    const previous = store.dataString();
    const recoveries = [];
    if (typeof previous === 'string' && previous !== value) addRecovery(`${RECOVERY_PREFIX}before-replacement:${sha(previous)}`, previous, recoveries);
    return persist({ data: candidate, recoveries });
  }
  if (key === AUX_KEY || key === 'windowBounds' || key === 'autoBackupFolder') {
    if (key === AUX_KEY && typeof value !== 'string') throw new Error('Ungültige Standardwerte.');
    if (key === 'autoBackupFolder' && (typeof value !== 'string' || value.length > 4096)) throw new Error('Ungültiger Sicherungsordner.');
    if (value === undefined) throw new Error('Ungültiger Wert.');
    // Like the legacy engine: no settings are written next to data this version refuses.
    if (blocked()) throw new Error(BLOCKED);
    // An unchanged value (the same window bounds at every quit) needs no transaction and leaves the file untouched.
    if (store.broken) throw store.broken;
    if (JSON.stringify(store.getConfig(key)) === JSON.stringify(value)) return true;
    return persist({ config: [[key, value]] });
  }
  throw new Error('Nicht erlaubter Speicherschlüssel.');
}

// ── Recovery list (database rows, recovery point files, database copies, and every legacy file that still exists) ─
/** 'own', 'foreign' (written with another key: not readable here, never offered) or 'unknown' (not readable). */
function copyOwner(file, name) {
  const tagged = KEY_TAGGED.exec(name);
  if (tagged) return tagged[1] === KEY_TAG ? 'own' : 'foreign';
  const id = databaseKeyId(file);
  return id === null ? 'unknown' : id === keys.keyId ? 'own' : 'foreign';
}
function listRecoveries() {
  const entries = [];
  const inDatabase = new Set(store.recoveryEntries().map(entry => sha(entry.key)));
  const fileEntry = (folder, prefix, name, kind, label = name) => {
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    // A copy of the tombstone (an older version's upgrade copy, a last-good link) holds no data: not offered.
    if (name.endsWith('.json') && stat.size <= TOMBSTONE_MAX_BYTES && isTombstoneFile(file)) return;
    if (name.endsWith('.sqlite') && copyOwner(file, name) === 'foreign') return;
    entries.push({ id: `${prefix}:${name}`, kind, label, createdAt: stat.mtime.toISOString(), size: stat.size });
  };
  const legacyBase = path.basename(legacyFile, '.json');
  for (const [folder, prefix] of [[directory, 'root'], [recoveryDirectory, 'archive']]) {
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      let kind, label = name;
      const point = prefix === 'archive' ? POINT_FILE.exec(name) : null;
      if (prefix === 'root' && name === path.basename(lastGoodPathFor(legacyFile))) kind = 'last-good';
      else if (prefix === 'root' && name.startsWith(`${legacyBase}.before-`) && name.endsWith('.json')) kind = 'upgrade';
      else if (prefix === 'archive' && /^recovery-[a-f0-9]{64}\.json$/.test(name)) kind = 'recovery';
      else if (prefix === 'archive' && (/^auto-\d{4}-\d{2}-\d{2}\.json$/.test(name) || DAILY_COPY.test(name))) kind = 'automatic';
      else if (prefix === 'archive' && /^before-[a-zA-Z0-9._-]{1,80}\.sqlite$/.test(name)) kind = 'upgrade';
      // A point file is listed only when its row is not in the database (it was replaced by a copy).
      else if (point && point[2] === KEY_TAG && !inDatabase.has(point[1])) { kind = 'recovery'; label = `recovery-${point[1]}`; }
      if (kind) fileEntry(folder, prefix, name, kind, label);
    }
  }
  if (fs.existsSync(migrationDirectory)) {
    for (const name of fs.readdirSync(migrationDirectory)) {
      if (!/^\d{8}T\d{6}Z-[0-9a-f]{8}$/.test(name)) continue;
      const file = path.join(migrationDirectory, name, path.basename(legacyFile));
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) continue;
        entries.push({ id: `migration:${name}`, kind: 'upgrade', label: `${path.basename(legacyFile)} (vor der Umstellung auf die Datenbank)`, createdAt: stat.mtime.toISOString(), size: stat.size });
      } catch {}
    }
  }
  for (const entry of store.recoveryEntries()) {
    const id = sha(entry.key);
    entries.push({ id: `db:${id}`, kind: 'recovery', label: `recovery-${id}`, createdAt: entry.createdAt, size: entry.size });
  }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function getRecovery(id) {
  const entry = listRecoveries().find(item => item.id === id);
  if (!entry) throw new Error('Sicherung nicht gefunden.');
  const separator = entry.id.indexOf(':');
  const prefix = entry.id.slice(0, separator), name = entry.id.slice(separator + 1);
  if (prefix === 'db') {
    const found = store.recoveryEntries().find(item => sha(item.key) === name);
    if (!found) throw new Error('Sicherung nicht gefunden.');
    return store.readRecovery(found.key);
  }
  if (prefix === 'migration') return rawRecovery(path.join(migrationDirectory, name, path.basename(legacyFile)));
  const file = path.join(prefix === 'root' ? directory : recoveryDirectory, name);
  const point = prefix === 'archive' ? POINT_FILE.exec(name) : null;
  if (point) {
    const found = readRecoveryPoint(file, keys, { platform });
    if (sha(found.key) !== point[1]) throw new Error('Die Sicherungsdatei passt nicht zu ihrem Namen.');
    return found.raw;
  }
  if (name.endsWith('.sqlite')) {
    const value = readSnapshotFile(file, keys, { platform });
    if (typeof value !== 'string') throw new Error('Die Sicherung enthält keinen vollständigen Rechnungsbestand.');
    return value;
  }
  return rawRecovery(file);
}

async function command(message) {
  switch (message.command) {
    case 'get': {
      const key = message.key;
      if (key === DATA_KEY) return store.dataString();
      if (String(key).startsWith(RECOVERY_PREFIX)) return readRecoveryKey(key);
      return store.getConfig(key);
    }
    case 'set': return setValue(message.key, message.value);
    case 'commit': return commitBatches(message.batches);
    case 'flush': if (store.broken) throw store.broken; return true;
    case 'delete': throw new Error('Originalsicherungen werden nicht automatisch gelöscht.');
    case 'list-recoveries': return listRecoveries();
    case 'get-recovery': return getRecovery(message.recoveryId);
    case 'close': {
      try { store.checkpoint(); } finally { store.close(); }
      return true;
    }
    default: throw new Error('Unbekannter Speicherauftrag.');
  }
}

async function start() {
  const Conf = (await import('conf')).default;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  ensurePrivateDirectory(directory, { platform });
  Store = createDurableStoreClass(Conf);
  // A decoder for legacy files that never touches them: a store in a disposable private folder.
  const probe = fs.mkdtempSync(path.join(directory, '.helferlein-codec-'));
  try { codec = new Store({ cwd: probe, configName: workerData.name, encryptionKey: workerData.encryptionKey }); }
  finally { fs.rmSync(probe, { recursive: true, force: true }); }

  M.removeStaleTemporaries(directory);
  let legacyState;
  let migration;
  let databaseExists = true;
  try { fs.lstatSync(databaseFile); } catch (error) { if (error.code !== 'ENOENT') throw error; databaseExists = false; }
  if (databaseExists) {
    // Intact data that the validation refuses is opened (blocked, see blocked()) instead of stopping the start.
    store = SqliteStore.open(databaseFile, keys, { platform, allowInvalidData: true });
    legacyState = reconcileLegacy();
  } else {
    const bytes = readIfExists(legacyFile);
    if (bytes) {
      let config;
      try { config = decodeBytes(bytes); }
      catch { throw new M.MigrationError('Die bisherige Datendatei lässt sich nicht lesen. Sie bleibt unverändert und wird weiter wie bisher verwendet.', 'HELFERLEIN_LEGACY_NOT_MIGRATABLE'); }
      if (M.tombstoneOf(config)) {
        throw new StartError('Die Datenbank fehlt. Die bisherige Datendatei enthält nur noch den Hinweis, dass die Daten in der Datenbank liegen.', 'HELFERLEIN_SQLITE_DATABASE_MISSING',
          `Bitte die Datei ${databaseFile} aus einer Datensicherung des Rechners zurückholen oder eine exportierte Helferlein-Sicherung (ZIP/JSON) einspielen. Die unveränderte Kopie vor der Umstellung liegt unter ${migrationDirectory}.`);
      }
      migration = M.migrateLegacy({ directory, legacyFile, bytes, config, keys, platform, appVersion, hook });
      store = SqliteStore.open(databaseFile, keys, { platform });
      hook('before-tombstone');
      writeTombstone(migration.migratedAt);
      hook('tombstone-written');
      legacyState = 'migrated';
    } else {
      M.createEmptyDatabase({ directory, keys, platform, appVersion, hook });
      store = SqliteStore.open(databaseFile, keys, { platform });
      writeTombstone(store.meta.created_at);
      legacyState = 'new';
    }
  }
  // Only now, with the database's exclusive lock held, can no other process be writing a copy into recovery/.
  removeStaleCopyTemporaries(recoveryDirectory);
  backfillPointFiles();
  upgradeSnapshot();
  if (blocked()) log('Die Daten in der Datenbank sind ungültig oder stammen aus einer neueren Version; nur eine vollständige Wiederherstellung wird gespeichert.');
  const meta = store.meta;
  info = {
    engine: 'sqlite',
    encryption: 'aes-256-gcm',
    keySource: workerData.keySource,
    schemaVersion: S.SCHEMA_VERSION,
    ...(meta.migrated_at ? { migratedAt: meta.migrated_at } : {}),
    ...(meta.legacy_backup ? { legacyBackup: path.join(directory, meta.legacy_backup) } : {}),
    legacyState,
    ...(blocked() ? { dataValid: false } : {}),
    database: databaseFile,
  };
}

(async () => {
  await start();
  let queue = Promise.resolve();
  parentPort.on('message', message => {
    queue = queue.then(async () => {
      try { parentPort.postMessage({ id: message.id, ok: true, value: await command(message) }); }
      catch (error) { parentPort.postMessage({ id: message.id, ok: false, error: errorText(error), details: { code: error.code } }); }
    });
  });
  parentPort.postMessage({ ready: true, info });
})().catch(error => {
  try { store?.close(); } catch {}
  parentPort.postMessage({ fatal: true, error: errorText(error), details: { code: error.code ?? 'HELFERLEIN_SQLITE_START_FAILED', hint: error.hint, file: error.file, paths } });
});
