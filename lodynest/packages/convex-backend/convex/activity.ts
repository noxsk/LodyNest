import { mutation } from './_generated/server';
import { v } from 'convex/values';
import { requireAuthenticatedUser } from './lib/session';

// --- CloudApi `activity` namespace (1 public function) ---

export const recordMyWorkspaceDailyActiveUser = mutation({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const now = new Date();
    const dayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const existing = await ctx.db
      .query('dailyActiveUsers')
      .withIndex('by_workspace_user_day', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('userId', user.userId).eq('dayStartMs', dayStartMs)
      )
      .first();
    if (existing) {
      return { created: false, dayStartMs };
    }
    await ctx.db.insert('dailyActiveUsers', {
      workspaceId: args.workspaceId,
      userId: user.userId,
      dayStartMs,
    });
    return { created: true, dayStartMs };
  },
});
