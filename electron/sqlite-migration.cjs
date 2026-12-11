'use strict';
// Moving the legacy electron-store file (userData/invoice-app-data.json) into the SQLite database, and the marker
// ("tombstone") that replaces its content afterwards. Runs inside the storage worker.
//
// Steps (each one survives a crash at any point; the legacy file stays the source until step 5):
// 1. read the legacy bytes once, decrypt and validate exactly those bytes (SHA-256 recorded);
// 2. keep a byte-identical copy plus manifest in migration/<timestamp>-<sha8>/ (reused when already there);
// 3. build the database in a temporary file in one transaction, read it back, compare, integrity_check, fsync;
// 4. publish it under its final name without ever replacing an existing database, fsync the directory;
// 5. replace the legacy content with the tombstone (a valid, encrypted electron-store file whose data has
//    schemaVersion 2, so 1.4.x refuses to load or write it instead of starting empty).
// Resume: a temporary database is discarded and rebuilt; a published database with an untouched legacy file
// (same SHA-256 as recorded in the database) only repeats step 5; anything else stops visibly.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('./sqlite-crypto.cjs');
const { SqliteStore } = require('./sqlite-store.cjs');
const { isValidPersistedData } = require('./storage-validation.cjs');
const { syncDirectory, syncFile } = require('./durable-store.cjs');

const DATA_KEY = 'invoice-app:v1';
const RECOVERY_PREFIX = `${DATA_KEY}:recovery:`;
const PERSISTENCE_KEY = 'helferleinPersistence';
const DB_FILE = 'helferlein-data.sqlite';
const MIGRATION_DIRECTORY = 'migration';
const TOMBSTONE_SCHEMA_VERSION = 2;
const TEMPORARY_PATTERN = /^helferlein-data\.sqlite\.migrating-\d+-[0-9a-f]{16}(?:-journal|-wal|-shm)?$/;
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK']);

class MigrationError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** The parsed tombstone marker, or null when `config` is ordinary legacy data. */
function tombstoneOf(config) {
  if (!isRecord(config) || typeof config[DATA_KEY] !== 'string') return null;
  try {
    const value = JSON.parse(config[DATA_KEY]);
    if (isRecord(value) && value.schemaVersion === TOMBSTONE_SCHEMA_VERSION && isRecord(value.helferleinStorage) && value.helferleinStorage.engine === 'sqlite') return value.helferleinStorage;
  } catch {}
  return null;
}

function tombstoneConfig(migratedAt) {
  return { [DATA_KEY]: JSON.stringify({ schemaVersion: TOMBSTONE_SCHEMA_VERSION, helferleinStorage: { engine: 'sqlite', file: DB_FILE, migratedAt } }) };
}

/**
 * Splits a decrypted legacy config into database content. Throws MigrationError(HELFERLEIN_LEGACY_NOT_MIGRATABLE)
 * for anything the legacy worker itself would refuse: the database is then not created at all.
 */
function legacyContent(config) {
  const refuse = message => new MigrationError(`Die bisherige Datendatei kann nicht übernommen werden: ${message} Sie bleibt unverändert und wird weiter wie bisher verwendet.`, 'HELFERLEIN_LEGACY_NOT_MIGRATABLE');
  if (!isRecord(config)) throw refuse('Unbekanntes Format.');
  let data;
  let dataRaw;
  if (config[DATA_KEY] !== undefined) {
    if (typeof config[DATA_KEY] !== 'string') throw refuse('Unbekanntes Desktop-Datenformat.');
    dataRaw = config[DATA_KEY];
    try { data = JSON.parse(dataRaw); } catch { throw refuse('Die Daten sind kein gültiges JSON.'); }
    if (!isValidPersistedData(data)) throw refuse('Ungültiger oder neuerer Datenbestand.');
  }
  const sessions = new Map();
  if (config[PERSISTENCE_KEY] !== undefined) {
    const metadata = config[PERSISTENCE_KEY];
    if (!isRecord(metadata) || metadata.protocol !== 1 || !Array.isArray(metadata.sessions) || metadata.sessions.length > 64) throw refuse('Unbekannte Version der lokalen Speicherverwaltung.');
    for (const entry of metadata.sessions) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !Number.isSafeInteger(entry[1]) || entry[1] < 1) throw refuse('Beschädigte Speicherbestätigungen.');
      sessions.set(entry[0], entry[1]);
    }
  }
  const recoveries = [];
  const entries = [];
  // Same flattening as the legacy worker's archive step: Conf's dot notation split ISO timestamps into nested
  // objects; each exact original lookup key keeps its exact raw snapshot.
  function flatten(key, value, out) {
    if (typeof value === 'string') { out.push({ key, raw: value }); return true; }
    if (!isRecord(value) || !Object.keys(value).length) return false;
    return Object.entries(value).every(([child, raw]) => flatten(`${key}.${child}`, raw, out));
  }
  for (const key of Object.keys(config)) {
    if (key === DATA_KEY || key === PERSISTENCE_KEY) continue;
    if (key.startsWith(RECOVERY_PREFIX)) {
      const found = [];
      if (flatten(key, config[key], found)) { recoveries.push(...found); continue; }
    }
    // Main-process values and anything unknown stay as they are (as configuration rows).
    entries.push([key, config[key]]);
  }
  const keys = new Set();
  for (const recovery of recoveries) {
    if (keys.has(recovery.key)) throw refuse('Doppelte Originalsicherung.');
    keys.add(recovery.key);
  }
  if (dataRaw !== undefined && dataRaw !== JSON.stringify(data)) {
    // The database stores the parsed snapshot. Its exact original text (formatting only) stays readable as well.
    const key = `${RECOVERY_PREFIX}before-sqlite-migration:${C.sha256(dataRaw)}`;
    if (!keys.has(key)) recoveries.push({ key, raw: dataRaw });
  }
  return { data, dataRaw, config: entries, recoveries, sessions };
}

function writeExclusive(file, bytes) {
  const descriptor = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function privateDirectory(directory, platform) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') fs.chmodSync(directory, 0o700);
}

function readManifest(folder) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    return isRecord(manifest) && manifest.format === 'helferlein-legacy-copy' && manifest.version === 1 ? manifest : null;
  } catch { return null; }
}

/** A verified copy already kept for these exact bytes, if any. */
function findLegacyCopy(root, sha) {
  let names;
  try { names = fs.readdirSync(root); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  for (const name of names.sort()) {
    if (!name.endsWith(`-${sha.slice(0, 8)}`)) continue;
    const folder = path.join(root, name);
    const manifest = readManifest(folder);
    if (!manifest || manifest.sha256 !== sha) continue;
    try {
      const file = path.join(folder, manifest.file);
      const stat = fs.lstatSync(file);
      if (stat.isFile() && C.sha256(fs.readFileSync(file)) === sha) return { folder, file, relative: path.join(MIGRATION_DIRECTORY, name, manifest.file) };
    } catch {}
  }
  return null;
}

/** Step 2: byte-identical copy of the legacy file plus a manifest, published by one directory rename. */
function preserveLegacyCopy({ directory, legacyFile, bytes, sha, now, appVersion, platform }) {
  const root = path.join(directory, MIGRATION_DIRECTORY);
  privateDirectory(root, platform);
  const existing = findLegacyCopy(root, sha);
  if (existing) return existing;
  const stamp = now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const name = `${stamp}-${sha.slice(0, 8)}`;
  // A temporary folder is never the only copy (the legacy file stays unchanged until step 5); it is left alone.
  const temporary = path.join(root, `.tmp-${crypto.randomBytes(8).toString('hex')}`);
  fs.mkdirSync(temporary, { mode: 0o700 });
  const fileName = path.basename(legacyFile);
  writeExclusive(path.join(temporary, fileName), bytes);
  if (C.sha256(fs.readFileSync(path.join(temporary, fileName))) !== sha) throw new Error('Die Kopie der bisherigen Datendatei ist unvollständig.');
  const manifest = {
    format: 'helferlein-legacy-copy',
    version: 1,
    note: 'Unveränderte Kopie der verschlüsselten Datendatei vor der Umstellung auf die SQLite-Datenbank.',
    source: fileName,
    file: fileName,
    sha256: sha,
    size: bytes.length,
    copiedAt: now().toISOString(),
    appVersion,
  };
  writeExclusive(path.join(temporary, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  syncDirectory(temporary, { platform });
  const target = path.join(root, name);
  try { fs.renameSync(temporary, target); }
  catch (error) {
    // Same second, same content: a copy that already exists is checked, never replaced.
    const again = findLegacyCopy(root, sha);
    if (again) return again;
    throw error;
  }
  syncDirectory(root, { platform });
  syncDirectory(directory, { platform });
  const copy = findLegacyCopy(root, sha);
  if (!copy) throw new Error('Die Kopie der bisherigen Datendatei konnte nicht bestätigt werden.');
  return copy;
}

/** Removes temporary databases of interrupted migrations (never the only copy of anything). */
function removeStaleTemporaries(directory) {
  let names = [];
  try { names = fs.readdirSync(directory); } catch {}
  let removed = 0;
  for (const name of names) {
    if (!TEMPORARY_PATTERN.test(name)) continue;
    try { fs.unlinkSync(path.join(directory, name)); removed++; } catch {}
  }
  return removed;
}

function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

/** Step 3 check: every part of the content reads back exactly from the temporary database. */
function verifyBuilt(file, keys, content, platform) {
  const check = SqliteStore.open(file, keys, { readOnly: true, platform });
  try {
    if (check.dataString() !== (content.data === undefined ? undefined : JSON.stringify(content.data))) throw new Error('Rechnungsbestand');
    if (!sameJson(check.configEntries(), content.config)) throw new Error('Einstellungen');
    const recoveries = check.recoveryEntries();
    if (recoveries.length !== content.recoveries.length) throw new Error('Sicherungen');
    for (const recovery of content.recoveries) if (check.readRecovery(recovery.key) !== recovery.raw) throw new Error('Sicherungen');
    if (!sameJson([...check.sessions()], [...content.sessions])) throw new Error('Speicherbestätigungen');
  } catch (error) {
    throw new Error(`Die neue Datenbank stimmt nicht mit der bisherigen Datendatei überein (${error.message}). Es wurde nichts umgestellt.`);
  } finally { check.close(); }
}

/** Step 4: the final name is only ever created, never replaced. */
function publishDatabase(temporary, database, platform) {
  try { fs.linkSync(temporary, database); }
  catch (error) {
    if (error.code === 'EEXIST') throw new MigrationError('Während der Umstellung ist bereits eine Datenbank entstanden. Es wird nichts überschrieben.', 'HELFERLEIN_SQLITE_DATABASE_EXISTS');
    if (!LINK_UNSUPPORTED.has(error.code)) throw error;
    // No hard links (FAT/exFAT, some shares): exclusive copy, then check it.
    fs.copyFileSync(temporary, database, fs.constants.COPYFILE_EXCL);
    syncFile(database);
    if (!fs.readFileSync(database).equals(fs.readFileSync(temporary))) throw new Error('Die Datenbank wurde nicht vollständig gespeichert.');
  }
  syncDirectory(path.dirname(database), { platform });
}

/**
 * Steps 2–4. `config` must be the decryption of exactly `bytes`. Returns what the database records about its origin.
 * `hook(step)` is called after each step (fault injection in tests).
 */
function migrateLegacy({ directory, legacyFile, bytes, config, keys, platform = process.platform, appVersion = '', now = () => new Date(), hook = () => {} }) {
  const sha = C.sha256(bytes);
  const content = legacyContent(config);
  hook('legacy-read');
  const copy = preserveLegacyCopy({ directory, legacyFile, bytes, sha, now, appVersion, platform });
  hook('legacy-copied');
  const database = path.join(directory, DB_FILE);
  const temporary = path.join(directory, `${DB_FILE}.migrating-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  const migratedAt = now().toISOString();
  try {
    const built = SqliteStore.create(temporary, keys, {
      platform, now,
      meta: { origin: 'migration', migrated_from_sha256: sha, migrated_at: migratedAt, legacy_backup: copy.relative, app_version: appVersion },
      content: { data: content.data, config: content.config, recoveries: content.recoveries.map(item => ({ ...item, createdAt: migratedAt })), sessions: content.sessions },
    });
    built.close();
    hook('database-built');
    verifyBuilt(temporary, keys, content, platform);
    if (platform !== 'win32') fs.chmodSync(temporary, 0o600);
    syncFile(temporary);
    hook('database-verified');
    publishDatabase(temporary, database, platform);
    hook('database-published');
  } finally {
    for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.unlinkSync(`${temporary}${suffix}`); } catch {} }
  }
  return { sha, migratedAt, legacyBackup: copy.relative, recoveries: content.recoveries.length };
}

/** A new, empty database (no legacy file): built and published the same way. */
function createEmptyDatabase({ directory, keys, platform = process.platform, appVersion = '', now = () => new Date(), hook = () => {} }) {
  const database = path.join(directory, DB_FILE);
  const temporary = path.join(directory, `${DB_FILE}.migrating-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  try {
    SqliteStore.create(temporary, keys, { platform, now, meta: { origin: 'new', app_version: appVersion } }).close();
    SqliteStore.open(temporary, keys, { readOnly: true, platform }).close();
    if (platform !== 'win32') fs.chmodSync(temporary, 0o600);
    syncFile(temporary);
    hook('database-verified');
    publishDatabase(temporary, database, platform);
    hook('database-published');
  } finally {
    for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.unlinkSync(`${temporary}${suffix}`); } catch {} }
  }
}

module.exports = {
  DATA_KEY,
  DB_FILE,
  MIGRATION_DIRECTORY,
  MigrationError,
  PERSISTENCE_KEY,
  RECOVERY_PREFIX,
  TOMBSTONE_SCHEMA_VERSION,
  createEmptyDatabase,
  findLegacyCopy,
  legacyContent,
  migrateLegacy,
  removeStaleTemporaries,
  tombstoneConfig,
  tombstoneOf,
};
