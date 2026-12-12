import { mutation, query } from './_generated/server';
import { ConvexError, v } from 'convex/values';
import { randomHex, requireE2eeDeviceAccess } from './lib/e2eeAuth';
import { requireAuthenticatedUser } from './lib/session';

// --- CloudApi `e2eeAccountPairing` namespace (6 public functions) ---

export const submit = mutation({
  args: {
    lookupId: v.string(),
    requestHex: v.string(),
    requestTagHex: v.string(),
    direction: v.union(v.literal('requester-shows'), v.literal('approver-shows')),
    deviceName: v.string(),
    expiresAt: v.number(),
    workspaces: v.array(v.object({ workspaceId: v.string(), genesisHash: v.string() })),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const normalizedRequestHex = args.requestHex.toLowerCase();
    const normalizedRequestTagHex = args.requestTagHex.toLowerCase();
    const now = Date.now();

    if (args.direction === 'approver-shows') {
      // Approver-shown QR codes are unique across accounts: once used or ended, only a new one works.
      const existingByLookup = await ctx.db
        .query('e2eeAccountPairings')
        .withIndex('by_lookupId', (q) => q.eq('lookupId', args.lookupId))
        .first();
      if (existingByLookup) {
        const samePendingRequest =
          existingByLookup.accountId === user.userId &&
          existingByLookup.direction === 'approver-shows' &&
          existingByLookup.requestHex === normalizedRequestHex &&
          existingByLookup.requestTagHex === normalizedRequestTagHex &&
          existingByLookup.status === 'pending' &&
          existingByLookup.expiresAt > now;
        if (samePendingRequest) {
          return {
            requestId: existingByLookup.requestId,
            status: existingByLookup.status,
            deviceName: existingByLookup.deviceName,
            approximateLocation: existingByLookup.approximateLocation ?? null,
            requestedAt: existingByLookup.requestedAt,
            expiresAt: existingByLookup.expiresAt,
          };
        }
        throw new ConvexError({ code: 'e2ee_account_pairing_conflict' });
      }
    } else {
      const existing = await ctx.db
        .query('e2eeAccountPairings')
        .withIndex('by_account_lookup', (q) =>
          q.eq('accountId', user.userId).eq('lookupId', args.lookupId)
        )
        .first();

      if (existing) {
        return {
          requestId: existing.requestId,
          status: existing.status,
          deviceName: existing.deviceName,
          approximateLocation: existing.approximateLocation ?? null,
          requestedAt: existing.requestedAt,
          expiresAt: existing.expiresAt,
        };
      }
    }

    const requestId = `ap_${randomHex(12)}`;
    await ctx.db.insert('e2eeAccountPairings', {
      requestId,
      accountId: user.userId,
      lookupId: args.lookupId,
      requestHex: normalizedRequestHex,
      requestTagHex: normalizedRequestTagHex,
      direction: args.direction,
      deviceName: args.deviceName,
      status: 'pending',
      workspacesJson: JSON.stringify(args.workspaces),
      approvalsJson: JSON.stringify([]),
      requestedAt: now,
      expiresAt: args.expiresAt,
    });

    return {
      requestId,
      status: 'pending' as const,
      deviceName: args.deviceName,
      approximateLocation: null,
      requestedAt: now,
      expiresAt: args.expiresAt,
    };
  },
});

export const pending = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuthenticatedUser(ctx);
    const now = Date.now();
    const rows = await ctx.db
      .query('e2eeAccountPairings')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .collect();

    return rows
      .filter((r) => r.status === 'pending' && r.expiresAt > now)
      .map((r) => ({
        requestId: r.requestId,
        status: r.status,
        deviceName: r.deviceName,
        approximateLocation: r.approximateLocation ?? null,
        requestedAt: r.requestedAt,
        expiresAt: r.expiresAt,
      }));
  },
});

export const read = query({
  args: { lookupId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeAccountPairings')
      .withIndex('by_account_lookup', (q) =>
        q.eq('accountId', user.userId).eq('lookupId', args.lookupId)
      )
      .first();
    if (!row) return null;

    const workspaces = JSON.parse(row.workspacesJson) as Array<{
      workspaceId: string;
      genesisHash: string;
    }>;

    const enrichedWorkspaces = [];
    for (const item of workspaces) {
      const ws = await ctx.db
        .query('e2eeWorkspaces')
        .withIndex('by_workspaceId', (q) => q.eq('workspaceId', item.workspaceId))
        .first();
      enrichedWorkspaces.push({
        ...item,
        checkpoint:
          ws && ws.ledgerHeadHash
            ? { headHash: ws.ledgerHeadHash, length: ws.ledgerLength }
            : null,
      });
    }

    const effectiveStatus =
      row.status === 'pending' && Date.now() > row.expiresAt ? ('expired' as const) : row.status;

    return {
      requestId: row.requestId,
      status: effectiveStatus,
      deviceName: row.deviceName,
      approximateLocation: row.approximateLocation ?? null,
      requestedAt: row.requestedAt,
      expiresAt: row.expiresAt,
      lookupId: row.lookupId,
      requestHex: row.requestHex,
      requestTagHex: row.requestTagHex,
      workspaces: enrichedWorkspaces,
    };
  },
});

export const decline = mutation({
  args: { requestId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeAccountPairings')
      .withIndex('by_account_requestId', (q) =>
        q.eq('accountId', user.userId).eq('requestId', args.requestId)
      )
      .first();
    if (row && row.status === 'pending') {
      await ctx.db.patch(row._id, { status: 'declined' });
    }
    return { status: 'declined' as const };
  },
});

export const publish = mutation({
  args: {
    lookupId: v.string(),
    approvalHex: v.string(),
    approvalTagHex: v.string(),
    invitations: v.array(
      v.object({
        workspaceId: v.string(),
        credential: v.string(),
        cliToken: v.optional(v.string()),
        genesisHash: v.string(),
        invitationHex: v.optional(v.string()),
        admissionRecordHex: v.optional(v.string()),
        delivery: v.optional(v.object({ id: v.string(), frameHex: v.string() })),
      })
    ),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeAccountPairings')
      .withIndex('by_account_lookup', (q) =>
        q.eq('accountId', user.userId).eq('lookupId', args.lookupId)
      )
      .first();
    if (!row) {
      throw new Error('account_pairing_not_found');
    }

    const deliveredWorkspaces: string[] = [];
    for (const inv of args.invitations) {
      await requireE2eeDeviceAccess(ctx, {
        workspaceId: inv.workspaceId,
        credential: inv.credential,
        cliToken: inv.cliToken,
      });
      deliveredWorkspaces.push(inv.workspaceId);
    }

    const existingApprovals = JSON.parse(row.approvalsJson) as Array<Record<string, unknown>>;
    existingApprovals.push({
      approvalHex: args.approvalHex.toLowerCase(),
      approvalTagHex: args.approvalTagHex.toLowerCase(),
      invitations: args.invitations.map((inv) => ({
        workspaceId: inv.workspaceId,
        genesisHash: inv.genesisHash,
        ...(inv.invitationHex ? { invitationHex: inv.invitationHex.toLowerCase() } : {}),
        ...(inv.admissionRecordHex
          ? { admissionRecordHex: inv.admissionRecordHex.toLowerCase() }
          : {}),
      })),
      publishedAt: Date.now(),
    });

    await ctx.db.patch(row._id, {
      status: 'approved',
      approvalsJson: JSON.stringify(existingApprovals),
    });

    return {
      status: 'published' as const,
      deliveredWorkspaces,
    };
  },
});

export const claim = query({
  args: { lookupId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeAccountPairings')
      .withIndex('by_account_lookup', (q) =>
        q.eq('accountId', user.userId).eq('lookupId', args.lookupId)
      )
      .first();
    if (!row) return null;

    const effectiveStatus =
      row.status === 'pending' && Date.now() > row.expiresAt ? ('expired' as const) : row.status;

    return {
      status: effectiveStatus,
      approvals: JSON.parse(row.approvalsJson),
    };
  },
});
