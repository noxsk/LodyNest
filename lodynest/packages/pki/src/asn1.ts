/**
 * Minimal, strict RFC 5280 / X.690 ASN.1 DER encoder for X.509 v3 certificates.
 * Pure Node.js Buffer implementation — zero external CLI (`openssl`) dependency.
 */

export function encodeLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

export function derSequence(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

export function derSet(items: readonly Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

export function derBoolean(value: boolean): Buffer {
  return derTag(0x01, Buffer.from([value ? 0xff : 0x00]));
}

export function derInteger(value: number | bigint | Buffer): Buffer {
  let bytes: Buffer;
  if (Buffer.isBuffer(value)) {
    bytes = value;
  } else {
    const big = typeof value === 'bigint' ? value : BigInt(value);
    if (big < 0n) {
      throw new RangeError('derInteger only supports non-negative values');
    }
    let hex = big.toString(16);
    if (hex.length % 2 === 1) hex = '0' + hex;
    bytes = Buffer.from(hex, 'hex');
  }

  // Strip redundant leading 0x00 bytes while preserving at least one byte.
  let offset = 0;
  while (offset < bytes.length - 1 && bytes[offset] === 0x00) {
    offset++;
  }
  const trimmed = bytes.subarray(offset);
  // Prepend 0x00 if MSB is set so DER decodes as positive integer.
  const positive =
    trimmed.length > 0 && (trimmed[0]! & 0x80) !== 0
      ? Buffer.concat([Buffer.from([0x00]), trimmed])
      : trimmed;
  return derTag(0x02, positive);
}

export function derBitString(bytes: Buffer, unusedBits = 0): Buffer {
  if (unusedBits < 0 || unusedBits > 7) {
    throw new RangeError(`Invalid BIT STRING unusedBits: ${unusedBits}`);
  }
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

export function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes);
}

export function derOid(oid: string): Buffer {
  const parts = oid.split('.').map((part) => {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`Invalid OID component in "${oid}"`);
    }
    return n;
  });
  if (parts.length < 2) {
    throw new Error(`Invalid OID "${oid}"`);
  }
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i]!;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const base128: number[] = [];
    while (val > 0) {
      base128.unshift(val & 0x7f);
      val = Math.floor(val / 128);
    }
    for (let j = 0; j < base128.length; j++) {
      out.push(j < base128.length - 1 ? base128[j]! | 0x80 : base128[j]!);
    }
  }
  return derTag(0x06, Buffer.from(out));
}

export function derUtf8String(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, 'utf8'));
}

export function derContextExplicit(tagNumber: number, inner: Buffer): Buffer {
  return derTag(0xa0 | tagNumber, inner);
}

export function derContextImplicit(tagNumber: number, bytes: Buffer): Buffer {
  return derTag(0x80 | tagNumber, bytes);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * RFC 5280 §4.1.2.5: dates through 2049 MUST be encoded as UTCTime;
 * dates 2050 and later MUST be encoded as GeneralizedTime.
 */
export function derTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hour = pad2(date.getUTCHours());
  const minute = pad2(date.getUTCMinutes());
  const second = pad2(date.getUTCSeconds());

  if (year >= 1950 && year <= 2049) {
    const yy = pad2(year % 100);
    return derTag(0x17, Buffer.from(`${yy}${month}${day}${hour}${minute}${second}Z`, 'ascii'));
  }
  const yyyy = String(year).padStart(4, '0');
  return derTag(0x18, Buffer.from(`${yyyy}${month}${day}${hour}${minute}${second}Z`, 'ascii'));
}

export function derToPem(der: Buffer, label: string): string {
  const base64 = der.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += 64) {
    lines.push(base64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}
