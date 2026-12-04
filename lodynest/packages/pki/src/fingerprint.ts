import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeBase32NoPad(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 0x1f]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f]!;
  }
  return out;
}

export function decodeBase32NoPad(encoded: string): Buffer {
  const normalized = encoded.trim().toUpperCase().replace(/=+$/, '');
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error('Invalid Base32 fingerprint string');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of normalized) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid Base32 character: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export interface CaFingerprint {
  /** 32-byte raw SHA-256 of the Root CA's DER SubjectPublicKeyInfo (SPKI). */
  bytes: Buffer;
  /** 64-char lowercase hex. */
  hex: string;
  /** Compact 52-char unpadded RFC 4648 Base32 for Bootstrap URIs. */
  base32: string;
  /** Human-verifiable 8 groups of 4 uppercase hex chars (e.g. `A1B2-C3D4-...`). */
  humanCode: string;
}

export function computeCertSpkiFingerprint(certPemOrDer: string | Buffer): CaFingerprint {
  const cert = new crypto.X509Certificate(certPemOrDer);
  const spkiDer = cert.publicKey.export({ type: 'spki', format: 'der' });
  const bytes = crypto.createHash('sha256').update(spkiDer).digest();
  return formatSpkiFingerprint(bytes);
}

export function formatSpkiFingerprint(bytes: Buffer): CaFingerprint {
  if (bytes.length !== 32) {
    throw new RangeError(`Expected 32-byte SHA-256 fingerprint, got ${bytes.length} bytes`);
  }
  const hex = bytes.toString('hex');
  const upperPrefix = hex.slice(0, 32).toUpperCase();
  const groups: string[] = [];
  for (let i = 0; i < upperPrefix.length; i += 4) {
    groups.push(upperPrefix.slice(i, i + 4));
  }
  return {
    bytes: Buffer.from(bytes),
    hex,
    base32: encodeBase32NoPad(bytes),
    humanCode: groups.join('-'),
  };
}

/**
 * Parses either a 52-char Base32 fingerprint or a 64-char hex fingerprint into 32 bytes.
 */
export function parseSpkiFingerprint(raw: string): CaFingerprint {
  const trimmed = raw.trim();
  const strippedHex = trimmed.replace(/^sha256:/i, '').replace(/[:-]/g, '');
  if (/^[0-9a-fA-F]{64}$/.test(strippedHex)) {
    return formatSpkiFingerprint(Buffer.from(strippedHex, 'hex'));
  }
  const bytes = decodeBase32NoPad(trimmed);
  if (bytes.length !== 32) {
    throw new Error(`Expected 32-byte decoded SPKI fingerprint, got ${bytes.length} bytes`);
  }
  return formatSpkiFingerprint(bytes);
}

/**
 * Constant-time comparison of two 32-byte SPKI SHA-256 digests.
 */
export function fingerprintsEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== 32 || b.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
