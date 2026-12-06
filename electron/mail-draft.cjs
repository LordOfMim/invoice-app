'use strict';
/*
 * „Im Mailprogramm öffnen“: a new, unsent message in the computer's mail program with every file the document needs
 * (ordinary PDF, validated ZUGFeRD-PDF or XRechnung-XML with a readable PDF, the invoice's own attachments). Nothing is
 * sent from here; the user checks and sends the message in the mail program.
 *
 * - macOS: Apple Mail gets a new outgoing message through AppleScript with each file attached. Should that fail (Mail
 *   not set up, scripting refused), the complete .eml below is written and shown in the Finder instead.
 * - Elsewhere: a complete draft file (.eml, `X-Unsent: 1`, MIME with base64 parts and RFC 2231 file names) is written,
 *   read back and checked part by part against the original bytes, then opened with the program the system names for
 *   .eml files (Outlook and Thunderbird open it as a draft). If none opens it, the file is shown in its folder.
 *
 * Every attachment is written to a private temporary folder (its subfolder „Anhänge“, so no file of the document can
 * take the draft's own name) and compared with its SHA-256 before anything is opened, so a file the user does not see
 * in the draft is never silently missing.
 *
 * File names: an ASCII name is one quoted `filename=`; any other name is only the RFC 2231 `filename*` (UTF-8,
 * percent-encoded, split into `filename*0*`, `filename*1*` … when long), the one form every current mail program
 * reads. Both forms side by side made some readers (e.g. Python's email package) pick the ASCII stand-in
 * („Aufma Heizkorper“). Content-Type keeps an RFC 2047 `name` for old programs, as Thunderbird writes it.
 */
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const header = value => String(value ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').trim();
const ascii = value => /^[\x20-\x7e]*$/.test(value);

/** RFC 2047 encoded-words for a header value that is not plain ASCII, folded below 76 characters per line. */
function encodedWords(value) {
  const text = header(value);
  if (ascii(text) && text.length <= 900) return text;
  const chunks = [];
  let chunk = '';
  for (const character of text) {
    if (Buffer.byteLength(chunk + character) > 45) { chunks.push(chunk); chunk = ''; }
    chunk += character;
  }
  chunks.push(chunk);
  return chunks.map(part => `=?UTF-8?B?${Buffer.from(part).toString('base64')}?=`).join('\r\n ');
}

/** A file name safe on every system, keeping its extension. */
function safeFilename(name, fallback = 'Anhang') {
  const cleaned = header(name).replace(/[\\/:*?"<>|]/g, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 160);
  return cleaned || fallback;
}

/**
 * The file name parameter of Content-Disposition, folded onto lines of its own: `filename="…"` for an ASCII name, else
 * only RFC 2231 `filename*=UTF-8''…`, split into numbered sections (never inside a %XX) on lines of at most 78.
 */
function filenameParameter(name) {
  if (ascii(name)) return `\r\n filename="${name.replace(/["\\]/g, '_')}"`;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  if (encoded.length <= 60) return `\r\n filename*=UTF-8''${encoded}`;
  // Lines stay within 78 characters: the first section also carries the charset prefix.
  const sections = encoded.match(/%[0-9A-F]{2}|[^%]/g).reduce((all, piece) => {
    if (all.length && all.at(-1).length + piece.length <= (all.length === 1 ? 50 : 60)) all[all.length - 1] += piece; else all.push(piece);
    return all;
  }, []);
  return sections.map((section, index) => `\r\n filename*${index}*=${index === 0 ? "UTF-8''" : ''}${section}`).join(';');
}

/** Header parameters of one header value (`a="x"; b*=UTF-8''y; c*0*=…`), RFC 2231 sections joined and decoded. */
function headerParameters(value) {
  const plain = {};
  const sections = {};
  for (const match of String(value ?? '').matchAll(/;\s*([A-Za-z0-9_.-]+)(\*(\d+))?(\*)?\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]*)/g)) {
    const [, key, , number, star, raw] = match;
    const text = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
    const name = key.toLowerCase();
    if (number === undefined && !star) { plain[name] = text; continue; }
    (sections[name] ??= []).push({ index: Number(number ?? 0), text, encoded: !!star });
  }
  const result = { ...plain };
  for (const [name, list] of Object.entries(sections)) {
    list.sort((a, b) => a.index - b.index);
    if (list.some((entry, index) => entry.index !== index)) continue;
    const first = list[0].encoded ? /^([^']*)'[^']*'(.*)$/.exec(list[0].text) : null;
    if (list[0].encoded && (!first || !/^utf-8$/i.test(first[1]))) continue;
    const joined = list.map((entry, index) => (index === 0 && first ? first[2] : entry.text)).join('');
    try { result[name] = list.some(entry => entry.encoded) ? decodeURIComponent(joined) : joined; } catch { /* not decodable: left out */ }
  }
  return result;
}

const base64Lines = bytes => Buffer.from(bytes).toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
const MIME_TYPE = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/;
const ADDRESS_LIST = /^[^\r\n<>]*$/;

/**
 * The complete draft as RFC 5322/2045 text. `attachments`: `{ filename, contentType, bytes }`. Every part is base64,
 * so no line of the body or of a file can end the MIME structure early.
 */
function buildDraftEml({ to = '', cc = '', subject = '', text = '', attachments = [], date = new Date(), boundary = `helferlein-${crypto.randomUUID()}` }) {
  for (const value of [to, cc]) if (!ADDRESS_LIST.test(String(value))) throw new Error('Die E-Mail-Adresse enthält ungültige Zeichen.');
  const lines = [
    'MIME-Version: 1.0',
    'X-Unsent: 1',
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `To: ${header(to)}`,
    ...(header(cc) ? [`Cc: ${header(cc)}`] : []),
    `Subject: ${encodedWords(subject)}`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    'This is a multi-part message in MIME format.',
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(String(text ?? '').replace(/\r?\n/g, '\r\n'), 'utf8')),
    '',
  ];
  for (const attachment of attachments) {
    const name = safeFilename(attachment.filename);
    const type = MIME_TYPE.test(String(attachment.contentType)) ? attachment.contentType : 'application/octet-stream';
    lines.push(
      `--${boundary}`,
      `Content-Type: ${type}; name="${ascii(name) ? name.replace(/["\\]/g, '_') : encodedWords(name).replace(/\r\n /g, ' ')}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment;${filenameParameter(name)}`,
      '',
      base64Lines(attachment.bytes),
      '',
    );
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

/**
 * Reads a draft written by `buildDraftEml` back into its parts (only this structure: one level of multipart/mixed
 * with base64 parts). Used to prove that the file on disk holds every attachment byte for byte.
 */
function readDraftEml(eml) {
  const text = Buffer.isBuffer(eml) ? eml.toString('utf8') : String(eml);
  const [head, ...rest] = text.split('\r\n\r\n');
  const boundary = /boundary="([^"]+)"/.exec(head)?.[1];
  if (!boundary) throw new Error('Kein MIME-Entwurf.');
  const headers = {};
  for (const line of head.replace(/\r\n /g, ' ').split('\r\n')) { const index = line.indexOf(':'); if (index > 0) headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim(); }
  const body = rest.join('\r\n\r\n');
  const sections = body.split(`--${boundary}`).slice(1);
  if (!sections.length || !sections.at(-1).startsWith('--')) throw new Error('Der Entwurf ist unvollständig.');
  const parts = sections.slice(0, -1).map(section => {
    const [partHead, ...partBody] = section.replace(/^\r\n/, '').split('\r\n\r\n');
    const partHeaders = {};
    for (const line of partHead.replace(/\r\n[ \t]/g, ' ').split('\r\n')) { const index = line.indexOf(':'); if (index > 0) partHeaders[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim(); }
    const bytes = Buffer.from(partBody.join('\r\n\r\n').replace(/\s+/g, ''), 'base64');
    return { headers: partHeaders, bytes, filename: headerParameters(partHeaders['content-disposition']).filename };
  });
  return { headers, text: parts[0]?.bytes.toString('utf8') ?? '', attachments: parts.slice(1) };
}

function escapeAppleScript(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

/** The AppleScript for a new, visible outgoing message in Apple Mail with every file attached. */
function appleMailScript({ to, cc, subject, text, paths }) {
  const recipients = list => String(list ?? '').split(/[,;]/).map(item => item.trim()).filter(Boolean);
  return [
    'tell application "Mail"',
    `set newMessage to make new outgoing message with properties {subject:"${escapeAppleScript(subject)}", content:"${escapeAppleScript(text)}\\n\\n", visible:true}`,
    'tell newMessage',
    ...recipients(to).map(address => `make new to recipient at end of to recipients with properties {address:"${escapeAppleScript(address)}"}`),
    ...recipients(cc).map(address => `make new cc recipient at end of cc recipients with properties {address:"${escapeAppleScript(address)}"}`),
    ...paths.map(file => `make new attachment with properties {file name:((POSIX file "${escapeAppleScript(file)}") as alias)} at after the last paragraph`),
    'end tell',
    'activate',
    'end tell',
  ].join('\n');
}

/**
 * Writes the files and opens the draft. `attachments`: `{ filename, contentType, bytes }` (already checked by the
 * caller: validated e-invoice, printed PDF, stored files). Returns what the user is told: how the draft was opened and
 * which files it carries.
 */
async function openExternalDraft(message, attachments, { platform = process.platform, tempRoot, runAppleScript, openPath, showItemInFolder }) {
  if (!Array.isArray(attachments)) throw new Error('Keine Anhänge.');
  const names = new Set();
  const files = attachments.map(item => {
    const bytes = Buffer.from(item.bytes ?? []);
    if (!bytes.length) throw new Error(`„${safeFilename(item.filename)}“ ist leer und wurde nicht angehängt. Es wurde kein Entwurf erstellt.`);
    // Two files of the same name would overwrite each other in the folder: the second gets a number.
    let filename = safeFilename(item.filename);
    for (let index = 2; names.has(filename.toLowerCase()); index++) filename = safeFilename(item.filename).replace(/(\.[^.]*)?$/, ` (${index})$1`);
    names.add(filename.toLowerCase());
    return { filename, contentType: item.contentType, bytes, sha256: sha256(bytes) };
  });
  const directory = await fs.mkdtemp(path.join(tempRoot, 'helferlein-entwurf-'));
  await fs.chmod(directory, 0o700).catch(() => {});
  // The files go one level down: a document file named like the draft („Rechnung 2026-024.eml“) cannot collide with it.
  const fileFolder = path.join(directory, 'Anhänge');
  await fs.mkdir(fileFolder, { mode: 0o700 });
  const summary = files.map(file => ({ name: file.filename, size: file.bytes.length, sha256: file.sha256 }));
  try {
    const paths = [];
    for (const file of files) {
      const target = path.join(fileFolder, file.filename);
      await fs.writeFile(target, file.bytes, { flag: 'wx', mode: 0o600 });
      if (sha256(await fs.readFile(target)) !== file.sha256) throw new Error(`„${file.filename}“ konnte nicht vollständig gespeichert werden. Es wurde kein Entwurf geöffnet.`);
      paths.push(target);
    }
    const writeEml = async () => {
      const emlPath = path.join(directory, `${safeFilename(message.subject, 'Entwurf').slice(0, 80)}.eml`);
      const eml = buildDraftEml({ ...message, attachments: files });
      await fs.writeFile(emlPath, eml, { flag: 'wx', mode: 0o600 });
      // The file on disk is read back: every attachment must come out byte for byte.
      const back = readDraftEml(await fs.readFile(emlPath));
      if (back.attachments.length !== files.length || back.attachments.some((part, index) => sha256(part.bytes) !== files[index].sha256 || part.filename !== files[index].filename)) {
        throw new Error('Der E-Mail-Entwurf konnte nicht vollständig gespeichert werden. Es wurde kein Entwurf geöffnet.');
      }
      return emlPath;
    };
    if (platform === 'darwin' && typeof runAppleScript === 'function') {
      try {
        await runAppleScript(appleMailScript({ ...message, paths }));
        return { ok: true, prepared: true, method: 'apple-mail', attachments: summary };
      } catch {
        const emlPath = await writeEml();
        showItemInFolder?.(emlPath);
        return { ok: true, prepared: true, method: 'eml-shown', file: path.basename(emlPath), attachments: summary };
      }
    }
    const emlPath = await writeEml();
    const error = typeof openPath === 'function' ? await openPath(emlPath) : 'Kein Programm';
    if (error) {
      showItemInFolder?.(emlPath);
      return { ok: true, prepared: true, method: 'eml-shown', file: path.basename(emlPath), attachments: summary };
    }
    // The folder stays while the mail program reads the draft; the system clears its temporary folder.
    return { ok: true, prepared: true, method: 'eml-opened', file: path.basename(emlPath), attachments: summary };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { buildDraftEml, readDraftEml, openExternalDraft, appleMailScript, safeFilename, headerParameters };
