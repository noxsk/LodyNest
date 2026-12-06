import crypto from 'node:crypto';
import { decodeCanonicalCbor, encodeCanonicalCbor } from './cbor.ts';
import { fromBase64Url, hkdfSha256, openAead, sealAead, toBase64Url, type AeadBox } from './crypto.ts';

export const MESH_DEFAULT_PORT = 8787;
export const MESH_PAIR_URI_PREFIX = 'lodynest://pair/v1';
export const MESH_INVITE_URI_PREFIX = 'lodynest://invite/v1';
export const LEGACY_BOOTSTRAP_URI_PREFIX = 'lodynest://v1';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface PersonalPairingTicket {
  version: 1;
  /** 128-bit secret (16 raw bytes, base64url) — NEVER sent raw over the network. */
  pairSecret: string;
  networkId: string;
  /** Optional owner accountId (`acc_...`) allowing the joiner to include account-bound possess proof in round 1. */
  accountId?: string;
  /** Center or peer TLS SPKI SHA-256 fingerprint (base64url or base32). */
  pin: string;
  /** Ordered candidate HTTPS origins (LAN, Tailscale, Public, Relay), default port 8787. */
  endpoints: string[];
  expiresAt: number;
  networkName?: string;
}

export interface TeamInviteTicket {
  version: 1;
  inviteId: string;
  inviteSecret: string;
  networkId: string;
  pin: string;
  centerEndpoints: string[];
  expiresAt: number;
  networkName?: string;
  role?: 'admin' | 'member';
}

export type ClassifiedJoinInput =
  | { kind: 'personal-pair-uri'; ticket: PersonalPairingTicket }
  | { kind: 'team-invite-uri'; ticket: TeamInviteTicket }
  | { kind: 'lan-short-code'; normalizedCode: string; formattedCode: string }
  | { kind: 'legacy-bootstrap-uri'; uri: string };

export interface DerivedPairingKeys {
  /** Blind lookup key posted to Center/Relay rendezvous (Center never sees pairSecret). */
  lookupId: string;
  /** Symmetric AEAD key encrypting joiner's device bundle & possess proof. */
  requestKey: Buffer;
  /** Symmetric AEAD key encrypting approver's genesis, control log, and K_session envelopes. */
  approvalKey: Buffer;
}

export function generatePairSecret(): string {
  return toBase64Url(crypto.randomBytes(16));
}

/**
 * Generates an 8-character Crockford Base32 LAN short code (`XXXX-XXXX`, 40-bit
 * entropy) paired with SPAKE2 + 3-attempt hard lockout.
 */
export function generateLanShortCode(): string {
  const bytes = crypto.randomBytes(5); // 40 bits = 8 * 5-bit Crockford chars
  let value = 0n;
  for (const b of bytes) {
    value = (value << 8n) | BigInt(b);
  }
  const chars: string[] = [];
  for (let i = 7; i >= 0; i--) {
    const idx = Number((value >> BigInt(i * 5)) & 31n);
    chars.push(CROCKFORD_ALPHABET[idx]!);
  }
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

export function normalizeLanShortCode(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== 8 && cleaned.length !== 6) return null;
  for (const ch of cleaned) {
    if (!CROCKFORD_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

export function derivePairingKeys(pairSecretBase64Url: string, networkId: string): DerivedPairingKeys {
  const rawSecret = fromBase64Url(pairSecretBase64Url);
  if (rawSecret.length < 16) {
    throw new Error('pairSecret must contain at least 128 bits of entropy');
  }
  const salt = `lodynest-mesh/pair/v1\0${networkId}`;
  const lookupId = hkdfSha256(rawSecret, salt, 'lookup', 16).toString('hex');
  const requestKey = hkdfSha256(rawSecret, salt, 'request-key', 32);
  const approvalKey = hkdfSha256(rawSecret, salt, 'approval-key', 32);
  return { lookupId, requestKey, approvalKey };
}

export function sealPairingMessage(
  key32: Uint8Array,
  phase: 'request' | 'approval',
  networkId: string,
  payload: unknown
): AeadBox {
  const aad = Buffer.from(`lodynest-mesh/pair-msg/${phase}/v1\0${networkId}`);
  return sealAead(key32, Buffer.from(JSON.stringify(payload), 'utf8'), aad, 'aes-256-gcm');
}

export function openPairingMessage<T>(
  key32: Uint8Array,
  phase: 'request' | 'approval',
  networkId: string,
  box: AeadBox
): T {
  const aad = Buffer.from(`lodynest-mesh/pair-msg/${phase}/v1\0${networkId}`);
  const plain = openAead(key32, box, aad);
  return JSON.parse(plain.toString('utf8')) as T;
}

function isValidHttpsEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isValidPin(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim().length >= 8 && !/\s/.test(raw);
}

export function encodePersonalPairingUri(ticket: PersonalPairingTicket): string {
  if (!isValidPin(ticket.pin)) {
    throw new Error('Personal pairing ticket requires a non-empty TLS SPKI pin');
  }
  if (!Array.isArray(ticket.endpoints) || ticket.endpoints.length === 0 || !ticket.endpoints.every(isValidHttpsEndpoint)) {
    throw new Error('Personal pairing ticket endpoints must be valid https:// URLs');
  }
  const cbor = encodeCanonicalCbor({
    ...(ticket.accountId ? { a: ticket.accountId } : {}),
    e: ticket.endpoints,
    ...(ticket.networkName ? { m: ticket.networkName.slice(0, 64) } : {}),
    n: ticket.networkId,
    p: ticket.pin,
    s: ticket.pairSecret,
    v: 1,
    x: ticket.expiresAt,
  });
  return `${MESH_PAIR_URI_PREFIX}?c=${toBase64Url(cbor)}`;
}

export function decodePersonalPairingUri(uri: string): PersonalPairingTicket {
  const parsed = new URL(uri.trim());
  if (parsed.protocol !== 'lodynest:' || parsed.hostname !== 'pair' || parsed.pathname !== '/v1') {
    throw new Error('Invalid personal pairing URI scheme');
  }
  const c = parsed.searchParams.get('c');
  if (!c) throw new Error('Missing pairing payload parameter "c"');
  const decoded = decodeCanonicalCbor(fromBase64Url(c)) as Record<string, unknown>;
  if (
    decoded.v !== 1 ||
    typeof decoded.s !== 'string' ||
    decoded.s.length === 0 ||
    typeof decoded.n !== 'string' ||
    decoded.n.length === 0 ||
    !isValidPin(decoded.p) ||
    typeof decoded.x !== 'number' ||
    !Number.isFinite(decoded.x) ||
    !Array.isArray(decoded.e) ||
    decoded.e.length === 0 ||
    !decoded.e.every(isValidHttpsEndpoint)
  ) {
    throw new Error('Malformed personal pairing ticket');
  }
  return {
    version: 1,
    pairSecret: decoded.s,
    networkId: decoded.n,
    ...(typeof decoded.a === 'string' && decoded.a.length > 0 ? { accountId: decoded.a } : {}),
    pin: decoded.p,
    endpoints: decoded.e as string[],
    expiresAt: decoded.x,
    ...(typeof decoded.m === 'string' ? { networkName: decoded.m } : {}),
  };
}

export function encodeTeamInviteUri(ticket: TeamInviteTicket): string {
  if (!isValidPin(ticket.pin)) {
    throw new Error('Team invite ticket requires a non-empty TLS SPKI pin');
  }
  if (
    !Array.isArray(ticket.centerEndpoints) ||
    ticket.centerEndpoints.length === 0 ||
    !ticket.centerEndpoints.every(isValidHttpsEndpoint)
  ) {
    throw new Error('Team invite ticket centerEndpoints must be valid https:// URLs');
  }
  const cbor = encodeCanonicalCbor({
    e: ticket.centerEndpoints,
    i: ticket.inviteId,
    ...(ticket.networkName ? { m: ticket.networkName.slice(0, 64) } : {}),
    n: ticket.networkId,
    p: ticket.pin,
    ...(ticket.role ? { r: ticket.role } : {}),
    s: ticket.inviteSecret,
    v: 1,
    x: ticket.expiresAt,
  });
  return `${MESH_INVITE_URI_PREFIX}?c=${toBase64Url(cbor)}`;
}

export function decodeTeamInviteUri(uri: string): TeamInviteTicket {
  const parsed = new URL(uri.trim());
  if (parsed.protocol !== 'lodynest:' || parsed.hostname !== 'invite' || parsed.pathname !== '/v1') {
    throw new Error('Invalid team invite URI scheme');
  }
  const c = parsed.searchParams.get('c');
  if (!c) throw new Error('Missing invite payload parameter "c"');
  const decoded = decodeCanonicalCbor(fromBase64Url(c)) as Record<string, unknown>;
  if (
    decoded.v !== 1 ||
    typeof decoded.i !== 'string' ||
    decoded.i.length === 0 ||
    typeof decoded.s !== 'string' ||
    decoded.s.length === 0 ||
    typeof decoded.n !== 'string' ||
    decoded.n.length === 0 ||
    !isValidPin(decoded.p) ||
    typeof decoded.x !== 'number' ||
    !Number.isFinite(decoded.x) ||
    !Array.isArray(decoded.e) ||
    decoded.e.length === 0 ||
    !decoded.e.every(isValidHttpsEndpoint)
  ) {
    throw new Error('Malformed team invite ticket');
  }
  return {
    version: 1,
    inviteId: decoded.i,
    inviteSecret: decoded.s,
    networkId: decoded.n,
    pin: decoded.p,
    centerEndpoints: decoded.e as string[],
    expiresAt: decoded.x,
    ...(typeof decoded.m === 'string' ? { networkName: decoded.m } : {}),
    ...(decoded.r === 'admin' || decoded.r === 'member' ? { role: decoded.r } : {}),
  };
}

/**
 * Unified input classifier used by Desktop UI & CLI so one input field seamlessly
 * accepts personal pairing codes, LAN short codes, team invites, and legacy server URIs.
 */
export function classifyMeshJoinInput(raw: string): ClassifiedJoinInput {
  const trimmed = raw.trim();
  if (trimmed.startsWith(`${MESH_PAIR_URI_PREFIX}?`)) {
    return { kind: 'personal-pair-uri', ticket: decodePersonalPairingUri(trimmed) };
  }
  if (trimmed.startsWith(`${MESH_INVITE_URI_PREFIX}?`)) {
    return { kind: 'team-invite-uri', ticket: decodeTeamInviteUri(trimmed) };
  }
  if (trimmed.startsWith(`${LEGACY_BOOTSTRAP_URI_PREFIX}?`)) {
    return { kind: 'legacy-bootstrap-uri', uri: trimmed };
  }
  const normalized = normalizeLanShortCode(trimmed);
  if (normalized) {
    const formattedCode =
      normalized.length === 8
        ? `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}`
        : `${normalized.slice(0, 3)}-${normalized.slice(3, 6)}`;
    return { kind: 'lan-short-code', normalizedCode: normalized, formattedCode };
  }
  throw new Error('Unrecognized pairing code, short code, or invite URI');
}
