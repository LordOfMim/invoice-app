'use strict';

// PDF construction and validation run outside Electron's UI process.
const { generateValidatedEInvoice } = require('./einvoice-validated.cjs');
const { serializableFindings } = require('./einvoice-messages.cjs');
process.once('message', async (payload) => {
  try {
    const result = await generateValidatedEInvoice(payload);
    process.send({ ok: true, bytes: result.bytes, extension: result.extension, mimeType: result.mimeType, sha256: result.sha256, validation: result.validation }, () => process.exit(0));
  } catch (error) {
    // `errors`: German findings at their fields (code, field, message, rule, detail), only when a validator rejected.
    const errors = serializableFindings(error?.errors);
    process.send({ ok: false, error: error.message || 'E-Rechnungsexport fehlgeschlagen.', ...(errors.length ? { errors } : {}) }, () => process.exit(1));
  }
});
