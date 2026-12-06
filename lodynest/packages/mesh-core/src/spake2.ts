import crypto from 'node:crypto';
import { hkdfSha256, sha256, toBase64Url, fromBase64Url } from './crypto.ts';

/**
 * RFC 9382 SPAKE2 (balanced PAKE) implemented over the Ed25519 prime-order
 * subgroup using exact BigInt modular arithmetic (zero external dependencies).
 *
 * Used for LAN short-code quick pairing so a 6-8 character human-typable code
 * establishes a MITM-resistant authenticated shared key bound to both peers'
 * TLS certificate hashes and device public keys, with zero offline dictionary
 * attack surface and a hard 3-attempt lockout.
 */

// Ed25519 field prime p = 2^255 - 19 and prime subgroup order L
const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;

interface ExtPoint {
  X: bigint;
  Y: bigint;
  Z: bigint;
  T: bigint;
}

const IDENTITY: ExtPoint = { X: 0n, Y: 1n, Z: 1n, T: 0n };

function mod(a: bigint, m: bigint = P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m: bigint = P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, m: bigint = P): bigint {
  return modPow(a, m - 2n, m);
}

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    result = (result << 8n) | BigInt(bytes[i]!);
  }
  return result;
}

function bigIntToBytesLE(n: bigint, length = 32): Buffer {
  const out = Buffer.alloc(length);
  let v = n;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function pointAdd(p1: ExtPoint, p2: ExtPoint): ExtPoint {
  const A = mod((p1.Y - p1.X) * (p2.Y - p2.X));
  const B = mod((p1.Y + p1.X) * (p2.Y + p2.X));
  const C = mod(p1.T * 2n * D * p2.T);
  const E = mod(p1.Z * 2n * p2.Z);
  const F = mod(B - A);
  const G = mod(E - C);
  const H = mod(E + C);
  const K = mod(B + A);
  return {
    X: mod(F * G),
    Y: mod(H * K),
    T: mod(F * K),
    Z: mod(G * H),
  };
}

function pointDouble(p1: ExtPoint): ExtPoint {
  const A = mod(p1.X * p1.X);
  const B = mod(p1.Y * p1.Y);
  const C = mod(2n * p1.Z * p1.Z);
  const H = mod(A + B);
  const xy = mod(p1.X + p1.Y);
  const E = mod(H - xy * xy);
  const G = mod(A - B);
  const F = mod(C + G);
  return {
    X: mod(E * F),
    Y: mod(G * H),
    T: mod(E * H),
    Z: mod(F * G),
  };
}

function pointNeg(p1: ExtPoint): ExtPoint {
  return {
    X: mod(-p1.X),
    Y: p1.Y,
    Z: p1.Z,
    T: mod(-p1.T),
  };
}

function pointMul(point: ExtPoint, scalar: bigint): ExtPoint {
  let k = mod(scalar, L);
  let acc = IDENTITY;
  let addend = point;
  while (k > 0n) {
    if (k & 1n) {
      acc = pointAdd(acc, addend);
    }
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return acc;
}

function pointMulRaw(point: ExtPoint, scalar: bigint): ExtPoint {
  let k = scalar;
  let acc = IDENTITY;
  let addend = point;
  while (k > 0n) {
    if (k & 1n) {
      acc = pointAdd(acc, addend);
    }
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return acc;
}

function encodePoint(p: ExtPoint): Buffer {
  const zInv = modInv(p.Z);
  const x = mod(p.X * zInv);
  const y = mod(p.Y * zInv);
  const bytes = bigIntToBytesLE(y, 32);
  if ((x & 1n) === 1n) {
    bytes[31] = bytes[31]! | 0x80;
  }
  return bytes;
}

function decodePoint(bytes: Uint8Array): ExtPoint {
  if (bytes.byteLength !== 32) {
    throw new Error('Ed25519 point must be 32 bytes');
  }
  const copy = Buffer.from(bytes);
  const xSign = (copy[31]! >>> 7) & 1;
  copy[31] = copy[31]! & 0x7f;
  const y = bytesToBigIntLE(copy);
  if (y >= P) {
    throw new Error('Non-canonical Ed25519 y coordinate');
  }
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  let x = mod(u * v3 * modPow(mod(u * v7), (P - 5n) / 8n));
  const check = mod(v * x * x);
  if (check === mod(-u)) {
    x = mod(x * SQRT_M1);
  } else if (check !== u) {
    throw new Error('Point is not on Ed25519 curve');
  }
  if (x === 0n && xSign === 1) {
    throw new Error('Non-canonical zero x sign bit');
  }
  if ((x & 1n) !== BigInt(xSign)) {
    x = mod(-x);
  }
  return { X: x, Y: y, Z: 1n, T: mod(x * y) };
}

// Ed25519 standard base point B (y = 4/5 mod p, positive even x)
const BASE_Y = mod(4n * modInv(5n));
const BASE_POINT: ExtPoint = decodePoint(bigIntToBytesLE(BASE_Y, 32));

// RFC 9382 Appendix A.2 standard SPAKE2 Ed25519 M and N points (cofactor-cleared)
const M_POINT: ExtPoint = decodePoint(
  Buffer.from('d048032c6ea0b6d697ddc2e86bda85a33adac920f1bf18e1b0c6d166a5cecdaf', 'hex')
);
const N_POINT: ExtPoint = decodePoint(
  Buffer.from('d3bfb518f44f3430f29d0c92af503865a1ed3281dc69b35dd868ba85f886c4ab', 'hex')
);

function isIdentity(p: ExtPoint): boolean {
  const enc = encodePoint(p);
  return enc.equals(encodePoint(IDENTITY));
}

function derivePasswordScalar(password: string, context: string): bigint {
  const normalized = password
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!normalized) {
    throw new Error('SPAKE2 password cannot be empty');
  }
  const okm = hkdfSha256(
    Buffer.from(normalized, 'utf8'),
    'lodynest-mesh/spake2-w/v1',
    context,
    64
  );
  const w = bytesToBigIntLE(okm) % L;
  return w === 0n ? 1n : w;
}

function randomScalar(): bigint {
  const bytes = crypto.randomBytes(64);
  const s = bytesToBigIntLE(bytes) % (L - 1n);
  return s + 1n;
}

function lenPrefixed(buf: Uint8Array): Buffer {
  const hdr = Buffer.alloc(8);
  hdr.writeBigUInt64LE(BigInt(buf.byteLength), 0);
  return Buffer.concat([hdr, Buffer.from(buf)]);
}

function buildTranscriptKeys(input: {
  context: string;
  idA: string;
  idB: string;
  msgA: Buffer;
  msgB: Buffer;
  K: Buffer;
  wBytes: Buffer;
}): { sharedKey: Buffer; confirmA: Buffer; confirmB: Buffer } {
  const tt = Buffer.concat([
    lenPrefixed(Buffer.from(input.context, 'utf8')),
    lenPrefixed(Buffer.from(input.idA, 'utf8')),
    lenPrefixed(Buffer.from(input.idB, 'utf8')),
    lenPrefixed(input.msgA),
    lenPrefixed(input.msgB),
    lenPrefixed(input.K),
    lenPrefixed(input.wBytes),
  ]);
  const hashTT = sha256(tt);
  const ke = hashTT.subarray(0, 16);
  const ka = hashTT.subarray(16, 32);
  const kc = hkdfSha256(ka, '', 'ConfirmationKeys', 64);
  const kcA = kc.subarray(0, 32);
  const kcB = kc.subarray(32, 64);
  const confirmA = crypto.createHmac('sha256', kcA).update(tt).digest();
  const confirmB = crypto.createHmac('sha256', kcB).update(tt).digest();
  const sharedKey = hkdfSha256(ke, 'lodynest-mesh/spake2-key/v1', tt, 32);
  return { sharedKey, confirmA, confirmB };
}

export interface Spake2SessionResult {
  sharedKey: Buffer;
  outboundConfirm: string;
  verifyPeerConfirm: (peerConfirmBase64Url: string) => boolean;
}

export interface Spake2Peer {
  readonly role: 'A' | 'B';
  /** Encoded 32-byte public message (`pA` or `pB`, base64url). */
  readonly outboundMessage: string;
  /** Completes the exchange upon receiving the peer's public message. */
  finish(peerMessageBase64Url: string): Spake2SessionResult;
}

/**
 * Creates one side (`A` = initiator / displaying code, `B` = joiner / typing code)
 * of a SPAKE2 handshake bound to `context`, `idA`, and `idB`.
 */
export function createSpake2Peer(input: {
  role: 'A' | 'B';
  password: string;
  context: string;
  idA: string;
  idB: string;
}): Spake2Peer {
  const w = derivePasswordScalar(input.password, input.context);
  const wBytes = bigIntToBytesLE(w, 32);
  const priv = randomScalar();
  const blind = input.role === 'A' ? M_POINT : N_POINT;
  const pubPoint = pointAdd(pointMul(BASE_POINT, priv), pointMul(blind, w));
  const ownMsg = encodePoint(pubPoint);

  return {
    role: input.role,
    outboundMessage: toBase64Url(ownMsg),
    finish(peerMessageBase64Url: string): Spake2SessionResult {
      const peerMsg = fromBase64Url(peerMessageBase64Url);
      const peerPoint = decodePoint(peerMsg);
      const peerBlind = input.role === 'A' ? N_POINT : M_POINT;
      const unblinded = pointAdd(peerPoint, pointNeg(pointMul(peerBlind, w)));
      // Cofactor h = 8 clearing per RFC 9382 §3.2 (Ed25519).
      const Kpoint = pointMulRaw(pointMul(unblinded, priv), 8n);
      if (isIdentity(Kpoint)) {
        throw new Error('SPAKE2 invalid peer point (small subgroup)');
      }
      const K = encodePoint(Kpoint);
      const msgA = input.role === 'A' ? ownMsg : peerMsg;
      const msgB = input.role === 'A' ? peerMsg : ownMsg;
      const { sharedKey, confirmA, confirmB } = buildTranscriptKeys({
        context: input.context,
        idA: input.idA,
        idB: input.idB,
        msgA,
        msgB,
        K,
        wBytes,
      });
      const expectedPeerConfirm = input.role === 'A' ? confirmB : confirmA;
      const outboundConfirm = toBase64Url(input.role === 'A' ? confirmA : confirmB);
      return {
        sharedKey,
        outboundConfirm,
        verifyPeerConfirm(peerConfirmBase64Url: string): boolean {
          try {
            const actual = fromBase64Url(peerConfirmBase64Url);
            return (
              actual.length === expectedPeerConfirm.length &&
              crypto.timingSafeEqual(actual, expectedPeerConfirm)
            );
          } catch {
            return false;
          }
        },
      };
    },
  };
}

/**
 * Enforces the hard 3-failed-attempt circuit breaker on LAN short-code pairing.
 */
export class ShortCodeAttemptGuard {
  private failures = 0;
  private readonly maxAttempts: number;
  private invalidated = false;

  constructor(maxAttempts = 3) {
    this.maxAttempts = maxAttempts;
  }

  get remainingAttempts(): number {
    return this.invalidated ? 0 : Math.max(0, this.maxAttempts - this.failures);
  }

  get isLocked(): boolean {
    return this.invalidated;
  }

  recordFailure(): { locked: boolean; remaining: number } {
    this.failures += 1;
    if (this.failures >= this.maxAttempts) {
      this.invalidated = true;
    }
    return { locked: this.invalidated, remaining: this.remainingAttempts };
  }

  invalidate(): void {
    this.invalidated = true;
  }
}
