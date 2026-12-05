import { action } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';

// --- CloudApi `e2eeContent` namespace (1 public function) ---

/**
 * Mints short-lived (<= 8 min) Ed25519 JWTs for E2EE Loro Streams & Blob attachments.
 * `rpcOnly: true` restricts the Streams JWT to `rpc:*` / `e2ee-rpc:*` local streams only
 * and omits `attachmentToken`.
 */
export const contentStreamsToken = action({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    rejectedToken: v.optional(v.string()),
    rpcOnly: v.optional(v.literal(true)),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    attachmentToken?: string;
    token: string;
    bucketId: string;
    gatewayBaseUrl: string;
    expiresIn: number;
    expiresAt: number;
  }> => {
    const resolved: {
      accountId: string;
      workspaceId: string;
      genesisHash: string;
      deviceKeyHex: string;
    } = await ctx.runQuery(internal.lib.e2eeDb.resolveContentAccessInternal, {
      workspaceId: args.workspaceId,
      credential: args.credential,
      cliToken: args.cliToken,
    });

    const gatewayBaseUrl = process.env.SITE_URL || 'https://127.0.0.1:8443';
    const bucketId = 'e2ee';
    const ttlSeconds = 300; // <= 8 minutes (480s)

    const streamJwt: { token: string; expiresIn: number; expiresAt: number } = await ctx.runAction(
      internal.lib.jwtAction.mintEdDsaJwt,
      {
        sub: resolved.accountId,
        workspaceId: resolved.workspaceId,
        kind: 'streams',
        ttlSeconds,
        bucketId,
        genesisHash: resolved.genesisHash,
        deviceKeyHex: resolved.deviceKeyHex,
        ...(args.rpcOnly ? { rpcOnly: true } : {}),
      }
    );

    if (args.rpcOnly) {
      return {
        token: streamJwt.token,
        bucketId,
        gatewayBaseUrl,
        expiresIn: streamJwt.expiresIn,
        expiresAt: streamJwt.expiresAt,
      };
    }

    const attachmentJwt: { token: string; expiresIn: number; expiresAt: number } =
      await ctx.runAction(internal.lib.jwtAction.mintEdDsaJwt, {
        sub: resolved.accountId,
        workspaceId: resolved.workspaceId,
        kind: 'attachment',
        ttlSeconds,
        genesisHash: resolved.genesisHash,
        deviceKeyHex: resolved.deviceKeyHex,
      });

    return {
      attachmentToken: attachmentJwt.token,
      token: streamJwt.token,
      bucketId,
      gatewayBaseUrl,
      expiresIn: streamJwt.expiresIn,
      expiresAt: streamJwt.expiresAt,
    };
  },
});
