'use strict';
// Test harness only (never shipped), loaded through HARNESS_MAIN_HOOK before the app's electron/main.js:
// points the built-in mailbox at a local test mail server (GreenMail) so that „Per E-Mail senden“ can be run end to
// end in the real app.
//
//   HARNESS_MAIL_CA=<file.pem>  the certificate authority of the test server. It replaces the system authorities for
//                               the mailbox, so certificates are still verified (host name included); nothing is
//                               switched off.
//
// What differs from the app: the account may use any port, but only on localhost/127.0.0.1 (no other server can be
// reached), and the password is kept by a plain test codec because a test profile runs with --password-store=basic
// and has no key store. The profile is temporary and the password synthetic.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ca = process.env.HARNESS_MAIL_CA ? fs.readFileSync(process.env.HARNESS_MAIL_CA) : null;
const LOCAL = new Set(['localhost', '127.0.0.1']);
const testCodec = { available: () => true, encrypt: (text) => Buffer.from(`harness:${text}`), decrypt: (bytes) => Buffer.from(bytes).toString().slice(8) };

const previousLoad = Module._load;
const replaced = new WeakMap();
Module._load = function harnessMailLoad(request, ...rest) {
  const loaded = previousLoad.call(this, request, ...rest);
  if (path.basename(String(request)) !== 'mail-service.cjs' || !loaded?.MailService) return loaded;
  if (!replaced.has(loaded)) {
    class LocalTestMailService extends loaded.MailService {
      constructor(options) {
        super({ ...options, codec: testCodec, anyPort: true, tls: { ...(options?.tls ?? {}), ...(ca ? { ca } : {}) } });
      }
      async saveAccount(input) {
        for (const server of [input?.imap, input?.smtp]) {
          if (!LOCAL.has(String(server?.host ?? '').toLowerCase())) throw Object.assign(new Error('Test harness: only a local test mail server.'), { userMessage: 'Test harness: only a local test mail server.' });
        }
        return super.saveAccount(input);
      }
    }
    replaced.set(loaded, { ...loaded, MailService: LocalTestMailService });
  }
  return replaced.get(loaded);
};
