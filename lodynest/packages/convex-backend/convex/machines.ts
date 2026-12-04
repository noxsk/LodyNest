import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, requireAuthenticatedUser, resolveCliApiKey } from './lib/session';

// --- CloudApi `machines` namespace (9 public functions) ---

export const listSessionAccess = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const machines = await ctx.db
      .query('machines')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();

    const results = [];
    for (const machine of machines) {
      const grants = await ctx.db
        .query('machineSessionAccess')
        .withIndex('by_workspace_machine', (q) =>
          q.eq('workspaceId', args.workspaceId).eq('machineId', machine.machineId)
        )
        .collect();
      const readSharedSessionIds = grants
        .filter((g) => g.audienceType === 'team')
        .map((g) => g.sessionId);
      const memberReadSharedSessions = grants
        .filter((g) => g.audienceType === 'user' && g.targetUserId)
        .map((g) => ({ sessionId: g.sessionId, userId: g.targetUserId! }));
      results.push({
        machineId: machine.machineId,
        readSharedSessionIds,
        memberReadSharedSessions,
        canManage: machine.ownerUserId === user.userId,
      });
    }
    return results;
  },
});

export const setSessionReadSharedWithTeam = mutation({
  args: {
    workspaceId: v.string(),
    machineId: v.string(),
    sessionId: v.string(),
    sharedWithTeam: v.boolean(),
    audience: v.optional(v.union(v.literal('team'), v.object({ userId: v.string() }))),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('machineSessionAccess')
      .withIndex('by_workspace_machine_session', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('machineId', args.machineId)
          .eq('sessionId', args.sessionId)
      )
      .collect();

    const audienceType =
      args.audience && typeof args.audience === 'object' ? ('user' as const) : ('team' as const);
    const targetUserId =
      args.audience && typeof args.audience === 'object' ? args.audience.userId : undefined;

    const matching = existing.find(
      (g) => g.audienceType === audienceType && g.targetUserId === targetUserId
    );
    if (args.sharedWithTeam) {
      if (!matching) {
        await ctx.db.insert('machineSessionAccess', {
          workspaceId: args.workspaceId,
          machineId: args.machineId,
          sessionId: args.sessionId,
          ownerUserId: user.userId,
          audienceType,
          ...(targetUserId ? { targetUserId } : {}),
          updatedAt: Date.now(),
        });
      }
    } else if (matching) {
      await ctx.db.delete(matching._id);
    }
    return { success: true as const };
  },
});

export const listVisibleMachines = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query('machines')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return rows
      .filter((m) => m.ownerUserId === user.userId || m.sharedWithTeam)
      .map((m) => ({
        machineId: m.machineId,
        ownerUserId: m.ownerUserId,
        sharedWithTeam: m.sharedWithTeam,
        updatedAt: m.updatedAt,
      }));
  },
});

export const setMachineSharedWithTeam = mutation({
  args: {
    workspaceId: v.string(),
    machineId: v.string(),
    sharedWithTeam: v.boolean(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    if (!row) {
      throw new Error('Machine not registered');
    }
    if (row.ownerUserId !== user.userId) {
      throw new Error('Only the machine owner can change sharing');
    }
    await ctx.db.patch(row._id, {
      sharedWithTeam: args.sharedWithTeam,
      updatedAt: Date.now(),
    });
    return { success: true as const, sharedWithTeam: args.sharedWithTeam };
  },
});

export const upsertMachineRegistrationFromCliToken = mutation({
  args: {
    machineName: v.optional(v.string()),
    workspaceId: v.string(),
    machineId: v.string(),
    cliToken: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized CLI token');
    const existing = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...(args.machineName ? { machineName: args.machineName } : {}),
        updatedAt: now,
      });
      return {
        success: true as const,
        existing: true,
        sharedWithTeam: existing.sharedWithTeam,
      };
    }
    await ctx.db.insert('machines', {
      workspaceId: args.workspaceId,
      machineId: args.machineId,
      ownerUserId: key.userId,
      ...(args.machineName ? { machineName: args.machineName } : {}),
      sharedWithTeam: false,
      createdAt: now,
      updatedAt: now,
    });
    return { success: true as const, existing: false, sharedWithTeam: false };
  },
});

export const canUseMachineFromCliToken = query({
  args: {
    localProjectId: v.optional(v.string()),
    workspaceId: v.string(),
    machineId: v.string(),
    cliToken: v.string(),
    requesterUserId: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return { allowed: false as const, reason: 'requester_not_member' as const };
    const machine = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    if (!machine) return { allowed: false as const, reason: 'machine_not_registered' as const };
    if (machine.ownerUserId === args.requesterUserId) {
      return { allowed: true as const };
    }
    if (!machine.sharedWithTeam) {
      return { allowed: false as const, reason: 'not_visible' as const };
    }
    if (args.localProjectId) {
      const project = await ctx.db
        .query('localProjects')
        .withIndex('by_workspace_machine_project', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('machineId', args.machineId)
            .eq('localProjectId', args.localProjectId!)
        )
        .first();
      if (!project?.sharedWithTeam) {
        return { allowed: false as const, reason: 'project_not_shared' as const };
      }
    }
    return { allowed: true as const };
  },
});

export const canDelegateMachineUseFromCliToken = query({
  args: {
    localProjectId: v.optional(v.string()),
    workspaceId: v.string(),
    machineId: v.string(),
    cliToken: v.string(),
    requesterUserId: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return { allowed: false as const, reason: 'requester_not_member' as const };
    const machine = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    if (!machine) return { allowed: false as const, reason: 'machine_not_registered' as const };
    const bothAllowed =
      (machine.ownerUserId === key.userId || machine.sharedWithTeam) &&
      (machine.ownerUserId === args.requesterUserId || machine.sharedWithTeam);
    if (!bothAllowed) return { allowed: false as const, reason: 'not_visible' as const };
    return { allowed: true as const };
  },
});

export const canRequestSessionReadFromCliToken = query({
  args: {
    cliToken: v.string(),
    workspaceId: v.string(),
    machineId: v.string(),
    sessionId: v.string(),
    rootSessionId: v.string(),
    sessionOwnerUserId: v.optional(v.string()),
    localProjectId: v.optional(v.string()),
    requester: v.object({ userId: v.string(), machineId: v.string() }),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return { allowed: false };
    const machine = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    if (!machine) return { allowed: false };
    if (machine.ownerUserId === args.requester.userId) return { allowed: true };
    const grants = await ctx.db
      .query('machineSessionAccess')
      .withIndex('by_workspace_machine_session', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('machineId', args.machineId)
          .eq('sessionId', args.rootSessionId)
      )
      .collect();
    const hit = grants.some(
      (g) => g.audienceType === 'team' || g.targetUserId === args.requester.userId
    );
    return { allowed: hit };
  },
});

export const canRequestMachineFromCliToken = query({
  args: {
    localProjectId: v.optional(v.string()),
    workspaceId: v.string(),
    machineId: v.string(),
    cliToken: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return { allowed: false as const, reason: 'not_visible' as const };
    const machine = await ctx.db
      .query('machines')
      .withIndex('by_workspace_machine', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('machineId', args.machineId)
      )
      .first();
    if (!machine) return { allowed: false as const, reason: 'machine_not_registered' as const };
    if (machine.ownerUserId === key.userId || machine.sharedWithTeam) {
      return { allowed: true as const, requesterUserId: key.userId };
    }
    return { allowed: false as const, reason: 'not_visible' as const };
  },
});
