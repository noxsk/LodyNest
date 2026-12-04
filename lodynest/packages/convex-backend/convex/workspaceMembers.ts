import { query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser } from './lib/session';

// --- CloudApi `workspaceMembers` namespace (1 public function) ---

export const list = query({
  args: {
    workspaceId: v.string(),
    accountId: v.string(),
  },
  handler: async (ctx, _args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    return [
      {
        userId: user.userId,
        name: user.name ?? null,
        image: null,
      },
    ];
  },
});
