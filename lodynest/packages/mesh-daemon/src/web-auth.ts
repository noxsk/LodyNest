import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import type http from 'node:http';
import {
  fromBase64Url,
  hashAccountPassword,
  sha256,
  sha256Hex,
  toBase64Url,
  verifyAccountPassword,
} from '../../mesh-core/src/index.ts';
import type {
  MeshSqliteStore,
  WebAuthConfigRow,
  WebAuthMode,
  WebPasskeyRow,
  WebSessionRow,
} from './storage.ts';

export const WEB_SESSION_COOKIE_NAME = '__Host-lodynest_web_sid';
export const WEB_CSRF_HEADER_NAME = 'x-lodynest-web';
export const WEB_SESSION_MAX_AGE_LIMIT_SEC = 30 * 24 * 60 * 60; // 30 days
export const WEB_DEFAULT_SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60; // 7 days
export const WEB_DEFAULT_SESSION_IDLE_SEC = 24 * 60 * 60; // 24 hours
export const WEB_CHALLENGE_TTL_MS = 60_000;
export const WEB_ENROLL_TOKEN_TTL_MS = 5 * 60 * 1000;
export const WEB_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
export const WEB_RATE_LIMIT_MAX_FAILURES = 8;

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const MAX_CHALLENGES = 1024;
const MAX_RATE_LIMIT_ENTRIES = 4096;
const OPTIONS_RATE_LIMIT_WINDOW_MS = 60_000;
const OPTIONS_RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_CBOR_DEPTH = 16;
const MAX_CBOR_ITEMS = 4096;

export interface MeshWebPublicStatus {
  enabled: boolean;
  authMode: WebAuthMode;
  hasPassword: boolean;
  hasPasskeys: boolean;
  passkeyCount: number;
  verifiedPasskeyCount: number;
  passkeyRpId: string | null;
  passkeyRpName: string;
  passkeySupportedOnHost: boolean;
  requestHost: string | null;
  requestHostIsIp: boolean;
  hasPendingEnrollToken: boolean;
}

export interface MeshWebPublicPasskey {
  credentialId: string;
  rpId: string;
  coseAlg: number;
  label: string;
  transports: string[];
  backedUp: boolean;
  verifiedAssertion: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface MeshWebPublicSession {
  sessionId: string;
  authMethod: 'password' | 'passkey';
  credentialId: string | null;
  userAgent: string;
  remoteIp: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  current?: boolean;
}

export interface MeshWebAdminSnapshot {
  enabled: boolean;
  authMode: WebAuthMode;
  hasPassword: boolean;
  passkeyRpId: string | null;
  passkeyRpName: string;
  sessionMaxAgeSeconds: number;
  sessionIdleTimeoutSeconds: number;
  customTlsCertPath: string | null;
  customTlsKeyPath: string | null;
  passkeys: MeshWebPublicPasskey[];
  activeSessions: MeshWebPublicSession[];
  hasPendingEnrollToken: boolean;
}

export class MeshWebAuthError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;
  constructor(code: string, message: string, status = 400, retryAfterSeconds?: number) {
    super(message);
    this.name = 'MeshWebAuthError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// --- Hostname / RP ID validation (strict W3C WebAuthn compliance) ---

export function extractHostnameFromHostHeader(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close === -1) return null;
    return trimmed.slice(1, close).toLowerCase();
  }
  const colon = trimmed.indexOf(':');
  return (colon === -1 ? trimmed : trimmed.slice(0, colon)).toLowerCase();
}

export function isIpLiteralHost(host: string): boolean {
  const cleaned = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return false;
  if (net.isIP(cleaned) !== 0) return true;
  // Also reject non-canonical / obfuscated IPv4 literals (e.g. `127.1`, `0177.0.0.1`, `2130706433`, `0x7f000001`)
  const parts = cleaned.split('.');
  if (
    parts.length >= 1 &&
    parts.length <= 4 &&
    parts.every((p) => /^(?:0x[0-9a-f]+|0[0-7]*|\d+)$/.test(p))
  ) {
    return true;
  }
  return false;
}

export function isValidWebAuthnRpId(rpId: string): boolean {
  const cleaned = rpId.trim().toLowerCase();
  if (!cleaned || cleaned.length > 253) return false;
  if (isIpLiteralHost(cleaned)) return false;
  if (cleaned.includes(':') || cleaned.includes('/') || cleaned.includes('*') || cleaned.includes(' ')) {
    return false;
  }
  if (cleaned === 'localhost') return true;
  if (cleaned.startsWith('.') || cleaned.endsWith('.') || cleaned.includes('..')) return false;
  const labels = cleaned.split('.');
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return false;
  }
  // Reject all-numeric / hex top-level label (RFC 1123 / WHATWG IPv4 parser trap)
  const lastLabel = labels[labels.length - 1]!;
  if (/^(?:0x[0-9a-f]+|\d+)$/.test(lastLabel)) return false;
  return true;
}

export function normalizePasskeyRpId(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.trim().toLowerCase();
  if (!isValidWebAuthnRpId(cleaned)) {
    throw new MeshWebAuthError(
      'invalid_rp_id',
      `WebAuthn RP ID "${raw}" must be a valid hostname/domain (IP literals are forbidden by browser WebAuthn specifications).`,
      400
    );
  }
  return cleaned;
}

export function matchesWebAuthnRpId(hostname: string, rpId: string): boolean {
  const h = hostname.trim().toLowerCase();
  const r = rpId.trim().toLowerCase();
  if (!h || !r || isIpLiteralHost(h)) return false;
  return h === r || h.endsWith(`.${r}`);
}

export function buildExpectedWebAuthnOrigins(input: {
  rpId: string;
  requestHost?: string | null;
  listeningPort: number;
}): Set<string> {
  const origins = new Set<string>();
  const addForHost = (host: string) => {
    const clean = host.trim().toLowerCase();
    if (!clean || isIpLiteralHost(clean)) return;
    origins.add(`https://${clean}`);
    origins.add(`https://${clean}:${input.listeningPort}`);
  };
  addForHost(input.rpId);
  if (input.requestHost) {
    const reqHostname = extractHostnameFromHostHeader(input.requestHost);
    if (reqHostname && matchesWebAuthnRpId(reqHostname, input.rpId)) {
      addForHost(reqHostname);
      if (input.requestHost.includes(':')) {
        origins.add(`https://${input.requestHost.trim().toLowerCase()}`);
      }
    }
  }
  return origins;
}

// --- Zero-dependency WebAuthn CBOR + COSE Public Key Verifier ---

type WebAuthnCborValue =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | WebAuthnCborValue[]
  | Map<string | number, WebAuthnCborValue>;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

interface CborCursor {
  bytes: Uint8Array;
  offset: number;
  itemsRemaining: number;
}

function cborReadByte(cur: CborCursor): number {
  if (cur.offset >= cur.bytes.length) {
    throw new MeshWebAuthError('invalid_cbor', 'Truncated WebAuthn CBOR payload', 400);
  }
  return cur.bytes[cur.offset++]!;
}

function cborReadUint(cur: CborCursor, ai: number): number {
  if (ai < 24) return ai;
  if (ai === 24) return cborReadByte(cur);
  if (ai === 25) return (cborReadByte(cur) << 8) | cborReadByte(cur);
  if (ai === 26) {
    return (
      ((cborReadByte(cur) << 24) >>> 0) +
      (cborReadByte(cur) << 16) +
      (cborReadByte(cur) << 8) +
      cborReadByte(cur)
    );
  }
  if (ai === 27) {
    let big = 0n;
    for (let i = 0; i < 8; i++) big = (big << 8n) | BigInt(cborReadByte(cur));
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new MeshWebAuthError('invalid_cbor', 'CBOR integer exceeds JS safe range', 400);
    }
    return Number(big);
  }
  throw new MeshWebAuthError('invalid_cbor', `Unsupported CBOR additional info ${ai}`, 400);
}

function cborDecodeValue(cur: CborCursor, depth: number): WebAuthnCborValue {
  if (depth > MAX_CBOR_DEPTH) {
    throw new MeshWebAuthError('invalid_cbor', 'CBOR nesting depth exceeded', 400);
  }
  if (--cur.itemsRemaining < 0) {
    throw new MeshWebAuthError('invalid_cbor', 'CBOR item budget exceeded', 400);
  }
  const head = cborReadByte(cur);
  const major = head >>> 5;
  const ai = head & 0x1f;
  if (major === 0) return cborReadUint(cur, ai);
  if (major === 1) return -1 - cborReadUint(cur, ai);
  if (major === 2) {
    const len = cborReadUint(cur, ai);
    if (cur.offset + len > cur.bytes.length) {
      throw new MeshWebAuthError('invalid_cbor', 'Truncated CBOR byte string', 400);
    }
    const out = cur.bytes.slice(cur.offset, cur.offset + len);
    cur.offset += len;
    return out;
  }
  if (major === 3) {
    const len = cborReadUint(cur, ai);
    if (cur.offset + len > cur.bytes.length) {
      throw new MeshWebAuthError('invalid_cbor', 'Truncated CBOR text string', 400);
    }
    const out = utf8Decoder.decode(cur.bytes.subarray(cur.offset, cur.offset + len));
    cur.offset += len;
    return out;
  }
  if (major === 4) {
    const len = cborReadUint(cur, ai);
    const arr: WebAuthnCborValue[] = [];
    for (let i = 0; i < len; i++) arr.push(cborDecodeValue(cur, depth + 1));
    return arr;
  }
  if (major === 5) {
    const len = cborReadUint(cur, ai);
    const map = new Map<string | number, WebAuthnCborValue>();
    for (let i = 0; i < len; i++) {
      const k = cborDecodeValue(cur, depth + 1);
      if (typeof k !== 'string' && typeof k !== 'number') {
        throw new MeshWebAuthError('invalid_cbor', 'Unsupported CBOR map key type', 400);
      }
      const v = cborDecodeValue(cur, depth + 1);
      map.set(k, v);
    }
    return map;
  }
  if (major === 6) {
    // CBOR semantic tag: skip tag number and decode tagged value
    cborReadUint(cur, ai);
    return cborDecodeValue(cur, depth + 1);
  }
  if (major === 7) {
    if (ai === 20) return false;
    if (ai === 21) return true;
    if (ai === 22 || ai === 23) return null;
    if (ai === 25) {
      if (cur.offset + 2 > cur.bytes.length) {
        throw new MeshWebAuthError('invalid_cbor', 'Truncated CBOR float16', 400);
      }
      cur.offset += 2;
      return 0;
    }
    if (ai === 26) {
      if (cur.offset + 4 > cur.bytes.length) {
        throw new MeshWebAuthError('invalid_cbor', 'Truncated CBOR float32', 400);
      }
      cur.offset += 4;
      return 0;
    }
    if (ai === 27) {
      if (cur.offset + 8 > cur.bytes.length) {
        throw new MeshWebAuthError('invalid_cbor', 'Truncated CBOR float64', 400);
      }
      cur.offset += 8;
      return 0;
    }
    throw new MeshWebAuthError('invalid_cbor', `Unsupported CBOR simple value ${ai}`, 400);
  }
  throw new MeshWebAuthError('invalid_cbor', `Unsupported CBOR major type ${major}`, 400);
}

export function decodeWebAuthnCbor(
  bytes: Uint8Array,
  startOffset = 0
): { value: WebAuthnCborValue; nextOffset: number } {
  const cur: CborCursor = {
    bytes,
    offset: startOffset,
    itemsRemaining: MAX_CBOR_ITEMS,
  };
  const value = cborDecodeValue(cur, 0);
  return { value, nextOffset: cur.offset };
}

export function encodeMinimalCoseMapForTesting(entries: Array<[number, number | Uint8Array]>): Uint8Array {
  const out: number[] = [];
  const pushUint = (major: number, val: number) => {
    const m = major << 5;
    if (val < 24) out.push(m | val);
    else if (val <= 0xff) out.push(m | 24, val);
    else if (val <= 0xffff) out.push(m | 25, (val >>> 8) & 0xff, val & 0xff);
    else throw new Error('Length too large');
  };
  const pushInt = (v: number) => {
    if (v >= 0) pushUint(0, v);
    else pushUint(1, -1 - v);
  };
  pushUint(5, entries.length);
  for (const [k, v] of entries) {
    pushInt(k);
    if (typeof v === 'number') {
      pushInt(v);
    } else {
      pushUint(2, v.length);
      for (let i = 0; i < v.length; i++) out.push(v[i]!);
    }
  }
  return new Uint8Array(out);
}

export interface ParsedCosePublicKey {
  alg: -7 | -8 | -257;
  keyObject: crypto.KeyObject;
}

export function parseCosePublicKey(coseBytes: Uint8Array): ParsedCosePublicKey {
  const { value } = decodeWebAuthnCbor(coseBytes);
  if (!(value instanceof Map)) {
    throw new MeshWebAuthError('invalid_cose_key', 'COSE public key must be a CBOR map', 400);
  }
  const kty = value.get(1);
  const alg = value.get(3);

  // ES256: ECDSA P-256 + SHA-256 (kty=2, alg=-7, crv=1, x=32B, y=32B)
  if (alg === -7 && kty === 2) {
    const crv = value.get(-1);
    const x = value.get(-2);
    const y = value.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      throw new MeshWebAuthError('invalid_cose_key', 'Malformed ES256 P-256 COSE public key', 400);
    }
    const keyObject = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(x),
        y: toBase64Url(y),
      },
      format: 'jwk',
    });
    return { alg: -7, keyObject };
  }

  // EdDSA: Ed25519 (kty=1, alg=-8, crv=6, x=32B)
  if (alg === -8 && kty === 1) {
    const crv = value.get(-1);
    const x = value.get(-2);
    if (crv !== 6 || !(x instanceof Uint8Array) || x.length !== 32) {
      throw new MeshWebAuthError('invalid_cose_key', 'Malformed Ed25519 COSE public key', 400);
    }
    const keyObject = crypto.createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: toBase64Url(x),
      },
      format: 'jwk',
    });
    return { alg: -8, keyObject };
  }

  // RS256: RSASSA-PKCS1-v1_5 + SHA-256 (kty=3, alg=-257, n=bytes, e=bytes)
  if (alg === -257 && kty === 3) {
    const n = value.get(-1);
    const e = value.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array) || n.length < 256 || e.length === 0) {
      throw new MeshWebAuthError('invalid_cose_key', 'Malformed RS256 COSE public key', 400);
    }
    const keyObject = crypto.createPublicKey({
      key: {
        kty: 'RSA',
        n: toBase64Url(n),
        e: toBase64Url(e),
      },
      format: 'jwk',
    });
    return { alg: -257, keyObject };
  }

  throw new MeshWebAuthError(
    'unsupported_cose_alg',
    `Unsupported WebAuthn COSE algorithm (kty=${String(kty)}, alg=${String(alg)})`,
    400
  );
}

export interface ParsedAuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  userPresent: boolean;
  userVerified: boolean;
  backupEligible: boolean;
  backupState: boolean;
  attestedCredentialDataIncluded: boolean;
  signCount: number;
  credentialId?: Uint8Array;
  credentialPublicKeyCose?: Uint8Array;
}

export function parseAuthenticatorData(authData: Uint8Array): ParsedAuthenticatorData {
  if (authData.length < 37) {
    throw new MeshWebAuthError('invalid_auth_data', 'AuthenticatorData shorter than 37 bytes', 400);
  }
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32]!;
  const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength);
  const signCount = view.getUint32(33, false);

  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const backupEligible = (flags & 0x08) !== 0;
  const backupState = (flags & 0x10) !== 0;
  const attestedCredentialDataIncluded = (flags & 0x40) !== 0;

  let credentialId: Uint8Array | undefined;
  let credentialPublicKeyCose: Uint8Array | undefined;

  if (attestedCredentialDataIncluded) {
    if (authData.length < 55) {
      throw new MeshWebAuthError('invalid_auth_data', 'Truncated attested credential data header', 400);
    }
    const credIdLen = view.getUint16(53, false);
    if (credIdLen === 0 || credIdLen > 1023 || 55 + credIdLen >= authData.length) {
      throw new MeshWebAuthError('invalid_auth_data', 'Invalid credential ID length', 400);
    }
    credentialId = authData.slice(55, 55 + credIdLen);
    const coseStart = 55 + credIdLen;
    const { nextOffset } = decodeWebAuthnCbor(authData, coseStart);
    credentialPublicKeyCose = authData.slice(coseStart, nextOffset);
  }

  return {
    rpIdHash,
    flags,
    userPresent,
    userVerified,
    backupEligible,
    backupState,
    attestedCredentialDataIncluded,
    signCount,
    credentialId,
    credentialPublicKeyCose,
  };
}

function timingSafeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function verifyWebAuthnRegistration(input: {
  clientDataJSONBase64Url: string;
  attestationObjectBase64Url: string;
  expectedChallenge: string;
  expectedOrigins: ReadonlySet<string>;
  expectedRpId: string;
}): {
  credentialId: string;
  publicKeyCoseBase64Url: string;
  coseAlg: -7 | -8 | -257;
  signCount: number;
  backedUp: boolean;
} {
  const clientDataBytes = fromBase64Url(input.clientDataJSONBase64Url);
  let clientData: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    clientData = JSON.parse(Buffer.from(clientDataBytes).toString('utf8')) as typeof clientData;
  } catch {
    throw new MeshWebAuthError('invalid_client_data', 'Malformed clientDataJSON', 400);
  }
  if (clientData.type !== 'webauthn.create') {
    throw new MeshWebAuthError('invalid_client_data_type', 'Expected webauthn.create', 400);
  }
  if (typeof clientData.challenge !== 'string' || clientData.challenge !== input.expectedChallenge) {
    throw new MeshWebAuthError('challenge_mismatch', 'WebAuthn registration challenge mismatch', 401);
  }
  if (typeof clientData.origin !== 'string' || !input.expectedOrigins.has(clientData.origin.toLowerCase())) {
    throw new MeshWebAuthError(
      'origin_mismatch',
      `WebAuthn origin "${String(clientData.origin)}" is not allowed for RP "${input.expectedRpId}"`,
      401
    );
  }
  if (clientData.crossOrigin === true) {
    throw new MeshWebAuthError('cross_origin_forbidden', 'Cross-origin WebAuthn registration is forbidden', 401);
  }

  const attestationBytes = fromBase64Url(input.attestationObjectBase64Url);
  const { value: attObj } = decodeWebAuthnCbor(attestationBytes);
  if (!(attObj instanceof Map)) {
    throw new MeshWebAuthError('invalid_attestation', 'attestationObject must be a CBOR map', 400);
  }
  const authDataRaw = attObj.get('authData');
  if (!(authDataRaw instanceof Uint8Array)) {
    throw new MeshWebAuthError('invalid_attestation', 'Missing authData in attestationObject', 400);
  }
  const parsed = parseAuthenticatorData(authDataRaw);
  const expectedRpIdHash = sha256(Buffer.from(input.expectedRpId, 'utf8'));
  if (!timingSafeBytesEqual(parsed.rpIdHash, expectedRpIdHash)) {
    throw new MeshWebAuthError('rp_id_hash_mismatch', 'WebAuthn rpIdHash mismatch', 401);
  }
  if (!parsed.userPresent || !parsed.userVerified) {
    throw new MeshWebAuthError('user_verification_required', 'Passkey registration requires user presence and user verification (UP+UV)', 401);
  }
  if (!parsed.attestedCredentialDataIncluded || !parsed.credentialId || !parsed.credentialPublicKeyCose) {
    throw new MeshWebAuthError('missing_credential_data', 'Missing attested credential data', 400);
  }

  const parsedKey = parseCosePublicKey(parsed.credentialPublicKeyCose);
  return {
    credentialId: toBase64Url(parsed.credentialId),
    publicKeyCoseBase64Url: toBase64Url(parsed.credentialPublicKeyCose),
    coseAlg: parsedKey.alg,
    signCount: parsed.signCount,
    backedUp: parsed.backupState,
  };
}

export function verifyWebAuthnAssertion(input: {
  clientDataJSONBase64Url: string;
  authenticatorDataBase64Url: string;
  signatureBase64Url: string;
  expectedChallenge: string;
  expectedOrigins: ReadonlySet<string>;
  expectedRpId: string;
  storedPublicKeyCoseBase64Url: string;
  storedSignCount: number;
}): {
  nextSignCount: number;
  backedUp: boolean;
} {
  const clientDataBytes = fromBase64Url(input.clientDataJSONBase64Url);
  let clientData: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    clientData = JSON.parse(Buffer.from(clientDataBytes).toString('utf8')) as typeof clientData;
  } catch {
    throw new MeshWebAuthError('invalid_client_data', 'Malformed clientDataJSON', 400);
  }
  if (clientData.type !== 'webauthn.get') {
    throw new MeshWebAuthError('invalid_client_data_type', 'Expected webauthn.get', 401);
  }
  if (typeof clientData.challenge !== 'string' || clientData.challenge !== input.expectedChallenge) {
    throw new MeshWebAuthError('challenge_mismatch', 'WebAuthn assertion challenge mismatch', 401);
  }
  if (typeof clientData.origin !== 'string' || !input.expectedOrigins.has(clientData.origin.toLowerCase())) {
    throw new MeshWebAuthError(
      'origin_mismatch',
      `WebAuthn origin "${String(clientData.origin)}" is not allowed for RP "${input.expectedRpId}"`,
      401
    );
  }
  if (clientData.crossOrigin === true) {
    throw new MeshWebAuthError('cross_origin_forbidden', 'Cross-origin WebAuthn assertion is forbidden', 401);
  }

  const authDataBytes = fromBase64Url(input.authenticatorDataBase64Url);
  const parsed = parseAuthenticatorData(authDataBytes);
  const expectedRpIdHash = sha256(Buffer.from(input.expectedRpId, 'utf8'));
  if (!timingSafeBytesEqual(parsed.rpIdHash, expectedRpIdHash)) {
    throw new MeshWebAuthError('rp_id_hash_mismatch', 'WebAuthn rpIdHash mismatch', 401);
  }
  if (!parsed.userPresent || !parsed.userVerified) {
    throw new MeshWebAuthError('user_verification_required', 'Passkey assertion requires user presence and verification (UP+UV)', 401);
  }

  const coseBytes = fromBase64Url(input.storedPublicKeyCoseBase64Url);
  const { alg, keyObject } = parseCosePublicKey(coseBytes);
  const clientDataHash = sha256(clientDataBytes);
  const signedBytes = Buffer.concat([Buffer.from(authDataBytes), Buffer.from(clientDataHash)]);
  const sigBytes = Buffer.from(fromBase64Url(input.signatureBase64Url));

  const digestAlg = alg === -8 ? null : 'sha256';
  const valid = crypto.verify(digestAlg, signedBytes, keyObject, sigBytes);
  if (!valid) {
    throw new MeshWebAuthError('invalid_assertion_signature', 'Passkey signature verification failed', 401);
  }

  // Per WebAuthn Level 3 §7.2: synced passkeys legitimately report signCount=0.
  // If either stored or incoming signCount > 0, incoming MUST be strictly greater than stored.
  if (
    (input.storedSignCount > 0 || parsed.signCount > 0) &&
    parsed.signCount <= input.storedSignCount
  ) {
    throw new MeshWebAuthError(
      'sign_count_rollback',
      'Passkey signature counter did not increase (possible cloned authenticator)',
      401
    );
  }

  return {
    nextSignCount: parsed.signCount,
    backedUp: parsed.backupState,
  };
}

// --- Cookie & Request Security Helpers ---

export function parseCookieHeader(rawCookie: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawCookie) return map;
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map.set(key, val);
  }
  return map;
}

export function buildSessionSetCookieHeader(token: string, maxAgeSeconds: number): string {
  return `${WEB_SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export function buildSessionClearCookieHeader(): string {
  return `${WEB_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function normalizeHttpsOrigin(rawOrigin: string): string | null {
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.protocol !== 'https:') return null;
    // URL.origin automatically strips explicit default `:443`
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function validateSameOriginRequest(
  req: http.IncomingMessage,
  options?: { requireCsrfHeader?: boolean }
): { ok: true } | { ok: false; reason: string } {
  const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  if (!rawHost || !rawHost.trim()) {
    return { ok: false, reason: 'missing_host_header' };
  }
  const expectedOrigin = normalizeHttpsOrigin(`https://${rawHost.trim()}`);
  const rawOrigin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
  const actualOrigin = rawOrigin ? normalizeHttpsOrigin(rawOrigin) : null;
  if (!expectedOrigin || !actualOrigin || actualOrigin !== expectedOrigin) {
    return { ok: false, reason: 'invalid_origin' };
  }
  if (options?.requireCsrfHeader) {
    const csrf = Array.isArray(req.headers[WEB_CSRF_HEADER_NAME])
      ? req.headers[WEB_CSRF_HEADER_NAME][0]
      : req.headers[WEB_CSRF_HEADER_NAME];
    if (csrf !== '1') {
      return { ok: false, reason: 'missing_csrf_header' };
    }
  }
  return { ok: true };
}

// --- Stateful Web Auth Service ---

interface PendingChallengeRecord {
  challenge: string;
  kind: 'login' | 'enroll' | 'verify_enrolled';
  rpId: string;
  requestHost: string | null;
  enrollTokenHash?: string;
  enrollPurpose?: 'initial_passkey' | 'add_passkey';
  activatePasskeyOnly?: boolean;
  pendingCredentialId?: string;
  label?: string;
  expiresAt: number;
}

interface RateLimitState {
  failures: number;
  windowStartMs: number;
  lockedUntilMs: number;
  lockCount: number;
}

export interface MeshWebAuthServiceOptions {
  store: MeshSqliteStore;
  getDeviceName: () => string;
  getListeningPort: () => number;
  getNowWallMs?: () => number;
  onSessionRevoked?: (sessionIds: readonly string[], reason: string) => void;
  onWebDisabled?: () => void;
  onConfigChanged?: (config: WebAuthConfigRow) => void;
}

export class MeshWebAuthService {
  private readonly store: MeshSqliteStore;
  private readonly getDeviceName: () => string;
  private readonly getListeningPort: () => number;
  private readonly now: () => number;
  private readonly onSessionRevoked?: (sessionIds: readonly string[], reason: string) => void;
  private readonly onWebDisabled?: () => void;
  private readonly onConfigChanged?: (config: WebAuthConfigRow) => void;
  private readonly challenges = new Map<string, PendingChallengeRecord>();
  private readonly rateLimits = new Map<string, RateLimitState>();
  private readonly optionRateLimits = new Map<string, { count: number; windowStartMs: number }>();
  // Pre-hashed dummy password for constant-time timing mitigation when password is absent
  private readonly dummyPasswordHash: string;

  constructor(options: MeshWebAuthServiceOptions) {
    this.store = options.store;
    this.getDeviceName = options.getDeviceName;
    this.getListeningPort = options.getListeningPort;
    this.now = options.getNowWallMs ?? (() => Date.now());
    this.onSessionRevoked = options.onSessionRevoked;
    this.onWebDisabled = options.onWebDisabled;
    this.onConfigChanged = options.onConfigChanged;
    this.dummyPasswordHash = hashAccountPassword('lodynest-dummy-timing-pad-000000');
  }

  getConfig(): WebAuthConfigRow {
    return this.store.getWebAuthConfig();
  }

  isWebEnabled(): boolean {
    return this.store.getWebAuthConfig().enabled === true;
  }

  private getEffectiveRpName(cfg: WebAuthConfigRow): string {
    return cfg.passkeyRpName?.trim() || `LodyNest Web (${this.getDeviceName()})`;
  }

  private validatePasswordPolicy(password: string): void {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      throw new MeshWebAuthError(
        'weak_password',
        `Web access password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
        400
      );
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      throw new MeshWebAuthError('password_too_long', 'Web access password is too long.', 400);
    }
  }

  private checkRateLimit(clientKey: string): void {
    const nowMs = this.now();
    const rec = this.rateLimits.get(clientKey);
    if (!rec) return;
    if (nowMs < rec.lockedUntilMs) {
      const retryAfter = Math.max(1, Math.ceil((rec.lockedUntilMs - nowMs) / 1000));
      throw new MeshWebAuthError(
        'too_many_attempts',
        `Too many authentication failures. Try again in ${retryAfter}s.`,
        429,
        retryAfter
      );
    }
    if (nowMs - rec.windowStartMs >= WEB_RATE_LIMIT_WINDOW_MS) {
      rec.failures = 0;
      rec.windowStartMs = nowMs;
    }
  }

  private checkOptionsRateLimit(remoteIp?: string): void {
    const key = remoteIp?.trim() || 'unknown';
    const nowMs = this.now();
    if (this.optionRateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [k, v] of this.optionRateLimits) {
        if (nowMs - v.windowStartMs >= OPTIONS_RATE_LIMIT_WINDOW_MS) {
          this.optionRateLimits.delete(k);
        }
      }
      if (this.optionRateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
        const oldest = this.optionRateLimits.keys().next().value;
        if (oldest) this.optionRateLimits.delete(oldest);
      }
    }
    let rec = this.optionRateLimits.get(key);
    if (!rec || nowMs - rec.windowStartMs >= OPTIONS_RATE_LIMIT_WINDOW_MS) {
      rec = { count: 0, windowStartMs: nowMs };
      this.optionRateLimits.set(key, rec);
    }
    rec.count += 1;
    if (rec.count > OPTIONS_RATE_LIMIT_MAX_REQUESTS) {
      const retryAfter = Math.max(1, Math.ceil((rec.windowStartMs + OPTIONS_RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
      throw new MeshWebAuthError(
        'too_many_requests',
        `Too many WebAuthn challenge requests. Try again in ${retryAfter}s.`,
        429,
        retryAfter
      );
    }
  }

  private recordAuthFailure(clientKey: string): void {
    const nowMs = this.now();
    if (!this.rateLimits.has(clientKey) && this.rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [k, v] of this.rateLimits) {
        if (nowMs >= v.lockedUntilMs && nowMs - v.windowStartMs >= WEB_RATE_LIMIT_WINDOW_MS) {
          this.rateLimits.delete(k);
        }
      }
      if (this.rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
        const oldest = this.rateLimits.keys().next().value;
        if (oldest) this.rateLimits.delete(oldest);
      }
    }
    let rec = this.rateLimits.get(clientKey);
    if (!rec) {
      rec = { failures: 0, windowStartMs: nowMs, lockedUntilMs: 0, lockCount: 0 };
      this.rateLimits.set(clientKey, rec);
    }
    if (nowMs - rec.windowStartMs >= WEB_RATE_LIMIT_WINDOW_MS) {
      rec.failures = 0;
      rec.windowStartMs = nowMs;
    }
    rec.failures += 1;
    if (rec.failures >= WEB_RATE_LIMIT_MAX_FAILURES) {
      rec.lockCount += 1;
      const backoffMultiplier = Math.min(8, 1 << Math.min(rec.lockCount - 1, 3));
      rec.lockedUntilMs = nowMs + WEB_RATE_LIMIT_WINDOW_MS * backoffMultiplier;
      rec.failures = 0;
      rec.windowStartMs = nowMs;
    }
  }

  private clearAuthFailure(clientKey: string): void {
    this.rateLimits.delete(clientKey);
  }

  private putChallenge(rec: PendingChallengeRecord): void {
    const nowMs = this.now();
    if (this.challenges.size >= MAX_CHALLENGES) {
      for (const [k, v] of this.challenges) {
        if (nowMs >= v.expiresAt) this.challenges.delete(k);
      }
      if (this.challenges.size >= MAX_CHALLENGES) {
        const oldest = this.challenges.keys().next().value;
        if (oldest) this.challenges.delete(oldest);
      }
    }
    this.challenges.set(rec.challenge, rec);
  }

  private takeChallenge(challenge: string, expectedKind: PendingChallengeRecord['kind']): PendingChallengeRecord {
    const rec = this.challenges.get(challenge);
    this.challenges.delete(challenge); // Always single-use, even on failure
    if (!rec || rec.kind !== expectedKind || this.now() >= rec.expiresAt) {
      throw new MeshWebAuthError('invalid_or_expired_challenge', 'WebAuthn challenge is missing or expired', 401);
    }
    return rec;
  }

  // --- Public Status & Admin Snapshot ---

  getPublicStatus(requestHost?: string | null): MeshWebPublicStatus {
    const cfg = this.store.getWebAuthConfig();
    const passkeys = this.store.listWebPasskeys();
    const verifiedCount = passkeys.filter((p) => p.verifiedAssertion).length;
    const reqHostname = extractHostnameFromHostHeader(requestHost ?? undefined);
    const reqIsIp = reqHostname ? isIpLiteralHost(reqHostname) : false;
    const effectiveRpId = cfg.passkeyRpId ?? (reqHostname && isValidWebAuthnRpId(reqHostname) ? reqHostname : null);
    const passkeySupportedOnHost = Boolean(
      reqHostname &&
        !reqIsIp &&
        effectiveRpId &&
        matchesWebAuthnRpId(reqHostname, effectiveRpId)
    );
    return {
      enabled: cfg.enabled,
      authMode: cfg.authMode,
      hasPassword: Boolean(cfg.passwordHash),
      hasPasskeys: passkeys.length > 0,
      passkeyCount: passkeys.length,
      verifiedPasskeyCount: verifiedCount,
      passkeyRpId: cfg.passkeyRpId,
      passkeyRpName: this.getEffectiveRpName(cfg),
      passkeySupportedOnHost,
      requestHost: reqHostname,
      requestHostIsIp: reqIsIp,
      hasPendingEnrollToken: this.store.hasActiveWebEnrollToken(this.now()),
    };
  }

  getAdminSnapshot(): MeshWebAdminSnapshot {
    const cfg = this.store.getWebAuthConfig();
    const passkeys = this.store.listWebPasskeys().map((p) => ({
      credentialId: p.credentialId,
      rpId: p.rpId,
      coseAlg: p.coseAlg,
      label: p.label,
      transports: p.transports,
      backedUp: p.backedUp,
      verifiedAssertion: p.verifiedAssertion,
      createdAt: p.createdAt,
      lastUsedAt: p.lastUsedAt,
    }));
    const activeSessions = this.store.listActiveWebSessions(this.now()).map((s) => ({
      sessionId: s.sessionId,
      authMethod: s.authMethod,
      credentialId: s.credentialId,
      userAgent: s.userAgent,
      remoteIp: s.remoteIp,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
    }));
    return {
      enabled: cfg.enabled,
      authMode: cfg.authMode,
      hasPassword: Boolean(cfg.passwordHash),
      passkeyRpId: cfg.passkeyRpId,
      passkeyRpName: this.getEffectiveRpName(cfg),
      sessionMaxAgeSeconds: cfg.sessionMaxAgeSeconds,
      sessionIdleTimeoutSeconds: cfg.sessionIdleTimeoutSeconds,
      customTlsCertPath: cfg.customTlsCertPath,
      customTlsKeyPath: cfg.customTlsKeyPath,
      passkeys,
      activeSessions,
      hasPendingEnrollToken: this.store.hasActiveWebEnrollToken(this.now()),
    };
  }

  // --- Local Administrative Operations (CLI / Desktop IPC / Authenticated Web Settings) ---

  setPassword(password: string): WebAuthConfigRow {
    this.validatePasswordPolicy(password);
    const cur = this.store.getWebAuthConfig();
    const nextMode: WebAuthMode =
      cur.authMode === 'passkey-only' ? 'password-and-passkey' : cur.authMode;
    const next: WebAuthConfigRow = {
      ...cur,
      authMode: nextMode,
      passwordHash: hashAccountPassword(password),
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    this.onConfigChanged?.(next);
    return next;
  }

  setPasskeyRpConfig(input: { rpId?: string | null; rpName?: string | null }): WebAuthConfigRow {
    const cur = this.store.getWebAuthConfig();
    const rpId = input.rpId === undefined ? cur.passkeyRpId : normalizePasskeyRpId(input.rpId);
    const rpName =
      input.rpName === undefined
        ? cur.passkeyRpName
        : input.rpName && input.rpName.trim()
          ? input.rpName.trim().slice(0, 128)
          : null;
    const next: WebAuthConfigRow = {
      ...cur,
      passkeyRpId: rpId,
      passkeyRpName: rpName,
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    this.onConfigChanged?.(next);
    return next;
  }

  setCustomTlsCert(input: { certPath: string | null; keyPath: string | null }): WebAuthConfigRow {
    const cur = this.store.getWebAuthConfig();
    if ((input.certPath && !input.keyPath) || (!input.certPath && input.keyPath)) {
      throw new MeshWebAuthError(
        'invalid_tls_cert_pair',
        'Both custom TLS certificate path and private key path must be provided together.',
        400
      );
    }
    const certPath = input.certPath?.trim() || null;
    const keyPath = input.keyPath?.trim() || null;
    if (certPath && keyPath) {
      let certPem: string;
      let keyPem: string;
      try {
        certPem = fs.readFileSync(certPath, 'utf8');
        keyPem = fs.readFileSync(keyPath, 'utf8');
      } catch (err) {
        throw new MeshWebAuthError(
          'tls_cert_unreadable',
          `Cannot read custom TLS cert/key files: ${err instanceof Error ? err.message : String(err)}`,
          400
        );
      }
      try {
        // Pre-validate PEM structure and cert/private-key cryptographic pairing BEFORE persisting!
        new crypto.X509Certificate(certPem);
        tls.createSecureContext({ cert: certPem, key: keyPem });
      } catch (err) {
        throw new MeshWebAuthError(
          'invalid_tls_cert_or_key',
          `Custom TLS certificate or private key is invalid or mismatched: ${err instanceof Error ? err.message : String(err)}`,
          400
        );
      }
    }
    const next: WebAuthConfigRow = {
      ...cur,
      customTlsCertPath: certPath,
      customTlsKeyPath: keyPath,
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    this.onConfigChanged?.(next);
    return next;
  }

  createEnrollToken(input?: {
    purpose?: 'initial_passkey' | 'add_passkey';
    rpId?: string | null;
    label?: string | null;
    activatePasskeyOnly?: boolean;
    ttlMs?: number;
  }): { token: string; expiresAt: number; rpId: string | null } {
    const cur = this.store.getWebAuthConfig();
    const rpId = input?.rpId !== undefined ? normalizePasskeyRpId(input.rpId) : cur.passkeyRpId;
    if (rpId && rpId !== cur.passkeyRpId) {
      this.store.saveWebAuthConfig({
        ...cur,
        passkeyRpId: rpId,
        updatedAt: this.now(),
      });
    }
    const token = toBase64Url(crypto.randomBytes(32));
    const nowMs = this.now();
    const ttlMs = Math.min(Math.max(input?.ttlMs ?? WEB_ENROLL_TOKEN_TTL_MS, 30_000), 15 * 60 * 1000);
    const expiresAt = nowMs + ttlMs;
    this.store.createWebEnrollToken({
      tokenHash: sha256Hex(token),
      purpose: input?.purpose ?? 'add_passkey',
      rpId: rpId ?? null,
      label: input?.label?.trim() ? input.label.trim().slice(0, 64) : null,
      activatePasskeyOnly: input?.activatePasskeyOnly === true,
      expiresAt,
      consumedAt: null,
      createdAt: nowMs,
    });
    return { token, expiresAt, rpId: rpId ?? null };
  }

  enableWeb(input?: {
    password?: string;
    passkeyOnly?: boolean;
    rpId?: string;
    rpName?: string;
  }): { config: WebAuthConfigRow; enrollToken?: { token: string; expiresAt: number; rpId: string | null } } {
    let cur = this.store.getWebAuthConfig();
    if (input?.rpId !== undefined || input?.rpName !== undefined) {
      cur = this.setPasskeyRpConfig({ rpId: input.rpId, rpName: input.rpName });
    }
    if (input?.password !== undefined) {
      cur = this.setPassword(input.password);
    }

    const passkeys = this.store.listWebPasskeys();
    const verifiedPasskeys = passkeys.filter((p) => p.verifiedAssertion);
    let enrollToken: { token: string; expiresAt: number; rpId: string | null } | undefined;

    if (input?.passkeyOnly === true) {
      if (verifiedPasskeys.length === 0) {
        // Passwordless initial bootstrap: requires a valid hostname RP ID and issues a 5-min one-time enroll token.
        if (!cur.passkeyRpId) {
          throw new MeshWebAuthError(
            'passkey_rp_id_required',
            'Enabling passkey-only Web without a password requires a valid hostname/domain RP ID (e.g. Tailscale MagicDNS or custom domain; IP addresses are not allowed by WebAuthn).',
            400
          );
        }
        enrollToken = this.createEnrollToken({
          purpose: 'initial_passkey',
          rpId: cur.passkeyRpId,
          activatePasskeyOnly: true,
        });
      }
      const next: WebAuthConfigRow = {
        ...cur,
        enabled: true,
        authMode: 'passkey-only',
        passwordHash: null,
        updatedAt: this.now(),
      };
      this.store.saveWebAuthConfig(next);
      this.onConfigChanged?.(next);
      return { config: next, ...(enrollToken ? { enrollToken } : {}) };
    }

    // Standard enable: must have a configured password OR an already verified passkey (in passkey-only mode)
    if (cur.authMode === 'passkey-only') {
      if (verifiedPasskeys.length === 0 && !this.store.hasActiveWebEnrollToken(this.now())) {
        throw new MeshWebAuthError(
          'passkey_required_for_passkey_only',
          'Cannot enable passkey-only Web before at least one Passkey is registered and verified.',
          400
        );
      }
    } else if (!cur.passwordHash) {
      throw new MeshWebAuthError(
        'password_required',
        'A Web access password (minimum 8 characters) is required before enabling LodyNest Web, unless using --passkey-only with a hostname RP ID.',
        400
      );
    }

    const next: WebAuthConfigRow = {
      ...cur,
      enabled: true,
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    this.onConfigChanged?.(next);
    return { config: next };
  }

  disableWeb(): WebAuthConfigRow {
    const cur = this.store.getWebAuthConfig();
    const next: WebAuthConfigRow = {
      ...cur,
      enabled: false,
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    const revokedIds = this.store.revokeAllWebSessions(this.now());
    this.store.clearWebEnrollTokens();
    this.challenges.clear();
    if (revokedIds.length > 0) {
      this.onSessionRevoked?.(revokedIds, 'web_disabled');
    }
    this.onWebDisabled?.();
    this.onConfigChanged?.(next);
    return next;
  }

  setAuthMode(mode: WebAuthMode, options?: { newPassword?: string }): WebAuthConfigRow {
    const cur = this.store.getWebAuthConfig();
    const passkeys = this.store.listWebPasskeys();
    const verifiedPasskeys = passkeys.filter((p) => p.verifiedAssertion);

    if (mode === 'passkey-only') {
      if (verifiedPasskeys.length === 0) {
        throw new MeshWebAuthError(
          'verified_passkey_required',
          'Register and verify at least one Passkey before enabling Passkey-only mode.',
          400
        );
      }
      const next: WebAuthConfigRow = {
        ...cur,
        authMode: 'passkey-only',
        passwordHash: null, // Explicitly clear password hash when enforcing passkey-only
        updatedAt: this.now(),
      };
      this.store.saveWebAuthConfig(next);
      this.onConfigChanged?.(next);
      return next;
    }

    let passwordHash = cur.passwordHash;
    if (options?.newPassword !== undefined) {
      this.validatePasswordPolicy(options.newPassword);
      passwordHash = hashAccountPassword(options.newPassword);
    }
    if (!passwordHash) {
      throw new MeshWebAuthError(
        'password_required',
        'Set an independent Web access password before switching out of Passkey-only mode.',
        400
      );
    }
    const next: WebAuthConfigRow = {
      ...cur,
      authMode: mode,
      passwordHash,
      updatedAt: this.now(),
    };
    this.store.saveWebAuthConfig(next);
    this.onConfigChanged?.(next);
    return next;
  }

  revokePasskey(credentialId: string, options?: { allowLocalEmergency?: boolean }): void {
    const cur = this.store.getWebAuthConfig();
    const active = this.store.listWebPasskeys();
    const target = active.find((p) => p.credentialId === credentialId);
    if (!target) {
      throw new MeshWebAuthError('passkey_not_found', 'Passkey not found', 404);
    }
    const remainingVerified = active.filter(
      (p) => p.verifiedAssertion && p.credentialId !== credentialId
    ).length;
    if (
      cur.authMode === 'passkey-only' &&
      target.verifiedAssertion &&
      remainingVerified === 0 &&
      !options?.allowLocalEmergency
    ) {
      throw new MeshWebAuthError(
        'cannot_revoke_last_passkey',
        'Cannot remove the last verified Passkey while Passkey-only mode is active. Add and verify a backup Passkey or switch auth mode first.',
        409
      );
    }
    this.store.revokeWebPasskey(credentialId, this.now());
    // Revoke any active sessions bound to this credential
    const sessions = this.store.listActiveWebSessions(this.now());
    const revokedIds: string[] = [];
    for (const s of sessions) {
      if (s.credentialId === credentialId) {
        this.store.revokeWebSession(s.sessionId, this.now());
        revokedIds.push(s.sessionId);
      }
    }
    if (revokedIds.length > 0) {
      this.onSessionRevoked?.(revokedIds, 'passkey_revoked');
    }
  }

  /** Local emergency escape hatch (Desktop / CLI only) to recover from lost Passkeys or forgotten password. */
  resetWebAuth(options?: { newPassword?: string; keepEnabled?: boolean }): WebAuthConfigRow {
    const cur = this.store.getWebAuthConfig();
    const nowMs = this.now();
    this.store.revokeAllWebPasskeys(nowMs);
    const revokedIds = this.store.revokeAllWebSessions(nowMs);
    this.store.clearWebEnrollTokens();
    this.challenges.clear();
    this.rateLimits.clear();

    let passwordHash: string | null = null;
    if (options?.newPassword) {
      this.validatePasswordPolicy(options.newPassword);
      passwordHash = hashAccountPassword(options.newPassword);
    }
    const enabled = options?.keepEnabled === true && Boolean(passwordHash);
    const next: WebAuthConfigRow = {
      ...cur,
      enabled,
      authMode: 'password',
      passwordHash,
      updatedAt: nowMs,
    };
    this.store.saveWebAuthConfig(next);
    if (revokedIds.length > 0) {
      this.onSessionRevoked?.(revokedIds, 'web_auth_reset');
    }
    if (!enabled) {
      this.onWebDisabled?.();
    }
    this.onConfigChanged?.(next);
    return next;
  }

  // --- Password Authentication ---

  authenticateWithPassword(input: {
    password: string;
    remoteIp: string;
    userAgent: string;
  }): { session: WebSessionRow; sessionToken: string; setCookieHeader: string } {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) {
      throw new MeshWebAuthError('web_disabled', 'LodyNest Web is disabled.', 404);
    }
    if (cfg.authMode === 'passkey-only') {
      throw new MeshWebAuthError(
        'password_login_disabled',
        'Password login is disabled because Passkey-only authentication is enforced.',
        403
      );
    }
    const clientKey = `pw:${input.remoteIp || 'unknown'}`;
    this.checkRateLimit(clientKey);

    const password = typeof input.password === 'string' ? input.password : '';
    const hashToCheck = cfg.passwordHash ?? this.dummyPasswordHash;
    // Always execute Argon2id/scrypt verification without short-circuiting to mitigate timing side channels
    const passwordMatches = verifyAccountPassword(password, hashToCheck);
    const valid = Boolean(cfg.passwordHash) && passwordMatches;
    if (!valid) {
      this.recordAuthFailure(clientKey);
      throw new MeshWebAuthError('invalid_credentials', 'Invalid Web access password.', 401);
    }

    this.clearAuthFailure(clientKey);
    return this.issueSession({
      authMethod: 'password',
      credentialId: null,
      remoteIp: input.remoteIp,
      userAgent: input.userAgent,
      cfg,
    });
  }

  // --- WebAuthn Passkey Enrollment ---

  beginPasskeyEnrollment(input: {
    requestHost: string | null;
    session?: WebSessionRow | null;
    enrollToken?: string | null;
    label?: string | null;
    remoteIp?: string;
  }): {
    challenge: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
    timeout: number;
    attestation: 'none';
    authenticatorSelection: {
      residentKey: 'required';
      requireResidentKey: true;
      userVerification: 'required';
    };
    excludeCredentials: Array<{ type: 'public-key'; id: string; transports?: string[] }>;
  } {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) {
      throw new MeshWebAuthError('web_disabled', 'LodyNest Web is disabled.', 404);
    }
    this.checkOptionsRateLimit(input.remoteIp);

    let enrollTokenHash: string | undefined;
    let enrollPurpose: 'initial_passkey' | 'add_passkey' = 'add_passkey';
    let activatePasskeyOnly = false;
    let tokenRpId: string | null = null;
    let defaultLabel: string | null = null;

    if (input.enrollToken) {
      const hash = sha256Hex(input.enrollToken.trim());
      const row = this.store.getWebEnrollTokenByHash(hash);
      if (!row || row.consumedAt !== null || this.now() >= row.expiresAt) {
        throw new MeshWebAuthError('invalid_enroll_token', 'Passkey enrollment link is invalid or expired.', 401);
      }
      enrollTokenHash = hash;
      enrollPurpose = row.purpose;
      activatePasskeyOnly = row.activatePasskeyOnly;
      tokenRpId = row.rpId;
      defaultLabel = row.label;
    } else if (!input.session) {
      throw new MeshWebAuthError('unauthorized', 'Authentication or a valid enrollment link is required.', 401);
    }

    const reqHostname = extractHostnameFromHostHeader(input.requestHost ?? undefined);
    if (!reqHostname || isIpLiteralHost(reqHostname)) {
      throw new MeshWebAuthError(
        'passkey_requires_hostname',
        'Passkey registration requires accessing LodyNest Web via a hostname/domain (e.g. Tailscale MagicDNS, .local, or custom domain). IP addresses are rejected by browser WebAuthn.',
        400
      );
    }
    const rpId = tokenRpId ?? cfg.passkeyRpId ?? reqHostname;
    if (!isValidWebAuthnRpId(rpId) || !matchesWebAuthnRpId(reqHostname, rpId)) {
      throw new MeshWebAuthError(
        'rp_id_host_mismatch',
        `Current host "${reqHostname}" does not match configured WebAuthn RP ID "${rpId}".`,
        400
      );
    }

    const challenge = toBase64Url(crypto.randomBytes(32));
    this.putChallenge({
      challenge,
      kind: 'enroll',
      rpId,
      requestHost: input.requestHost,
      enrollTokenHash,
      enrollPurpose,
      activatePasskeyOnly,
      label: input.label?.trim() || defaultLabel || undefined,
      expiresAt: this.now() + WEB_CHALLENGE_TTL_MS,
    });

    const existing = this.store.listWebPasskeys();
    const userHandle = toBase64Url(sha256(Buffer.from(`lodynest-web-user:${rpId}`, 'utf8')));
    return {
      challenge,
      rp: { id: rpId, name: this.getEffectiveRpName(cfg) },
      user: {
        id: userHandle,
        name: `owner@${rpId}`,
        displayName: `LodyNest Owner (${this.getDeviceName()})`,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256 (P-256)
        { type: 'public-key', alg: -8 }, // EdDSA (Ed25519)
        { type: 'public-key', alg: -257 }, // RS256
      ],
      timeout: WEB_CHALLENGE_TTL_MS,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      excludeCredentials: existing.map((p) => ({
        type: 'public-key',
        id: p.credentialId,
        ...(p.transports.length > 0 ? { transports: p.transports } : {}),
      })),
    };
  }

  finishPasskeyEnrollment(input: {
    challenge: string;
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
    label?: string;
    remoteIp: string;
    userAgent: string;
  }): {
    passkey: MeshWebPublicPasskey;
    requiresAssertionVerification: boolean;
    verifyAssertionOptions?: ReturnType<MeshWebAuthService['beginPasskeyLogin']>;
    session?: { session: WebSessionRow; sessionToken: string; setCookieHeader: string };
  } {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) {
      throw new MeshWebAuthError('web_disabled', 'LodyNest Web is disabled.', 404);
    }
    const rec = this.takeChallenge(input.challenge, 'enroll');
    const expectedOrigins = buildExpectedWebAuthnOrigins({
      rpId: rec.rpId,
      requestHost: rec.requestHost,
      listeningPort: this.getListeningPort(),
    });

    const verified = verifyWebAuthnRegistration({
      clientDataJSONBase64Url: input.clientDataJSON,
      attestationObjectBase64Url: input.attestationObject,
      expectedChallenge: rec.challenge,
      expectedOrigins,
      expectedRpId: rec.rpId,
    });

    if (this.store.getWebPasskey(verified.credentialId)) {
      throw new MeshWebAuthError('duplicate_credential', 'This Passkey is already registered.', 409);
    }

    if (rec.enrollTokenHash) {
      const consumed = this.store.consumeWebEnrollToken(rec.enrollTokenHash, this.now());
      if (!consumed) {
        throw new MeshWebAuthError('enroll_token_already_used', 'Enrollment link has already been used or expired.', 401);
      }
    }

    const nowMs = this.now();
    const transports = Array.isArray(input.transports)
      ? input.transports.filter((t): t is string => typeof t === 'string').slice(0, 8)
      : [];
    const label = (input.label?.trim() || rec.label || `Passkey (${new Date(nowMs).toISOString().slice(0, 10)})`).slice(0, 64);

    // Registering via an already-authenticated session OR enrollment token stores the credential.
    // We also return a follow-up assertion challenge so the browser immediately verifies a real
    // `navigator.credentials.get` round-trip before marking `verifiedAssertion = true`.
    const row: WebPasskeyRow = {
      credentialId: verified.credentialId,
      rpId: rec.rpId,
      publicKeyCose: verified.publicKeyCoseBase64Url,
      coseAlg: verified.coseAlg,
      signCount: verified.signCount,
      label,
      transports,
      backedUp: verified.backedUp,
      verifiedAssertion: false,
      createdAt: nowMs,
      lastUsedAt: null,
      revokedAt: null,
    };
    this.store.insertWebPasskey(row);

    // Persist discovered RP ID & auto-upgrade `password` -> `password-and-passkey` if applicable
    const nextAuthMode: WebAuthMode =
      cfg.authMode === 'password' ? 'password-and-passkey' : cfg.authMode;
    const nextCfg: WebAuthConfigRow = {
      ...cfg,
      passkeyRpId: cfg.passkeyRpId ?? rec.rpId,
      authMode: nextAuthMode,
      updatedAt: nowMs,
    };
    this.store.saveWebAuthConfig(nextCfg);
    this.onConfigChanged?.(nextCfg);

    // Issue a real assertion challenge bound to this newly enrolled credential so the caller
    // can immediately prove signing works (mandatory before activating `passkey-only`).
    const verifyOptions = this.beginPasskeyAssertionChallenge({
      requestHost: rec.requestHost,
      rpIdOverride: rec.rpId,
      credentialIdFilter: verified.credentialId,
      kind: 'verify_enrolled',
      activatePasskeyOnly: rec.activatePasskeyOnly === true,
    });

    // Do NOT mint a premature session during enrollment — the caller immediately
    // completes the mandatory `verify_enrolled` assertion via `/web/v1/auth/passkey/login/verify`,
    // which issues the single verified Web session cleanly without orphan sessions.
    return {
      passkey: {
        credentialId: row.credentialId,
        rpId: row.rpId,
        coseAlg: row.coseAlg,
        label: row.label,
        transports: row.transports,
        backedUp: row.backedUp,
        verifiedAssertion: row.verifiedAssertion,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
      },
      requiresAssertionVerification: true,
      verifyAssertionOptions: verifyOptions,
    };
  }

  // --- WebAuthn Passkey Login / Verification ---

  private beginPasskeyAssertionChallenge(input: {
    requestHost: string | null;
    rpIdOverride?: string;
    credentialIdFilter?: string;
    kind: 'login' | 'verify_enrolled';
    activatePasskeyOnly?: boolean;
  }): {
    challenge: string;
    rpId: string;
    timeout: number;
    userVerification: 'required';
    allowCredentials: Array<{ type: 'public-key'; id: string; transports?: string[] }>;
  } {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) {
      throw new MeshWebAuthError('web_disabled', 'LodyNest Web is disabled.', 404);
    }
    const passkeys = this.store
      .listWebPasskeys()
      .filter((p) => (!input.credentialIdFilter ? true : p.credentialId === input.credentialIdFilter));
    if (passkeys.length === 0) {
      throw new MeshWebAuthError('no_passkeys_registered', 'No Passkeys are registered.', 404);
    }
    const reqHostname = extractHostnameFromHostHeader(input.requestHost ?? undefined);
    const rpId = input.rpIdOverride ?? cfg.passkeyRpId ?? passkeys[0]!.rpId;
    if (reqHostname && !matchesWebAuthnRpId(reqHostname, rpId)) {
      throw new MeshWebAuthError(
        'rp_id_host_mismatch',
        `Current host "${reqHostname}" does not match configured Passkey RP ID "${rpId}".`,
        400
      );
    }
    const challenge = toBase64Url(crypto.randomBytes(32));
    this.putChallenge({
      challenge,
      kind: input.kind,
      rpId,
      requestHost: input.requestHost,
      pendingCredentialId: input.credentialIdFilter,
      activatePasskeyOnly: input.activatePasskeyOnly,
      expiresAt: this.now() + WEB_CHALLENGE_TTL_MS,
    });
    return {
      challenge,
      rpId,
      timeout: WEB_CHALLENGE_TTL_MS,
      userVerification: 'required',
      allowCredentials: passkeys.map((p) => ({
        type: 'public-key',
        id: p.credentialId,
        ...(p.transports.length > 0 ? { transports: p.transports } : {}),
      })),
    };
  }

  beginPasskeyLogin(input: { requestHost: string | null; remoteIp?: string }) {
    this.checkOptionsRateLimit(input.remoteIp);
    return this.beginPasskeyAssertionChallenge({
      requestHost: input.requestHost,
      kind: 'login',
    });
  }

  finishPasskeyLogin(input: {
    challenge: string;
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    remoteIp: string;
    userAgent: string;
  }): {
    session: WebSessionRow;
    sessionToken: string;
    setCookieHeader: string;
    passkeyOnlyActivated: boolean;
  } {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) {
      throw new MeshWebAuthError('web_disabled', 'LodyNest Web is disabled.', 404);
    }
    const clientKey = `pk:${input.remoteIp || 'unknown'}`;
    this.checkRateLimit(clientKey);

    const rawRec = this.challenges.get(input.challenge);
    const expectedKind = rawRec?.kind === 'verify_enrolled' ? 'verify_enrolled' : 'login';
    let rec: PendingChallengeRecord;
    try {
      rec = this.takeChallenge(input.challenge, expectedKind);
    } catch (err) {
      this.recordAuthFailure(clientKey);
      throw err;
    }

    const cred = this.store.getWebPasskey(input.credentialId);
    if (!cred || cred.revokedAt !== null) {
      this.recordAuthFailure(clientKey);
      throw new MeshWebAuthError('unknown_credential', 'Passkey is unknown or revoked.', 401);
    }
    if (rec.pendingCredentialId && cred.credentialId !== rec.pendingCredentialId) {
      this.recordAuthFailure(clientKey);
      throw new MeshWebAuthError('credential_mismatch', 'Passkey does not match expected enrollment credential.', 401);
    }

    const expectedOrigins = buildExpectedWebAuthnOrigins({
      rpId: cred.rpId,
      requestHost: rec.requestHost,
      listeningPort: this.getListeningPort(),
    });

    let verified: { nextSignCount: number; backedUp: boolean };
    try {
      verified = verifyWebAuthnAssertion({
        clientDataJSONBase64Url: input.clientDataJSON,
        authenticatorDataBase64Url: input.authenticatorData,
        signatureBase64Url: input.signature,
        expectedChallenge: rec.challenge,
        expectedOrigins,
        expectedRpId: cred.rpId,
        storedPublicKeyCoseBase64Url: cred.publicKeyCose,
        storedSignCount: cred.signCount,
      });
    } catch (err) {
      this.recordAuthFailure(clientKey);
      throw err;
    }

    this.clearAuthFailure(clientKey);
    const nowMs = this.now();
    this.store.updateWebPasskeyUsage(cred.credentialId, {
      signCount: verified.nextSignCount,
      lastUsedAt: nowMs,
      verifiedAssertion: true,
      backedUp: verified.backedUp,
    });

    let passkeyOnlyActivated = false;
    let effectiveCfg = cfg;
    if (rec.activatePasskeyOnly && cfg.authMode !== 'passkey-only') {
      effectiveCfg = {
        ...cfg,
        authMode: 'passkey-only',
        passwordHash: null,
        updatedAt: nowMs,
      };
      this.store.saveWebAuthConfig(effectiveCfg);
      this.onConfigChanged?.(effectiveCfg);
      passkeyOnlyActivated = true;
    }

    const issued = this.issueSession({
      authMethod: 'passkey',
      credentialId: cred.credentialId,
      remoteIp: input.remoteIp,
      userAgent: input.userAgent,
      cfg: effectiveCfg,
    });
    return { ...issued, passkeyOnlyActivated };
  }

  // --- Session Lifecycle ---

  private issueSession(input: {
    authMethod: 'password' | 'passkey';
    credentialId: string | null;
    remoteIp: string;
    userAgent: string;
    cfg: WebAuthConfigRow;
  }): { session: WebSessionRow; sessionToken: string; setCookieHeader: string } {
    const nowMs = this.now();
    const maxAgeSec = Math.min(
      Math.max(input.cfg.sessionMaxAgeSeconds || WEB_DEFAULT_SESSION_MAX_AGE_SEC, 300),
      WEB_SESSION_MAX_AGE_LIMIT_SEC
    );
    const sessionToken = toBase64Url(crypto.randomBytes(32));
    const sessionId = `ws_${crypto.randomBytes(10).toString('hex')}`;
    const session = this.store.createWebSession({
      sessionId,
      tokenHash: sha256Hex(sessionToken),
      authMethod: input.authMethod,
      credentialId: input.credentialId,
      userAgent: input.userAgent,
      remoteIp: input.remoteIp,
      createdAt: nowMs,
      expiresAt: nowMs + maxAgeSec * 1000,
    });
    return {
      session,
      sessionToken,
      setCookieHeader: buildSessionSetCookieHeader(sessionToken, maxAgeSec),
    };
  }

  authenticateCookie(rawCookieHeader: string | undefined): WebSessionRow | null {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) return null;
    const cookies = parseCookieHeader(rawCookieHeader);
    const token = cookies.get(WEB_SESSION_COOKIE_NAME);
    if (!token || token.length < 32) return null;
    const row = this.store.getWebSessionByTokenHash(sha256Hex(token));
    if (!row || row.revokedAt !== null) return null;
    const nowMs = this.now();
    if (nowMs >= row.expiresAt) return null;
    const idleLimitMs = Math.max(60, cfg.sessionIdleTimeoutSeconds || WEB_DEFAULT_SESSION_IDLE_SEC) * 1000;
    if (nowMs - row.lastSeenAt > idleLimitMs) {
      this.store.revokeWebSession(row.sessionId, nowMs);
      this.onSessionRevoked?.([row.sessionId], 'idle_timeout');
      return null;
    }
    if (nowMs - row.lastSeenAt >= 30_000) {
      this.store.touchWebSession(row.sessionId, nowMs);
    }
    return row;
  }

  /**
   * Re-validates a live WebSocket session against persistent SQLite state so
   * max-age, idle timeout, and out-of-process CLI revocations / `web disable`
   * immediately tear down active `/web/v1/bridge` connections.
   */
  validateActiveSessionById(sessionId: string, options?: { touch?: boolean }): boolean {
    const cfg = this.store.getWebAuthConfig();
    if (!cfg.enabled) return false;
    const row = this.store.getWebSessionById(sessionId);
    if (!row || row.revokedAt !== null) return false;
    const nowMs = this.now();
    if (nowMs >= row.expiresAt) return false;
    const idleLimitMs = Math.max(60, cfg.sessionIdleTimeoutSeconds || WEB_DEFAULT_SESSION_IDLE_SEC) * 1000;
    if (nowMs - row.lastSeenAt > idleLimitMs) {
      this.store.revokeWebSession(row.sessionId, nowMs);
      return false;
    }
    if (options?.touch !== false && nowMs - row.lastSeenAt >= 30_000) {
      this.store.touchWebSession(row.sessionId, nowMs);
    }
    return true;
  }

  revokeSession(sessionId: string): boolean {
    const ok = this.store.revokeWebSession(sessionId, this.now());
    if (ok) {
      this.onSessionRevoked?.([sessionId], 'revoked');
    }
    return ok;
  }

  revokeAllSessions(): number {
    const ids = this.store.revokeAllWebSessions(this.now());
    if (ids.length > 0) {
      this.onSessionRevoked?.(ids, 'revoked_all');
    }
    return ids.length;
  }
}
