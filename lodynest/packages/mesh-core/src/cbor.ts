/**
 * Strict canonical CBOR codec (RFC 8949 deterministic encoding subset) for
 * LodyNest Mesh signed control log records, grants, invite offers, and
 * cryptographic envelopes.
 *
 * Supported types: unsigned/negative safe integers, byte strings (Uint8Array),
 * UTF-8 text strings, definite-length arrays, definite-length maps with string
 * keys sorted deterministically by encoded key bytes (length-first, then
 * lexicographic per RFC 8949 §4.2.1), booleans, and null.
 *
 * Rejects indefinite-length items, non-minimal integer encodings, duplicate or
 * unsorted map keys, trailing bytes, floats, tags, and payloads exceeding
 * safety limits.
 */

export type CborValue =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | readonly CborValue[]
  | { readonly [key: string]: CborValue | undefined };

export interface CborDecodeLimits {
  maxBytes?: number;
  maxDepth?: number;
  maxItems?: number;
}

const DEFAULT_MAX_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_ITEMS = 16_384;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CborError';
  }
}

function encodeUintHeader(majorType: number, value: number, out: number[]): void {
  if (!Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
    throw new CborError(`CBOR integer out of safe unsigned range: ${value}`);
  }
  const major = majorType << 5;
  if (value < 24) {
    out.push(major | value);
  } else if (value <= 0xff) {
    out.push(major | 24, value);
  } else if (value <= 0xffff) {
    out.push(major | 25, (value >>> 8) & 0xff, value & 0xff);
  } else if (value <= 0xffffffff) {
    out.push(
      major | 26,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff
    );
  } else {
    const big = BigInt(value);
    out.push(
      major | 27,
      Number((big >> 56n) & 0xffn),
      Number((big >> 48n) & 0xffn),
      Number((big >> 40n) & 0xffn),
      Number((big >> 32n) & 0xffn),
      Number((big >> 24n) & 0xffn),
      Number((big >> 16n) & 0xffn),
      Number((big >> 8n) & 0xffn),
      Number(big & 0xffn)
    );
  }
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function encodeValueInto(value: CborValue, out: number[], depth: number): void {
  if (depth > DEFAULT_MAX_DEPTH) {
    throw new CborError('CBOR encoding exceeded maximum nesting depth');
  }
  if (value === null) {
    out.push(0xf6);
    return;
  }
  if (typeof value === 'boolean') {
    out.push(value ? 0xf5 : 0xf4);
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new CborError(`CBOR canonical codec only allows safe integers, got ${value}`);
    }
    if (value >= 0) {
      encodeUintHeader(0, value, out);
    } else {
      encodeUintHeader(1, -1 - value, out);
    }
    return;
  }
  if (typeof value === 'string') {
    const bytes = utf8Encoder.encode(value);
    encodeUintHeader(3, bytes.length, out);
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i]!);
    return;
  }
  if (value instanceof Uint8Array) {
    encodeUintHeader(2, value.length, out);
    for (let i = 0; i < value.length; i++) out.push(value[i]!);
    return;
  }
  if (Array.isArray(value)) {
    encodeUintHeader(4, value.length, out);
    for (const item of value) {
      encodeValueInto(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    const entries: Array<{ key: string; encodedKey: Uint8Array; val: CborValue }> = [];
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) continue;
      const keyBytes: number[] = [];
      const rawKey = utf8Encoder.encode(key);
      encodeUintHeader(3, rawKey.length, keyBytes);
      for (let i = 0; i < rawKey.length; i++) keyBytes.push(rawKey[i]!);
      entries.push({ key, encodedKey: new Uint8Array(keyBytes), val });
    }
    // RFC 8949 §4.2.1 bytewise lexicographic sorting on encoded keys.
    entries.sort((a, b) => compareBytes(a.encodedKey, b.encodedKey));
    encodeUintHeader(5, entries.length, out);
    for (const entry of entries) {
      for (let i = 0; i < entry.encodedKey.length; i++) out.push(entry.encodedKey[i]!);
      encodeValueInto(entry.val, out, depth + 1);
    }
    return;
  }
  throw new CborError(`Unsupported CBOR value type: ${typeof value}`);
}

export function encodeCanonicalCbor(value: CborValue): Uint8Array {
  const out: number[] = [];
  encodeValueInto(value, out, 0);
  return new Uint8Array(out);
}

interface DecodeState {
  bytes: Uint8Array;
  offset: number;
  itemsRemaining: number;
  maxDepth: number;
}

function readByte(state: DecodeState): number {
  if (state.offset >= state.bytes.length) {
    throw new CborError('Unexpected end of CBOR input');
  }
  return state.bytes[state.offset++]!;
}

function readArgument(state: DecodeState, ai: number): number {
  if (ai < 24) {
    return ai;
  }
  if (ai === 24) {
    const v = readByte(state);
    if (v < 24) throw new CborError('Non-canonical 1-byte CBOR integer');
    return v;
  }
  if (ai === 25) {
    const b0 = readByte(state);
    const b1 = readByte(state);
    const v = (b0 << 8) | b1;
    if (v <= 0xff) throw new CborError('Non-canonical 2-byte CBOR integer');
    return v;
  }
  if (ai === 26) {
    const b0 = readByte(state);
    const b1 = readByte(state);
    const b2 = readByte(state);
    const b3 = readByte(state);
    const v = ((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3;
    if (v <= 0xffff) throw new CborError('Non-canonical 4-byte CBOR integer');
    return v;
  }
  if (ai === 27) {
    let big = 0n;
    for (let i = 0; i < 8; i++) {
      big = (big << 8n) | BigInt(readByte(state));
    }
    if (big <= 0xffffffffn) throw new CborError('Non-canonical 8-byte CBOR integer');
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CborError('CBOR integer exceeds JS safe integer range');
    }
    return Number(big);
  }
  throw new CborError(`Unsupported or indefinite CBOR additional info: ${ai}`);
}

function decodeValue(state: DecodeState, depth: number): CborValue {
  if (depth > state.maxDepth) {
    throw new CborError('CBOR input exceeded maximum nesting depth');
  }
  if (--state.itemsRemaining < 0) {
    throw new CborError('CBOR input exceeded maximum item count');
  }

  const head = readByte(state);
  const major = head >>> 5;
  const ai = head & 0x1f;

  if (major === 0) {
    return readArgument(state, ai);
  }
  if (major === 1) {
    const n = readArgument(state, ai);
    const result = -1 - n;
    if (!Number.isSafeInteger(result)) {
      throw new CborError('CBOR negative integer out of safe range');
    }
    return result;
  }
  if (major === 2) {
    const len = readArgument(state, ai);
    if (state.offset + len > state.bytes.length) {
      throw new CborError('Truncated CBOR byte string');
    }
    const slice = state.bytes.slice(state.offset, state.offset + len);
    state.offset += len;
    return slice;
  }
  if (major === 3) {
    const len = readArgument(state, ai);
    if (state.offset + len > state.bytes.length) {
      throw new CborError('Truncated CBOR text string');
    }
    const slice = state.bytes.subarray(state.offset, state.offset + len);
    state.offset += len;
    try {
      return utf8Decoder.decode(slice);
    } catch {
      throw new CborError('Invalid UTF-8 in CBOR text string');
    }
  }
  if (major === 4) {
    const len = readArgument(state, ai);
    if (len > state.itemsRemaining) {
      throw new CborError('CBOR array length exceeds remaining item budget');
    }
    const arr: CborValue[] = [];
    for (let i = 0; i < len; i++) {
      arr.push(decodeValue(state, depth + 1));
    }
    return arr;
  }
  if (major === 5) {
    const len = readArgument(state, ai);
    if (len * 2 > state.itemsRemaining) {
      throw new CborError('CBOR map length exceeds remaining item budget');
    }
    const obj: Record<string, CborValue> = Object.create(null) as Record<string, CborValue>;
    let prevKeyBytes: Uint8Array | null = null;
    for (let i = 0; i < len; i++) {
      const keyStart = state.offset;
      const key = decodeValue(state, depth + 1);
      if (typeof key !== 'string') {
        throw new CborError('CBOR map keys must be text strings');
      }
      const keyBytes = state.bytes.subarray(keyStart, state.offset);
      if (prevKeyBytes && compareBytes(prevKeyBytes, keyBytes) >= 0) {
        throw new CborError('CBOR map keys are not strictly sorted / contain duplicate key');
      }
      prevKeyBytes = keyBytes;
      obj[key] = decodeValue(state, depth + 1);
    }
    return obj;
  }
  if (major === 7) {
    if (ai === 20) return false;
    if (ai === 21) return true;
    if (ai === 22) return null;
    throw new CborError(`Unsupported CBOR simple value / float: ${ai}`);
  }
  throw new CborError(`Unsupported CBOR major type: ${major}`);
}

export function decodeCanonicalCbor(
  input: Uint8Array,
  limits: CborDecodeLimits = {}
): CborValue {
  const maxBytes = limits.maxBytes ?? DEFAULT_MAX_BYTES;
  if (input.byteLength === 0) {
    throw new CborError('Empty CBOR input');
  }
  if (input.byteLength > maxBytes) {
    throw new CborError(`CBOR payload exceeds limit (${input.byteLength} > ${maxBytes})`);
  }
  const state: DecodeState = {
    bytes: input,
    offset: 0,
    itemsRemaining: limits.maxItems ?? DEFAULT_MAX_ITEMS,
    maxDepth: limits.maxDepth ?? DEFAULT_MAX_DEPTH,
  };
  const value = decodeValue(state, 0);
  if (state.offset !== input.byteLength) {
    throw new CborError(`Trailing bytes after CBOR value (${input.byteLength - state.offset} extra)`);
  }
  return value;
}
