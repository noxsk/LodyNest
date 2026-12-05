import { internalAction } from '../_generated/server';
import { v } from 'convex/values';

// RFC 8032 Ed25519 constants for pure-V8 fallback (zero Node.js runtime dependency).
const ED25519_P = (1n << 255n) - 19n;
const ED25519_L = (1n << 252n) + 27742317777372353535851937790883648493n;
const ED25519_D =
  37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const ED25519_2D = (2n * ED25519_D) % ED25519_P;
const ED25519_BX =
  15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const ED25519_BY =
  46316835694926478169428394003475163141307993866256225615783033603165251855960n;

type ExtPoint = readonly [bigint, bigint, bigint, bigint];

const ED25519_IDENTITY: ExtPoint = [0n, 1n, 1n, 0n];
const ED25519_BASE: ExtPoint = [
  ED25519_BX,
  ED25519_BY,
  1n,
  (ED25519_BX * ED25519_BY) % ED25519_P,
];

function modP(n: bigint): bigint {
  const r = n % ED25519_P;
  return r >= 0n ? r : r + ED25519_P;
}

function modL(n: bigint): bigint {
  const r = n % ED25519_L;
  return r >= 0n ? r : r + ED25519_L;
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function invP(n: bigint): bigint {
  return modPow(n, ED25519_P - 2n, ED25519_P);
}

function pointAdd(p1: ExtPoint, p2: ExtPoint): ExtPoint {
  const [x1, y1, z1, t1] = p1;
  const [x2, y2, z2, t2] = p2;
  const a = modP((y1 - x1) * (y2 - x2));
  const b = modP((y1 + x1) * (y2 + x2));
  const c = modP(t1 * ED25519_2D * t2);
  const d = modP(z1 * 2n * z2);
  const e = modP(b - a);
  const f = modP(d - c);
  const g = modP(d + c);
  const h = modP(b + a);
  return [modP(e * f), modP(g * h), modP(f * g), modP(e * h)];
}

function scalarMult(point: ExtPoint, scalar: bigint): ExtPoint {
  let acc: ExtPoint = ED25519_IDENTITY;
  let addend: ExtPoint = point;
  let k = scalar;
  while (k > 0n) {
    if ((k & 1n) === 1n) {
      acc = pointAdd(acc, addend);
    }
    addend = pointAdd(addend, addend);
    k >>= 1n;
  }
  return acc;
}

function encodePoint(point: ExtPoint): Uint8Array {
  const zInv = invP(point[2]);
  const x = modP(point[0] * zInv);
  const y = modP(point[1] * zInv);
  const out = bigIntToLeBytes(y, 32);
  if ((x & 1n) === 1n) {
    out[31] = out[31]! | 0x80;
  }
  return out;
}

function leBytesToBigInt(bytes: Uint8Array): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    n = (n << 8n) | BigInt(bytes[i]!);
  }
  return n;
}

function bigIntToLeBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function stringToBase64Url(input: string): string {
  return bytesToBase64Url(new TextEncoder().encode(input));
}

function decodePkcs8Pem(pem: string): Uint8Array {
  const stripped = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  return base64ToBytes(stripped);
}

function extractEd25519SeedFromPkcs8(pkcs8Der: Uint8Array): Uint8Array {
  if (
    pkcs8Der.length >= 34 &&
    pkcs8Der[pkcs8Der.length - 34] === 0x04 &&
    pkcs8Der[pkcs8Der.length - 33] === 0x20
  ) {
    return pkcs8Der.subarray(pkcs8Der.length - 32);
  }
  if (pkcs8Der.length === 32) {
    return pkcs8Der;
  }
  throw new Error('Invalid Ed25519 PKCS#8 private key format');
}

async function sha512(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest('SHA-512', copy);
  return new Uint8Array(digest);
}

async function signEd25519Pure(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const h = await sha512(seed);
  const scalarBytes = new Uint8Array(h.subarray(0, 32));
  scalarBytes[0] = scalarBytes[0]! & 248;
  scalarBytes[31] = (scalarBytes[31]! & 127) | 64;
  const s = leBytesToBigInt(scalarBytes);
  const prefix = h.subarray(32, 64);

  const publicKey = encodePoint(scalarMult(ED25519_BASE, s));
  const rHash = await sha512(concatBytes(prefix, message));
  const r = modL(leBytesToBigInt(rHash));
  const R = encodePoint(scalarMult(ED25519_BASE, r));

  const kHash = await sha512(concatBytes(R, publicKey, message));
  const k = modL(leBytesToBigInt(kHash));
  const S = modL(r + k * s);
  return concatBytes(R, bigIntToLeBytes(S, 32));
}

async function signEd25519Pkcs8(privateKeyPem: string, message: Uint8Array): Promise<Uint8Array> {
  const pkcs8Der = decodePkcs8Pem(privateKeyPem);
  try {
    const keyBuf = new Uint8Array(pkcs8Der.byteLength);
    keyBuf.set(pkcs8Der);
    const msgBuf = new Uint8Array(message.byteLength);
    msgBuf.set(message);
    const key = await crypto.subtle.importKey('pkcs8', keyBuf, 'Ed25519', false, ['sign']);
    const sig = await crypto.subtle.sign('Ed25519', key, msgBuf);
    return new Uint8Array(sig);
  } catch {
    const seed = extractEd25519SeedFromPkcs8(pkcs8Der);
    return signEd25519Pure(seed, message);
  }
}

/**
 * Signs an RFC 8037 EdDSA (Ed25519) short-lived JWT for LodyNest Streams Gateway or Blob Edge.
 * Runs 100% inside Convex's embedded V8 runtime (zero external Node.js worker requirement).
 * Private key is supplied via `LODYNEST_STREAMS_JWT_PRIVATE_KEY_PEM` (PKCS#8 PEM).
 */
export const mintEdDsaJwt = internalAction({
  args: {
    sub: v.string(),
    workspaceId: v.string(),
    kind: v.union(v.literal('streams'), v.literal('attachment')),
    ttlSeconds: v.number(),
    bucketId: v.optional(v.string()),
    rpcOnly: v.optional(v.boolean()),
    genesisHash: v.optional(v.string()),
    deviceKeyHex: v.optional(v.string()),
    streamId: v.optional(v.string()),
    write: v.optional(v.boolean()),
  },
  handler: async (_ctx, args) => {
    const privateKeyPem = process.env.LODYNEST_STREAMS_JWT_PRIVATE_KEY_PEM;
    if (!privateKeyPem) {
      throw new Error('LODYNEST_STREAMS_JWT_PRIVATE_KEY_PEM is not configured in Convex environment');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ttl = Math.max(30, Math.min(Math.floor(args.ttlSeconds), 480)); // capped at <= 8 minutes per E2EE spec
    const expSec = nowSec + ttl;

    const header = { alg: 'EdDSA', typ: 'JWT' };
    const payload: Record<string, unknown> = {
      sub: args.sub,
      workspaceId: args.workspaceId,
      kind: args.kind,
      scope: args.genesisHash ? 'e2ee' : 'ordinary',
      iat: nowSec,
      exp: expSec,
    };
    if (args.bucketId !== undefined) payload.bucketId = args.bucketId;
    if (args.rpcOnly !== undefined) payload.rpcOnly = args.rpcOnly;
    if (args.genesisHash !== undefined) payload.genesisHash = args.genesisHash;
    if (args.deviceKeyHex !== undefined) payload.deviceKeyHex = args.deviceKeyHex;
    if (args.streamId !== undefined) payload.streamId = args.streamId;
    if (args.write !== undefined) payload.write = args.write;

    const encodedHeader = stringToBase64Url(JSON.stringify(header));
    const encodedPayload = stringToBase64Url(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const sig = await signEd25519Pkcs8(privateKeyPem, new TextEncoder().encode(signingInput));
    const token = `${signingInput}.${bytesToBase64Url(sig)}`;

    return {
      token,
      expiresIn: ttl,
      expiresAt: expSec * 1000,
    };
  },
});
