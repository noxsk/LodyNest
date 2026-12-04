import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { requireE2eeDeviceAccess } from './lib/e2eeAuth';

const groupKeyValidator = v.object({
  genesis: v.string(),
  epoch: v.number(),
  commitment: v.string(),
  recordHash: v.string(),
});

const stagedGroupValidator = v.object({
  genesis: v.string(),
  epoch: v.number(),
  commitment: v.string(),
  recordHash: v.string(),
  recordHex: v.string(),
  envelopes: v.array(
    v.object({
      recipient: v.string(),
      frameHex: v.string(),
    })
  ),
});

// --- CloudApi `e2eeEpochStaging` namespace (3 public functions) ---

export const stageGroup = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    group: stagedGroupValidator,
    round: v.optional(v.string()),
    includeReadback: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const key = args.group;

    const existing = await ctx.db
      .query('e2eeEpochStaging')
      .withIndex('by_key', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', key.genesis)
          .eq('epoch', key.epoch)
          .eq('commitmentHex', key.commitment)
          .eq('recordHashHex', key.recordHash)
      )
      .first();

    const payloadJson = JSON.stringify(args.group);
    if (existing) {
      if (existing.payloadJson !== payloadJson) {
        throw new Error('epoch_staging_conflict');
      }
    } else {
      await ctx.db.insert('e2eeEpochStaging', {
        workspaceId: args.workspaceId,
        genesisHash: key.genesis,
        epoch: key.epoch,
        commitmentHex: key.commitment,
        recordHashHex: key.recordHash,
        signerHex: device.signingPublicKey ?? device.credentialHash,
        payloadJson,
        createdAt: Date.now(),
      });
    }

    return args.includeReadback ? { ok: true as const, group: args.group } : { ok: true as const };
  },
});

export const readGroup = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    key: groupKeyValidator,
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeEpochStaging')
      .withIndex('by_key', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.key.genesis)
          .eq('epoch', args.key.epoch)
          .eq('commitmentHex', args.key.commitment)
          .eq('recordHashHex', args.key.recordHash)
      )
      .first();
    if (!row) return null;
    return JSON.parse(row.payloadJson);
  },
});

export const deleteGroup = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    key: groupKeyValidator,
    occupied: v.object({
      epoch: v.number(),
      commitment: v.string(),
    }),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    if (
      args.occupied.epoch !== args.key.epoch ||
      args.occupied.commitment === args.key.commitment
    ) {
      throw new Error('epoch_staging_delete_not_obsolete');
    }
    const row = await ctx.db
      .query('e2eeEpochStaging')
      .withIndex('by_key', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.key.genesis)
          .eq('epoch', args.key.epoch)
          .eq('commitmentHex', args.key.commitment)
          .eq('recordHashHex', args.key.recordHash)
      )
      .first();
    if (!row) {
      return { ok: true as const, done: false };
    }
    await ctx.db.delete(row._id);
    return { ok: true as const, done: true };
  },
});
