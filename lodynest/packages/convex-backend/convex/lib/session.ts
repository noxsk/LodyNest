import type { GenericMutationCtx, GenericQueryCtx } from 'convex/server';
import type { DataModel } from '../_generated/dataModel';

type AnyReadCtx = GenericQueryCtx<DataModel> | GenericMutationCtx<DataModel>;

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getAuthenticatedUser(
  ctx: AnyReadCtx
): Promise<{ userId: string; email?: string; name?: string } | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return {
    userId: identity.subject,
    email: identity.email,
    name: identity.name,
  };
}

export async function requireAuthenticatedUser(
  ctx: AnyReadCtx
): Promise<{ userId: string; email?: string; name?: string }> {
  const user = await getAuthenticatedUser(ctx);
  if (!user) {
    throw new Error('Unauthorized');
  }
  return user;
}

export async function resolveCliApiKey(
  ctx: AnyReadCtx,
  cliToken: string
): Promise<{
  keyId: string;
  userId: string;
  machineId?: string;
  workspaceId?: string;
} | null> {
  const trimmed = cliToken.trim();
  if (!trimmed) return null;
  const tokenHash = await sha256Hex(trimmed);
  const row = await ctx.db
    .query('cliApiKeys')
    .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
    .first();
  if (!row || row.revokedAt !== undefined) {
    return null;
  }
  return {
    keyId: row.keyId,
    userId: row.userId,
    ...(row.machineId ? { machineId: row.machineId } : {}),
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
  };
}
