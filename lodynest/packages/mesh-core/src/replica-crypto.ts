import crypto from 'node:crypto';
import { encodeCanonicalCbor } from './cbor.ts';
import {
  fromBase64Url,
  hkdfSha256,
  openAead,
  openFromDeviceSecretBundle,
  sealAead,
  sealToDevicePublicBundle,
  sha256Hex,
  signDomainMessage,
  toBase64Url,
  verifyDomainMessage,
  type AeadBox,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
  type HybridSealedEnvelope,
} from './crypto.ts';
import {
  listAuthorizedGrantsForAccount,
  grantCoversSession,
} from './grants.ts';
import type { VerifiedDeviceState, VerifiedMeshState } from './ledger.ts';

export const REPLICA_META_DOMAIN = 'lodynest-mesh/replica-meta/v1\0';
export const REPLICA_CHUNK_DOMAIN = 'lodynest-mesh/replica-chunk/v1\0';
export const REPLICA_KEY_ENV_DOMAIN = 'lodynest-mesh/replica-key-env/v1\0';
export const REPLICA_ATTACHMENT_DOMAIN = 'lodynest-mesh/replica-attachment/v1\0';

export interface SessionReplicaKey {
  networkId: string;
  workspaceId: string;
  sessionId: string;
  resourceId: string;
  keyEpoch: number;
  /** Raw 32-byte symmetric key K_session (base64url). */
  keyBase64Url: string;
}

export interface WrappedSessionKeyEnvelope {
  networkId: string;
  resourceId: string;
  keyEpoch: number;
  recipientDeviceId: string;
  senderDeviceId: string;
  envelope: HybridSealedEnvelope;
  signature: string;
}

export interface SessionReplicaMetaCard {
  workspaceId: string;
  workspaceDisplayName: string;
  sessionId: string;
  title: string;
  hostDeviceId: string;
  executionEpoch: number;
  updatedAt: number;
  attachmentIds: string[];
}

export interface EncryptedReplicaRecord {
  networkId: string;
  resourceId: string;
  keyEpoch: number;
  kind: 'meta-card' | 'history-chunk';
  seq: number;
  senderDeviceId: string;
  box: AeadBox;
  signature: string;
}

export interface EncryptedAttachmentPayload {
  attachmentId: string;
  networkId: string;
  resourceId: string;
  keyEpoch: number;
  mimeType: string;
  sizeBytes: number;
  /** Random 32-byte file key encrypted inside the session context (base64url). */
  wrappedFileKey: AeadBox;
  /** AES-256-GCM encrypted file bytes. */
  ciphertextBox: AeadBox;
  sha256Plaintext: string;
  senderDeviceId?: string;
  signature?: string;
}

/**
 * Derives an opaque deterministic `resourceId` so the Replica server routes
 * storage strictly by opaque hash without ever seeing plaintext titles or
 * workspace structure.
 */
export function computeSessionResourceId(
  networkId: string,
  workspaceId: string,
  sessionId: string
): string {
  return sha256Hex(
    encodeCanonicalCbor({
      domain: 'lodynest-mesh/resource-id/v1',
      networkId,
      sessionId,
      workspaceId,
    })
  );
}

export function generateSessionReplicaKey(input: {
  networkId: string;
  workspaceId: string;
  sessionId: string;
  keyEpoch?: number;
}): SessionReplicaKey {
  const keyEpoch = input.keyEpoch ?? 1;
  if (!Number.isInteger(keyEpoch) || keyEpoch < 1) {
    throw new Error(`Invalid keyEpoch: ${keyEpoch}`);
  }
  return {
    networkId: input.networkId,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    resourceId: computeSessionResourceId(input.networkId, input.workspaceId, input.sessionId),
    keyEpoch,
    keyBase64Url: toBase64Url(crypto.randomBytes(32)),
  };
}

/**
 * Rotates `K_session` to `keyEpoch + 1` (e.g. immediately after revoking a grant
 * or removing a teammate so all future messages & attachments are cryptographically
 * unreadable to the revoked party).
 */
export function rotateSessionReplicaKey(current: SessionReplicaKey): SessionReplicaKey {
  return generateSessionReplicaKey({
    networkId: current.networkId,
    workspaceId: current.workspaceId,
    sessionId: current.sessionId,
    keyEpoch: current.keyEpoch + 1,
  });
}

function derivePurposeKey(sessionKey: SessionReplicaKey, purpose: 'meta' | 'chunk' | 'att-wrap'): Buffer {
  return hkdfSha256(
    fromBase64Url(sessionKey.keyBase64Url),
    `${sessionKey.networkId}:${sessionKey.resourceId}:${sessionKey.keyEpoch}`,
    `lodynest-mesh/k-session/${purpose}/v1`,
    32
  );
}

export function wrapSessionKeyForDevice(input: {
  sessionKey: SessionReplicaKey;
  recipientDeviceId: string;
  recipientBundle: DevicePublicKeyBundle;
  senderSecret: DeviceSecretKeyBundle;
}): WrappedSessionKeyEnvelope {
  const aad = encodeCanonicalCbor({
    keyEpoch: input.sessionKey.keyEpoch,
    networkId: input.sessionKey.networkId,
    recipientDeviceId: input.recipientDeviceId,
    resourceId: input.sessionKey.resourceId,
    senderDeviceId: input.senderSecret.deviceId,
  });
  const payload = encodeCanonicalCbor({
    key: fromBase64Url(input.sessionKey.keyBase64Url),
    keyEpoch: input.sessionKey.keyEpoch,
    sessionId: input.sessionKey.sessionId,
    workspaceId: input.sessionKey.workspaceId,
  });
  const envelope = sealToDevicePublicBundle(input.recipientBundle, payload, aad);
  const sigBody = encodeCanonicalCbor({
    aad,
    ciphertext: envelope.ciphertext,
    ephemeralX25519Pk: envelope.ephemeralX25519Pk,
    ...(envelope.mlKemCiphertext ? { mlKemCiphertext: envelope.mlKemCiphertext } : {}),
    nonce: envelope.nonce,
    suite: envelope.suite,
    tag: envelope.tag,
  });
  const signature = signDomainMessage(
    REPLICA_KEY_ENV_DOMAIN,
    sigBody,
    input.senderSecret.signSkPkcs8
  );
  return {
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    keyEpoch: input.sessionKey.keyEpoch,
    recipientDeviceId: input.recipientDeviceId,
    senderDeviceId: input.senderSecret.deviceId,
    envelope,
    signature,
  };
}

export function unwrapSessionKeyEnvelope(input: {
  wrapped: WrappedSessionKeyEnvelope;
  recipientSecret: DeviceSecretKeyBundle;
  senderSignPk: string;
}): SessionReplicaKey {
  if (input.wrapped.recipientDeviceId !== input.recipientSecret.deviceId) {
    throw new Error('Key envelope recipientDeviceId mismatch');
  }
  const aad = encodeCanonicalCbor({
    keyEpoch: input.wrapped.keyEpoch,
    networkId: input.wrapped.networkId,
    recipientDeviceId: input.wrapped.recipientDeviceId,
    resourceId: input.wrapped.resourceId,
    senderDeviceId: input.wrapped.senderDeviceId,
  });
  const sigBody = encodeCanonicalCbor({
    aad,
    ciphertext: input.wrapped.envelope.ciphertext,
    ephemeralX25519Pk: input.wrapped.envelope.ephemeralX25519Pk,
    ...(input.wrapped.envelope.mlKemCiphertext
      ? { mlKemCiphertext: input.wrapped.envelope.mlKemCiphertext }
      : {}),
    nonce: input.wrapped.envelope.nonce,
    suite: input.wrapped.envelope.suite,
    tag: input.wrapped.envelope.tag,
  });
  if (
    !verifyDomainMessage(
      REPLICA_KEY_ENV_DOMAIN,
      sigBody,
      input.wrapped.signature,
      input.senderSignPk
    )
  ) {
    throw new Error('Key envelope signature invalid');
  }

  const plainBytes = openFromDeviceSecretBundle(
    input.recipientSecret,
    input.wrapped.envelope,
    aad
  );
  const decoded = decodePlainKeyPayload(plainBytes);
  const expectedResourceId = computeSessionResourceId(
    input.wrapped.networkId,
    decoded.workspaceId,
    decoded.sessionId
  );
  if (expectedResourceId !== input.wrapped.resourceId || decoded.keyEpoch !== input.wrapped.keyEpoch) {
    throw new Error('Unwrapped session key does not match envelope resource binding');
  }
  return {
    networkId: input.wrapped.networkId,
    workspaceId: decoded.workspaceId,
    sessionId: decoded.sessionId,
    resourceId: input.wrapped.resourceId,
    keyEpoch: decoded.keyEpoch,
    keyBase64Url: toBase64Url(decoded.key),
  };
}

import { decodeCanonicalCbor } from './cbor.ts';

function decodePlainKeyPayload(bytes: Uint8Array): {
  workspaceId: string;
  sessionId: string;
  keyEpoch: number;
  key: Uint8Array;
} {
  const val = decodeCanonicalCbor(bytes) as Record<string, unknown>;
  if (
    typeof val.workspaceId !== 'string' ||
    typeof val.sessionId !== 'string' ||
    typeof val.keyEpoch !== 'number' ||
    !(val.key instanceof Uint8Array) ||
    val.key.byteLength !== 32
  ) {
    throw new Error('Malformed unwrapped K_session payload');
  }
  return {
    workspaceId: val.workspaceId,
    sessionId: val.sessionId,
    keyEpoch: val.keyEpoch,
    key: val.key,
  };
}

/**
 * Computes the exact set of active recipient devices that should receive a
 * wrapped `K_session` envelope:
 * - all active devices of the session's owner account, plus
 * - all active devices of teammates holding an active, non-expired `MeshGrant`
 *   covering `(workspaceId, sessionId)` for `hostDeviceId`.
 */
export function resolveAuthorizedReplicaRecipientDevices(input: {
  state: VerifiedMeshState;
  hostDeviceId: string;
  workspaceId: string;
  sessionId: string;
  nowWallMs: number;
}): VerifiedDeviceState[] {
  const hostDev = input.state.devices.get(input.hostDeviceId);
  if (!hostDev || !hostDev.active) return [];

  const authorizedAccountIds = new Set<string>([hostDev.accountId]);
  for (const acc of input.state.accounts.values()) {
    if (!acc.active || acc.accountId === hostDev.accountId) continue;
    const grants = listAuthorizedGrantsForAccount({
      state: input.state,
      hostDeviceId: input.hostDeviceId,
      granteeAccountId: acc.accountId,
      nowWallMs: input.nowWallMs,
    });
    if (grants.some((g) => g.capabilities.read && grantCoversSession(g, input.workspaceId, input.sessionId))) {
      authorizedAccountIds.add(acc.accountId);
    }
  }

  const devices: VerifiedDeviceState[] = [];
  for (const dev of input.state.devices.values()) {
    if (!dev.active) continue;
    if (dev.deviceClass === 'center') continue;
    if (!authorizedAccountIds.has(dev.accountId)) continue;
    devices.push(dev);
  }
  return devices;
}

export function sealReplicaMetaCard(input: {
  sessionKey: SessionReplicaKey;
  card: SessionReplicaMetaCard;
  seq: number;
  senderSecret: DeviceSecretKeyBundle;
}): EncryptedReplicaRecord {
  const key = derivePurposeKey(input.sessionKey, 'meta');
  const aad = encodeCanonicalCbor({
    keyEpoch: input.sessionKey.keyEpoch,
    kind: 'meta-card',
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    senderDeviceId: input.senderSecret.deviceId,
    seq: input.seq,
  });
  const plaintext = Buffer.from(JSON.stringify(input.card), 'utf8');
  const box = sealAead(key, plaintext, aad, 'aes-256-gcm');
  const sigBody = encodeCanonicalCbor({ aad, ciphertext: box.ciphertext, nonce: box.nonce, tag: box.tag });
  const signature = signDomainMessage(REPLICA_META_DOMAIN, sigBody, input.senderSecret.signSkPkcs8);
  return {
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    keyEpoch: input.sessionKey.keyEpoch,
    kind: 'meta-card',
    seq: input.seq,
    senderDeviceId: input.senderSecret.deviceId,
    box,
    signature,
  };
}

export function openReplicaMetaCard(input: {
  record: EncryptedReplicaRecord;
  sessionKey: SessionReplicaKey;
  senderSignPk: string;
}): SessionReplicaMetaCard {
  if (input.record.kind !== 'meta-card') {
    throw new Error('Expected meta-card record');
  }
  if (
    input.record.networkId !== input.sessionKey.networkId ||
    input.record.resourceId !== input.sessionKey.resourceId ||
    input.record.keyEpoch !== input.sessionKey.keyEpoch
  ) {
    throw new Error('Session key does not match replica record');
  }
  const aad = encodeCanonicalCbor({
    keyEpoch: input.record.keyEpoch,
    kind: 'meta-card',
    networkId: input.record.networkId,
    resourceId: input.record.resourceId,
    senderDeviceId: input.record.senderDeviceId,
    seq: input.record.seq,
  });
  const sigBody = encodeCanonicalCbor({
    aad,
    ciphertext: input.record.box.ciphertext,
    nonce: input.record.box.nonce,
    tag: input.record.box.tag,
  });
  if (!verifyDomainMessage(REPLICA_META_DOMAIN, sigBody, input.record.signature, input.senderSignPk)) {
    throw new Error('Replica meta-card signature invalid');
  }
  const key = derivePurposeKey(input.sessionKey, 'meta');
  const plain = openAead(key, input.record.box, aad);
  return JSON.parse(plain.toString('utf8')) as SessionReplicaMetaCard;
}

export function sealReplicaHistoryChunk(input: {
  sessionKey: SessionReplicaKey;
  chunkBytes: Uint8Array;
  seq: number;
  senderSecret: DeviceSecretKeyBundle;
}): EncryptedReplicaRecord {
  const key = derivePurposeKey(input.sessionKey, 'chunk');
  const aad = encodeCanonicalCbor({
    keyEpoch: input.sessionKey.keyEpoch,
    kind: 'history-chunk',
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    senderDeviceId: input.senderSecret.deviceId,
    seq: input.seq,
  });
  const box = sealAead(key, input.chunkBytes, aad, 'aes-256-gcm');
  const sigBody = encodeCanonicalCbor({ aad, ciphertext: box.ciphertext, nonce: box.nonce, tag: box.tag });
  const signature = signDomainMessage(REPLICA_CHUNK_DOMAIN, sigBody, input.senderSecret.signSkPkcs8);
  return {
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    keyEpoch: input.sessionKey.keyEpoch,
    kind: 'history-chunk',
    seq: input.seq,
    senderDeviceId: input.senderSecret.deviceId,
    box,
    signature,
  };
}

export function openReplicaHistoryChunk(input: {
  record: EncryptedReplicaRecord;
  sessionKey: SessionReplicaKey;
  senderSignPk: string;
}): Buffer {
  if (input.record.kind !== 'history-chunk') {
    throw new Error('Expected history-chunk record');
  }
  if (
    input.record.networkId !== input.sessionKey.networkId ||
    input.record.resourceId !== input.sessionKey.resourceId ||
    input.record.keyEpoch !== input.sessionKey.keyEpoch
  ) {
    throw new Error('Session key does not match replica history chunk');
  }
  const aad = encodeCanonicalCbor({
    keyEpoch: input.record.keyEpoch,
    kind: 'history-chunk',
    networkId: input.record.networkId,
    resourceId: input.record.resourceId,
    senderDeviceId: input.record.senderDeviceId,
    seq: input.record.seq,
  });
  const sigBody = encodeCanonicalCbor({
    aad,
    ciphertext: input.record.box.ciphertext,
    nonce: input.record.box.nonce,
    tag: input.record.box.tag,
  });
  if (!verifyDomainMessage(REPLICA_CHUNK_DOMAIN, sigBody, input.record.signature, input.senderSignPk)) {
    throw new Error('Replica history chunk signature invalid');
  }
  const key = derivePurposeKey(input.sessionKey, 'chunk');
  return openAead(key, input.record.box, aad);
}

/**
 * Encrypts an attachment with a fresh random 32-byte AES-256-GCM key wrapped
 * inside the session's `K_session` boundary (preserving single-session isolation).
 */
export function sealReplicaAttachment(input: {
  sessionKey: SessionReplicaKey;
  attachmentId: string;
  mimeType: string;
  bytes: Uint8Array;
  senderSecret?: DeviceSecretKeyBundle;
}): EncryptedAttachmentPayload {
  const fileKey = crypto.randomBytes(32);
  const fileAad = encodeCanonicalCbor({
    attachmentId: input.attachmentId,
    domain: REPLICA_ATTACHMENT_DOMAIN,
    keyEpoch: input.sessionKey.keyEpoch,
    mimeType: input.mimeType,
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    sizeBytes: input.bytes.byteLength,
  });
  const ciphertextBox = sealAead(fileKey, input.bytes, fileAad, 'aes-256-gcm');
  const wrapKey = derivePurposeKey(input.sessionKey, 'att-wrap');
  const wrappedFileKey = sealAead(wrapKey, fileKey, fileAad, 'aes-256-gcm');
  const sha256Plaintext = sha256Hex(input.bytes);
  let senderDeviceId: string | undefined;
  let signature: string | undefined;
  if (input.senderSecret) {
    senderDeviceId = input.senderSecret.deviceId;
    const sigBody = encodeCanonicalCbor({
      ciphertextBox: {
        alg: ciphertextBox.alg,
        ciphertext: ciphertextBox.ciphertext,
        nonce: ciphertextBox.nonce,
        tag: ciphertextBox.tag,
      },
      fileAad,
      senderDeviceId,
      sha256Plaintext,
      wrappedFileKey: {
        alg: wrappedFileKey.alg,
        ciphertext: wrappedFileKey.ciphertext,
        nonce: wrappedFileKey.nonce,
        tag: wrappedFileKey.tag,
      },
    });
    signature = signDomainMessage(REPLICA_ATTACHMENT_DOMAIN, sigBody, input.senderSecret.signSkPkcs8);
  }
  return {
    attachmentId: input.attachmentId,
    networkId: input.sessionKey.networkId,
    resourceId: input.sessionKey.resourceId,
    keyEpoch: input.sessionKey.keyEpoch,
    mimeType: input.mimeType,
    sizeBytes: input.bytes.byteLength,
    wrappedFileKey,
    ciphertextBox,
    sha256Plaintext,
    ...(senderDeviceId ? { senderDeviceId } : {}),
    ...(signature ? { signature } : {}),
  };
}

export function openReplicaAttachment(input: {
  payload: EncryptedAttachmentPayload;
  sessionKey: SessionReplicaKey;
  senderSignPk?: string;
  requireSignature?: boolean;
}): Buffer {
  if (
    input.payload.networkId !== input.sessionKey.networkId ||
    input.payload.resourceId !== input.sessionKey.resourceId ||
    input.payload.keyEpoch !== input.sessionKey.keyEpoch
  ) {
    throw new Error('Session key does not match attachment resource/epoch');
  }
  const fileAad = encodeCanonicalCbor({
    attachmentId: input.payload.attachmentId,
    domain: REPLICA_ATTACHMENT_DOMAIN,
    keyEpoch: input.payload.keyEpoch,
    mimeType: input.payload.mimeType,
    networkId: input.payload.networkId,
    resourceId: input.payload.resourceId,
    sizeBytes: input.payload.sizeBytes,
  });
  if (input.requireSignature || input.senderSignPk) {
    if (!input.payload.senderDeviceId || !input.payload.signature || !input.senderSignPk) {
      throw new Error('Attachment signature missing or sender public key unavailable');
    }
    const sigBody = encodeCanonicalCbor({
      ciphertextBox: {
        alg: input.payload.ciphertextBox.alg,
        ciphertext: input.payload.ciphertextBox.ciphertext,
        nonce: input.payload.ciphertextBox.nonce,
        tag: input.payload.ciphertextBox.tag,
      },
      fileAad,
      senderDeviceId: input.payload.senderDeviceId,
      sha256Plaintext: input.payload.sha256Plaintext,
      wrappedFileKey: {
        alg: input.payload.wrappedFileKey.alg,
        ciphertext: input.payload.wrappedFileKey.ciphertext,
        nonce: input.payload.wrappedFileKey.nonce,
        tag: input.payload.wrappedFileKey.tag,
      },
    });
    if (!verifyDomainMessage(REPLICA_ATTACHMENT_DOMAIN, sigBody, input.payload.signature, input.senderSignPk)) {
      throw new Error('Replica attachment signature invalid');
    }
  }
  const wrapKey = derivePurposeKey(input.sessionKey, 'att-wrap');
  const fileKey = openAead(wrapKey, input.payload.wrappedFileKey, fileAad);
  const plain = openAead(fileKey, input.payload.ciphertextBox, fileAad);
  if (sha256Hex(plain) !== input.payload.sha256Plaintext) {
    throw new Error('Attachment plaintext checksum mismatch');
  }
  return plain;
}
