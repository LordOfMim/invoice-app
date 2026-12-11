'use strict';
// Row encryption for the local SQLite database. One random 256-bit data key (DEK) is unwrapped by the main process
// and handed to the storage worker in memory; everything here derives from it. Pure Node crypto, no I/O.
//
// - Every row with content is sealed with AES-256-GCM. The associated data binds table, collection and row id, so a
//   ciphertext moved to another row, table or collection no longer opens.
// - Row ids for records are keyed tokens (HMAC), so record ids never appear in plain text.
// - A keyed state checksum covers every row's id, position and GCM tag. It is an XOR of per-row HMACs (updatable per
//   commit without reading everything) bound to the row count and the security-relevant metadata. A changed,
//   reordered, missing, added or rolled-back row changes it; only the key holder can produce a matching value.
const crypto = require('node:crypto');

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOB_VERSION = 1;
const HEADER_BYTES = 1 + NONCE_BYTES + TAG_BYTES;
const HKDF_SALT = Buffer.from('helferlein-sqlite-v1', 'utf8');

class StorageIntegrityError extends Error {
  constructor(message, code = 'HELFERLEIN_SQLITE_INTEGRITY') {
    super(message);
    this.name = 'StorageIntegrityError';
    this.code = code;
  }
}

function keyBytes(dataKey) {
  const bytes = Buffer.isBuffer(dataKey) ? dataKey : dataKey instanceof Uint8Array ? Buffer.from(dataKey.buffer, dataKey.byteOffset, dataKey.byteLength) : null;
  if (!bytes || bytes.length !== KEY_BYTES) throw new Error('Ungültiger Datenschlüssel.');
  return bytes;
}

/** Subkeys for rows, checksum and tokens, plus the public key id (an HMAC, never the key). */
function deriveKeys(dataKey) {
  const ikm = keyBytes(dataKey);
  const derive = info => Buffer.from(crypto.hkdfSync('sha256', ikm, HKDF_SALT, Buffer.from(info, 'utf8'), KEY_BYTES));
  const keys = { row: derive('rows'), state: derive('state'), token: derive('tokens'), id: derive('key-id') };
  keys.keyId = crypto.createHmac('sha256', keys.id).update('helferlein-data-key').digest('hex').slice(0, 32);
  return Object.freeze(keys);
}

function associatedData(parts) {
  return Buffer.from(JSON.stringify(['helferlein-sqlite', BLOB_VERSION, ...parts]), 'utf8');
}

/** version(1) | nonce(12) | tag(16) | ciphertext */
function seal(keys, parts, plaintext) {
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', keys.row, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(parts));
  const body = Buffer.concat([cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([BLOB_VERSION]), nonce, cipher.getAuthTag(), body]);
}

function asBuffer(blob) {
  if (Buffer.isBuffer(blob)) return blob;
  if (blob instanceof Uint8Array) return Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  throw new StorageIntegrityError('Ein Datensatz in der Datenbank hat ein unbekanntes Format.');
}

function tagOf(blob) {
  const bytes = asBuffer(blob);
  if (bytes.length < HEADER_BYTES || bytes[0] !== BLOB_VERSION) throw new StorageIntegrityError('Ein Datensatz in der Datenbank hat ein unbekanntes Format.');
  return bytes.subarray(1 + NONCE_BYTES, HEADER_BYTES).toString('hex');
}

function open(keys, parts, blob) {
  const bytes = asBuffer(blob);
  tagOf(bytes);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keys.row, bytes.subarray(1, 1 + NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(associatedData(parts));
    decipher.setAuthTag(bytes.subarray(1 + NONCE_BYTES, HEADER_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(HEADER_BYTES)), decipher.final()]);
  } catch {
    throw new StorageIntegrityError('Ein Datensatz in der Datenbank lässt sich nicht entschlüsseln oder wurde verändert.');
  }
}

/** Opaque, stable row id for a record id within a collection (or any other name that must stay private). */
function token(keys, ...parts) {
  return crypto.createHmac('sha256', keys.token).update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function descriptor(keys, parts) {
  return crypto.createHmac('sha256', keys.state).update(JSON.stringify(parts)).digest();
}

/** Multiset checksum: XOR of per-row HMACs plus the row count. */
class StateAccumulator {
  constructor(xor = Buffer.alloc(32), count = 0) { this.xor = Buffer.from(xor); this.count = count; }
  clone() { return new StateAccumulator(this.xor, this.count); }
  #mix(digest) { for (let i = 0; i < 32; i++) this.xor[i] ^= digest[i]; }
  add(digest) { this.#mix(digest); this.count++; }
  remove(digest) { this.#mix(digest); this.count--; }
  mac(keys, meta) {
    return crypto.createHmac('sha256', keys.state)
      .update(JSON.stringify(['helferlein-state', BLOB_VERSION, this.count, this.xor.toString('hex'), meta]))
      .digest('hex');
  }
}

function sameMac(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }

module.exports = {
  KEY_BYTES,
  StateAccumulator,
  StorageIntegrityError,
  deriveKeys,
  descriptor,
  open,
  sameMac,
  seal,
  sha256,
  tagOf,
  token,
};
