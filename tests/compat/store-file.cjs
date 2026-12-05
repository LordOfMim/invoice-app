'use strict';
// Reads an electron-store (conf) file of Helferlein for test inspection: encryption key and algorithm as configured by
// electron/main.js (name "invoice-app-data", encryptionKey "invoice-app-secure-key-2024", aes-256-cbc, PBKDF2-SHA512).
// Both conf salt schemes are accepted (IV bytes, and the legacy IV-as-string salt).
const crypto = require('node:crypto');
const fs = require('node:fs');

const ENCRYPTION_KEY = 'invoice-app-secure-key-2024';

function decrypt(bytes, key = ENCRYPTION_KEY) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length > 17 && buffer[16] === 0x3a) {
    const iv = buffer.subarray(0, 16);
    const body = buffer.subarray(17);
    for (const salt of [iv, iv.toString()]) {
      try {
        const password = crypto.pbkdf2Sync(key, salt, 10000, 32, 'sha512');
        const decipher = crypto.createDecipheriv('aes-256-cbc', password, iv);
        const text = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
        return { encrypted: true, scheme: typeof salt === 'string' ? 'iv-string-salt' : 'iv-salt', value: JSON.parse(text) };
      } catch { /* try next scheme */ }
    }
  }
  try { return { encrypted: false, value: JSON.parse(buffer.toString('utf8')) }; } catch {}
  throw new Error('Unreadable electron-store file');
}

function readStoreFile(file, key) {
  return decrypt(fs.readFileSync(file), key);
}

module.exports = { ENCRYPTION_KEY, decrypt, readStoreFile };
