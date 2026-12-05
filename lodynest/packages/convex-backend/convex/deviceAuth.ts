import { v } from 'convex/values';
import { components } from './_generated/api';
import { query } from './_generated/server';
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

    const e2eeRows = await ctx.db.query('e2eeWorkspaces').collect();
    const e2eeById = new Map(e2eeRows.map((row) => [row.workspaceId, row]));

    // 1. Resolve Better Auth organization memberships for this user
    const memberResult = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'member',
      where: [{ field: 'userId', value: key.userId }],
      paginationOpts: { cursor: null, numItems: 100 },
    })) as { page?: Array<{ organizationId?: string; role?: string }> };

    const seen = new Set<string>();
    const workspaces: Array<{
      id: string;
      name: string;
      slug: string;
      role: string;
    }> = [];

    for (const member of memberResult.page ?? []) {
      const orgId = member.organizationId;
      if (!orgId || seen.has(orgId)) continue;
      if (key.workspaceId && key.workspaceId !== orgId) continue;
      const e2ee = e2eeById.get(orgId);
      if (e2ee?.contentMode === 'e2ee' && !args.includeEncrypted) continue;

      const org = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: 'organization',
        where: [{ field: '_id', value: orgId }],
      })) as { _id?: string; name?: string; slug?: string } | null;
      if (!org?._id) continue;

      seen.add(org._id);
      workspaces.push({
        id: org._id,
        name: org.name ?? org._id,
        slug: org.slug ?? org._id,
        role: member.role ?? 'member',
      });
    }

    // 2. Include paired workspace or standalone E2EE workspace entries if not yet listed
    for (const ws of e2eeRows) {
      if (seen.has(ws.workspaceId)) continue;
      if (key.workspaceId && key.workspaceId !== ws.workspaceId) continue;
      if (ws.contentMode === 'e2ee' && !args.includeEncrypted) continue;
      seen.add(ws.workspaceId);
      workspaces.push({
        id: ws.workspaceId,
        name: ws.workspaceId,
        slug: ws.workspaceId,
        role: 'owner',
      });
    }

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
    const foundUser = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: key.userId }],
    })) as { _id?: string; email?: string; name?: string } | null;
    return {
      valid: true,
      userId: key.userId,
      user: {
        id: key.userId,
        email: foundUser?.email ?? `${key.userId}@lodynest.local`,
        ...(foundUser?.name ? { name: foundUser.name } : {}),
      },
    };
  },
});
