import crypto from 'node:crypto';
import { encodeCanonicalCbor } from './cbor.ts';

export type MeshKemSuite = 'mlkem768-x25519-v1' | 'x25519-v1';

export interface DevicePublicKeyBundle {
  /** Ed25519 signing public key (32 raw bytes, base64url). */
  signPk: string;
  /** X25519 encryption public key (32 raw bytes, base64url). */
  x25519Pk: string;
  /** Optional ML-KEM-768 SPKI DER public key (base64url) when PQ KEM is supported. */
  mlKemPk?: string;
  /** Encryption suite advertised by this bundle. */
  kemSuite: MeshKemSuite;
  /** Ed25519 transport public key (32 raw bytes, base64url) for mTLS / duplex link identity. */
  transportPk: string;
}

export interface DeviceSecretKeyBundle {
  deviceId: string;
  publicBundle: DevicePublicKeyBundle;
  /** Ed25519 signing private key PKCS8 DER (base64url). */
  signSkPkcs8: string;
  /** X25519 private key PKCS8 DER (base64url). */
  x25519SkPkcs8: string;
  /** Optional ML-KEM-768 private key PKCS8 DER (base64url). */
  mlKemSkPkcs8?: string;
  /** Ed25519 transport private key PKCS8 DER (base64url). */
  transportSkPkcs8: string;
}

export interface HybridSealedEnvelope {
  suite: MeshKemSuite;
  /** Ephemeral X25519 public key (32 raw bytes, base64url). */
  ephemeralX25519Pk: string;
  /** ML-KEM-768 ciphertext (1088 bytes, base64url), present for `mlkem768-x25519-v1`. */
  mlKemCiphertext?: string;
  /** 12-byte ChaCha20-Poly1305 nonce (base64url). */
  nonce: string;
  /** Ciphertext (base64url). */
  ciphertext: string;
  /** 16-byte AEAD tag (base64url). */
  tag: string;
}

export interface AeadBox {
  alg: 'chacha20-poly1305' | 'aes-256-gcm';
  nonce: string;
  ciphertext: string;
  tag: string;
}

export interface RecoveryKitFile {
  version: 1;
  networkId: string;
  accountId: string;
  kdf: 'argon2id' | 'scrypt';
  salt: string;
  params: Record<string, number>;
  sealed: AeadBox;
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

let cachedMlKemSupport: boolean | null = null;

export function supportsNativeMlKem768(): boolean {
  if (cachedMlKemSupport !== null) return cachedMlKemSupport;
  try {
    const c = crypto as unknown as {
      encapsulate?: unknown;
      decapsulate?: unknown;
    };
    if (typeof c.encapsulate !== 'function' || typeof c.decapsulate !== 'function') {
      cachedMlKemSupport = false;
      return false;
    }
    crypto.generateKeyPairSync('ml-kem-768' as unknown as 'ed25519');
    cachedMlKemSupport = true;
  } catch {
    cachedMlKemSupport = false;
  }
  return cachedMlKemSupport;
}

let cachedArgon2Support: boolean | null = null;

export function supportsNativeArgon2(): boolean {
  if (cachedArgon2Support !== null) return cachedArgon2Support;
  const c = crypto as unknown as {
    argon2Sync?: (
      alg: string,
      opts: {
        message: Buffer;
        nonce: Buffer;
        parallelism: number;
        tagLength: number;
        memory: number;
        passes: number;
      }
    ) => Buffer;
  };
  if (typeof c.argon2Sync !== 'function') {
    cachedArgon2Support = false;
    return false;
  }
  try {
    c.argon2Sync('argon2id', {
      message: Buffer.from('probe'),
      nonce: Buffer.alloc(8, 1),
      parallelism: 1,
      tagLength: 16,
      memory: 64,
      passes: 1,
    });
    cachedArgon2Support = true;
  } catch {
    // BoringSSL-backed runtimes (e.g. Electron) expose argon2Sync but throw ERR_CRYPTO_ARGON2_NOT_SUPPORTED
    cachedArgon2Support = false;
  }
  return cachedArgon2Support;
}

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export function fromBase64Url(encoded: string): Buffer {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]*$/.test(encoded)) {
    throw new Error('Invalid base64url string');
  }
  if (encoded.length === 0) {
    return Buffer.alloc(0);
  }
  return Buffer.from(encoded, 'base64url');
}

export function sha256(data: Uint8Array | string): Buffer {
  return crypto.createHash('sha256').update(data).digest();
}

export function sha256Hex(data: Uint8Array | string): string {
  return sha256(data).toString('hex');
}

export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array | string,
  info: Uint8Array | string,
  length: number
): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(ikm),
      typeof salt === 'string' ? Buffer.from(salt, 'utf8') : Buffer.from(salt),
      typeof info === 'string' ? Buffer.from(info, 'utf8') : Buffer.from(info),
      length
    )
  );
}

function extractRawEd25519Pub(publicKey: crypto.KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  if (spki.length !== 44 || !spki.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    throw new Error('Unexpected Ed25519 SPKI encoding');
  }
  return spki.subarray(12);
}

function importRawEd25519Pub(raw: Uint8Array): crypto.KeyObject {
  if (raw.byteLength !== 32) {
    throw new Error(`Invalid Ed25519 public key length: ${raw.byteLength}`);
  }
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw)]);
  return crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
}

function extractRawX25519Pub(publicKey: crypto.KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  if (spki.length !== 44 || !spki.subarray(0, 12).equals(X25519_SPKI_PREFIX)) {
    throw new Error('Unexpected X25519 SPKI encoding');
  }
  return spki.subarray(12);
}

function importRawX25519Pub(raw: Uint8Array): crypto.KeyObject {
  if (raw.byteLength !== 32) {
    throw new Error(`Invalid X25519 public key length: ${raw.byteLength}`);
  }
  const spki = Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(raw)]);
  return crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
}

/**
 * Computes the canonical 32-byte lowercase hex `deviceId` over the full
 * device public key bundle (`signPk || encPk || transportPk`).
 * Rotating ANY key produces a distinct `deviceId`.
 */
export function computeDeviceId(bundle: DevicePublicKeyBundle): string {
  const encoded = encodeCanonicalCbor({
    kemSuite: bundle.kemSuite,
    ...(bundle.mlKemPk ? { mlKemPk: fromBase64Url(bundle.mlKemPk) } : {}),
    signPk: fromBase64Url(bundle.signPk),
    transportPk: fromBase64Url(bundle.transportPk),
    x25519Pk: fromBase64Url(bundle.x25519Pk),
  });
  return sha256Hex(Buffer.concat([Buffer.from('lodynest-mesh/device-id/v1\0'), encoded]));
}

export function formatShortDeviceFingerprint(deviceIdHex: string): string {
  const clean = deviceIdHex.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
}

export function generateDeviceKeyBundle(options?: { allowPq?: boolean }): DeviceSecretKeyBundle {
  const signPair = crypto.generateKeyPairSync('ed25519');
  const x25519Pair = crypto.generateKeyPairSync('x25519');
  const transportPair = crypto.generateKeyPairSync('ed25519');

  const usePq = (options?.allowPq ?? true) && supportsNativeMlKem768();
  let mlKemPk: string | undefined;
  let mlKemSkPkcs8: string | undefined;
  if (usePq) {
    const mlKemPair = crypto.generateKeyPairSync('ml-kem-768' as unknown as 'ed25519');
    mlKemPk = toBase64Url(mlKemPair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer);
    mlKemSkPkcs8 = toBase64Url(
      mlKemPair.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer
    );
  }

  const publicBundle: DevicePublicKeyBundle = {
    signPk: toBase64Url(extractRawEd25519Pub(signPair.publicKey)),
    x25519Pk: toBase64Url(extractRawX25519Pub(x25519Pair.publicKey)),
    ...(mlKemPk ? { mlKemPk } : {}),
    kemSuite: usePq ? 'mlkem768-x25519-v1' : 'x25519-v1',
    transportPk: toBase64Url(extractRawEd25519Pub(transportPair.publicKey)),
  };

  return {
    deviceId: computeDeviceId(publicBundle),
    publicBundle,
    signSkPkcs8: toBase64Url(
      signPair.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer
    ),
    x25519SkPkcs8: toBase64Url(
      x25519Pair.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer
    ),
    ...(mlKemSkPkcs8 ? { mlKemSkPkcs8 } : {}),
    transportSkPkcs8: toBase64Url(
      transportPair.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer
    ),
  };
}

export function signDomainMessage(
  domain: string,
  payload: Uint8Array,
  ed25519PrivateKeyPkcs8Base64Url: string
): string {
  const key = crypto.createPrivateKey({
    key: fromBase64Url(ed25519PrivateKeyPkcs8Base64Url),
    format: 'der',
    type: 'pkcs8',
  });
  const msg = Buffer.concat([Buffer.from(domain, 'utf8'), Buffer.from(payload)]);
  const sig = crypto.sign(null, msg, key);
  return toBase64Url(sig);
}

export function verifyDomainMessage(
  domain: string,
  payload: Uint8Array,
  signatureBase64Url: string,
  ed25519PublicKeyRawBase64Url: string
): boolean {
  try {
    const rawPub = fromBase64Url(ed25519PublicKeyRawBase64Url);
    const sig = fromBase64Url(signatureBase64Url);
    if (rawPub.length !== 32 || sig.length !== 64) return false;
    const pubKey = importRawEd25519Pub(rawPub);
    const msg = Buffer.concat([Buffer.from(domain, 'utf8'), Buffer.from(payload)]);
    return crypto.verify(null, msg, pubKey, sig);
  } catch {
    return false;
  }
}

export const POSSESSION_DOMAIN = 'lodynest-mesh/possess/v1\0';

/**
 * Generates dual proof-of-possession signatures proving the device holds BOTH
 * its signing private key and its transport private key, bound to `(networkId, accountId, deviceId)`.
 */
export function createDevicePossessionProof(input: {
  networkId: string;
  accountId: string;
  secretBundle: DeviceSecretKeyBundle;
}): { signProof: string; transportProof: string } {
  const body = encodeCanonicalCbor({
    accountId: input.accountId,
    deviceId: input.secretBundle.deviceId,
    networkId: input.networkId,
    signPk: input.secretBundle.publicBundle.signPk,
    transportPk: input.secretBundle.publicBundle.transportPk,
    x25519Pk: input.secretBundle.publicBundle.x25519Pk,
  });
  return {
    signProof: signDomainMessage(POSSESSION_DOMAIN, body, input.secretBundle.signSkPkcs8),
    transportProof: signDomainMessage(POSSESSION_DOMAIN, body, input.secretBundle.transportSkPkcs8),
  };
}

export function verifyDevicePossessionProof(input: {
  networkId: string;
  accountId: string;
  publicBundle: DevicePublicKeyBundle;
  proof: { signProof: string; transportProof: string };
}): boolean {
  const deviceId = computeDeviceId(input.publicBundle);
  const body = encodeCanonicalCbor({
    accountId: input.accountId,
    deviceId,
    networkId: input.networkId,
    signPk: input.publicBundle.signPk,
    transportPk: input.publicBundle.transportPk,
    x25519Pk: input.publicBundle.x25519Pk,
  });
  return (
    verifyDomainMessage(POSSESSION_DOMAIN, body, input.proof.signProof, input.publicBundle.signPk) &&
    verifyDomainMessage(
      POSSESSION_DOMAIN,
      body,
      input.proof.transportProof,
      input.publicBundle.transportPk
    )
  );
}

export function sealAead(
  key32: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
  alg: 'chacha20-poly1305' | 'aes-256-gcm' = 'aes-256-gcm'
): AeadBox {
  if (key32.byteLength !== 32) {
    throw new Error(`AEAD key must be 32 bytes, got ${key32.byteLength}`);
  }
  const nonce = crypto.randomBytes(12);
  if (alg === 'chacha20-poly1305') {
    const cipher = crypto.createCipheriv('chacha20-poly1305', key32, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad), { plaintextLength: plaintext.byteLength });
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      alg,
      nonce: toBase64Url(nonce),
      ciphertext: toBase64Url(ct),
      tag: toBase64Url(tag),
    };
  }
  if (alg !== 'aes-256-gcm') {
    throw new Error(`Unsupported AEAD algorithm: ${String(alg)}`);
  }
  const cipher = crypto.createCipheriv('aes-256-gcm', key32, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg,
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(ct),
    tag: toBase64Url(tag),
  };
}

export function openAead(key32: Uint8Array, box: AeadBox, aad: Uint8Array): Buffer {
  if (key32.byteLength !== 32) {
    throw new Error(`AEAD key must be 32 bytes, got ${key32.byteLength}`);
  }
  const nonce = fromBase64Url(box.nonce);
  const ct = fromBase64Url(box.ciphertext);
  const tag = fromBase64Url(box.tag);
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new Error('Malformed AEAD nonce or tag');
  }
  if (box.alg === 'chacha20-poly1305') {
    const decipher = crypto.createDecipheriv('chacha20-poly1305', key32, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(aad), { plaintextLength: ct.byteLength });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }
  if (box.alg === 'aes-256-gcm') {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key32, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }
  throw new Error(`Unsupported AEAD algorithm: ${String(box.alg)}`);
}

/**
 * Hybrid PQ + X25519 KEM envelope (ML-KEM-768 + X25519 when supported by the
 * recipient bundle and host runtime; X25519 fallback otherwise).
 */
export function sealToDevicePublicBundle(
  recipient: DevicePublicKeyBundle,
  plaintext: Uint8Array,
  aad: Uint8Array
): HybridSealedEnvelope {
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPubRaw = extractRawX25519Pub(eph.publicKey);
  const recipientX25519 = importRawX25519Pub(fromBase64Url(recipient.x25519Pk));
  const x25519Shared = crypto.diffieHellman({
    privateKey: eph.privateKey,
    publicKey: recipientX25519,
  });

  let suite: MeshKemSuite = 'x25519-v1';
  let mlKemCiphertext: string | undefined;
  let combinedSecret: Buffer = x25519Shared;

  if (
    recipient.kemSuite === 'mlkem768-x25519-v1' &&
    recipient.mlKemPk &&
    supportsNativeMlKem768()
  ) {
    const mlKemPub = crypto.createPublicKey({
      key: fromBase64Url(recipient.mlKemPk),
      format: 'der',
      type: 'spki',
    });
    const encap = (
      crypto as unknown as {
        encapsulate: (k: crypto.KeyObject) => { ciphertext: Buffer; sharedKey: Buffer };
      }
    ).encapsulate(mlKemPub);
    suite = 'mlkem768-x25519-v1';
    mlKemCiphertext = toBase64Url(encap.ciphertext);
    combinedSecret = Buffer.concat([encap.sharedKey, x25519Shared]);
  }

  const keyInfo = Buffer.concat([
    Buffer.from(`lodynest-mesh/kem/${suite}\0`),
    ephPubRaw,
    fromBase64Url(recipient.x25519Pk),
    aad,
  ]);
  const aeadKey = hkdfSha256(combinedSecret, 'lodynest-mesh-kem-salt-v1', keyInfo, 32);
  const fullAad = Buffer.concat([
    Buffer.from(suite, 'utf8'),
    ephPubRaw,
    mlKemCiphertext ? fromBase64Url(mlKemCiphertext) : Buffer.alloc(0),
    aad,
  ]);
  const box = sealAead(aeadKey, plaintext, fullAad, 'aes-256-gcm');
  return {
    suite,
    ephemeralX25519Pk: toBase64Url(ephPubRaw),
    ...(mlKemCiphertext ? { mlKemCiphertext } : {}),
    nonce: box.nonce,
    ciphertext: box.ciphertext,
    tag: box.tag,
  };
}

export function openFromDeviceSecretBundle(
  recipient: DeviceSecretKeyBundle,
  envelope: HybridSealedEnvelope,
  aad: Uint8Array
): Buffer {
  const ephPubRaw = fromBase64Url(envelope.ephemeralX25519Pk);
  const ephPub = importRawX25519Pub(ephPubRaw);
  const x25519Priv = crypto.createPrivateKey({
    key: fromBase64Url(recipient.x25519SkPkcs8),
    format: 'der',
    type: 'pkcs8',
  });
  const x25519Shared = crypto.diffieHellman({
    privateKey: x25519Priv,
    publicKey: ephPub,
  });

  let combinedSecret: Buffer = x25519Shared;
  if (envelope.suite === 'mlkem768-x25519-v1') {
    if (!envelope.mlKemCiphertext || !recipient.mlKemSkPkcs8 || !supportsNativeMlKem768()) {
      throw new Error('Recipient cannot decapsulate mlkem768-x25519-v1 envelope');
    }
    const mlKemPriv = crypto.createPrivateKey({
      key: fromBase64Url(recipient.mlKemSkPkcs8),
      format: 'der',
      type: 'pkcs8',
    });
    const mlKemShared = (
      crypto as unknown as {
        decapsulate: (k: crypto.KeyObject, ct: Buffer) => Buffer;
      }
    ).decapsulate(mlKemPriv, fromBase64Url(envelope.mlKemCiphertext));
    combinedSecret = Buffer.concat([mlKemShared, x25519Shared]);
  } else if (envelope.suite !== 'x25519-v1') {
    throw new Error(`Unsupported KEM suite: ${String(envelope.suite)}`);
  }

  const keyInfo = Buffer.concat([
    Buffer.from(`lodynest-mesh/kem/${envelope.suite}\0`),
    ephPubRaw,
    fromBase64Url(recipient.publicBundle.x25519Pk),
    aad,
  ]);
  const aeadKey = hkdfSha256(combinedSecret, 'lodynest-mesh-kem-salt-v1', keyInfo, 32);
  const fullAad = Buffer.concat([
    Buffer.from(envelope.suite, 'utf8'),
    ephPubRaw,
    envelope.mlKemCiphertext ? fromBase64Url(envelope.mlKemCiphertext) : Buffer.alloc(0),
    aad,
  ]);
  return openAead(
    aeadKey,
    {
      alg: 'aes-256-gcm',
      nonce: envelope.nonce,
      ciphertext: envelope.ciphertext,
      tag: envelope.tag,
    },
    fullAad
  );
}

const SCRYPT_MAXMEM = 128 * 1024 * 1024;

function validateScryptParams(params: Record<string, number>): { N: number; r: number; p: number } {
  const N = params.N ?? 16_384;
  const r = params.r ?? 8;
  const p = params.p ?? 1;
  if (
    !Number.isInteger(N) ||
    N < 1024 ||
    N > 131_072 ||
    (N & (N - 1)) !== 0 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 8 ||
    128 * N * r > SCRYPT_MAXMEM
  ) {
    throw new Error('Invalid or out-of-bounds scrypt parameters');
  }
  return { N, r, p };
}

function validateArgon2Params(params: Record<string, number>): {
  memory: number;
  passes: number;
  parallelism: number;
} {
  const memory = params.m ?? 65_536;
  const passes = params.t ?? 3;
  const parallelism = params.p ?? 1;
  if (
    !Number.isInteger(memory) ||
    memory < 8_192 ||
    memory > 131_072 ||
    !Number.isInteger(passes) ||
    passes < 1 ||
    passes > 10 ||
    !Number.isInteger(parallelism) ||
    parallelism < 1 ||
    parallelism > 4
  ) {
    throw new Error('Invalid or out-of-bounds argon2id parameters');
  }
  return { memory, passes, parallelism };
}

/**
 * Versioned password hashing for Team Center Auth Store.
 * Defaults to `scrypt` so hashes are 100% interoperable across Node 22/24/26
 * and Electron (BoringSSL). Legacy `argon2id` hashes remain verifiable when
 * supported by the runtime.
 */
export function hashAccountPassword(
  password: string,
  options?: { kdf?: 'scrypt' | 'argon2id' }
): string {
  const normalized = password.normalize('NFC');
  if (normalized.length < 8 || normalized.length > 1024) {
    throw new Error('Password length must be between 8 and 1024 characters');
  }
  const salt = crypto.randomBytes(16);
  if (options?.kdf === 'argon2id' && supportsNativeArgon2()) {
    const memory = 65_536; // 64 MiB
    const passes = 3;
    const parallelism = 1;
    const derived = (
      crypto as unknown as {
        argon2Sync: (
          alg: string,
          opts: {
            message: Buffer;
            nonce: Buffer;
            parallelism: number;
            tagLength: number;
            memory: number;
            passes: number;
          }
        ) => Buffer;
      }
    ).argon2Sync('argon2id', {
      message: Buffer.from(normalized, 'utf8'),
      nonce: salt,
      parallelism,
      tagLength: 32,
      memory,
      passes,
    });
    return `argon2id$m=${memory},t=${passes},p=${parallelism}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
  }
  const N = 16_384;
  const r = 8;
  const p = 1;
  const derived = crypto.scryptSync(normalized, salt, 32, { N, r, p, maxmem: SCRYPT_MAXMEM });
  return `scrypt$N=${N},r=${r},p=${p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export function verifyAccountPassword(password: string, storedHash: string): boolean {
  try {
    const normalized = password.normalize('NFC');
    if (normalized.length === 0 || normalized.length > 1024) return false;
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const [scheme, paramStr, saltB64, expectedB64] = parts;
    if (!scheme || !paramStr || !saltB64 || !expectedB64) return false;
    const salt = fromBase64Url(saltB64);
    const expected = fromBase64Url(expectedB64);
    if (salt.length < 8 || salt.length > 64 || expected.length < 16 || expected.length > 64) {
      return false;
    }

    if (scheme === 'argon2id') {
      if (!supportsNativeArgon2()) return false;
      const params = Object.fromEntries(
        paramStr.split(',').map((kv) => {
          const [k, v] = kv.split('=');
          return [k, Number(v)];
        })
      );
      const { memory, passes, parallelism } = validateArgon2Params(params);
      const actual = (
        crypto as unknown as {
          argon2Sync: (
            alg: string,
            opts: {
              message: Buffer;
              nonce: Buffer;
              parallelism: number;
              tagLength: number;
              memory: number;
              passes: number;
            }
          ) => Buffer;
        }
      ).argon2Sync('argon2id', {
        message: Buffer.from(normalized, 'utf8'),
        nonce: salt,
        parallelism,
        tagLength: expected.length,
        memory,
        passes,
      });
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    }

    if (scheme === 'scrypt') {
      const params = Object.fromEntries(
        paramStr.split(',').map((kv) => {
          const [k, v] = kv.split('=');
          return [k, Number(v)];
        })
      );
      const { N, r, p } = validateScryptParams(params);
      const actual = crypto.scryptSync(normalized, salt, expected.length, {
        N,
        r,
        p,
        maxmem: SCRYPT_MAXMEM,
      });
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    }
    return false;
  } catch {
    return false;
  }
}

function deriveRecoveryPassphraseKey(
  passphrase: string,
  salt: Uint8Array,
  kdf: 'argon2id' | 'scrypt',
  params: Record<string, number>
): Buffer {
  const normalized = passphrase.normalize('NFC');
  if (salt.byteLength < 8 || salt.byteLength > 64) {
    throw new Error('Invalid recovery kit salt length');
  }
  if (kdf === 'argon2id') {
    if (!supportsNativeArgon2()) {
      throw new Error('argon2id unavailable on this runtime');
    }
    const { memory, passes, parallelism } = validateArgon2Params(params);
    return (
      crypto as unknown as {
        argon2Sync: (
          alg: string,
          opts: {
            message: Buffer;
            nonce: Buffer;
            parallelism: number;
            tagLength: number;
            memory: number;
            passes: number;
          }
        ) => Buffer;
      }
    ).argon2Sync('argon2id', {
      message: Buffer.from(normalized, 'utf8'),
      nonce: Buffer.from(salt),
      parallelism,
      tagLength: 32,
      memory,
      passes,
    });
  }
  if (kdf !== 'scrypt') {
    throw new Error(`Unsupported Recovery Kit KDF: ${String(kdf)}`);
  }
  const { N, r, p } = validateScryptParams({
    N: params.N ?? 32_768,
    r: params.r ?? 8,
    p: params.p ?? 1,
  });
  return crypto.scryptSync(normalized, Buffer.from(salt), 32, {
    N,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  });
}

/**
 * Seals a personal/owner Recovery Kit encrypted under a user passphrase (never
 * readable by the Center server). Defaults to `scrypt` for full cross-runtime
 * portability between Node 22/24/26 CLI and Electron (BoringSSL).
 */
export function createRecoveryKit(input: {
  networkId: string;
  accountId: string;
  passphrase: string;
  payload: Uint8Array;
  kdf?: 'scrypt' | 'argon2id';
}): RecoveryKitFile {
  const normalized = input.passphrase.normalize('NFC');
  if (normalized.length < 12) {
    throw new Error('Recovery passphrase must be at least 12 characters');
  }
  const salt = crypto.randomBytes(16);
  const useArgon2 = input.kdf === 'argon2id' && supportsNativeArgon2();
  const kdf: 'argon2id' | 'scrypt' = useArgon2 ? 'argon2id' : 'scrypt';
  const params: Record<string, number> = useArgon2
    ? { m: 65_536, t: 3, p: 1 }
    : { N: 32_768, r: 8, p: 1 };
  const key = deriveRecoveryPassphraseKey(normalized, salt, kdf, params);
  const aad = Buffer.from(`lodynest-mesh/recovery-kit/v1\0${input.networkId}\0${input.accountId}`);
  const sealed = sealAead(key, input.payload, aad, 'aes-256-gcm');
  return {
    version: 1,
    networkId: input.networkId,
    accountId: input.accountId,
    kdf,
    salt: toBase64Url(salt),
    params,
    sealed,
  };
}

export function openRecoveryKit(kit: RecoveryKitFile, passphrase: string): Buffer {
  if (kit.version !== 1) {
    throw new Error(`Unsupported Recovery Kit version: ${String(kit.version)}`);
  }
  const salt = fromBase64Url(kit.salt);
  const key = deriveRecoveryPassphraseKey(passphrase, salt, kit.kdf, kit.params);
  const aad = Buffer.from(`lodynest-mesh/recovery-kit/v1\0${kit.networkId}\0${kit.accountId}`);
  return openAead(key, kit.sealed, aad);
}
