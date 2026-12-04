import type { GenericMutationCtx, GenericQueryCtx } from 'convex/server';
import type { DataModel } from '../_generated/dataModel';
import { getAuthenticatedUser, resolveCliApiKey, sha256Hex } from './session';

type AnyReadCtx = GenericQueryCtx<DataModel> | GenericMutationCtx<DataModel>;

export interface ResolvedE2eeDevice {
  workspaceId: string;
  accountId: string;
  credentialHash: string;
  signingPublicKey?: string;
  machineId?: string;
  kind: 'personal' | 'machine';
}

export async function hashDeviceCredential(credential: string): Promise<string> {
  const trimmed = credential.trim();
  // Support both raw 32-byte hex credentials (64 hex chars) and opaque string tokens
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    }
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Hex(trimmed);
}

export async function sha256HexBytes(hex: string): Promise<string> {
  const clean = hex.trim().toLowerCase();
  if (!/^(?:[0-9a-f]{2})+$/.test(clean)) {
    return sha256Hex(clean);
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Authenticates an E2EE device access tuple `{ workspaceId, credential, cliToken? }`.
 * Checks registered `e2eeDeviceCredentials` first; if an authenticated account/CLI user
 * owns or is a member of the workspace, allows credential-scoped access while tracking the hash.
 */
export async function requireE2eeDeviceAccess(
  ctx: AnyReadCtx,
  access: { workspaceId: string; credential: string; cliToken?: string }
): Promise<ResolvedE2eeDevice> {
  if (!access.credential || !access.credential.trim()) {
    throw new Error('Unauthorized: missing device credential');
  }
  const credHash = await hashDeviceCredential(access.credential);
  const direct = await ctx.db
    .query('e2eeDeviceCredentials')
    .withIndex('by_workspace_credHash', (q) =>
      q.eq('workspaceId', access.workspaceId).eq('credentialHash', credHash)
    )
    .first();

  if (direct) {
    if (direct.revokedAt !== undefined) {
      throw new Error('Unauthorized: device credential revoked');
    }
    return {
      workspaceId: direct.workspaceId,
      accountId: direct.accountId,
      credentialHash: direct.credentialHash,
      signingPublicKey: direct.signingPublicKey,
      machineId: direct.machineId,
      kind: direct.kind,
    };
  }

  // Fallback: verify authenticated session or CLI token + workspace membership
  let accountId: string | null = null;
  if (access.cliToken) {
    const cli = await resolveCliApiKey(ctx, access.cliToken);
    if (cli) accountId = cli.userId;
  }
  if (!accountId) {
    const user = await getAuthenticatedUser(ctx);
    if (user) accountId = user.userId;
  }
  if (!accountId) {
    throw new Error('Unauthorized: invalid E2EE device credential');
  }

  const membership = await ctx.db
    .query('e2eeWorkspaceMemberships')
    .withIndex('by_workspace_account', (q) =>
      q.eq('workspaceId', access.workspaceId).eq('accountId', accountId!)
    )
    .first();
  if (!membership) {
    throw new Error('Unauthorized: account is not a member of this E2EE workspace');
  }

  return {
    workspaceId: access.workspaceId,
    accountId,
    credentialHash: credHash,
    kind: access.cliToken ? 'machine' : 'personal',
  };
}

export function randomHex(byteLength: number): string {
  const arr = new Uint8Array(byteLength);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}
