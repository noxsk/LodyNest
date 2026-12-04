import { internalMutation, internalQuery } from '../_generated/server';
import { v } from 'convex/values';
import { requireE2eeDeviceAccess, sha256HexBytes } from './e2eeAuth';

const MAX_MACHINE_SHARING_FRAME_BYTES = 262287;

const scopeArgs = {
  workspaceId: v.string(),
  credential: v.string(),
  cliToken: v.optional(v.string()),
  genesisHash: v.string(),
  machineId: v.string(),
  ownerMembershipId: v.string(),
  generation: v.string(),
};

function toHeadState(head: {
  workspaceId: string;
  genesisHash: string;
  machineId: string;
  ownerMembershipId: string;
  generation: string;
  status: 'active' | 'removed';
  revision: number;
  digest?: string;
}) {
  const base = {
    workspaceId: head.workspaceId,
    genesisHash: head.genesisHash,
    machineId: head.machineId,
    ownerMembershipId: head.ownerMembershipId,
    generation: head.generation,
  };
  if (head.status === 'removed') {
    if (head.revision === 0 || !head.digest) {
      return { ...base, status: 'removed' as const, revision: 0 as const, digest: null };
    }
    return { ...base, status: 'removed' as const, revision: head.revision, digest: head.digest };
  }
  return {
    ...base,
    status: 'active' as const,
    revision: head.revision,
    digest: head.digest ?? '',
  };
}

function toVersion(row: {
  workspaceId: string;
  genesisHash: string;
  machineId: string;
  ownerMembershipId: string;
  generation: string;
  revision: number;
  digest: string;
  previousDigest?: string;
  requestId: string;
  frameHex: string;
}) {
  return {
    workspaceId: row.workspaceId,
    genesisHash: row.genesisHash,
    machineId: row.machineId,
    ownerMembershipId: row.ownerMembershipId,
    generation: row.generation,
    revision: row.revision,
    digest: row.digest,
    previousDigest: row.previousDigest ?? null,
    requestId: row.requestId,
    frameHex: row.frameHex,
  };
}

export const readHeadInternal = internalQuery({
  args: {
    ...scopeArgs,
    includeVersion: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const head = await ctx.db
      .query('e2eeMachineSharingHeads')
      .withIndex('by_scope', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
      )
      .first();
    if (!head) return null;

    const state = toHeadState(head);
    if (state.status === 'active' && args.includeVersion) {
      const ver = await ctx.db
        .query('e2eeMachineSharingVersions')
        .withIndex('by_scope_revision', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('genesisHash', args.genesisHash)
            .eq('machineId', args.machineId)
            .eq('ownerMembershipId', args.ownerMembershipId)
            .eq('generation', args.generation)
            .eq('revision', head.revision)
        )
        .first();
      if (ver) {
        return { ...state, version: toVersion(ver) };
      }
    }
    return state;
  },
});

export const readVersionInternal = internalQuery({
  args: {
    ...scopeArgs,
    revision: v.number(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const ver = await ctx.db
      .query('e2eeMachineSharingVersions')
      .withIndex('by_scope_revision', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
          .eq('revision', args.revision)
      )
      .first();
    if (ver) return toVersion(ver);

    const head = await ctx.db
      .query('e2eeMachineSharingHeads')
      .withIndex('by_scope', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
      )
      .first();
    if (head && head.status === 'removed') {
      return toHeadState(head);
    }
    return null;
  },
});

export const readRequestInternal = internalQuery({
  args: {
    ...scopeArgs,
    requestId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const ver = await ctx.db
      .query('e2eeMachineSharingVersions')
      .withIndex('by_scope_requestId', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
          .eq('requestId', args.requestId)
      )
      .first();
    if (ver) return toVersion(ver);

    const head = await ctx.db
      .query('e2eeMachineSharingHeads')
      .withIndex('by_scope', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
      )
      .first();
    if (head && head.status === 'removed') {
      return toHeadState(head);
    }
    return null;
  },
});

export const commitInternal = internalMutation({
  args: {
    ...scopeArgs,
    expectedHead: v.union(
      v.null(),
      v.object({
        workspaceId: v.string(),
        genesisHash: v.string(),
        machineId: v.string(),
        ownerMembershipId: v.string(),
        generation: v.string(),
        status: v.union(v.literal('active'), v.literal('removed')),
        revision: v.number(),
        digest: v.union(v.string(), v.null()),
      })
    ),
    revision: v.number(),
    previousDigest: v.union(v.string(), v.null()),
    requestId: v.string(),
    frameHex: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const normalizedFrame = args.frameHex.toLowerCase();
    if (normalizedFrame.length / 2 > MAX_MACHINE_SHARING_FRAME_BYTES) {
      throw new Error('machine_sharing_frame_too_large');
    }

    const digest = await sha256HexBytes(normalizedFrame);

    // 1. Idempotent exact retry check by requestId
    const existingReq = await ctx.db
      .query('e2eeMachineSharingVersions')
      .withIndex('by_scope_requestId', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
          .eq('requestId', args.requestId)
      )
      .first();

    if (existingReq) {
      if (
        existingReq.digest !== digest ||
        existingReq.revision !== args.revision ||
        (existingReq.previousDigest ?? null) !== args.previousDigest
      ) {
        throw new Error('machine_sharing_request_id_reused_with_different_intent');
      }
      return { status: 'committed' as const, version: toVersion(existingReq) };
    }

    // 2. Check current head & removal barrier
    const currentHead = await ctx.db
      .query('e2eeMachineSharingHeads')
      .withIndex('by_scope', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.genesisHash)
          .eq('machineId', args.machineId)
          .eq('ownerMembershipId', args.ownerMembershipId)
          .eq('generation', args.generation)
      )
      .first();

    if (currentHead?.status === 'removed') {
      const removedHead = toHeadState(currentHead);
      return {
        status: 'removed' as const,
        head: removedHead as Extract<typeof removedHead, { status: 'removed' }>,
      };
    }

    // 3. Atomic full-head CAS
    const expectedMatches =
      (!currentHead && args.expectedHead === null && args.revision === 1 && args.previousDigest === null) ||
      (currentHead !== null &&
        args.expectedHead !== null &&
        args.expectedHead.status === 'active' &&
        args.expectedHead.revision === currentHead.revision &&
        args.expectedHead.digest === (currentHead.digest ?? null) &&
        args.revision === currentHead.revision + 1 &&
        args.previousDigest === (currentHead.digest ?? null));

    if (!expectedMatches) {
      return {
        status: 'conflict' as const,
        head: currentHead ? toHeadState(currentHead) : null,
      };
    }

    const now = Date.now();
    const versionRow = {
      workspaceId: args.workspaceId,
      genesisHash: args.genesisHash,
      machineId: args.machineId,
      ownerMembershipId: args.ownerMembershipId,
      generation: args.generation,
      revision: args.revision,
      digest,
      previousDigest: args.previousDigest ?? undefined,
      requestId: args.requestId,
      frameHex: normalizedFrame,
      createdAt: now,
    };

    await ctx.db.insert('e2eeMachineSharingVersions', versionRow);

    if (currentHead) {
      await ctx.db.patch(currentHead._id, {
        revision: args.revision,
        digest,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('e2eeMachineSharingHeads', {
        workspaceId: args.workspaceId,
        genesisHash: args.genesisHash,
        machineId: args.machineId,
        ownerMembershipId: args.ownerMembershipId,
        generation: args.generation,
        status: 'active',
        revision: args.revision,
        digest,
        updatedAt: now,
      });
    }

    return { status: 'committed' as const, version: toVersion(versionRow) };
  },
});
