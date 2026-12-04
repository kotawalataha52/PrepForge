const pdfParse = require('pdf-parse');

/**
 * Verify that an uploaded file buffer begins with the %PDF magic bytes.
 */
function hasPdfMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return false;
  }
  return buffer.subarray(0, 4).toString('ascii') === '%PDF';
}

/**
 * Parse a PDF buffer using an isolated Uint8Array (byteOffset === 0) so
 * Node's pooled Buffer slab offsets never confuse pdf.js.
 */
async function parsePdfText(buffer) {
  const isolatedBytes = new Uint8Array(buffer);
  const data = await pdfParse(isolatedBytes);
  return (data.text || '').replace(/\s+/g, ' ').trim();
}

module.exports = { hasPdfMagicBytes, parsePdfText };
