// Deterministic synthetic files for the fixture data set: small indexed PNGs and a one-page PDF.
// No compression library is used on purpose: zlib output may differ between Node versions, which would change the
// SHA-256 file ids. PNG data is written as "stored" deflate blocks, so the bytes depend only on this code.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

/** zlib stream with stored (uncompressed) deflate blocks: identical bytes on every platform. */
function storedZlib(raw) {
  const blocks = [Buffer.from([0x78, 0x01])];
  for (let offset = 0; offset < raw.length || offset === 0; offset += 65535) {
    const chunk = raw.subarray(offset, Math.min(raw.length, offset + 65535));
    const final = offset + 65535 >= raw.length ? 1 : 0;
    const header = Buffer.alloc(5);
    header[0] = final;
    header.writeUInt16LE(chunk.length, 1);
    header.writeUInt16LE(~chunk.length & 0xffff, 3);
    blocks.push(header, chunk);
    if (final) break;
  }
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(adler32(raw));
  blocks.push(tail);
  return Buffer.concat(blocks);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

const hex = (value) => [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));

/**
 * Indexed PNG. `palette` is a list of [#rrggbb, alpha]; `pixel(x, y)` returns a palette index.
 */
export function indexedPng(width, height, palette, pixel) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed colour
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const plte = Buffer.from(palette.flatMap(([color]) => hex(color)));
  const trns = Buffer.from(palette.map(([, alpha = 255]) => alpha));
  const raw = Buffer.alloc((width + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    for (let x = 0; x < width; x++) raw[o++] = pixel(x, y);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('tRNS', trns),
    chunk('IDAT', storedZlib(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

/** Company logo: a house with a water drop in a rounded square, and three bars standing in for the lettering. */
export function logoPng({ mono = false } = {}) {
  const palette = mono
    ? [['#000000', 0], ['#111827'], ['#ffffff'], ['#111827'], ['#4b5563'], ['#9ca3af']]
    : [['#000000', 0], ['#0f766e'], ['#ffffff'], ['#1e293b'], ['#64748b'], ['#94a3b8']];
  return indexedPng(240, 80, palette, (x, y) => {
    if (inRoundRect(x, y, 4, 4, 76, 76, 14)) {
      const drop = inCircle(x, y, 40, 55, 7) || inTriangle(x, y, [40, 42], [33.5, 52], [46.5, 52]);
      const house = inTriangle(x, y, [40, 14], [16, 38], [64, 38]) || (x >= 23 && x <= 57 && y >= 38 && y <= 66);
      if (house && !drop) return 2;
      return 1;
    }
    if (inRoundRect(x, y, 92, 20, 228, 34, 6)) return 3;
    if (inRoundRect(x, y, 92, 43, 196, 52, 4)) return 4;
    if (inRoundRect(x, y, 92, 58, 172, 64, 3)) return 5;
    return 0;
  });
}

/** Handwritten-looking signature stroke in blue ink on a transparent background. */
export function signaturePng() {
  const points = [];
  for (let t = 0; t <= 1; t += 1 / 420) {
    const x = 18 + t * 262;
    const loop = Math.sin(t * Math.PI * 9) * (14 - 8 * t) + Math.sin(t * Math.PI * 2.3) * 7;
    const y = 50 - loop - (t < 0.12 ? (0.12 - t) * 120 : 0);
    points.push([x, y]);
  }
  // A flourish underneath.
  for (let t = 0; t <= 1; t += 1 / 160) points.push([40 + t * 230, 74 - Math.sin(t * Math.PI) * 6]);
  const segments = [];
  for (let i = 1; i < points.length; i++) if (Math.abs(points[i][0] - points[i - 1][0]) < 20) segments.push([points[i - 1], points[i]]);
  return indexedPng(300, 90, [['#000000', 0], ['#1d4ed8'], ['#1d4ed8', 120]], (x, y) => {
    let best = Infinity;
    for (const [[ax, ay], [bx, by]] of segments) {
      if (Math.abs(ax - x) > 4 && Math.abs(bx - x) > 4) continue;
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
      if (d < best) best = d;
    }
    return best < 1.3 ? 1 : best < 2 ? 2 : 0;
  });
}

/** A synthetic "photo" of a radiator with a thermostat valve on a wall (for attachments). */
export function photoPng() {
  const palette = [];
  for (let i = 0; i < 32; i++) {
    const v = Math.round(214 - i * 2.2);
    palette.push([`#${[v + 10, v + 4, v - 12].map((n) => n.toString(16).padStart(2, '0')).join('')}`]);
  }
  palette.push(['#f8fafc'], ['#cbd5e1'], ['#e2e8f0'], ['#334155'], ['#f1f5f9'], ['#7c2d12']);
  const WHITE = 32, RIB = 33, LIGHT = 34, DARK = 35, VALVE = 36, FLOOR = 37;
  return indexedPng(160, 120, palette, (x, y) => {
    if (y >= 104) return FLOOR;
    if (inCircle(x, y, 128, 84, 7)) return inCircle(x, y, 128, 84, 3) ? DARK : VALVE;
    if (x >= 122 && x <= 134 && y >= 88 && y <= 96) return LIGHT;
    if (x >= 22 && x <= 118 && y >= 46 && y <= 96) return (x - 22) % 8 === 0 ? RIB : y === 46 || y === 96 ? LIGHT : WHITE;
    if (x >= 30 && x <= 34 && y >= 96 && y <= 104) return DARK;
    if (x >= 106 && x <= 110 && y >= 96 && y <= 104) return DARK;
    return Math.min(31, Math.floor((y / 104) * 24 + (x / 160) * 7));
  });
}

/** Minimal valid one-page PDF (Helvetica, ASCII text) with correct cross-reference offsets. */
export function measurementPdf() {
  const lines = [
    ['18', 56, 780, 'Aufmass Heizkoerper 2. OG'],
    ['10', 56, 760, 'Synthetische Testdatei - keine echten Daten (Helferlein Kompatibilitaetstest)'],
    ['11', 56, 720, 'Raum            Heizkoerper            Laenge   Ventil'],
    ['11', 56, 704, 'Behandlung 1    Typ 22 / 600 / 1000    1,00 m   Thermostat'],
    ['11', 56, 688, 'Behandlung 2    Typ 22 / 600 / 1000    1,00 m   Thermostat'],
    ['11', 56, 672, 'Empfang         Typ 33 / 500 / 1400    1,40 m   Thermostat'],
    ['11', 56, 656, 'Flur            Typ 11 / 600 / 800     0,80 m   Thermostat'],
    ['11', 56, 620, 'Aufgenommen: Muster Haustechnik GmbH, 22.09.2026'],
  ];
  const content = lines.map(([size, x, y, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
