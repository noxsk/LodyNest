'use node';

import crypto from 'node:crypto';
import { internalAction } from '../_generated/server';
import { v } from 'convex/values';

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Signs an RFC 8037 EdDSA (Ed25519) short-lived JWT for LodyNest Streams Gateway or Blob Edge.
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

    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const privateKey = crypto.createPrivateKey(privateKeyPem);
    const sig = crypto.sign(null, Buffer.from(signingInput, 'utf8'), privateKey);
    const token = `${signingInput}.${base64UrlEncode(sig)}`;

    return {
      token,
      expiresIn: ttl,
      expiresAt: expSec * 1000,
    };
  },
});
