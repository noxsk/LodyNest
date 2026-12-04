import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { requireE2eeDeviceAccess } from './lib/e2eeAuth';
import { requireAuthenticatedUser } from './lib/session';

// --- CloudApi `e2eeJoinMailbox` namespace (6 public functions) ---

export const begin = mutation({
  args: {
    workspaceId: v.string(),
    pairingSessionId: v.string(),
    genesisHash: v.string(),
    signingPublicKey: v.string(),
    credentialHash: v.string(),
    requestHex: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();

    if (existing) {
      return {
        workspaceId: existing.workspaceId,
        pairingSessionId: existing.pairingSessionId,
        genesisHash: existing.genesisHash,
        signingPublicKey: existing.signingPublicKey,
        credentialHash: existing.credentialHash,
        requestHex: existing.requestHex,
        accountId: existing.accountId,
        status: existing.status,
      };
    }

    const now = Date.now();
    await ctx.db.insert('e2eeJoinSessions', {
      workspaceId: args.workspaceId,
      pairingSessionId: args.pairingSessionId,
      accountId: user.userId,
      genesisHash: args.genesisHash,
      signingPublicKey: args.signingPublicKey,
      credentialHash: args.credentialHash,
      requestHex: args.requestHex,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });

    return {
      workspaceId: args.workspaceId,
      pairingSessionId: args.pairingSessionId,
      genesisHash: args.genesisHash,
      signingPublicKey: args.signingPublicKey,
      credentialHash: args.credentialHash,
      requestHex: args.requestHex,
      accountId: user.userId,
      status: 'pending' as const,
    };
  },
});

export const status = query({
  args: {
    workspaceId: v.string(),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row || row.accountId !== user.userId) {
      throw new Error('join_session_not_found');
    }
    return {
      workspaceId: row.workspaceId,
      pairingSessionId: row.pairingSessionId,
      genesisHash: row.genesisHash,
      signingPublicKey: row.signingPublicKey,
      credentialHash: row.credentialHash,
      requestHex: row.requestHex,
      accountId: row.accountId,
      status: row.status,
    };
  },
});

export const readRequest = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('join_session_not_found');
    }
    return {
      workspaceId: row.workspaceId,
      pairingSessionId: row.pairingSessionId,
      genesisHash: row.genesisHash,
      signingPublicKey: row.signingPublicKey,
      credentialHash: row.credentialHash,
      requestHex: row.requestHex,
      accountId: row.accountId,
      status: row.status,
    };
  },
});

export const cancel = mutation({
  args: {
    workspaceId: v.string(),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (row && row.accountId === user.userId) {
      await ctx.db.patch(row._id, { status: 'cancelled', updatedAt: Date.now() });
    }
    return { status: 'cancelled' as const };
  },
});

export const publish = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
    invitationHex: v.string(),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('join_session_not_found');
    }
    if (row.status === 'cancelled') {
      throw new Error('join_session_cancelled');
    }
    await ctx.db.patch(row._id, {
      status: 'published',
      publisher: device.signingPublicKey ?? device.credentialHash,
      invitationHex: args.invitationHex.toLowerCase(),
      updatedAt: Date.now(),
    });
    return { status: 'published' as const };
  },
});

export const claim = query({
  args: {
    workspaceId: v.string(),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeJoinSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row || row.accountId !== user.userId) {
      throw new Error('join_session_not_found');
    }
    return {
      workspaceId: row.workspaceId,
      pairingSessionId: row.pairingSessionId,
      genesisHash: row.genesisHash,
      signingPublicKey: row.signingPublicKey,
      credentialHash: row.credentialHash,
      requestHex: row.requestHex,
      accountId: row.accountId,
      status: row.status,
      publisher: row.publisher ?? null,
      invitationHex: row.invitationHex ?? null,
    };
  },
});
