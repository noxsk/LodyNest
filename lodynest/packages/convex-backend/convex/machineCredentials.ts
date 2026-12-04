import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

// --- CloudApi `machineCredentials` namespace (2 public functions) ---

export const getMachineCredentialState = query({
  args: { workspaceId: v.string(), machineId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return { revocableCount: 0 };
    const rows = await ctx.db
      .query('cliApiKeys')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .collect();
    const active = rows.filter((r) => r.userId === user.userId && r.revokedAt === undefined);
    return { revocableCount: active.length };
  },
});

export const revokeMachineCredentials = mutation({
  args: { workspaceId: v.string(), machineId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('cliApiKeys')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .collect();
    const now = Date.now();
    let revokedCount = 0;
    for (const row of rows) {
      if (row.userId === user.userId && row.revokedAt === undefined) {
        await ctx.db.patch(row._id, { revokedAt: now });
        revokedCount++;
      }
    }
    return { revokedCount };
  },
});
