import { query } from './_generated/server';
import { v } from 'convex/values';
import { resolveCliApiKey } from './lib/session';

// --- CloudApi `deviceAuth` namespace (2 public functions + CLI token validator) ---

export const listMyWorkspacesForCliToken = query({
  args: {
    token: v.string(),
    includeEncrypted: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.token);
    if (!key) {
      return { valid: false as const, userId: null, workspaces: [] };
    }
    const e2eeWorkspaces = await ctx.db.query('e2eeWorkspaces').collect();
    const workspaces = e2eeWorkspaces
      .filter((ws) => args.includeEncrypted || ws.contentMode !== 'e2ee')
      .map((ws) => ({
        id: ws.workspaceId,
        name: ws.workspaceId,
        slug: ws.workspaceId,
        role: 'owner',
      }));
    return {
      valid: true as const,
      userId: key.userId,
      workspaces,
    };
  },
});

export const getWorkspaceBillingEntitlementForCliToken = query({
  args: {
    workspaceId: v.string(),
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.token);
    if (!key) {
      return { valid: false as const };
    }
    // Self-hosted LodyNest always grants unlimited enterprise entitlement.
    return {
      valid: true as const,
      effectivePlanTier: 'enterprise' as const,
      checkoutPending: false,
    };
  },
});

/**
 * Called via CLI raw `POST /api/query` (`deviceAuth:validateCliToken`).
 */
export const validateCliToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.token);
    if (!key) {
      return { valid: false };
    }
    return {
      valid: true,
      userId: key.userId,
      user: {
        id: key.userId,
        email: `${key.userId}@lodynest.local`,
      },
    };
  },
});
