import crypto from 'node:crypto';

export type LodyNestTokenKind = 'streams' | 'attachment' | 'operation';
export type WorkspaceContentScope = 'ordinary' | 'e2ee';

export interface LodyNestJwtPayload {
  kind: LodyNestTokenKind;
  sub: string;
  workspaceId: string;
  scope: WorkspaceContentScope;
  rpcOnly?: boolean;
  /** E2EE workspace canonical lowercase 64-hex genesis hash. */
  genesisHash?: string;
  /** E2EE authorized device 32-byte Ed25519 signing public key (64 lowercase hex). */
  deviceKeyHex?: string;
  /** Optional bucket scoping (e.g. 'e2ee'). */
  bucketId?: string;
  /** Optional single-stream scoping (e.g. prompt shortcuts). */
  streamId?: string;
  /** Optional write flag for stream-scoped grants. */
  write?: boolean;
  /** Optional purpose string for operation proofs (e.g. 'session-history-read'). */
  purpose?: string;
  /** Optional extra metadata bound into the signed proof. */
  meta?: Record<string, string | number | boolean | undefined>;
  iat: number;
  exp: number;
}

const EDDSA_HEADER_B64 = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString(
  'base64url'
);

export function signEdDsaJwt(
  payload: Omit<LodyNestJwtPayload, 'iat' | 'exp'>,
  privateKeyPem: string,
  options: { expiresInSeconds: number; nowMs?: number }
): { token: string; expiresIn: number; expiresAt: number } {
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const exp = nowSec + options.expiresInSeconds;
  const fullPayload: LodyNestJwtPayload = {
    ...payload,
    iat: nowSec,
    exp,
  };
  const bodyB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signingInput = `${EDDSA_HEADER_B64}.${bodyB64}`;
  const key = crypto.createPrivateKey(privateKeyPem);
  const sig = crypto.sign(null, Buffer.from(signingInput, 'ascii'), key).toString('base64url');
  return {
    token: `${signingInput}.${sig}`,
    expiresIn: options.expiresInSeconds,
    expiresAt: exp * 1000,
  };
}

export class JwtVerificationError extends Error {
  readonly code: 'malformed' | 'invalid_algorithm' | 'invalid_signature' | 'expired' | 'invalid_claims';
  constructor(code: JwtVerificationError['code'], message: string) {
    super(message);
    this.name = 'JwtVerificationError';
    this.code = code;
  }
}

export function verifyEdDsaJwt(
  token: string,
  publicKeyPem: string,
  options?: { expectedKind?: LodyNestTokenKind; nowMs?: number; clockSkewSec?: number }
): LodyNestJwtPayload {
  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new JwtVerificationError('malformed', 'JWT must contain 3 segments');
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
  } catch {
    throw new JwtVerificationError('malformed', 'Invalid JWT header encoding');
  }
  if (header.alg !== 'EdDSA') {
    throw new JwtVerificationError('invalid_algorithm', `Unsupported JWT alg: ${String(header.alg)}`);
  }

  const key = crypto.createPublicKey(publicKeyPem);
  const sigBytes = Buffer.from(sigB64, 'base64url');
  const valid = crypto.verify(null, Buffer.from(`${headerB64}.${payloadB64}`, 'ascii'), key, sigBytes);
  if (!valid) {
    throw new JwtVerificationError('invalid_signature', 'JWT signature verification failed');
  }

  let payload: LodyNestJwtPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as LodyNestJwtPayload;
  } catch {
    throw new JwtVerificationError('malformed', 'Invalid JWT payload encoding');
  }

  if (
    typeof payload.sub !== 'string' ||
    typeof payload.workspaceId !== 'string' ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    throw new JwtVerificationError('invalid_claims', 'JWT missing required claims');
  }
  if (options?.expectedKind && payload.kind !== options.expectedKind) {
    throw new JwtVerificationError(
      'invalid_claims',
      `Expected token kind "${options.expectedKind}", got "${String(payload.kind)}"`
    );
  }

  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const skew = options?.clockSkewSec ?? 5;
  if (payload.exp + skew < nowSec) {
    throw new JwtVerificationError('expired', 'JWT has expired');
  }
  return payload;
}
