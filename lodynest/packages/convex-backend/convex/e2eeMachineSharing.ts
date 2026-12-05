import { action, query } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { getAuthenticatedUser } from './lib/session';

const scopeArgs = {
  workspaceId: v.string(),
  credential: v.string(),
  cliToken: v.optional(v.string()),
  genesisHash: v.string(),
  machineId: v.string(),
  ownerMembershipId: v.string(),
  generation: v.string(),
};

// --- CloudApi `e2eeMachineSharing` namespace (5 public functions) ---

export const listVersions = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query('e2eeMachineSharingHeads')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return rows.map((r) => ({
      machineId: r.machineId,
      generation: r.generation,
      revision: r.revision,
    }));
  },
});

export const readHead = action({
  args: {
    ...scopeArgs,
    includeVersion: v.optional(v.literal(true)),
  },
  handler: async (ctx, args): Promise<unknown> => {
    return ctx.runQuery(internal.lib.e2eeMachineSharingDb.readHeadInternal, args);
  },
});

export const readVersion = action({
  args: {
    ...scopeArgs,
    revision: v.number(),
  },
  handler: async (ctx, args): Promise<unknown> => {
    return ctx.runQuery(internal.lib.e2eeMachineSharingDb.readVersionInternal, args);
  },
});

export const readRequest = action({
  args: {
    ...scopeArgs,
    requestId: v.string(),
  },
  handler: async (ctx, args): Promise<unknown> => {
    return ctx.runQuery(internal.lib.e2eeMachineSharingDb.readRequestInternal, args);
  },
});

export const commit = action({
  args: {
    ...scopeArgs,
    expectedHead: v.union(
      v.null(),
      v.object({
        workspaceId: v.string(),
        genesisHash: v.string(),
        machineId: v.string(),
        ownerMembershipId: v.string(),
        generation: v.string(),
        status: v.union(v.literal('active'), v.literal('removed')),
        revision: v.number(),
        digest: v.union(v.string(), v.null()),
      })
    ),
    revision: v.number(),
    previousDigest: v.union(v.string(), v.null()),
    requestId: v.string(),
    frameHex: v.string(),
  },
  handler: async (ctx, args): Promise<unknown> => {
    return ctx.runMutation(internal.lib.e2eeMachineSharingDb.commitInternal, args);
  },
});
