import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

// --- CloudApi `localProjects` namespace (2 public functions) ---

export const listVisibleLocalProjects = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query('localProjects')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return rows
      .filter((r) => r.ownerUserId === user.userId || r.sharedWithTeam)
      .map((r) => ({
        machineId: r.machineId,
        localProjectId: r.localProjectId,
        ownerUserId: r.ownerUserId,
        sharedWithTeam: r.sharedWithTeam,
        updatedAt: r.updatedAt,
      }));
  },
});

export const setLocalProjectSharedWithTeam = mutation({
  args: {
    workspaceId: v.string(),
    machineId: v.string(),
    sharedWithTeam: v.boolean(),
    localProjectId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('localProjects')
      .withIndex('by_workspace_machine_project', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('machineId', args.machineId)
          .eq('localProjectId', args.localProjectId)
      )
      .first();
    const now = Date.now();
    if (existing) {
      if (existing.ownerUserId !== user.userId) {
        throw new Error('Only the project owner can update sharing');
      }
      await ctx.db.patch(existing._id, { sharedWithTeam: args.sharedWithTeam, updatedAt: now });
    } else {
      await ctx.db.insert('localProjects', {
        workspaceId: args.workspaceId,
        machineId: args.machineId,
        localProjectId: args.localProjectId,
        ownerUserId: user.userId,
        sharedWithTeam: args.sharedWithTeam,
        updatedAt: now,
      });
    }
    return { success: true as const, sharedWithTeam: args.sharedWithTeam };
  },
});
