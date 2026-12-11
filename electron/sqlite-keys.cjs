'use strict';
// Main-process side of the SQLite storage: which engine to use, and the data key (DEK). The DEK is random, wrapped by
// Electron safeStorage (macOS Keychain, Windows DPAPI, Linux libsecret/kwallet) and stored wrapped in
// userData/helferlein-data.key. The plain key exists only in memory and is handed to the storage worker.
//
// A test key (Linux only, HELFERLEIN_INSECURE_TEST_KEY_FILE pointing at a 32-byte file) lets disposable test profiles
// use the database without the system keyring. It is recorded as keySource 'test-file' everywhere, and a database
// created with it cannot be opened without it.
const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { deriveKeys } = require('./sqlite-crypto.cjs');
const { syncDirectory, syncFile } = require('./durable-store.cjs');

const DB_FILE = 'helferlein-data.sqlite';
const KEY_FILE = 'helferlein-data.key';
const TEST_KEY_ENV = 'HELFERLEIN_INSECURE_TEST_KEY_FILE';
const KEY_FORMAT = 'helferlein-data-key';
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK']);

class StorageStartError extends Error {
  constructor(message, { code = 'HELFERLEIN_STORAGE_START', paths = {}, hint } = {}) {
    super(message);
    this.name = 'StorageStartError';
    this.code = code;
    this.paths = paths;
    this.hint = hint;
  }
}

function storagePaths(directory) {
  return { directory, database: path.join(directory, DB_FILE), keyFile: path.join(directory, KEY_FILE) };
}

function freshKey(bytes) {
  // Its own ArrayBuffer (never a pooled Buffer slab), so it can be transferred to the worker and wiped.
  const key = new Uint8Array(new ArrayBuffer(32));
  key.set(bytes);
  return key;
}

function readTestKey(env, fs, paths) {
  const file = env[TEST_KEY_ENV];
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size !== 32) throw new Error('not a 32-byte file');
    const bytes = fs.readFileSync(file);
    if (bytes.length !== 32) throw new Error('not a 32-byte file');
    return bytes;
  } catch {
    throw new StorageStartError(`${TEST_KEY_ENV} zeigt nicht auf eine lesbare 32-Byte-Datei.`, { code: 'HELFERLEIN_SQLITE_TEST_KEY_INVALID', paths });
  }
}

/** Where a new data key can be kept safely. Never consults safeStorage while a test key is configured. */
function secureKeyStore({ platform = process.platform, env = process.env, safeStorage, fs = nodeFs, paths = {} } = {}) {
  if (platform === 'linux' && env[TEST_KEY_ENV]) return { kind: 'test-file', file: env[TEST_KEY_ENV], kek: readTestKey(env, fs, paths) };
  try {
    if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') return { kind: 'none', reason: 'safe-storage-missing' };
    if (!safeStorage.isEncryptionAvailable()) return { kind: 'none', reason: 'safe-storage-unavailable' };
    // Same rule as the mailbox password: Linux without a keyring falls back to a fixed password ("basic_text").
    const backend = platform === 'linux' ? safeStorage.getSelectedStorageBackend() : platform === 'darwin' ? 'keychain' : platform === 'win32' ? 'dpapi' : 'system';
    if (platform === 'linux' && (backend === 'basic_text' || backend === 'unknown')) return { kind: 'none', reason: `linux-${backend}` };
    return { kind: 'safe-storage', backend };
  } catch {
    return { kind: 'none', reason: 'safe-storage-error' };
  }
}

function wrapWithTestKey(kek, dataKey) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, nonce);
  cipher.setAAD(Buffer.from(`${KEY_FORMAT}/test-file`));
  const body = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

function unwrapWithTestKey(kek, wrapped) {
  const bytes = Buffer.from(wrapped, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', kek, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${KEY_FORMAT}/test-file`));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

function parseKeyFile(text) {
  const record = JSON.parse(text);
  if (!record || typeof record !== 'object' || record.format !== KEY_FORMAT || record.version !== 1) throw new Error('unknown key file format');
  if (!['safe-storage', 'test-file'].includes(record.keySource)) throw new Error('unknown key source');
  if (typeof record.wrappedKey !== 'string' || !/^[A-Za-z0-9+/=]{16,4096}$/.test(record.wrappedKey)) throw new Error('invalid wrapped key');
  if (typeof record.keyId !== 'string' || !/^[0-9a-f]{32}$/.test(record.keyId)) throw new Error('invalid key id');
  return record;
}

/** The key file, or null when there is none. Throws when it exists but cannot be used. */
function readKeyFile(file, { fs = nodeFs, paths = {} } = {}) {
  let text;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error('not a regular file');
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new StorageStartError(`Die Schlüsseldatei der Datenbank ist nicht lesbar: ${file}. ${error.message}`, { code: 'HELFERLEIN_SQLITE_KEY_UNREADABLE', paths });
  }
  try { return parseKeyFile(text); }
  catch (error) { throw new StorageStartError(`Die Schlüsseldatei der Datenbank hat ein unbekanntes Format: ${file}. ${error.message}`, { code: 'HELFERLEIN_SQLITE_KEY_UNREADABLE', paths }); }
}

function unwrapHint(platform) {
  const keystore = platform === 'darwin' ? 'die Schlüsselbundverwaltung (Anmeldeschlüsselbund)'
    : platform === 'win32' ? 'die Windows-Anmeldung'
      : 'den Schlüsselbund (GNOME Keyring oder KWallet)';
  return `Bitte mit dem Benutzerkonto anmelden, das die Daten angelegt hat, ${keystore} entsperren und den Zugriff für Helferlein erlauben. Danach Helferlein beenden und neu starten. Bitte bis dahin keine Dateien im Datenordner verändern; bleibt die Meldung nach dem Neustart, bitte Unterstützung holen.`;
}

function unwrapDataKey(record, { platform = process.platform, env = process.env, safeStorage, fs = nodeFs, paths = {} } = {}) {
  let raw;
  if (record.keySource === 'test-file') {
    if (platform !== 'linux' || !env[TEST_KEY_ENV]) {
      throw new StorageStartError(`Diese Datenbank wurde mit einem unsicheren Testschlüssel angelegt und lässt sich ohne ${TEST_KEY_ENV} nicht öffnen.`, { code: 'HELFERLEIN_SQLITE_TEST_KEY_REQUIRED', paths });
    }
    const kek = readTestKey(env, fs, paths);
    try { raw = unwrapWithTestKey(kek, record.wrappedKey); }
    catch { throw new StorageStartError('Der Testschlüssel passt nicht zu dieser Datenbank.', { code: 'HELFERLEIN_SQLITE_KEY_MISMATCH', paths }); }
    finally { kek.fill(0); }
  } else {
    const store = secureKeyStore({ platform, env: {}, safeStorage, fs, paths });
    if (store.kind !== 'safe-storage') {
      throw new StorageStartError('Der sichere Schlüsselspeicher des Systems ist gerade nicht verfügbar. Ohne ihn lässt sich die verschlüsselte Datenbank nicht öffnen.', {
        code: 'HELFERLEIN_SQLITE_KEYSTORE_UNAVAILABLE', paths,
        hint: platform === 'linux' ? 'Unter Linux wird ein Schlüsselbund (GNOME Keyring oder KWallet) benötigt. Bitte anmelden bzw. den Schlüsselbund entsperren und Helferlein neu starten.' : 'Bitte am Benutzerkonto anmelden, das die Daten angelegt hat, und Helferlein neu starten.',
      });
    }
    try {
      const text = safeStorage.decryptString(Buffer.from(record.wrappedKey, 'base64'));
      raw = Buffer.from(text, 'base64');
    } catch {
      // The keystore refused (locked, access denied, prompt dismissed, not the account that created the data). That
      // says nothing about the data or the key file, so the advice is to unlock and retry, never to give up the key.
      throw new StorageStartError('Der Schlüsselbund hat den Datenbankschlüssel nicht freigegeben. Die Daten sind unverändert.', {
        code: 'HELFERLEIN_SQLITE_KEY_UNWRAP_FAILED', paths,
        hint: unwrapHint(platform),
      });
    }
  }
  try {
    if (raw.length !== 32 || deriveKeys(raw).keyId !== record.keyId) throw new Error('mismatch');
    return freshKey(raw);
  } catch {
    throw new StorageStartError('Der entschlüsselte Datenbankschlüssel passt nicht zur Schlüsseldatei.', { code: 'HELFERLEIN_SQLITE_KEY_MISMATCH', paths });
  } finally { raw.fill(0); }
}

/** Writes the key file exclusively (never replaces one) and durably before any data is encrypted with it. */
function createKeyFile(file, source, { safeStorage, fs = nodeFs, platform = process.platform, now = () => new Date() } = {}) {
  const raw = crypto.randomBytes(32);
  try {
    const record = {
      format: KEY_FORMAT,
      version: 1,
      keySource: source.kind,
      wrapping: source.kind === 'test-file' ? 'aes-256-gcm-test-file' : 'electron-safe-storage',
      ...(source.kind === 'safe-storage' ? { backend: source.backend } : {}),
      wrappedKey: source.kind === 'test-file' ? wrapWithTestKey(source.kek, raw) : safeStorage.encryptString(raw.toString('base64')).toString('base64'),
      keyId: deriveKeys(raw).keyId,
      createdAt: now().toISOString(),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
    try {
      const descriptor = fs.openSync(temporary, 'wx', 0o600);
      try { fs.writeFileSync(descriptor, `${JSON.stringify(record, null, 2)}\n`); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
      try { fs.linkSync(temporary, file); }
      catch (error) {
        if (!LINK_UNSUPPORTED.has(error.code)) throw error;
        fs.copyFileSync(temporary, file, nodeFs.constants.COPYFILE_EXCL);
        syncFile(file, { fs });
      }
      if (platform !== 'win32') fs.chmodSync(file, 0o600);
      syncDirectory(path.dirname(file), { fs, platform });
    } finally { try { fs.unlinkSync(temporary); } catch {} }
    // Read back what a later start will read.
    const stored = parseKeyFile(fs.readFileSync(file, 'utf8'));
    if (stored.keyId !== record.keyId || stored.wrappedKey !== record.wrappedKey) throw new Error('Die Schlüsseldatei wurde nicht vollständig gespeichert.');
    return { dataKey: freshKey(raw), record };
  } finally { raw.fill(0); }
}

/**
 * Chooses the storage engine before anything is opened:
 * - a database exists: SQLite, strictly (no key, wrong key or unavailable keyring → StorageStartError, never legacy);
 * - no database, but a key file that opens: SQLite (migration or a new database);
 * - no database and no safe place for a key: the unchanged legacy engine, with the reason.
 */
function prepareStorage({ directory, platform = process.platform, env = process.env, safeStorage, fs = nodeFs, now } = {}) {
  const paths = storagePaths(directory);
  let databaseExists = true;
  try { fs.lstatSync(paths.database); } catch (error) { if (error.code !== 'ENOENT') throw error; databaseExists = false; }
  if (databaseExists) {
    const record = readKeyFile(paths.keyFile, { fs, paths });
    if (!record) throw new StorageStartError('Zur Datenbank fehlt die Schlüsseldatei. Ohne sie lassen sich die Daten nicht entschlüsseln.', { code: 'HELFERLEIN_SQLITE_KEY_MISSING', paths });
    const dataKey = unwrapDataKey(record, { platform, env, safeStorage, fs, paths });
    return { engine: 'sqlite', dataKey, keySource: record.keySource, keyId: record.keyId, created: false, databaseExists, paths };
  }
  let record;
  try { record = readKeyFile(paths.keyFile, { fs, paths }); }
  catch (error) { return { engine: 'legacy-json', reason: 'key-file-unreadable', detail: error.message, paths }; }
  if (record) {
    // No database yet (an earlier migration did not finish): nothing is encrypted with this key that the legacy
    // file does not also hold, so a key that cannot be opened right now means: keep working as before.
    try { return { engine: 'sqlite', dataKey: unwrapDataKey(record, { platform, env, safeStorage, fs, paths }), keySource: record.keySource, keyId: record.keyId, created: false, databaseExists, paths }; }
    catch (error) {
      if (error.code === 'HELFERLEIN_SQLITE_TEST_KEY_INVALID') throw error;
      return { engine: 'legacy-json', reason: 'key-unavailable', detail: error.message, paths };
    }
  }
  const source = secureKeyStore({ platform, env, safeStorage, fs, paths });
  if (source.kind === 'none') return { engine: 'legacy-json', reason: source.reason, paths };
  try {
    const created = createKeyFile(paths.keyFile, source, { safeStorage, fs, platform, now });
    return { engine: 'sqlite', dataKey: created.dataKey, keySource: created.record.keySource, keyId: created.record.keyId, created: true, databaseExists, paths };
  } finally { if (source.kek) source.kek.fill(0); }
}

module.exports = {
  DB_FILE,
  KEY_FILE,
  StorageStartError,
  TEST_KEY_ENV,
  createKeyFile,
  prepareStorage,
  readKeyFile,
  secureKeyStore,
  storagePaths,
  unwrapDataKey,
};
