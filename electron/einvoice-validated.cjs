'use strict';
const path = require('node:path');
const { exportEInvoice } = require('./einvoice.cjs');
const { validateXRechnung, sha256 } = require('./einvoice-kosit.cjs');
const { kositFindings } = require('./einvoice-messages.cjs');
async function generateValidatedEInvoice(payload) {
  const result = await exportEInvoice(payload);
  let kosit;
  if (payload.format === 'xrechnung') {
    try { kosit = await validateXRechnung(result.bytes, payload.runtimeDir || path.join(__dirname, 'einvoice-runtime')); }
    catch (error) {
      // Explain what KoSIT objected to at the fields; the rejection itself stands.
      if (error && typeof error === 'object' && error.validation) {
        error.errors = kositFindings(error.validation.messages, payload.document);
        // Also in the message, for callers that show only the message.
        error.message = [error.message, ...error.errors.map(finding => finding.message)].join('\n');
      }
      throw error;
    }
  }
  const hash = sha256(result.bytes);
  return { ...result, sha256: hash, validation: { ...result.validation, artifactSha256: hash, ...(kosit ? { kosit } : {}) } };
}
module.exports = { generateValidatedEInvoice };
