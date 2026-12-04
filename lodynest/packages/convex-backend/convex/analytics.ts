import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser, resolveCliApiKey } from './lib/session';

// --- CloudApi `analytics` namespace (3 public functions — privacy-first default false) ---

export const getUsageSharing = query({
  args: { accountId: v.optional(v.string()) },
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return false;
    const row = await ctx.db
      .query('userSettings')
      .withIndex('by_userId', (q) => q.eq('userId', user.userId))
      .first();
    return row?.usageSharingEnabled ?? false;
  },
});

export const setUsageSharing = mutation({
  args: { enabled: v.boolean(), accountId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('userSettings')
      .withIndex('by_userId', (q) => q.eq('userId', user.userId))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        usageSharingEnabled: args.enabled,
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert('userSettings', {
        userId: user.userId,
        usageSharingEnabled: args.enabled,
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

export const getUsageSharingForCliToken = query({
  args: { cliToken: v.string() },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return null;
    const row = await ctx.db
      .query('userSettings')
      .withIndex('by_userId', (q) => q.eq('userId', key.userId))
      .first();
    return row?.usageSharingEnabled ?? false;
  },
});
