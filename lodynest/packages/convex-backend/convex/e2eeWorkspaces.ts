import { action, mutation, query } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { requireE2eeDeviceAccess } from './lib/e2eeAuth';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

const deviceProfileValidator = v.object({
  client: v.union(
    v.literal('mobile'),
    v.literal('desktop'),
    v.literal('daemon'),
    v.literal('web')
  ),
  name: v.optional(v.string()),
  model: v.optional(v.string()),
  os: v.optional(v.string()),
  osVersion: v.optional(v.string()),
  appVersion: v.optional(v.string()),
});

const appendRecordArgs = {
  workspaceId: v.string(),
  requestId: v.string(),
  recordHex: v.string(),
  evidenceHex: v.optional(v.string()),
  credentialHash: v.optional(v.string()),
  signerCredential: v.optional(v.string()),
  machinePairingSessionId: v.optional(v.string()),
  pairingSessionId: v.optional(v.string()),
};

const historyArgs = {
  workspaceId: v.string(),
  cliToken: v.optional(v.string()),
  credential: v.optional(v.string()),
  cursor: v.optional(v.string()),
  after: v.optional(v.string()),
  checkpoint: v.optional(v.object({ headHash: v.string(), length: v.number() })),
  fromIndex: v.optional(v.number()),
  limit: v.optional(v.number()),
};

// --- CloudApi `e2eeWorkspaces` namespace (10 public functions) ---

export const describe = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws) {
      return {
        workspaceId: args.workspaceId,
        contentMode: 'plaintext' as const,
        contentModeVersion: 1 as const,
      };
    }
    if (ws.contentMode === 'e2ee' && ws.genesisHash) {
      return {
        workspaceId: ws.workspaceId,
        contentMode: 'e2ee' as const,
        contentModeVersion: 1 as const,
        cryptoOrgId: ws.genesisHash,
        genesisHash: ws.genesisHash,
        activation: 'control-only' as const,
      };
    }
    return {
      workspaceId: ws.workspaceId,
      contentMode: 'plaintext' as const,
      contentModeVersion: 1 as const,
    };
  },
});

export const ledgerHead = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws || ws.contentMode !== 'e2ee' || !ws.genesisHash) {
      throw new Error('e2ee_workspace_not_found');
    }
    return {
      workspaceId: ws.workspaceId,
      genesisHash: ws.genesisHash,
      checkpoint: {
        headHash: ws.ledgerHeadHash ?? ws.genesisHash,
        length: ws.ledgerLength,
      },
    };
  },
});

export const create = action({
  args: {
    accountId: v.string(),
    name: v.string(),
    slug: v.string(),
    requestId: v.string(),
    genesisRecordHex: v.string(),
    deviceCredentialHash: v.string(),
    developerMode: v.literal(true),
  },
  handler: async (ctx, args): Promise<unknown> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error('Unauthorized');
    return ctx.runMutation(internal.lib.e2eeDb.createWorkspaceInternal, {
      ...args,
      callerUserId: identity.subject,
      callerName: identity.name,
      callerEmail: identity.email,
    });
  },
});

export const deleteWorkspace = action({
  args: { workspaceId: v.string() },
  handler: async (ctx, args): Promise<unknown> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error('Unauthorized');
    return ctx.runMutation(internal.lib.e2eeDb.deleteWorkspaceInternal, {
      workspaceId: args.workspaceId,
      callerUserId: identity.subject,
    });
  },
});

export const appendRecord = action({
  args: appendRecordArgs,
  handler: async (ctx, args): Promise<unknown> => {
    const identity = await ctx.auth.getUserIdentity();
    return ctx.runMutation(internal.lib.e2eeDb.appendRecordInternal, {
      ...args,
      callerUserId: identity?.subject,
    });
  },
});

export const appendRecordsBatch = action({
  args: { items: v.array(v.object(appendRecordArgs)) },
  handler: async (ctx, args): Promise<{ items: unknown[] }> => {
    const identity = await ctx.auth.getUserIdentity();
    const results: unknown[] = [];
    for (const item of args.items) {
      try {
        const result: unknown = await ctx.runMutation(internal.lib.e2eeDb.appendRecordInternal, {
          ...item,
          callerUserId: identity?.subject,
        });
        results.push({ workspaceId: item.workspaceId, status: 'ok' as const, result });
      } catch (err) {
        results.push({
          workspaceId: item.workspaceId,
          status: 'error' as const,
          code: err instanceof Error ? err.message : 'append_failed',
        });
      }
    }
    return { items: results };
  },
});

export const history = action({
  args: historyArgs,
  handler: async (ctx, args): Promise<unknown> => {
    const identity = await ctx.auth.getUserIdentity();
    return ctx.runQuery(internal.lib.e2eeDb.readHistoryPageInternal, {
      ...args,
      callerUserId: identity?.subject,
    });
  },
});

export const historyBatch = action({
  args: { items: v.array(v.object(historyArgs)) },
  handler: async (ctx, args): Promise<{ items: unknown[] }> => {
    const identity = await ctx.auth.getUserIdentity();
    const results: unknown[] = [];
    for (const item of args.items) {
      try {
        const result: unknown = await ctx.runQuery(internal.lib.e2eeDb.readHistoryPageInternal, {
          ...item,
          callerUserId: identity?.subject,
        });
        results.push({ workspaceId: item.workspaceId, status: 'ok' as const, result });
      } catch (err) {
        results.push({
          workspaceId: item.workspaceId,
          status: 'error' as const,
          code: err instanceof Error ? err.message : 'history_failed',
        });
      }
    }
    return { items: results };
  },
});

export const reportDeviceProfile = mutation({
  args: {
    workspaceId: v.string(),
    signingPublicKey: v.optional(v.string()),
    credential: v.optional(v.string()),
    cliToken: v.optional(v.string()),
    profile: deviceProfileValidator,
  },
  handler: async (ctx, args) => {
    let userId: string;
    let deviceKeyHex: string;

    if (args.credential) {
      const device = await requireE2eeDeviceAccess(ctx, {
        workspaceId: args.workspaceId,
        credential: args.credential,
        cliToken: args.cliToken,
      });
      userId = device.accountId;
      deviceKeyHex = args.signingPublicKey ?? device.signingPublicKey ?? device.credentialHash;
    } else {
      const user = await requireAuthenticatedUser(ctx);
      userId = user.userId;
      deviceKeyHex = args.signingPublicKey ?? `user:${user.userId}`;
    }

    const existing = await ctx.db
      .query('e2eeDeviceProfiles')
      .withIndex('by_workspace_device', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('deviceKeyHex', deviceKeyHex)
      )
      .first();

    const now = Date.now();
    const label = args.profile.name ?? args.profile.model ?? args.profile.client;
    if (existing) {
      await ctx.db.patch(existing._id, {
        label,
        platform: args.profile.os ?? args.profile.client,
        profileJson: JSON.stringify(args.profile),
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('e2eeDeviceProfiles', {
        workspaceId: args.workspaceId,
        userId,
        deviceKeyHex,
        label,
        platform: args.profile.os ?? args.profile.client,
        profileJson: JSON.stringify(args.profile),
        updatedAt: now,
      });
    }
    return null;
  },
});

export const memberProfiles = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) {
      return { workspaceId: args.workspaceId, devices: [], profiles: [] };
    }
    const members = await ctx.db
      .query('e2eeWorkspaceMemberships')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    const deviceRows = await ctx.db
      .query('e2eeDeviceProfiles')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();

    return {
      workspaceId: args.workspaceId,
      devices: deviceRows.map((d) => ({
        signingPublicKey: d.deviceKeyHex,
        profile: d.profileJson
          ? JSON.parse(d.profileJson)
          : { client: 'desktop', name: d.label, os: d.platform },
      })),
      profiles: members.map((m) => ({
        cryptoUserId: m.accountId,
        name: m.displayName ?? null,
        image: null,
      })),
    };
  },
});
