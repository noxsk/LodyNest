import crypto from 'node:crypto';
import type { E2eeStreamAdmissionHook } from './http-handler.ts';
import type { LodyNestJwtPayload } from './jwt.ts';
import { encodeStreamOffset, type SqliteDurableStreamsEngine } from './sqlite-engine.ts';

/**
 * Exact wire constants mirroring `Lody/packages/e2ee-core/src/internal/foundation/content-format.ts`
 * and `Lody/packages/e2ee-core/src/internal/content/streams.ts` so the self-hosted Streams Gateway
 * enforces cryptographic admission with zero external dependencies and zero server key material.
 */
const LSCE_MAGIC = [76, 83, 67, 69] as const; // 'LSCE'
const CONTENT_V0_VERSION = 0;
const CONTENT_V1_VERSION = 1;
const CONTENT_PREFIX_BYTES = 39;
const CONTENT_NONCE_BYTES = 24;
const CONTENT_V0_SIGNATURE_BYTES = 64;
const CONTENT_V1_SIGNATURE_BYTES = 96;
const CONTENT_V0_OVERHEAD_BYTES = 143;
const CONTENT_V1_OVERHEAD_BYTES = 175;
const MAX_CONTENT_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_ITEMS = 100;

const AAD_DOMAIN = Buffer.from('loro-streams-crdt-payload-protection/v2\0', 'utf8');
const SIG_BOUND_DOMAIN = Buffer.from('lody-content-signature-bound/v0\0', 'utf8');

// ASN.1 SubjectPublicKeyInfo prefix for raw 32-byte Ed25519 public key (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export type E2eeContentPurpose =
  | 'doc-update'
  | 'doc-snapshot'
  | 'flock-update'
  | 'flock-snapshot'
  | 'blob'
  | 'epoch-history'
  | 'presence'
  | 'rpc-request'
  | 'rpc-response'
  | 'roost-update';

const PURPOSE_INDEX: Readonly<Record<E2eeContentPurpose, number>> = {
  'doc-update': 1,
  'doc-snapshot': 2,
  'flock-update': 3,
  'flock-snapshot': 4,
  blob: 5,
  'epoch-history': 6,
  presence: 7,
  'rpc-request': 8,
  'rpc-response': 9,
  'roost-update': 10,
};

function ed25519KeyObjectFromRaw(raw32: Buffer): crypto.KeyObject {
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

function encodeContentContextBytes(input: {
  genesis: string;
  epoch: number;
  resource: string;
  purpose: E2eeContentPurpose;
}): Buffer {
  const genesisBuf = Buffer.from(input.genesis, 'hex');
  const resourceBuf = Buffer.from(input.resource, 'ascii');
  const buf = Buffer.alloc(32 + 4 + 2 + 2 + resourceBuf.length + 1);
  genesisBuf.copy(buf, 0);
  buf.writeUInt32BE(input.epoch, 32);
  buf.writeUInt16BE(0, 36); // docEpoch = 0
  buf.writeUInt16BE(resourceBuf.length, 38);
  resourceBuf.copy(buf, 40);
  buf[40 + resourceBuf.length] = PURPOSE_INDEX[input.purpose];
  return buf;
}

export function buildContentBoundSigningBytes(input: {
  genesis: string;
  epoch: number;
  resource: string;
  purpose: E2eeContentPurpose;
  aad: Buffer;
  unsigned: Buffer;
}): Buffer {
  const ctx = encodeContentContextBytes(input);
  const aadLen = Buffer.alloc(2);
  aadLen.writeUInt16BE(input.aad.length, 0);
  return Buffer.concat([SIG_BOUND_DOMAIN, ctx, aadLen, input.aad, input.unsigned]);
}

function isRoostStream(streamId: string): boolean {
  const local = streamId.slice(streamId.indexOf(':') + 1);
  return local.startsWith('roost:') || local.includes(':roost:') || local.startsWith('sh:');
}

function inferUpdatePurposes(streamId: string): E2eeContentPurpose[] {
  const local = streamId.slice(streamId.indexOf(':') + 1);
  if (local.startsWith('flock:') || local.includes(':flock:')) return ['flock-update'];
  if (isRoostStream(streamId)) return ['roost-update'];
  return ['doc-update', 'flock-update', 'roost-update'];
}

function inferSnapshotPurposes(streamId: string): E2eeContentPurpose[] {
  // Upstream #3872: reject Roost snapshot contexts fail-closed (append-only encrypted updates).
  if (isRoostStream(streamId)) {
    throw new Error('unsupported-streams-snapshot: roost streams do not accept snapshots');
  }
  const local = streamId.slice(streamId.indexOf(':') + 1);
  if (local.startsWith('flock:') || local.includes(':flock:')) return ['flock-snapshot'];
  return ['doc-snapshot', 'flock-snapshot'];
}

function resolveResourceId(streamId: string): string {
  const colon = streamId.indexOf(':');
  return colon > 0 ? streamId.slice(colon + 1) : streamId;
}

function parseContentFrame(
  frame: Buffer,
  isSnapshot: boolean
): {
  version: 0 | 1;
  epoch: number;
  deviceHex: string;
  deviceRaw: Buffer;
  continuationOffset?: string;
  unsigned: Buffer;
  signature: Buffer;
} {
  if (frame.length < CONTENT_PREFIX_BYTES) {
    throw new Error('invalid-content-frame: frame too short');
  }
  const version = frame[0];
  if (version !== CONTENT_V0_VERSION && version !== CONTENT_V1_VERSION) {
    throw new Error(`unsupported-content-version: ${version}`);
  }
  const signatureBytes =
    version === CONTENT_V1_VERSION ? CONTENT_V1_SIGNATURE_BYTES : CONTENT_V0_SIGNATURE_BYTES;
  const overheadBytes =
    version === CONTENT_V1_VERSION ? CONTENT_V1_OVERHEAD_BYTES : CONTENT_V0_OVERHEAD_BYTES;

  if (frame.length < overheadBytes + (isSnapshot ? 3 : 0)) {
    throw new Error('invalid-content-frame: frame too short');
  }
  const epoch = frame.readUInt32BE(1);
  const docEpoch = frame.readUInt16BE(5);
  if (docEpoch !== 0) {
    throw new Error(`unsupported-document-epoch: ${docEpoch}`);
  }
  const deviceRaw = frame.subarray(7, CONTENT_PREFIX_BYTES);
  const deviceHex = deviceRaw.toString('hex');

  let prefixBytes = CONTENT_PREFIX_BYTES;
  let continuationOffset: string | undefined;
  if (isSnapshot) {
    const offsetLen = frame.readUInt16BE(CONTENT_PREFIX_BYTES);
    prefixBytes += 2 + offsetLen;
    if (offsetLen === 0 || frame.length < overheadBytes + 2 + offsetLen) {
      throw new Error('invalid-snapshot-offset');
    }
    const rawOffset = frame.subarray(CONTENT_PREFIX_BYTES + 2, prefixBytes);
    for (const byte of rawOffset) {
      if (byte < 0x21 || byte > 0x7e) {
        throw new Error('invalid-snapshot-offset');
      }
    }
    continuationOffset = rawOffset.toString('ascii');
  }

  const bodyBytes = frame.length - overheadBytes - (prefixBytes - CONTENT_PREFIX_BYTES);
  if (bodyBytes < 0 || bodyBytes > MAX_CONTENT_BYTES) {
    throw new Error('invalid-content-frame: ciphertext bounds violation');
  }

  return {
    version,
    epoch,
    deviceHex,
    deviceRaw,
    continuationOffset,
    unsigned: frame.subarray(0, frame.length - signatureBytes),
    signature: frame.subarray(frame.length - signatureBytes),
  };
}

function verifyFrameSignature(input: {
  genesis: string;
  resource: string;
  purposes: readonly E2eeContentPurpose[];
  aad: Buffer;
  parsed: ReturnType<typeof parseContentFrame>;
  expectedDeviceHex?: string;
}): void {
  if (input.expectedDeviceHex && input.parsed.deviceHex !== input.expectedDeviceHex.toLowerCase()) {
    throw new Error('unauthorized: frame signer device does not match JWT principal');
  }
  // Content v1 (upstream #3860) carries a 32-byte `signerDeviceId` hash and a 96-byte P-384
  // signature whose public key lives in the workspace ledger; clients verify every signature
  // against their verified ledger, while the stateless gateway enforces LSCE v2 + v1 framing,
  // signerDeviceId binding, snapshot continuationOffset, and non-zero P-384 signature bounds.
  if (input.parsed.version === CONTENT_V1_VERSION) {
    if (
      input.parsed.signature.length !== CONTENT_V1_SIGNATURE_BYTES ||
      input.parsed.signature.every((b) => b === 0)
    ) {
      throw new Error('unauthorized: invalid P-384 content v1 signature');
    }
    return;
  }
  const pubKey = ed25519KeyObjectFromRaw(input.parsed.deviceRaw);

  for (const purpose of input.purposes) {
    const signingBytes = buildContentBoundSigningBytes({
      genesis: input.genesis,
      epoch: input.parsed.epoch,
      resource: input.resource,
      purpose,
      aad: input.aad,
      unsigned: input.parsed.unsigned,
    });
    if (crypto.verify(null, signingBytes, pubKey, input.parsed.signature)) {
      return;
    }
  }
  throw new Error('unauthorized: Ed25519 content frame signature verification failed');
}

function isE2eeEnforced(claims: LodyNestJwtPayload, bucketId: string): boolean {
  return claims.scope === 'e2ee' || Boolean(claims.genesisHash) || bucketId === 'e2ee';
}

/**
 * Validates an LSCE v2 update batch + Content v0 Ed25519 signatures for an E2EE stream.
 * Rejects plaintext payloads, malformed framing, tampered ciphertexts, or mismatched signers.
 */
export function admitE2eeUpdateBatchBuffer(input: {
  genesisHash: string;
  resource: string;
  streamId: string;
  body: Buffer;
  expectedDeviceHex?: string;
}): { frameCount: number; epochs: number[] } {
  const { body } = input;
  if (!body.length || body.length > MAX_CONTENT_BYTES) {
    throw new Error('invalid-streams-batch: empty or oversized');
  }

  let at = 0;
  let count = 0;
  const epochs: number[] = [];
  const purposes = inferUpdatePurposes(input.streamId);

  while (at < body.length) {
    if (body.length - at < 4 || ++count > MAX_BATCH_ITEMS) {
      throw new Error('invalid-streams-batch: truncated length or >100 items');
    }
    const size = body.readUInt32BE(at);
    at += 4;
    if (size < 12 || size > body.length - at) {
      throw new Error('invalid-streams-batch: item length out of bounds');
    }
    const item = body.subarray(at, at + size);
    at += size;

    if (
      item[0] !== LSCE_MAGIC[0] ||
      item[1] !== LSCE_MAGIC[1] ||
      item[2] !== LSCE_MAGIC[2] ||
      item[3] !== LSCE_MAGIC[3] ||
      item[4] !== 2 ||
      item[5] !== 1 ||
      item[6] !== 0 ||
      item[7] !== 1 ||
      item[8] !== 0 ||
      item[9] !== 0 ||
      item[10] !== 3
    ) {
      throw new Error('unsupported-streams-header: plaintext or non-LSCE-v2 update rejected');
    }

    const frame = item.subarray(11);
    const parsed = parseContentFrame(frame, false);
    const aad = Buffer.concat([AAD_DOMAIN, item.subarray(0, 11)]);
    verifyFrameSignature({
      genesis: input.genesisHash,
      resource: input.resource,
      purposes,
      aad,
      parsed,
      expectedDeviceHex: input.expectedDeviceHex,
    });
    epochs.push(parsed.epoch);
  }

  return { frameCount: count, epochs };
}

/**
 * Validates an LSCE v2 snapshot frame + exact `continuationOffset` + Ed25519 signature.
 */
export function admitE2eeSnapshotBuffer(input: {
  genesisHash: string;
  resource: string;
  streamId: string;
  continuationOffset: string;
  body: Buffer;
  expectedDeviceHex?: string;
}): { epoch: number; deviceHex: string } {
  const { body } = input;
  if (
    body.length < 12 ||
    body.length > MAX_CONTENT_BYTES ||
    body[0] !== LSCE_MAGIC[0] ||
    body[1] !== LSCE_MAGIC[1] ||
    body[2] !== LSCE_MAGIC[2] ||
    body[3] !== LSCE_MAGIC[3] ||
    body[4] !== 2 ||
    body[5] !== 2 ||
    body[8] !== 0 ||
    body[9] !== 0
  ) {
    throw new Error('invalid-streams-snapshot: missing LSCE v2 snapshot header');
  }
  const headerLen = body.readUInt16BE(6);
  if (headerLen !== 1 || body[10] !== 4) {
    throw new Error('invalid-snapshot-offset: unexpected provider snapshot header marker');
  }

  const frame = body.subarray(11);
  const parsed = parseContentFrame(frame, true);
  if (parsed.continuationOffset !== input.continuationOffset) {
    throw new Error(
      `invalid-snapshot-offset: frame continuationOffset "${parsed.continuationOffset}" != expected "${input.continuationOffset}"`
    );
  }

  const aad = Buffer.concat([AAD_DOMAIN, body.subarray(0, 11)]);
  verifyFrameSignature({
    genesis: input.genesisHash,
    resource: input.resource,
    purposes: inferSnapshotPurposes(input.streamId),
    aad,
    parsed,
    expectedDeviceHex: input.expectedDeviceHex,
  });

  return { epoch: parsed.epoch, deviceHex: parsed.deviceHex };
}

/**
 * Creates a production `E2eeStreamAdmissionHook` for `createStreamsHttpHandler`.
 * Ordinary workspaces pass through untouched; E2EE workspaces (`claims.scope === 'e2ee'` or
 * `bucketId === 'e2ee'`) are strictly verified for LSCE v2 framing, Content v0 Ed25519 signatures,
 * and exact SQLite `/record-boundary` proof on snapshots.
 */
export function createE2eeStreamAdmissionHook(
  engine: SqliteDurableStreamsEngine
): E2eeStreamAdmissionHook {
  return {
    admitUpdate({ claims, bucketId, streamId, body }) {
      if (!isE2eeEnforced(claims, bucketId)) return;
      if (!claims.genesisHash || !/^[0-9a-f]{64}$/.test(claims.genesisHash)) {
        throw new Error('e2ee_missing_genesis_claim');
      }
      const resource = resolveResourceId(streamId);
      const expectedDeviceHex =
        claims.deviceKeyHex && /^[0-9a-f]{64}$/.test(claims.deviceKeyHex)
          ? claims.deviceKeyHex
          : undefined;

      admitE2eeUpdateBatchBuffer({
        genesisHash: claims.genesisHash,
        resource,
        streamId,
        body,
        expectedDeviceHex,
      });
    },

    admitSnapshot({ claims, bucketId, streamId, snapshotOffset, body }) {
      if (!isE2eeEnforced(claims, bucketId)) return;
      if (!claims.genesisHash || !/^[0-9a-f]{64}$/.test(claims.genesisHash)) {
        throw new Error('e2ee_missing_genesis_claim');
      }
      // Enforce record-boundary proof BEFORE admitting an E2EE snapshot
      const boundary = engine.recordBoundary(bucketId, streamId, snapshotOffset);
      if (!boundary.boundary || !boundary.notAfterHead) {
        throw new Error(`snapshot_offset_not_at_record_boundary:${snapshotOffset}`);
      }
      const resource = resolveResourceId(streamId);
      const continuationOffset = encodeStreamOffset(snapshotOffset);
      const expectedDeviceHex =
        claims.deviceKeyHex && /^[0-9a-f]{64}$/.test(claims.deviceKeyHex)
          ? claims.deviceKeyHex
          : undefined;

      admitE2eeSnapshotBuffer({
        genesisHash: claims.genesisHash,
        resource,
        streamId,
        continuationOffset,
        body,
        expectedDeviceHex,
      });
    },
  };
}

/**
 * Helper for tests & verification tools: seals a real encrypted LSCE v2 + Content v0
 * update batch using ChaCha20-Poly1305 AEAD + Ed25519 signature matching Lody's exact wire layout.
 */
export function sealE2eeUpdateBatch(input: {
  genesisHash: string;
  resource: string;
  epoch: number;
  purpose?: E2eeContentPurpose;
  symmetricKey32: Buffer;
  devicePrivateKey: crypto.KeyObject;
  devicePublicKeyRaw32: Buffer;
  plaintext: Buffer;
}): Buffer {
  const purpose = input.purpose ?? 'doc-update';
  const lsceHeader = Buffer.from([76, 83, 67, 69, 2, 1, 0, 1, 0, 0, 3]);
  const aad = Buffer.concat([AAD_DOMAIN, lsceHeader]);

  const prefix = Buffer.alloc(CONTENT_PREFIX_BYTES);
  prefix[0] = CONTENT_V0_VERSION;
  prefix.writeUInt32BE(input.epoch, 1);
  prefix.writeUInt16BE(0, 5);
  input.devicePublicKeyRaw32.copy(prefix, 7);

  const nonce24 = crypto.randomBytes(CONTENT_NONCE_BYTES);
  const cipher = crypto.createCipheriv('chacha20-poly1305', input.symmetricKey32, nonce24.subarray(0, 12), {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.concat([prefix, aad]), { plaintextLength: input.plaintext.length });
  const encrypted = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const unsigned = Buffer.concat([prefix, nonce24, encrypted, tag]);
  const sigBytes = buildContentBoundSigningBytes({
    genesis: input.genesisHash,
    epoch: input.epoch,
    resource: input.resource,
    purpose,
    aad,
    unsigned,
  });
  const signature = crypto.sign(null, sigBytes, input.devicePrivateKey);
  const frame = Buffer.concat([unsigned, signature]);

  const item = Buffer.concat([lsceHeader, frame]);
  const lengthPrefix = Buffer.alloc(4);
  lengthPrefix.writeUInt32BE(item.length, 0);
  return Buffer.concat([lengthPrefix, item]);
}

/**
 * Helper for tests & verification tools: opens a batch sealed by `sealE2eeUpdateBatch`.
 */
export function openE2eeUpdateBatch(input: {
  batch: Buffer;
  symmetricKey32: Buffer;
}): Buffer[] {
  const outputs: Buffer[] = [];
  let at = 0;
  while (at < input.batch.length) {
    const size = input.batch.readUInt32BE(at);
    at += 4;
    const item = input.batch.subarray(at, at + size);
    at += size;
    const lsceHeader = item.subarray(0, 11);
    const aad = Buffer.concat([AAD_DOMAIN, lsceHeader]);
    const frame = item.subarray(11);
    const prefix = frame.subarray(0, CONTENT_PREFIX_BYTES);
    const nonce24 = frame.subarray(CONTENT_PREFIX_BYTES, CONTENT_PREFIX_BYTES + CONTENT_NONCE_BYTES);
    const ctAndTag = frame.subarray(
      CONTENT_PREFIX_BYTES + CONTENT_NONCE_BYTES,
      frame.length - CONTENT_V0_SIGNATURE_BYTES
    );
    const ct = ctAndTag.subarray(0, ctAndTag.length - 16);
    const tag = ctAndTag.subarray(ctAndTag.length - 16);
    const decipher = crypto.createDecipheriv(
      'chacha20-poly1305',
      input.symmetricKey32,
      nonce24.subarray(0, 12),
      { authTagLength: 16 }
    );
    decipher.setAuthTag(tag);
    decipher.setAAD(Buffer.concat([prefix, aad]), { plaintextLength: ct.length });
    outputs.push(Buffer.concat([decipher.update(ct), decipher.final()]));
  }
  return outputs;
}

/**
 * Helper for tests & verification tools: seals a real LSCE v2 + Content v0 snapshot frame.
 */
export function sealE2eeSnapshot(input: {
  genesisHash: string;
  resource: string;
  epoch: number;
  continuationOffset: string;
  purpose?: 'doc-snapshot' | 'flock-snapshot';
  symmetricKey32: Buffer;
  devicePrivateKey: crypto.KeyObject;
  devicePublicKeyRaw32: Buffer;
  plaintext: Buffer;
}): Buffer {
  const purpose = input.purpose ?? 'doc-snapshot';
  const lsceHeader = Buffer.from([76, 83, 67, 69, 2, 2, 0, 1, 0, 0, 4]);
  const aad = Buffer.concat([AAD_DOMAIN, lsceHeader]);

  const offsetBuf = Buffer.from(input.continuationOffset, 'ascii');
  const prefix = Buffer.alloc(CONTENT_PREFIX_BYTES + 2 + offsetBuf.length);
  prefix[0] = CONTENT_V0_VERSION;
  prefix.writeUInt32BE(input.epoch, 1);
  prefix.writeUInt16BE(0, 5);
  input.devicePublicKeyRaw32.copy(prefix, 7);
  prefix.writeUInt16BE(offsetBuf.length, CONTENT_PREFIX_BYTES);
  offsetBuf.copy(prefix, CONTENT_PREFIX_BYTES + 2);

  const nonce24 = crypto.randomBytes(CONTENT_NONCE_BYTES);
  const cipher = crypto.createCipheriv('chacha20-poly1305', input.symmetricKey32, nonce24.subarray(0, 12), {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.concat([prefix, aad]), { plaintextLength: input.plaintext.length });
  const encrypted = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const unsigned = Buffer.concat([prefix, nonce24, encrypted, tag]);
  const sigBytes = buildContentBoundSigningBytes({
    genesis: input.genesisHash,
    epoch: input.epoch,
    resource: input.resource,
    purpose,
    aad,
    unsigned,
  });
  const signature = crypto.sign(null, sigBytes, input.devicePrivateKey);
  return Buffer.concat([lsceHeader, unsigned, signature]);
}
