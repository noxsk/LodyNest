import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { randomHex } from './lib/e2eeAuth';
import { getAuthenticatedUser, requireAuthenticatedUser, resolveCliApiKey } from './lib/session';

function toShareView(row: {
  shareId: string;
  rootSessionId: string;
  publisherUserId: string;
  status: 'draft' | 'active' | 'revoked';
  revision: number;
  credentialVersion: number;
  currentDeploymentId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}) {
  return {
    shareId: row.shareId,
    rootSessionId: row.rootSessionId,
    publisherUserId: row.publisherUserId,
    status: row.status,
    revision: row.revision,
    credentialVersion: row.credentialVersion,
    ...(row.currentDeploymentId ? { currentDeploymentId: row.currentDeploymentId } : {}),
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeRequestStatus(
  status: 'pending' | 'confirmed' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'published',
  expiresAt: number
): 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'published' {
  if (status === 'pending' && Date.now() > expiresAt) return 'expired';
  if (status === 'approved') return 'confirmed';
  if (status === 'rejected') return 'cancelled';
  return status;
}

// --- CloudApi `sessionSharing` namespace (10 public functions) ---

export const requestFromCli = mutation({
  args: {
    cliToken: v.string(),
    workspaceId: v.string(),
    requestId: v.optional(v.string()),
    requesterUserId: v.optional(v.string()),
    sourceSessionId: v.string(),
    sourceTurnId: v.optional(v.string()),
    sessionIds: v.array(v.string()),
    purpose: v.string(),
    deliveryPublicKey: v.optional(v.string()),
    deliveryXWingPublicKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized');

    const clientRequestId = args.requestId?.trim() || `req_${randomHex(12)}`;
    if (args.requestId) {
      const existing = await ctx.db
        .query('sessionShareRequests')
        .withIndex('by_workspace_clientRequest', (q) =>
          q.eq('workspaceId', args.workspaceId).eq('clientRequestId', clientRequestId)
        )
        .first();
      if (existing) {
        return {
          requestId: existing.clientRequestId ?? clientRequestId,
          shareRequestId: existing.requestId,
          status: normalizeRequestStatus(existing.status, existing.expiresAt),
          ...(existing.shareId ? { shareId: existing.shareId } : {}),
          ...(existing.deliveryJson ? { delivery: JSON.parse(existing.deliveryJson) } : {}),
        };
      }
    }

    const now = Date.now();
    const shareRequestId = `sr_${randomHex(12)}`;
    const expiresAt = now + 15 * 60_000;
    await ctx.db.insert('sessionShareRequests', {
      requestId: shareRequestId,
      clientRequestId,
      workspaceId: args.workspaceId,
      sourceSessionId: args.sourceSessionId,
      sourceTurnId: args.sourceTurnId,
      requesterUserId: args.requesterUserId ?? key.userId,
      sessionIds: args.sessionIds,
      purpose: args.purpose,
      deliveryPublicKey: args.deliveryPublicKey,
      deliveryXWingPublicKey: args.deliveryXWingPublicKey,
      status: 'pending',
      createdAt: now,
      expiresAt,
    });

    return {
      requestId: clientRequestId,
      shareRequestId,
      status: 'pending' as const,
    };
  },
});

export const listRequests = query({
  args: {
    workspaceId: v.string(),
    sourceSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query('sessionShareRequests')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('sourceSessionId', args.sourceSessionId)
      )
      .collect();
    return rows.map((r) => ({
      requestId: r.requestId,
      sourceSessionId: r.sourceSessionId,
      sessionIds: r.sessionIds,
      purpose: r.purpose,
      ...(r.deliveryXWingPublicKey ? { deliveryXWingPublicKey: r.deliveryXWingPublicKey } : {}),
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      status: normalizeRequestStatus(r.status, r.expiresAt),
      ...(r.shareId ? { shareId: r.shareId } : {}),
    }));
  },
});

export const getRequestResultFromCli = query({
  args: {
    cliToken: v.string(),
    workspaceId: v.string(),
    shareRequestId: v.string(),
    sourceSessionId: v.string(),
    requesterUserId: v.string(),
    deliveryXWingPublicKey: v.optional(v.string()),
    deliveryPublicKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized');
    const row = await ctx.db
      .query('sessionShareRequests')
      .withIndex('by_requestId', (q) => q.eq('requestId', args.shareRequestId))
      .first();
    if (
      !row ||
      row.workspaceId !== args.workspaceId ||
      row.sourceSessionId !== args.sourceSessionId ||
      (args.deliveryXWingPublicKey &&
        row.deliveryXWingPublicKey &&
        row.deliveryXWingPublicKey !== args.deliveryXWingPublicKey)
    ) {
      return {
        requestId: args.shareRequestId,
        shareRequestId: args.shareRequestId,
        status: 'expired' as const,
      };
    }
    return {
      requestId: row.clientRequestId ?? row.requestId,
      shareRequestId: row.requestId,
      status: normalizeRequestStatus(row.status, row.expiresAt),
      ...(row.shareId ? { shareId: row.shareId } : {}),
      ...(row.deliveryJson ? { delivery: JSON.parse(row.deliveryJson) } : {}),
    };
  },
});

export const cancelRequest = mutation({
  args: { requestId: v.string() },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('sessionShareRequests')
      .withIndex('by_requestId', (q) => q.eq('requestId', args.requestId))
      .first();
    if (row && row.status === 'pending') {
      await ctx.db.patch(row._id, { status: 'cancelled' });
    }
  },
});

export const list = query({
  args: {
    workspaceId: v.string(),
    paginationOpts: v.object({
      numItems: v.number(),
      cursor: v.union(v.string(), v.null()),
    }),
  },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) {
      return { page: [], isDone: true, continueCursor: '' };
    }
    const rows = await ctx.db
      .query('sessionShares')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    const published = rows.filter((r) => r.status === 'active' || r.status === 'revoked');
    const start = args.paginationOpts.cursor ? Number.parseInt(args.paginationOpts.cursor, 10) || 0 : 0;
    const slice = published.slice(start, start + args.paginationOpts.numItems);
    const isDone = start + args.paginationOpts.numItems >= published.length;

    return {
      page: slice.map((r) => ({
        ...toShareView(r),
        status: r.status as 'active' | 'revoked',
        totalBytes: r.totalBytes,
        conversationCount: r.conversationCount,
        canManage: r.publisherUserId === user.userId,
        canRevoke: r.publisherUserId === user.userId,
      })),
      isDone,
      continueCursor: isDone ? '' : String(start + args.paginationOpts.numItems),
    };
  },
});

export const getManagement = query({
  args: {
    workspaceId: v.string(),
    rootSessionId: v.string(),
    shareId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return null;
    const row = args.shareId
      ? await ctx.db
          .query('sessionShares')
          .withIndex('by_shareId', (q) => q.eq('shareId', args.shareId!))
          .first()
      : await ctx.db
          .query('sessionShares')
          .withIndex('by_workspace_rootSession', (q) =>
            q.eq('workspaceId', args.workspaceId).eq('rootSessionId', args.rootSessionId)
          )
          .first();
    if (!row) return null;
    return {
      ...toShareView(row),
      sourceIds: JSON.parse(row.sourceIdsJson),
      selectedSourceIds: row.selectedSourceIds,
      canManage: row.publisherUserId === user.userId,
      canRevoke: row.publisherUserId === user.userId,
    };
  },
});

export const beginDeployment = mutation({
  args: {
    workspaceId: v.string(),
    rootSessionId: v.string(),
    shareId: v.optional(v.string()),
    expectedRevision: v.optional(v.number()),
    credentialHash: v.optional(v.string()),
    uploadCredentialHash: v.string(),
    requestId: v.string(),
    manifest: v.any(),
    sourceIds: v.array(v.object({ sourceId: v.string(), conversationId: v.string() })),
    confirmationRequestId: v.optional(v.string()),
    delivery: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const now = Date.now();
    const deploymentId = `dep_${randomHex(12)}`;
    const manifestObj = (args.manifest ?? {}) as {
      title?: string;
      totalBytes?: number;
      conversations?: unknown[];
    };

    if (args.shareId) {
      const existing = await ctx.db
        .query('sessionShares')
        .withIndex('by_shareId', (q) => q.eq('shareId', args.shareId!))
        .first();
      if (!existing) throw new Error('share_not_found');
      if (args.expectedRevision !== undefined && existing.revision !== args.expectedRevision) {
        throw new Error('share_revision_conflict');
      }
      await ctx.db.patch(existing._id, {
        pendingDeploymentId: deploymentId,
        credentialHash: args.credentialHash ?? existing.credentialHash,
        title: manifestObj.title ?? existing.title,
        totalBytes: manifestObj.totalBytes ?? existing.totalBytes,
        conversationCount: manifestObj.conversations?.length ?? args.sourceIds.length,
        sourceIdsJson: JSON.stringify(args.sourceIds),
        selectedSourceIds: args.sourceIds.map((s) => s.sourceId),
        manifestJson: JSON.stringify(args.manifest ?? {}),
        updatedAt: now,
      });
      return { ...toShareView({ ...existing, updatedAt: now }), deploymentId };
    }

    const shareId = `sh_${randomHex(12)}`;
    const record = {
      shareId,
      workspaceId: args.workspaceId,
      rootSessionId: args.rootSessionId,
      publisherUserId: user.userId,
      status: 'draft' as const,
      revision: 1,
      credentialVersion: 1,
      credentialHash: args.credentialHash,
      pendingDeploymentId: deploymentId,
      title: manifestObj.title ?? 'Shared Session',
      totalBytes: manifestObj.totalBytes ?? 0,
      conversationCount: manifestObj.conversations?.length ?? args.sourceIds.length,
      sourceIdsJson: JSON.stringify(args.sourceIds),
      selectedSourceIds: args.sourceIds.map((s) => s.sourceId),
      manifestJson: JSON.stringify(args.manifest ?? {}),
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert('sessionShares', record);

    if (args.confirmationRequestId) {
      const reqRow = await ctx.db
        .query('sessionShareRequests')
        .withIndex('by_requestId', (q) => q.eq('requestId', args.confirmationRequestId!))
        .first();
      if (reqRow) {
        await ctx.db.patch(reqRow._id, {
          status: 'published',
          shareId,
          deliveryJson: args.delivery ? JSON.stringify(args.delivery) : undefined,
        });
      }
    }

    return { ...toShareView(record), deploymentId };
  },
});

export const publishDeployment = mutation({
  args: { deploymentId: v.string() },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('sessionShares')
      .withIndex('by_pendingDeployment', (q) => q.eq('pendingDeploymentId', args.deploymentId))
      .first();
    if (!row) throw new Error('deployment_not_found');

    const now = Date.now();
    const nextRevision = row.status === 'draft' ? row.revision : row.revision + 1;
    await ctx.db.patch(row._id, {
      status: 'active',
      revision: nextRevision,
      currentDeploymentId: args.deploymentId,
      pendingDeploymentId: undefined,
      updatedAt: now,
    });
    return toShareView({
      ...row,
      status: 'active',
      revision: nextRevision,
      currentDeploymentId: args.deploymentId,
      updatedAt: now,
    });
  },
});

export const resetCredential = mutation({
  args: {
    shareId: v.string(),
    expectedRevision: v.number(),
    credentialHash: v.string(),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('sessionShares')
      .withIndex('by_shareId', (q) => q.eq('shareId', args.shareId))
      .first();
    if (!row) throw new Error('share_not_found');
    if (row.revision !== args.expectedRevision) throw new Error('share_revision_conflict');
    const now = Date.now();
    const nextRevision = row.revision + 1;
    const nextCredVer = row.credentialVersion + 1;
    await ctx.db.patch(row._id, {
      revision: nextRevision,
      credentialVersion: nextCredVer,
      credentialHash: args.credentialHash,
      updatedAt: now,
    });
    return toShareView({
      ...row,
      revision: nextRevision,
      credentialVersion: nextCredVer,
      updatedAt: now,
    });
  },
});

export const revoke = mutation({
  args: {
    shareId: v.string(),
    expectedRevision: v.number(),
  },
  handler: async (ctx, args) => {
    await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('sessionShares')
      .withIndex('by_shareId', (q) => q.eq('shareId', args.shareId))
      .first();
    if (!row) throw new Error('share_not_found');
    if (row.revision !== args.expectedRevision) throw new Error('share_revision_conflict');
    const now = Date.now();
    const nextRevision = row.revision + 1;
    await ctx.db.patch(row._id, {
      status: 'revoked',
      revision: nextRevision,
      updatedAt: now,
    });
    return toShareView({
      ...row,
      status: 'revoked',
      revision: nextRevision,
      updatedAt: now,
    });
  },
});
