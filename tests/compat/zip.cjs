'use strict';
// Minimal ZIP reader for tests (no dependencies): lists entries and reads stored/deflated entries.
const fs = require('node:fs');
const zlib = require('node:zlib');

function entries(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : fs.readFileSync(bytes);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file (no end of central directory)');
  let count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    const locator = eocd - 20;
    if (buffer.readUInt32LE(locator) !== 0x07064b50) throw new Error('ZIP64 locator missing');
    const zip64 = Number(buffer.readBigUInt64LE(locator + 8));
    count = Number(buffer.readBigUInt64LE(zip64 + 32));
    offset = Number(buffer.readBigUInt64LE(zip64 + 48));
  }
  const list = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Broken central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    let compressedSize = buffer.readUInt32LE(offset + 20);
    let size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    let local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const extra = buffer.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
    for (let e = 0; e + 4 <= extra.length;) {
      const id = extra.readUInt16LE(e); const length = extra.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let p = e + 4;
        if (size === 0xffffffff) { size = Number(extra.readBigUInt64LE(p)); p += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(extra.readBigUInt64LE(p)); p += 8; }
        if (local === 0xffffffff) { local = Number(extra.readBigUInt64LE(p)); p += 8; }
      }
      e += 4 + length;
    }
    list.push({ name, method, crc, size, compressedSize, local });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const read = (entry) => {
    const header = entry.local;
    if (buffer.readUInt32LE(header) !== 0x04034b50) throw new Error(`Broken local header for ${entry.name}`);
    const start = header + 30 + buffer.readUInt16LE(header + 26) + buffer.readUInt16LE(header + 28);
    const data = buffer.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) return Buffer.from(data);
    if (entry.method === 8) return zlib.inflateRawSync(data);
    throw new Error(`Unsupported ZIP method ${entry.method} for ${entry.name}`);
  };
  return { list, read: (name) => { const entry = list.find((item) => item.name === name); if (!entry) throw new Error(`No ZIP entry ${name}`); return read(entry); } };
}

module.exports = { entries };
