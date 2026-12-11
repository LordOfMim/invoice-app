'use strict';
// Engine choice and data key handling in the main process, with a simulated safeStorage (no real keyring).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const K = require('../../electron/sqlite-keys.cjs');
const C = require('../../electron/sqlite-crypto.cjs');

function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-sqlite-keys-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
// Simulated OS keystore: encryption bound to a per-"account" secret, like Keychain/DPAPI/libsecret.
function fakeSafeStorage({ available = true, backend = 'gnome_libsecret', account = 'konto-a' } = {}) {
  const secret = crypto.createHash('sha256').update(account).digest();
  return {
    calls: 0,
    isEncryptionAvailable() { this.calls++; return available; },
    getSelectedStorageBackend() { this.calls++; return backend; },
    encryptString(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptString(bytes) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
function testKey(directory, byte = 9) {
  const file = path.join(directory, 'test.key');
  fs.writeFileSync(file, Buffer.alloc(32, byte), { mode: 0o600 });
  return file;
}

test('without a safe keystore nothing is created and the legacy engine stays', t => {
  for (const [platform, safeStorage, reason] of [
    ['linux', fakeSafeStorage({ backend: 'basic_text' }), 'linux-basic_text'],
    ['linux', fakeSafeStorage({ backend: 'unknown' }), 'linux-unknown'],
    ['darwin', fakeSafeStorage({ available: false }), 'safe-storage-unavailable'],
    ['win32', undefined, 'safe-storage-missing'],
  ]) {
    const directory = temp(t);
    const result = K.prepareStorage({ directory, platform, env: {}, safeStorage });
    assert.equal(result.engine, 'legacy-json');
    assert.equal(result.reason, reason);
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});

test('a new key is wrapped by the keystore, stored privately and never in plain text', t => {
  const directory = temp(t);
  const safeStorage = fakeSafeStorage();
  const result = K.prepareStorage({ directory, platform: 'linux', env: {}, safeStorage });
  assert.equal(result.engine, 'sqlite');
  assert.equal(result.created, true);
  assert.equal(result.keySource, 'safe-storage');
  assert.equal(result.dataKey.byteLength, 32);
  const file = path.join(directory, K.KEY_FILE);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const text = fs.readFileSync(file, 'utf8');
  const record = JSON.parse(text);
  assert.equal(record.keySource, 'safe-storage');
  assert.equal(record.backend, 'gnome_libsecret');
  assert.equal(record.keyId, C.deriveKeys(result.dataKey).keyId);
  const raw = Buffer.from(result.dataKey);
  for (const encoding of ['hex', 'base64']) assert.equal(text.includes(raw.toString(encoding)), false);
  assert.deepEqual(fs.readdirSync(directory), [K.KEY_FILE]);
  // The next start unwraps the same key.
  const again = K.prepareStorage({ directory, platform: 'linux', env: {}, safeStorage });
  assert.equal(again.created, false);
  assert.deepEqual(Buffer.from(again.dataKey), raw);
});

test('an existing database never falls back: missing, unreadable or foreign key and locked keystore stop the start', t => {
  const directory = temp(t);
  const safeStorage = fakeSafeStorage();
  K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage });
  fs.writeFileSync(path.join(directory, K.DB_FILE), 'placeholder');
  const code = (fn, expected) => assert.throws(fn, error => { assert.equal(error.code, expected, error.message); assert.ok(error.paths?.database); return true; });
  code(() => K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage: fakeSafeStorage({ available: false }) }), 'HELFERLEIN_SQLITE_KEYSTORE_UNAVAILABLE');
  code(() => K.prepareStorage({ directory, platform: 'linux', env: {}, safeStorage: fakeSafeStorage({ backend: 'basic_text' }) }), 'HELFERLEIN_SQLITE_KEYSTORE_UNAVAILABLE');
  // A keystore that refuses to decrypt (locked, access denied, other account) is not a wrong key: own code.
  code(() => K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage: fakeSafeStorage({ account: 'anderes-konto' }) }), 'HELFERLEIN_SQLITE_KEY_UNWRAP_FAILED');
  const keyFile = path.join(directory, K.KEY_FILE);
  const original = fs.readFileSync(keyFile);
  fs.writeFileSync(keyFile, '{"format":"etwas anderes"}');
  code(() => K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage }), 'HELFERLEIN_SQLITE_KEY_UNREADABLE');
  fs.rmSync(keyFile);
  code(() => K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage }), 'HELFERLEIN_SQLITE_KEY_MISSING');
  assert.equal(fs.existsSync(keyFile), false, 'a missing key is never replaced by a new one while a database exists');
  fs.writeFileSync(keyFile, original);
  assert.equal(K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage }).engine, 'sqlite');
});

test('the insecure test key works on Linux only, is labelled, and is required afterwards', t => {
  const directory = temp(t);
  const env = { [K.TEST_KEY_ENV]: testKey(directory) };
  const safeStorage = fakeSafeStorage();
  const created = K.prepareStorage({ directory: path.join(directory, 'profile'), platform: 'linux', env, safeStorage: undefined });
  assert.equal(created.engine, 'sqlite');
  assert.equal(created.keySource, 'test-file');
  const profile = path.join(directory, 'profile');
  fs.writeFileSync(path.join(profile, K.DB_FILE), 'placeholder');
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, K.KEY_FILE), 'utf8')).keySource, 'test-file');
  // Same key again.
  assert.deepEqual(Buffer.from(K.prepareStorage({ directory: profile, platform: 'linux', env, safeStorage }).dataKey), Buffer.from(created.dataKey));
  assert.equal(safeStorage.calls, 0, 'safeStorage is not consulted while a test key is configured');
  // Without the variable, or with another key, or on another platform: visible stop.
  assert.throws(() => K.prepareStorage({ directory: profile, platform: 'linux', env: {}, safeStorage }), error => error.code === 'HELFERLEIN_SQLITE_TEST_KEY_REQUIRED');
  assert.throws(() => K.prepareStorage({ directory: profile, platform: 'darwin', env, safeStorage }), error => error.code === 'HELFERLEIN_SQLITE_TEST_KEY_REQUIRED');
  assert.throws(() => K.prepareStorage({ directory: profile, platform: 'linux', env: { [K.TEST_KEY_ENV]: testKey(directory, 1) }, safeStorage }), error => error.code === 'HELFERLEIN_SQLITE_KEY_MISMATCH');
  fs.writeFileSync(env[K.TEST_KEY_ENV], 'zu kurz');
  assert.throws(() => K.prepareStorage({ directory: profile, platform: 'linux', env, safeStorage }), error => error.code === 'HELFERLEIN_SQLITE_TEST_KEY_INVALID');
  // On macOS/Windows the variable is ignored for new profiles: the real keystore is used.
  const mac = path.join(directory, 'mac');
  fs.mkdirSync(mac);
  assert.equal(K.prepareStorage({ directory: mac, platform: 'darwin', env: { [K.TEST_KEY_ENV]: testKey(directory, 2) }, safeStorage }).keySource, 'safe-storage');
});

test('before the database exists, a key that cannot be opened keeps the legacy engine', t => {
  const directory = temp(t);
  K.prepareStorage({ directory, platform: 'linux', env: {}, safeStorage: fakeSafeStorage() });
  const result = K.prepareStorage({ directory, platform: 'linux', env: {}, safeStorage: fakeSafeStorage({ backend: 'basic_text' }) });
  assert.equal(result.engine, 'legacy-json');
  assert.equal(result.reason, 'key-unavailable');
  assert.deepEqual(fs.readdirSync(directory), [K.KEY_FILE]);
});

test('a locked or denied keychain gets its own message (unlock, restart) and never the procedure without the old key', t => {
  const directory = temp(t);
  const safeStorage = fakeSafeStorage();
  K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage });
  fs.writeFileSync(path.join(directory, K.DB_FILE), 'placeholder');
  const keyFile = path.join(directory, K.KEY_FILE);
  const original = fs.readFileSync(keyFile);
  for (const platform of ['darwin', 'win32', 'linux']) {
    const locked = { ...fakeSafeStorage(), decryptString() { throw new Error('User interaction is not allowed.'); } };
    assert.throws(() => K.prepareStorage({ directory, platform, env: {}, safeStorage: locked }), error => {
      assert.equal(error.code, 'HELFERLEIN_SQLITE_KEY_UNWRAP_FAILED', error.message);
      const text = `${error.message} ${error.hint}`;
      assert.match(text, /entsperr/i);
      assert.match(text, /neu start/i);
      assert.doesNotMatch(text, /ohne (den )?alten Schlüssel|exportierten Sicherung|ZIP|JSON|zurückgesetzt/i, 'no advice to give up the data while the keychain only refuses');
      assert.ok(error.paths?.database);
      return true;
    });
  }
  assert.deepEqual(fs.readFileSync(keyFile), original, 'the key file stays untouched');
  // The keystore decrypts, but the result is another data key: that is a real mismatch.
  const other = path.join(directory, 'other');
  fs.mkdirSync(other);
  K.prepareStorage({ directory: other, platform: 'darwin', env: {}, safeStorage });
  const swapped = { ...JSON.parse(original), wrappedKey: JSON.parse(fs.readFileSync(path.join(other, K.KEY_FILE), 'utf8')).wrappedKey };
  fs.writeFileSync(keyFile, JSON.stringify(swapped));
  assert.throws(() => K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage }), error => error.code === 'HELFERLEIN_SQLITE_KEY_MISMATCH');
  fs.writeFileSync(keyFile, original);
  assert.equal(K.prepareStorage({ directory, platform: 'darwin', env: {}, safeStorage }).engine, 'sqlite');
});
