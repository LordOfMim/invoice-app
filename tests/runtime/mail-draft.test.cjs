'use strict';
// „Im Mailprogramm öffnen“ (electron/mail-draft.cjs): the draft carries every file byte for byte, is marked unsent,
// survives hostile text and file names, and is never opened when a file could not be written completely. The .eml is
// read back with mailparser (the parser of the built-in mailbox), independent of the module's own reader.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { simpleParser } = require('mailparser');
const { execFileSync } = require('node:child_process');
const { buildDraftEml, readDraftEml, openExternalDraft, appleMailScript, headerParameters } = require('../../electron/mail-draft.cjs');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(70_000), Buffer.from('\n%%EOF\n')]);
const xml = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice>Grüße – ß</rsm:CrossIndustryInvoice>\n', 'utf8');
const files = [
  { filename: 'Rechnung 2026-041.pdf', contentType: 'application/pdf', bytes: pdf },
  { filename: 'Rechnung-2026-041-xrechnung.xml', contentType: 'application/xml', bytes: xml },
  { filename: 'Aufmaß Küche (März).pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 kleines Aufmaß') },
];
const message = {
  to: 'rechnungseingang@bezirksamt.example',
  subject: 'Rechnung 2026-041 – Müller & Söhne',
  text: 'Sehr geehrte Damen und Herren,\n\nanbei die Rechnung.\n--helferlein-fake\n.\nMit freundlichen Grüßen',
};
const roots = [];
const tempRoot = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helferlein-draft-test-')); roots.push(root); return root; };
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

test('the .eml is an unsent draft whose every part decodes to the original bytes (mailparser)', async () => {
  const eml = buildDraftEml({ ...message, attachments: files });
  assert.match(eml, /^MIME-Version: 1\.0\r\nX-Unsent: 1\r\n/);
  assert.ok(eml.split('\r\n').every((line) => line.length <= 998), 'no line longer than RFC 5322 allows');
  assert.doesNotMatch(eml, /Content-Transfer-Encoding: (8bit|7bit|quoted-printable)/, 'every part is base64');
  const parsed = await simpleParser(eml);
  assert.equal(parsed.to.text, message.to);
  assert.equal(parsed.subject, message.subject);
  assert.equal(parsed.text.trim(), message.text.replace(/\n/g, '\n').trim(), 'boundary-looking lines in the text stay text');
  assert.equal(parsed.attachments.length, 3);
  parsed.attachments.forEach((attachment, index) => {
    assert.equal(attachment.filename, files[index].filename, 'Unicode file names survive');
    assert.equal(attachment.contentType, files[index].contentType);
    assert.equal(sha(attachment.content), sha(files[index].bytes), `${files[index].filename} byte for byte`);
  });
  const own = readDraftEml(eml);
  assert.equal(own.attachments.length, 3);
  assert.equal(own.attachments[2].filename, 'Aufmaß Küche (März).pdf');
});

test('header injection through address, subject or file name is impossible', async () => {
  assert.throws(() => buildDraftEml({ to: 'a@b.example\r\nBcc: x@evil.example', subject: '', text: '', attachments: [] }), /ungültige Zeichen/);
  const eml = buildDraftEml({ to: 'a@b.example', subject: 'Hallo\r\nBcc: x@evil.example', text: '', attachments: [{ filename: 'a"\r\nX: y.pdf', contentType: 'text/html\r\nX-Evil: 1', bytes: Buffer.from('x') }] });
  const parsed = await simpleParser(eml);
  assert.equal(parsed.headers.has('bcc'), false);
  assert.equal(parsed.headers.has('x-evil'), false);
  assert.match(eml, /\r\nContent-Type: application\/octet-stream; name=/, 'an invalid type is not passed through');
  assert.doesNotMatch(eml, /^X-Evil|^X: y/m);
  assert.equal(parsed.attachments.length, 1);
});

test('Linux/Windows: the draft is written, read back and opened; the files are in a private folder', async () => {
  const root = tempRoot();
  const opened = [];
  const result = await openExternalDraft(message, files, { platform: 'linux', tempRoot: root, openPath: async (file) => { opened.push(file); return ''; } });
  assert.equal(result.method, 'eml-opened');
  assert.deepEqual(result.attachments.map((item) => [item.name, item.size, item.sha256]), files.map((file) => [file.filename, file.bytes.length, sha(file.bytes)]));
  assert.equal(opened.length, 1);
  assert.match(path.basename(opened[0]), /\.eml$/);
  const parsed = await simpleParser(fs.readFileSync(opened[0]));
  assert.deepEqual(parsed.attachments.map((item) => sha(item.content)), files.map((file) => sha(file.bytes)));
  const directory = path.dirname(opened[0]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  // The checked copies of the files lie one level down, apart from the draft itself.
  assert.deepEqual(fs.readdirSync(directory).sort(), ['Anhänge', path.basename(opened[0])].sort());
  for (const file of files) assert.equal(sha(fs.readFileSync(path.join(directory, 'Anhänge', file.filename))), sha(file.bytes));
});

test('file names: ASCII as one quoted filename, others only as RFC 2231 filename* (folded when long), no second stand-in', async () => {
  const long = `${'Ä'.repeat(40)} Aufmaß und Nachtrag für das 2. Obergeschoss (Heizkörper, Bäder, Küche).pdf`;
  const named = [
    { filename: 'Aufmaß Heizkörper 2. OG.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 a') },
    { filename: 'Rechnung 2026-041.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 b') },
    { filename: long, contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 c') },
  ];
  const eml = buildDraftEml({ ...message, attachments: named });
  const dispositions = eml.split('\r\n--').filter((part) => /Content-Disposition/.test(part)).map((part) => /Content-Disposition:[^]*?(?=\r\n[^ \t])/.exec(part)[0]);
  assert.equal(dispositions.length, 3);
  assert.equal(dispositions[0], "Content-Disposition: attachment;\r\n filename*=UTF-8''Aufma%C3%9F%20Heizk%C3%B6rper%202.%20OG.pdf");
  assert.equal(dispositions[1], 'Content-Disposition: attachment;\r\n filename="Rechnung 2026-041.pdf"');
  assert.match(dispositions[2], /^Content-Disposition: attachment;\r\n filename\*0\*=UTF-8''%C3%84/);
  assert.match(dispositions[2], /;\r\n filename\*1\*=/);
  for (const disposition of dispositions) {
    assert.equal((disposition.match(/filename[*=]/g) ?? []).length, 1 + (disposition.match(/filename\*[1-9]\d*\*=/g) ?? []).length, 'one name, in one form');
    assert.ok(disposition.split('\r\n').every((line) => line.length <= 78), 'folded below 78 characters');
  }
  assert.deepEqual(readDraftEml(eml).attachments.map((part) => part.filename), named.map((file) => file.filename));
  assert.deepEqual((await simpleParser(eml)).attachments.map((part) => part.filename), named.map((file) => file.filename));
  assert.equal(headerParameters("attachment; filename*0*=UTF-8''A%C3%9F; filename*1*=c.pdf").filename, 'Aßc.pdf');
  assert.equal(headerParameters('attachment; filename="a \\"b\\".pdf"').filename, 'a "b".pdf');
});

test('an independent MIME reader (Python email, policy.default) finds the same names and bytes', (t) => {
  let python = '';
  try { python = execFileSync('python3', ['-I', '-c', 'import email.policy; print("ok")'], { encoding: 'utf8' }).trim(); } catch { /* not installed */ }
  if (python !== 'ok') { t.skip('python3 is not available'); return; }
  const named = [...files, { filename: 'Aufmaß Heizkörper 2. OG.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 a') }, { filename: `${'Ü'.repeat(30)} Nachtrag.pdf`, contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 b') }];
  const reader = [
    'import sys, json, hashlib, email, email.policy',
    'message = email.message_from_bytes(sys.stdin.buffer.read(), policy=email.policy.default)',
    'print(json.dumps([[part.get_filename(), part.get_content_type(), hashlib.sha256(part.get_payload(decode=True)).hexdigest()] for part in message.iter_attachments()]))',
  ].join('\n');
  const parsed = JSON.parse(execFileSync('python3', ['-I', '-c', reader], { input: buildDraftEml({ ...message, attachments: named }), encoding: 'utf8' }));
  assert.deepEqual(parsed, named.map((file) => [file.filename, file.contentType, sha(file.bytes)]));
});

test('a file of the document named like the draft („<Betreff>.eml“) is attached and does not collide with it', async () => {
  const root = tempRoot();
  const opened = [];
  const companion = { filename: `${message.subject}.eml`, contentType: 'message/rfc822', bytes: Buffer.from('From: a@b.example\r\nSubject: Begleitschreiben\r\n\r\nText\r\n') };
  const result = await openExternalDraft(message, [files[0], companion], { platform: 'linux', tempRoot: root, openPath: async (file) => { opened.push(file); return ''; } });
  assert.equal(result.method, 'eml-opened');
  assert.deepEqual(result.attachments.map((item) => item.name), [files[0].filename, companion.filename]);
  const draft = fs.readFileSync(opened[0]);
  assert.match(draft.toString('utf8'), /^MIME-Version: 1\.0\r\nX-Unsent: 1\r\n/, 'the opened file is the draft, not the document file');
  const parts = (await simpleParser(draft)).attachments;
  assert.deepEqual(parts.map((part) => sha(part.content)), [sha(files[0].bytes), sha(companion.bytes)]);
  assert.equal(sha(fs.readFileSync(path.join(path.dirname(opened[0]), 'Anhänge', companion.filename))), sha(companion.bytes));
});

test('no program for .eml: the file is shown in its folder and the user is told so (nothing lost, nothing sent)', async () => {
  const root = tempRoot();
  const shown = [];
  const result = await openExternalDraft(message, files, { platform: 'linux', tempRoot: root, openPath: async () => 'No application is registered', showItemInFolder: (file) => shown.push(file) });
  assert.equal(result.method, 'eml-shown');
  assert.equal(shown.length, 1);
  assert.equal(path.basename(shown[0]), result.file);
  assert.equal((await simpleParser(fs.readFileSync(shown[0]))).attachments.length, 3);
});

test('macOS: Apple Mail gets one outgoing message with every file; a refused script falls back to the shown .eml', async () => {
  const scripts = [];
  const result = await openExternalDraft({ ...message, cc: 'buchhaltung@bezirksamt.example' }, files, { platform: 'darwin', tempRoot: tempRoot(), runAppleScript: async (script) => { scripts.push(script); } });
  assert.equal(result.method, 'apple-mail');
  assert.equal(scripts.length, 1);
  assert.equal((scripts[0].match(/make new attachment/g) ?? []).length, 3);
  assert.match(scripts[0], /make new to recipient .*rechnungseingang@bezirksamt\.example/);
  assert.match(scripts[0], /make new cc recipient .*buchhaltung@bezirksamt\.example/);
  assert.match(scripts[0], /visible:true/);
  assert.doesNotMatch(scripts[0], /\bsend\b/, 'the script never sends');
  const shown = [];
  const fallback = await openExternalDraft(message, files, { platform: 'darwin', tempRoot: tempRoot(), runAppleScript: async () => { throw new Error('Mail is not set up'); }, showItemInFolder: (file) => shown.push(file) });
  assert.equal(fallback.method, 'eml-shown');
  assert.equal(shown.length, 1);
});

test('AppleScript text is escaped (quotes, backslashes, line breaks)', () => {
  const script = appleMailScript({ to: 'a@b.example', subject: 'Rechnung "2026" \\ Test', text: 'Zeile 1\nZeile 2 "x"', paths: ['/tmp/a "b".pdf'] });
  assert.match(script, /subject:"Rechnung \\"2026\\" \\\\ Test"/);
  assert.match(script, /content:"Zeile 1\\nZeile 2 \\"x\\"\\n\\n"/);
  assert.match(script, /POSIX file "\/tmp\/a \\"b\\".pdf"/);
});

test('an empty file stops the draft and leaves no folder behind; equal names are kept apart', async () => {
  const root = tempRoot();
  await assert.rejects(openExternalDraft(message, [...files, { filename: 'leer.pdf', contentType: 'application/pdf', bytes: Buffer.alloc(0) }], { platform: 'linux', tempRoot: root, openPath: async () => '' }), /leer/);
  assert.deepEqual(fs.readdirSync(root), []);
  const result = await openExternalDraft(message, [files[0], files[0]], { platform: 'linux', tempRoot: root, openPath: async () => '' });
  assert.deepEqual(result.attachments.map((item) => item.name), ['Rechnung 2026-041.pdf', 'Rechnung 2026-041 (2).pdf']);
});
