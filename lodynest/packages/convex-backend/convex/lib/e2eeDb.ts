import { internalMutation, internalQuery } from '../_generated/server';
import { v } from 'convex/values';
import { hashDeviceCredential, randomHex, requireE2eeDeviceAccess, sha256HexBytes } from './e2eeAuth';
import { getAuthenticatedUser, resolveCliApiKey } from './session';

const MAX_CREATES_PER_HOUR = 10;
const MAX_CREATES_PER_DAY = 30;
const HISTORY_LEGACY_PAGE_SIZE = 64;
const HISTORY_MAX_PAGE_SIZE = 129;

export const createWorkspaceInternal = internalMutation({
  args: {
    accountId: v.string(),
    callerUserId: v.string(),
    callerName: v.optional(v.string()),
    callerEmail: v.optional(v.string()),
    name: v.string(),
    slug: v.string(),
    requestId: v.string(),
    genesisRecordHex: v.string(),
    deviceCredentialHash: v.string(),
    developerMode: v.literal(true),
  },
  handler: async (ctx, args) => {
    if (args.accountId !== args.callerUserId) {
      throw new Error('account_mismatch');
    }

    // Idempotent retry check
    const existing = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_owner_requestId', (q) =>
        q.eq('ownerAccountId', args.accountId).eq('createRequestId', args.requestId)
      )
      .first();
    if (existing && existing.genesisHash) {
      return {
        workspaceId: existing.workspaceId,
        contentMode: 'e2ee' as const,
        contentModeVersion: 1 as const,
        cryptoOrgId: existing.genesisHash,
        genesisHash: existing.genesisHash,
        activation: 'control-only' as const,
        name: existing.name ?? args.name,
        slug: existing.slug ?? args.slug,
      };
    }

    // Self-service rate limit: 10/h & 30/24h
    const now = Date.now();
    const recent = await ctx.db
      .query('e2eeCreateRateLimits')
      .withIndex('by_account_time', (q) =>
        q.eq('accountId', args.accountId).gte('createdAt', now - 24 * 3600_000)
      )
      .collect();
    const lastHour = recent.filter((r) => r.createdAt >= now - 3600_000).length;
    if (lastHour >= MAX_CREATES_PER_HOUR || recent.length >= MAX_CREATES_PER_DAY) {
      throw new Error('e2ee_workspace_create_rate_limited');
    }

    const genesisHash = await sha256HexBytes(args.genesisRecordHex);
    const workspaceId = `ws_${randomHex(12)}`;

    await ctx.db.insert('e2eeCreateRateLimits', {
      accountId: args.accountId,
      createdAt: now,
    });

    await ctx.db.insert('e2eeWorkspaces', {
      workspaceId,
      name: args.name,
      slug: args.slug,
      ownerAccountId: args.accountId,
      createRequestId: args.requestId,
      contentMode: 'e2ee',
      contentModeVersion: 1,
      genesisHash,
      genesisRecordHex: args.genesisRecordHex.toLowerCase(),
      ledgerHeadHash: genesisHash,
      ledgerLength: 1,
      createdAt: now,
    });

    await ctx.db.insert('e2eeLedgerRecords', {
      workspaceId,
      genesisHash,
      position: 0,
      requestId: args.requestId,
      recordHash: genesisHash,
      recordHex: args.genesisRecordHex.toLowerCase(),
      createdAt: now,
    });

    await ctx.db.insert('e2eeWorkspaceMemberships', {
      workspaceId,
      accountId: args.accountId,
      role: 'owner',
      displayName: args.callerName,
      email: args.callerEmail,
      createdAt: now,
    });

    await ctx.db.insert('e2eeDeviceCredentials', {
      workspaceId,
      accountId: args.accountId,
      credentialHash: args.deviceCredentialHash.toLowerCase(),
      kind: 'personal',
      createdAt: now,
    });

    return {
      workspaceId,
      contentMode: 'e2ee' as const,
      contentModeVersion: 1 as const,
      cryptoOrgId: genesisHash,
      genesisHash,
      activation: 'control-only' as const,
      name: args.name,
      slug: args.slug,
    };
  },
});

export const appendRecordInternal = internalMutation({
  args: {
    workspaceId: v.string(),
    requestId: v.string(),
    recordHex: v.string(),
    evidenceHex: v.optional(v.string()),
    credentialHash: v.optional(v.string()),
    signerCredential: v.optional(v.string()),
    machinePairingSessionId: v.optional(v.string()),
    pairingSessionId: v.optional(v.string()),
    callerUserId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws || ws.contentMode !== 'e2ee' || !ws.genesisHash) {
      throw new Error('e2ee_workspace_not_found');
    }

    // Cancellation fences for personal join or remote machine pairing
    if (args.pairingSessionId) {
      const joinRow = await ctx.db
        .query('e2eeJoinSessions')
        .withIndex('by_workspace_session', (q) =>
          q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId!)
        )
        .first();
      if (joinRow?.status === 'cancelled') {
        throw new Error('pairing_session_cancelled');
      }
      if (joinRow) {
        await ctx.db.patch(joinRow._id, { status: 'admitted', updatedAt: Date.now() });
      }
    }

    if (args.machinePairingSessionId) {
      const mpRow = await ctx.db
        .query('e2eeMachinePairingSessions')
        .withIndex('by_workspace_session', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('pairingSessionId', args.machinePairingSessionId!)
        )
        .first();
      if (mpRow?.status === 'cancelled' || mpRow?.status === 'conflict') {
        throw new Error(`machine_pairing_${mpRow.status}`);
      }
      if (mpRow) {
        await ctx.db.patch(mpRow._id, {
          status: 'admitted',
          noAdmissionReserved: false,
          updatedAt: Date.now(),
        });
      }
    }

    // Idempotent retry check by requestId
    const existing = await ctx.db
      .query('e2eeLedgerRecords')
      .withIndex('by_workspace_requestId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('requestId', args.requestId)
      )
      .first();
    if (existing) {
      const checkpoint = {
        headHash: ws.ledgerHeadHash ?? ws.genesisHash,
        length: ws.ledgerLength,
      };
      return {
        status: 'committed',
        recordHash: existing.recordHash,
        historyPage: {
          workspaceId: args.workspaceId,
          genesisHash: ws.genesisHash,
          checkpoint,
          startIndex: existing.position,
          recordsHex: [existing.recordHex],
          position: String(existing.position + 1),
          nextCursor: null,
        },
      };
    }

    const normalizedHex = args.recordHex.toLowerCase();
    const recordHash = await sha256HexBytes(normalizedHex);
    const nextPosition = ws.ledgerLength;
    const now = Date.now();

    await ctx.db.insert('e2eeLedgerRecords', {
      workspaceId: args.workspaceId,
      genesisHash: ws.genesisHash,
      position: nextPosition,
      requestId: args.requestId,
      recordHash,
      recordHex: normalizedHex,
      createdAt: now,
    });

    await ctx.db.patch(ws._id, {
      ledgerHeadHash: recordHash,
      ledgerLength: nextPosition + 1,
    });

    // Register newly admitted device credential hash when provided
    if (args.credentialHash) {
      const credHash = args.credentialHash.toLowerCase();
      const already = await ctx.db
        .query('e2eeDeviceCredentials')
        .withIndex('by_workspace_credHash', (q) =>
          q.eq('workspaceId', args.workspaceId).eq('credentialHash', credHash)
        )
        .first();
      if (!already) {
        await ctx.db.insert('e2eeDeviceCredentials', {
          workspaceId: args.workspaceId,
          accountId: args.callerUserId ?? ws.ownerAccountId ?? 'selfhost',
          credentialHash: credHash,
          kind: args.machinePairingSessionId ? 'machine' : 'personal',
          createdAt: now,
        });
      }
    }

    const checkpoint = {
      headHash: recordHash,
      length: nextPosition + 1,
    };

    return {
      status: 'committed',
      recordHash,
      historyPage: {
        workspaceId: args.workspaceId,
        genesisHash: ws.genesisHash,
        checkpoint,
        startIndex: nextPosition,
        recordsHex: [normalizedHex],
        position: String(nextPosition + 1),
        nextCursor: null,
      },
    };
  },
});

export const readHistoryPageInternal = internalQuery({
  args: {
    workspaceId: v.string(),
    cliToken: v.optional(v.string()),
    credential: v.optional(v.string()),
    cursor: v.optional(v.string()),
    after: v.optional(v.string()),
    checkpoint: v.optional(v.object({ headHash: v.string(), length: v.number() })),
    fromIndex: v.optional(v.number()),
    limit: v.optional(v.number()),
    callerUserId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws || ws.contentMode !== 'e2ee' || !ws.genesisHash) {
      throw new Error('e2ee_workspace_not_found');
    }

    // Verify caller authorization via device credential, CLI token, or session
    if (args.credential) {
      await requireE2eeDeviceAccess(ctx, {
        workspaceId: args.workspaceId,
        credential: args.credential,
        cliToken: args.cliToken,
      });
    } else if (args.cliToken) {
      const cli = await resolveCliApiKey(ctx, args.cliToken);
      if (!cli) throw new Error('unauthorized');
    } else if (!args.callerUserId) {
      const user = await getAuthenticatedUser(ctx);
      if (!user) throw new Error('unauthorized');
    }

    const targetLength = args.checkpoint?.length ?? ws.ledgerLength;
    const checkpoint = args.checkpoint ?? {
      headHash: ws.ledgerHeadHash ?? ws.genesisHash,
      length: ws.ledgerLength,
    };

    const startIndex = Math.max(
      0,
      args.cursor !== undefined
        ? Number.parseInt(args.cursor, 10) || 0
        : args.after !== undefined
          ? Number.parseInt(args.after, 10) || 0
          : args.fromIndex !== undefined
            ? Math.floor(args.fromIndex)
            : 0
    );

    const pageSize =
      args.limit !== undefined
        ? Math.min(HISTORY_MAX_PAGE_SIZE, Math.max(1, Math.floor(args.limit)))
        : HISTORY_LEGACY_PAGE_SIZE;

    const rows = await ctx.db
      .query('e2eeLedgerRecords')
      .withIndex('by_workspace_position', (q) =>
        q.eq('workspaceId', args.workspaceId).gte('position', startIndex)
      )
      .collect();

    const bounded = rows.filter((r) => r.position < targetLength);
    const pageRows = bounded.slice(0, pageSize);
    const endPos =
      pageRows.length > 0 ? pageRows[pageRows.length - 1]!.position + 1 : startIndex;
    const hasMore = bounded.length > pageSize;

    return {
      workspaceId: args.workspaceId,
      genesisHash: ws.genesisHash,
      checkpoint,
      startIndex,
      recordsHex: pageRows.map((r) => r.recordHex),
      position: String(endPos),
      nextCursor: hasMore ? String(endPos) : null,
    };
  },
});

export const deleteWorkspaceInternal = internalMutation({
  args: { workspaceId: v.string(), callerUserId: v.string() },
  handler: async (ctx, args) => {
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws) {
      return { workspaceId: args.workspaceId, deleted: true as const };
    }
    const membership = await ctx.db
      .query('e2eeWorkspaceMemberships')
      .withIndex('by_workspace_account', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('accountId', args.callerUserId)
      )
      .first();
    if (ws.ownerAccountId && ws.ownerAccountId !== args.callerUserId && membership?.role !== 'owner') {
      throw new Error('forbidden');
    }

    await ctx.db.delete(ws._id);

    const ledgerRows = await ctx.db
      .query('e2eeLedgerRecords')
      .withIndex('by_workspace_position', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    for (const r of ledgerRows) await ctx.db.delete(r._id);

    const credRows = await ctx.db
      .query('e2eeDeviceCredentials')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    for (const c of credRows) await ctx.db.delete(c._id);

    const memberRows = await ctx.db
      .query('e2eeWorkspaceMemberships')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    for (const m of memberRows) await ctx.db.delete(m._id);

    return { workspaceId: args.workspaceId, deleted: true as const };
  },
});

export const resolveContentAccessInternal = internalQuery({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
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
      accountId: device.accountId,
      deviceKeyHex: device.signingPublicKey ?? (await hashDeviceCredential(args.credential)),
    };
  },
});
