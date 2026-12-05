import { action, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

const targetValidator = v.union(
  v.object({
    kind: v.literal('index'),
    ownerUserId: v.string(),
    visibility: v.union(v.literal('private'), v.literal('workspace')),
  }),
  v.object({
    kind: v.literal('body'),
    bodyDocId: v.string(),
  })
);

function buildShortcutStreamId(
  workspaceId: string,
  target:
    | { kind: 'index'; ownerUserId: string; visibility: 'private' | 'workspace' }
    | { kind: 'body'; bodyDocId: string }
): string {
  if (target.kind === 'index') {
    return `${workspaceId}:shortcut-index:${target.visibility}:${target.ownerUserId}`;
  }
  return `${workspaceId}:shortcut-body:${target.bodyDocId}`;
}

// --- CloudApi `promptShortcuts` namespace (7 public functions) ---

export const stageDocument = mutation({
  args: {
    workspaceId: v.string(),
    ownerUserId: v.string(),
    shortcutId: v.string(),
    bodyDocId: v.string(),
    visibility: v.union(v.literal('private'), v.literal('workspace')),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('promptShortcuts')
      .withIndex('by_workspace_bodyDocId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('bodyDocId', args.bodyDocId)
      )
      .first();

    if (existing) {
      return {
        bodyDocId: existing.bodyDocId,
        status: existing.status === 'active' ? ('active' as const) : ('staged' as const),
      };
    }

    await ctx.db.insert('promptShortcuts', {
      workspaceId: args.workspaceId,
      shortcutId: args.shortcutId,
      bodyDocId: args.bodyDocId,
      ownerUserId: args.ownerUserId,
      visibility: args.visibility,
      status: 'staged',
      updatedAt: Date.now(),
    });
    return { bodyDocId: args.bodyDocId, status: 'staged' as const };
  },
});

export const activateDocument = mutation({
  args: {
    workspaceId: v.string(),
    bodyDocId: v.string(),
    previousBodyDocId: v.union(v.string(), v.null()),
    previousRevision: v.union(v.string(), v.null()),
    revision: v.string(),
    slug: v.string(),
    indexBytes: v.number(),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('promptShortcuts')
      .withIndex('by_workspace_bodyDocId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('bodyDocId', args.bodyDocId)
      )
      .first();
    if (row) {
      await ctx.db.patch(row._id, {
        status: 'active',
        revision: args.revision,
        slug: args.slug,
        indexBytes: args.indexBytes,
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

export const settleDocument = mutation({
  args: {
    workspaceId: v.string(),
    shortcutId: v.string(),
    bodyDocId: v.string(),
    visibility: v.union(v.literal('private'), v.literal('workspace')),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('promptShortcuts')
      .withIndex('by_workspace_bodyDocId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('bodyDocId', args.bodyDocId)
      )
      .first();
    if (!row || row.status === 'cancelled' || row.status === 'revoked') {
      return 'cancelled' as const;
    }
    if (row.status === 'active') {
      return 'active' as const;
    }
    await ctx.db.patch(row._id, { status: 'cancelled', updatedAt: Date.now() });
    return 'cancelled' as const;
  },
});

export const revokeShortcut = mutation({
  args: {
    workspaceId: v.string(),
    shortcutId: v.string(),
    bodyDocId: v.string(),
    visibility: v.union(v.literal('private'), v.literal('workspace')),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('promptShortcuts')
      .withIndex('by_workspace_bodyDocId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('bodyDocId', args.bodyDocId)
      )
      .first();
    if (row) {
      await ctx.db.patch(row._id, { status: 'revoked', updatedAt: Date.now() });
    }
    return null;
  },
});

export const listAccessibleDocuments = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query('promptShortcuts')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return rows
      .filter(
        (r) =>
          (r.visibility === 'workspace' || r.ownerUserId === user.userId) &&
          r.status !== 'cancelled'
      )
      .map((r) => ({
        shortcutId: r.shortcutId,
        bodyDocId: r.bodyDocId,
        ownerUserId: r.ownerUserId,
        visibility: r.visibility,
        revision: r.revision ?? null,
        ...(r.status === 'revoked' ? { deleted: true } : {}),
      }));
  },
});

export const getStreamToken = action({
  args: {
    workspaceId: v.string(),
    target: targetValidator,
    write: v.boolean(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    token: string;
    expiresIn: number;
    gatewayBaseUrl: string;
    streamId: string;
  }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error('Unauthorized');
    const streamId = buildShortcutStreamId(args.workspaceId, args.target);
    const gatewayBaseUrl = process.env.SITE_URL || 'https://127.0.0.1:8443';
    const minted: { token: string; expiresIn: number; expiresAt: number } = await ctx.runAction(
      internal.lib.jwtAction.mintEdDsaJwt,
      {
        sub: identity.subject,
        workspaceId: args.workspaceId,
        kind: 'streams',
        ttlSeconds: 300,
        streamId,
        write: args.write,
      }
    );
    return {
      token: minted.token,
      expiresIn: minted.expiresIn,
      gatewayBaseUrl,
      streamId,
    };
  },
});

export const getStreamTokenV2 = action({
  args: {
    workspaceId: v.string(),
    target: targetValidator,
    write: v.boolean(),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | {
        ok: false;
        failure: {
          kind: 'denied';
          code: 'unauthenticated';
          phase: 'authorize';
          status: 401;
        };
      }
    | {
        ok: true;
        grant: {
          token: string;
          expiresIn: number;
          gatewayBaseUrl: string;
          streamId: string;
        };
      }
  > => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return {
        ok: false as const,
        failure: {
          kind: 'denied' as const,
          code: 'unauthenticated' as const,
          phase: 'authorize' as const,
          status: 401,
        },
      };
    }

    const streamId = buildShortcutStreamId(args.workspaceId, args.target);
    const gatewayBaseUrl = process.env.SITE_URL || 'https://127.0.0.1:8443';
    const minted: { token: string; expiresIn: number; expiresAt: number } = await ctx.runAction(
      internal.lib.jwtAction.mintEdDsaJwt,
      {
        sub: identity.subject,
        workspaceId: args.workspaceId,
        kind: 'streams',
        ttlSeconds: 300,
        streamId,
        write: args.write,
      }
    );

    return {
      ok: true as const,
      grant: {
        token: minted.token,
        expiresIn: minted.expiresIn,
        gatewayBaseUrl,
        streamId,
      },
    };
  },
});
