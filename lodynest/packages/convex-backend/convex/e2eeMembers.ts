import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { randomHex, requireE2eeDeviceAccess } from './lib/e2eeAuth';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

const offerValidator = v.object({
  version: v.union(v.literal(1), v.literal(2)),
  workspaceId: v.string(),
  genesisHash: v.string(),
  genesisRecordHex: v.optional(v.string()),
  endorser: v.string(),
  token: v.string(),
  mode: v.union(v.literal('email'), v.literal('link')),
  expiresAt: v.number(),
  checkpointPosition: v.optional(v.number()),
  checkpointHash: v.optional(v.string()),
  signature: v.optional(v.string()),
});

function stripOfferSignature<T extends { signature?: string }>(offer: T): Omit<T, 'signature'> {
  const { signature: _, ...rest } = offer;
  return rest;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}

function rowToMemberRequest(row: {
  requestId: string;
  workspaceId: string;
  accountId: string;
  keyPackageHex: string;
  signingPublicKey: string;
  source: 'email' | 'link';
  state: 'pending' | 'admitting' | 'committed' | 'rejected' | 'cancelled';
  expiresAt: number;
  offerJson: string;
  requestMac?: string;
}) {
  return {
    id: row.requestId,
    workspaceId: row.workspaceId,
    accountId: row.accountId,
    keyPackageHex: row.keyPackageHex,
    signingPublicKey: row.signingPublicKey,
    requestId: row.requestId,
    source: row.source,
    state: row.state,
    expiresAt: row.expiresAt,
    offer: JSON.parse(row.offerJson),
    ...(row.requestMac ? { requestMac: row.requestMac } : {}),
  };
}

// --- CloudApi `e2eeMembers` namespace (10 public functions) ---

export const workspaces = query({
  args: {},
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];

    const myMemberships = await ctx.db
      .query('e2eeWorkspaceMemberships')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .collect();

    const results = [];
    for (const membership of myMemberships) {
      const ws = await ctx.db
        .query('e2eeWorkspaces')
        .withIndex('by_workspaceId', (q) => q.eq('workspaceId', membership.workspaceId))
        .first();
      if (!ws || ws.contentMode !== 'e2ee' || !ws.genesisHash) continue;

      const wsMembers = await ctx.db
        .query('e2eeWorkspaceMemberships')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', ws.workspaceId))
        .collect();

      results.push({
        id: ws.workspaceId,
        name: ws.name ?? ws.workspaceId,
        slug: ws.slug ?? ws.workspaceId,
        contentMode: 'e2ee' as const,
        contentModeVersion: ws.contentModeVersion,
        cryptoOrgId: ws.genesisHash,
        genesisHash: ws.genesisHash,
        role: membership.role,
        members: wsMembers.map((m) => ({
          id: m._id,
          userId: m.accountId,
          role: m.role,
          user: {
            id: m.accountId,
            name: m.displayName ?? m.accountId,
            email: m.email ?? `${m.accountId}@lodynest.local`,
          },
        })),
      });
    }
    return results;
  },
});

export const createInvitation = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    offer: offerValidator,
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const existing = await ctx.db
      .query('e2eeMemberInvitations')
      .withIndex('by_token', (q) => q.eq('token', args.offer.token))
      .first();

    if (!existing) {
      await ctx.db.insert('e2eeMemberInvitations', {
        workspaceId: args.workspaceId,
        token: args.offer.token,
        mode: args.offer.mode,
        recipientEmail: args.email?.trim().toLowerCase(),
        offerJson: JSON.stringify(args.offer),
        revoked: false,
        expiresAt: args.offer.expiresAt,
        createdAt: Date.now(),
      });
    }

    return { offer: args.offer };
  },
});

export const preview = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const inv = await ctx.db
      .query('e2eeMemberInvitations')
      .withIndex('by_token', (q) => q.eq('token', args.token))
      .first();
    if (!inv || inv.revoked || Date.now() > inv.expiresAt) {
      return { status: 'unavailable' as const };
    }
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', inv.workspaceId))
      .first();
    const user = await getAuthenticatedUser(ctx);
    const parsedOffer = JSON.parse(inv.offerJson);
    const matchesRecipient =
      inv.recipientEmail && user?.email
        ? inv.recipientEmail.toLowerCase() === user.email.toLowerCase()
        : null;

    return {
      status: 'available' as const,
      workspaceName: ws?.name ?? inv.workspaceId,
      workspaceSlug: ws?.slug ?? null,
      offer: stripOfferSignature(parsedOffer),
      ...(ws?.genesisRecordHex ? { genesisRecordHex: ws.genesisRecordHex } : {}),
      recipientEmailMasked: inv.recipientEmail ? maskEmail(inv.recipientEmail) : null,
      matchesRecipient,
    };
  },
});

export const submit = mutation({
  args: {
    token: v.string(),
    keyPackageHex: v.string(),
    requestMac: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const inv = await ctx.db
      .query('e2eeMemberInvitations')
      .withIndex('by_token', (q) => q.eq('token', args.token))
      .first();
    if (!inv || inv.revoked || Date.now() > inv.expiresAt) {
      throw new Error('invitation_unavailable');
    }

    const existing = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_token_account', (q) =>
        q.eq('token', args.token).eq('accountId', user.userId)
      )
      .first();
    if (existing && existing.state !== 'cancelled' && existing.state !== 'rejected') {
      return rowToMemberRequest(existing);
    }

    const now = Date.now();
    const requestId = `mr_${randomHex(12)}`;
    const normalizedPkg = args.keyPackageHex.toLowerCase();
    const normalizedMac = args.requestMac?.trim().toLowerCase();
    const signingPublicKey = normalizedPkg.slice(0, 64).padEnd(64, '0');
    const row = {
      requestId,
      workspaceId: inv.workspaceId,
      accountId: user.userId,
      token: args.token,
      keyPackageHex: normalizedPkg,
      signingPublicKey,
      source: inv.mode,
      state: 'pending' as const,
      applicantName: user.name ?? user.email ?? user.userId,
      applicantEmail: user.email ?? `${user.userId}@lodynest.local`,
      offerJson: inv.offerJson,
      ...(normalizedMac && /^[0-9a-f]{64}$/.test(normalizedMac)
        ? { requestMac: normalizedMac }
        : {}),
      expiresAt: inv.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert('e2eeMemberRequests', row);
    return rowToMemberRequest(row);
  },
});

export const retire = mutation({
  args: {
    token: v.string(),
    keyPackageHex: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_token_account', (q) =>
        q.eq('token', args.token).eq('accountId', user.userId)
      )
      .first();
    if (!row) {
      return { state: 'cancelled' as const };
    }
    if (row.state === 'pending') {
      await ctx.db.patch(row._id, { state: 'cancelled', updatedAt: Date.now() });
      return { state: 'cancelled' as const };
    }
    return { state: row.state };
  },
});

export const pending = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const now = Date.now();
    const invRows = await ctx.db
      .query('e2eeMemberInvitations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    const reqRows = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();

    const invitations = invRows
      .filter((i) => !i.revoked && i.expiresAt > now)
      .map((i) => {
        const parsed = JSON.parse(i.offerJson);
        return {
          ...stripOfferSignature(parsed),
          ...(i.recipientEmail ? { email: i.recipientEmail } : {}),
        };
      });

    const items = reqRows
      .filter((r) => r.state === 'pending' && r.expiresAt > now)
      .map((r) => ({
        ...rowToMemberRequest(r),
        applicantName: r.applicantName,
        applicantEmail: r.applicantEmail,
      }));

    return {
      invitations,
      unsignedInvitations: [],
      items,
      hasMore: false,
      seatPreview: {
        kind: 'not_billed' as const,
        reason: 'enterprise' as const,
      },
    };
  },
});

export const read = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    requestId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_workspace_requestId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('requestId', args.requestId)
      )
      .first();
    if (!row) {
      throw new Error('member_request_not_found');
    }
    return rowToMemberRequest(row);
  },
});

export const reject = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    requestId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_workspace_requestId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('requestId', args.requestId)
      )
      .first();
    if (row && row.state === 'pending') {
      await ctx.db.patch(row._id, { state: 'rejected', updatedAt: Date.now() });
    }
    return { state: 'rejected' as const };
  },
});

export const revoke = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    token: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMemberInvitations')
      .withIndex('by_token', (q) => q.eq('token', args.token))
      .first();
    if (row && row.workspaceId === args.workspaceId) {
      await ctx.db.patch(row._id, { revoked: true });
    }
    return { revoked: true as const };
  },
});

export const claim = query({
  args: {
    workspaceId: v.string(),
    requestId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeMemberRequests')
      .withIndex('by_workspace_requestId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('requestId', args.requestId)
      )
      .first();
    if (!row || row.accountId !== user.userId) {
      throw new Error('member_request_not_found');
    }
    return rowToMemberRequest(row);
  },
});
