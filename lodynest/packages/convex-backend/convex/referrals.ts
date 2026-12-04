import { mutation, query } from './_generated/server';
import { v } from 'convex/values';

// --- CloudApi `referrals` namespace (6 public functions — disabled in self-hosted mode) ---

export const createLink = mutation({
  args: { workspaceId: v.string() },
  handler: async () => ({ code: '', url: '' }),
});

export const getOverview = query({
  args: { workspaceId: v.string(), policyRefreshKey: v.optional(v.number()) },
  handler: async () => null,
});

export const listLedger = query({
  args: {
    workspaceId: v.string(),
    paginationOpts: v.object({ numItems: v.number(), cursor: v.union(v.string(), v.null()) }),
  },
  handler: async () => ({ page: [], isDone: true, continueCursor: '' }),
});

export const getCheckoutOffer = query({
  args: {
    workspaceId: v.optional(v.string()),
    code: v.optional(v.string()),
    policyRefreshKey: v.optional(v.number()),
  },
  handler: async () => ({ discount: false, sendCode: false, bound: false }),
});

export const attachLead = mutation({
  args: { code: v.string(), clickedAt: v.optional(v.number()) },
  handler: async () => ({ status: 'invalid' as const }),
});

export const dismissLead = mutation({
  args: {},
  handler: async () => null,
});
