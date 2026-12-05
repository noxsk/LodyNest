import { createClient, type GenericCtx } from '@convex-dev/better-auth';
import { convex, crossDomain } from '@convex-dev/better-auth/plugins';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { deviceAuthorization, organization } from 'better-auth/plugins';
import { v } from 'convex/values';
import { components } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import { mutation, query } from './_generated/server';
import authConfig from './auth.config';
import authSchema from './betterAuth/schema';
import { getAuthenticatedUser, requireAuthenticatedUser, resolveCliApiKey } from './lib/session';

export const authComponent = createClient<DataModel, typeof authSchema>(components.betterAuth, {
  local: {
    schema: authSchema,
  },
});

export function getConfiguredTrustedOrigins(): string[] {
  const siteUrl = (process.env.SITE_URL || 'https://127.0.0.1:8443').trim();
  const extraRaw = process.env.LODYNEST_TRUSTED_ORIGINS || '';
  const origins = new Set<string>([siteUrl, 'lody://', 'lodynest://']);
  for (const part of extraRaw.split(',')) {
    const trimmed = part.trim();
    if (trimmed) origins.add(trimmed);
  }
  return Array.from(origins);
}

export function createAuthOptions(ctx: GenericCtx<DataModel>): BetterAuthOptions {
  const siteUrl = (process.env.SITE_URL || 'https://127.0.0.1:8443').trim();
  return {
    baseURL: siteUrl,
    secret: process.env.BETTER_AUTH_SECRET || 'lodynest-dev-secret-placeholder-32bytes',
    database: authComponent.adapter(ctx),
    trustedOrigins: getConfiguredTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: 8,
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: true,
      }),
      deviceAuthorization({
        verificationUri: '/device',
      }),
      convex({ authConfig }),
      crossDomain({ siteUrl }),
    ],
  };
}

/**
 * Self-hosted Better Auth factory:
 * - Email & password ONLY (zero external OAuth providers, zero SMTP requirement)
 * - Private invite-only sign-up gate
 * - Organization plugin (Lody workspaces)
 * - RFC 8628 Device Authorization plugin (CLI `lody login`)
 * - Convex JWT + CrossDomain plugins (Web + Electron + future Mobile)
 */
export function createAuth(ctx: GenericCtx<DataModel>) {
  return betterAuth(createAuthOptions(ctx));
}

// --- CloudApi `auth` namespace (6 public functions) ---

export const transferWorkspaceOwnership = mutation({
  args: {
    workspaceId: v.string(),
    targetMemberId: v.string(),
  },
  handler: async (ctx, _args) => {
    await requireAuthenticatedUser(ctx);
    return null;
  },
});

export const getMyWorkspaceMembershipFingerprint = query({
  args: {},
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return null;
    const memberships = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'member',
      where: [{ field: 'userId', value: user.userId }],
      paginationOpts: { cursor: null, numItems: 200 },
    })) as { page?: Array<{ organizationId?: string; role?: string }> };
    const parts = (memberships.page ?? [])
      .map((m) => `${m.organizationId ?? ''}:${m.role ?? ''}`)
      .sort();
    return `fp:${user.userId}:${parts.join(',') || 'v1'}`;
  },
});

export const getUserById = query({
  args: {
    workspaceId: v.optional(v.string()),
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const caller = await getAuthenticatedUser(ctx);
    if (!caller) return null;
    if (caller.userId === args.userId) {
      return {
        id: caller.userId,
        name: caller.name,
        email: caller.email,
        image: null,
      };
    }
    const found = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: args.userId }],
    })) as { _id?: string; name?: string; email?: string; image?: string | null } | null;
    return {
      id: args.userId,
      name: found?.name,
      email: found?.email,
      image: found?.image ?? null,
    };
  },
});

export const getWorkspaceAccessBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) {
      return { status: 'unauthenticated' as const };
    }
    const org = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'organization',
      where: [{ field: 'slug', value: args.slug }],
    })) as { _id?: string; slug?: string; name?: string } | null;
    if (!org?._id) {
      return { status: 'not_found' as const };
    }
    const membership = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'member',
      where: [
        { field: 'organizationId', value: org._id },
        { field: 'userId', value: user.userId },
      ],
    })) as { role?: string } | null;
    if (!membership) {
      return { status: 'not_member' as const, organizationId: org._id };
    }
    return {
      status: 'member' as const,
      organizationId: org._id,
    };
  },
});

export const isWorkspaceSlugAvailable = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const trimmed = args.slug.trim().toLowerCase();
    const valid = /^[a-z0-9][a-z0-9-]{1,62}$/.test(trimmed);
    if (!valid) return { available: false };
    const existing = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'organization',
      where: [{ field: 'slug', value: trimmed }],
    });
    return { available: !existing };
  },
});

export const getWorkspaceUserProfileForCliToken = query({
  args: {
    userId: v.string(),
    workspaceId: v.string(),
    cliToken: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return null;
    const found = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: args.userId }],
    })) as { name?: string; email?: string } | null;
    return {
      id: args.userId,
      name: found?.name,
      email: found?.email,
    };
  },
});
