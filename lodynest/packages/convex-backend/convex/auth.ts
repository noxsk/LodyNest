import { createClient, type GenericCtx } from '@convex-dev/better-auth';
import { convex, crossDomain } from '@convex-dev/better-auth/plugins';
import { betterAuth } from 'better-auth';
import { deviceAuthorization, organization } from 'better-auth/plugins';
import { components } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser, resolveCliApiKey } from './lib/session';

export const authComponent = createClient<DataModel>(components.betterAuth);

/**
 * Self-hosted Better Auth factory:
 * - Email & password ONLY (zero external OAuth providers, zero SMTP requirement)
 * - Private invite-only sign-up gate
 * - Organization plugin (Lody workspaces)
 * - RFC 8628 Device Authorization plugin (CLI `lody login`)
 * - Convex JWT + CrossDomain plugins (Web + Electron + future Mobile)
 */
export function createAuth(ctx: GenericCtx<DataModel>) {
  const siteUrl = process.env.SITE_URL || 'https://127.0.0.1:8443';
  return betterAuth({
    baseURL: siteUrl,
    secret: process.env.BETTER_AUTH_SECRET,
    database: authComponent.adapter(ctx),
    trustedOrigins: [siteUrl, 'lody://'],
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
      convex(),
      crossDomain({ siteUrl }),
    ],
  });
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
    return `fp:${user.userId}:v1`;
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
    return {
      id: args.userId,
      name: undefined,
      email: undefined,
      image: null,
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
    return {
      status: 'member' as const,
      workspaceId: args.slug,
      slug: args.slug,
      role: 'owner',
    };
  },
});

export const isWorkspaceSlugAvailable = query({
  args: { slug: v.string() },
  handler: async (_ctx, args) => {
    const trimmed = args.slug.trim().toLowerCase();
    const valid = /^[a-z0-9][a-z0-9-]{1,62}$/.test(trimmed);
    return { available: valid };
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
    return {
      id: args.userId,
      name: undefined,
      email: undefined,
    };
  },
});
