import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { requireAuthenticatedUser } from './lib/session';

const contextValidator = v.object({
  version: v.literal(1),
  id: v.string(),
  accountId: v.string(),
  workspaceId: v.string(),
  genesisHash: v.string(),
  deviceName: v.string(),
  expiresAt: v.number(),
});

function rowToRecord(row: {
  contextJson: string;
  state: 'pending' | 'approved' | 'declined' | 'cancelled';
  commitmentJson?: string;
  requesterKey?: string;
  revealJson?: string;
}) {
  return {
    context: JSON.parse(row.contextJson),
    state: row.state,
    ...(row.commitmentJson ? { commitment: JSON.parse(row.commitmentJson) } : {}),
    ...(row.requesterKey ? { requesterKey: row.requesterKey } : {}),
    ...(row.revealJson ? { reveal: JSON.parse(row.revealJson) } : {}),
  };
}

// --- CloudApi `e2eeAutomaticPairing` namespace (3 public functions) ---

export const pending = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuthenticatedUser(ctx);
    const now = Date.now();
    const rows = await ctx.db
      .query('e2eeAutomaticPairings')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .collect();
    return rows.filter((r) => r.state === 'pending' && r.expiresAt > now).map(rowToRecord);
  },
});

export const read = query({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeAutomaticPairings')
      .withIndex('by_account_pairingId', (q) =>
        q.eq('accountId', user.userId).eq('pairingId', args.id)
      )
      .first();
    if (!row) return null;
    return rowToRecord(row);
  },
});

export const exchange = mutation({
  args: {
    id: v.string(),
    context: v.optional(contextValidator),
    commitment: v.optional(v.object({ peerId: v.string(), commitment: v.string() })),
    requesterKey: v.optional(v.string()),
    reveal: v.optional(v.object({ publicKey: v.string(), nonce: v.string() })),
    terminal: v.optional(
      v.union(v.literal('approved'), v.literal('declined'), v.literal('cancelled'))
    ),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('e2eeAutomaticPairings')
      .withIndex('by_account_pairingId', (q) =>
        q.eq('accountId', user.userId).eq('pairingId', args.id)
      )
      .first();

    const now = Date.now();
    if (!existing) {
      if (!args.context) {
        throw new Error('automatic_pairing_context_required');
      }
      const record = {
        pairingId: args.id,
        accountId: user.userId,
        contextJson: JSON.stringify(args.context),
        state: args.terminal ?? ('pending' as const),
        commitmentJson: args.commitment ? JSON.stringify(args.commitment) : undefined,
        requesterKey: args.requesterKey,
        revealJson: args.reveal ? JSON.stringify(args.reveal) : undefined,
        expiresAt: args.context.expiresAt,
        updatedAt: now,
      };
      await ctx.db.insert('e2eeAutomaticPairings', record);
      return rowToRecord(record);
    }

    // Each field is immutable once published
    const patch: Record<string, unknown> = { updatedAt: now };
    if (args.commitment && !existing.commitmentJson) {
      patch.commitmentJson = JSON.stringify(args.commitment);
    }
    if (args.requesterKey && !existing.requesterKey) {
      patch.requesterKey = args.requesterKey;
    }
    if (args.reveal && !existing.revealJson) {
      patch.revealJson = JSON.stringify(args.reveal);
    }
    if (args.terminal && existing.state === 'pending') {
      patch.state = args.terminal;
    }

    await ctx.db.patch(existing._id, patch);
    const updated = {
      contextJson: existing.contextJson,
      state: (patch.state as typeof existing.state | undefined) ?? existing.state,
      commitmentJson: (patch.commitmentJson as string | undefined) ?? existing.commitmentJson,
      requesterKey: (patch.requesterKey as string | undefined) ?? existing.requesterKey,
      revealJson: (patch.revealJson as string | undefined) ?? existing.revealJson,
    };
    return rowToRecord(updated);
  },
});
