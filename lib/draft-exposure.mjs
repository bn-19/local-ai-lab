import { createHash, randomBytes } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';

const VERSION = 2;
const WINDOW_CHARS = 24;
const FILTER_BYTES = 32 * 1024;
const PROBES = 6;
const MAX_ENCODED_CHARS = 48 * 1024;

// Fold each character independently so word boundaries in the surrounding
// prompt cannot change how an embedded question is folded.
const exposureText = value => Array.from(value, char => char.toLowerCase()).join('').trim().replace(/\s+/g, ' ');

function* positions(nonce, window) {
  const hash = createHash('sha256').update(nonce).update(window, 'utf16le').digest();
  for (let i = 0; i < PROBES; i++) yield hash.readUInt32LE(i * 4) % (FILTER_BYTES * 8);
}

// A salted Bloom filter bounds storage and avoids keeping prompt text or the
// order of its substrings. A collision can only reject a case conservatively.
export function recordDraftExposure(fields) {
  // The nonce is non-secret and travels with the receipt in workspace archives.
  const nonce = randomBytes(16);
  const bits = Buffer.alloc(FILTER_BYTES);
  for (const field of fields) {
    const text = exposureText(field);
    for (let start = 0; start + WINDOW_CHARS <= text.length; start++) {
      for (const bit of positions(nonce, text.slice(start, start + WINDOW_CHARS))) {
        bits[bit >> 3] |= 1 << (bit & 7);
      }
    }
  }
  return { version: VERSION, nonce: nonce.toString('hex'), filter: deflateSync(bits).toString('base64') };
}

export function readDraftExposure(receipt) {
  if (receipt?.version !== VERSION || typeof receipt.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(receipt.nonce) ||
      typeof receipt.filter !== 'string' || !receipt.filter.length || receipt.filter.length > MAX_ENCODED_CHARS) return null;
  const packed = Buffer.from(receipt.filter, 'base64');
  if (packed.toString('base64') !== receipt.filter) return null;
  let bits;
  try { bits = inflateSync(packed, { maxOutputLength: FILTER_BYTES }); }
  catch { return null; }
  if (bits.length !== FILTER_BYTES || !bits.some(byte => byte !== 0)) return null;
  return { nonce: Buffer.from(receipt.nonce, 'hex'), bits };
}

function mayContain(text, { nonce, bits }) {
  for (let start = 0; start + WINDOW_CHARS <= text.length; start++) {
    for (const bit of positions(nonce, text.slice(start, start + WINDOW_CHARS))) {
      if (!(bits[bit >> 3] & (1 << (bit & 7)))) return false;
    }
  }
  return true;
}

export function checkFinalDraftExposure(request, exposures) {
  if (!exposures.length) return;
  const text = exposureText(request);
  if (text.length < WINDOW_CHARS)
    throw Error(`After drafting, use at least ${WINDOW_CHARS} characters per final test request, or write separate final tests in a new chat.`);
  if (exposures.some(exposure => mayContain(text, exposure)))
    throw Error('Use separate final tests. This question may have been sent to the example drafter.');
}
