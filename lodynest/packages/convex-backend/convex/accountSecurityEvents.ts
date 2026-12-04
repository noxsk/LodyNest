import { query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser } from './lib/session';

// --- CloudApi `accountSecurityEvents` namespace (1 public function) ---

export const list = query({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) {
      return { events: [], nextCursor: null };
    }

    const rows = await ctx.db
      .query('accountSecurityEvents')
      .withIndex('by_account_time', (q) => q.eq('accountId', user.userId))
      .order('desc')
      .collect();

    const offset = args.cursor ? Number.parseInt(args.cursor, 10) || 0 : 0;
    const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
    const page = rows.slice(offset, offset + limit);
    const nextCursor = offset + limit < rows.length ? String(offset + limit) : null;

    return {
      events: page.map((e) => ({
        id: e.eventId,
        kind: e.kind,
        occurredAt: e.occurredAt,
      })),
      nextCursor,
    };
  },
});
